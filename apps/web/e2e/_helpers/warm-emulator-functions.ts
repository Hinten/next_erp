import { z } from 'zod';

/**
 * Start the worker process of every Firestore trigger and callable before the
 * first test.
 *
 * The Firestore emulator delivers trigger events ONE AT A TIME, in write order,
 * and waits for each function to answer before sending the next. The functions
 * emulator starts a function's process on its first event, which means loading
 * the whole `storage` bundle: 5–13 s on a CI runner already busy with four
 * browsers. So the first event of EACH trigger holds up every event behind it,
 * whichever spec wrote them, and about fifteen triggers fire during a shard.
 * Three of those in a row used up the 30 s in which `pedidos-estoque` waits for
 * its reservation. Warming that spec's own trigger would not help: its retry
 * failed with `onPedidoEstoqueSync` already warm, behind four other cold ones.
 *
 * The callables are here because warming only the triggers made another spec
 * fail on a slow machine. Cold triggers used to hold the events back; warm ones
 * run them at once, competing for the CPU with a callable still starting, and
 * `listarVendedoresPedido` then took over 20 s to answer the Vendedor filter.
 *
 * The signal is the worker's own `/__/health`, reached through the emulator's
 * HTTP route. It answers only once the bundle is loaded, and it is served before
 * the function's handler, so no product code runs and no event is invented.
 */

/** Starting them all at once would starve the 4-vCPU runner; one by one is slow. */
const CONCURRENCY = 4;
/** The emulator gives up on a worker after 30 s and then never answers us. */
const REQUEST_TIMEOUT_MS = 60_000;

const hubSchema = z.object({
  functions: z.object({ host: z.string(), port: z.number() }).optional(),
});
const backendsSchema = z.object({
  backends: z.array(
    z.object({
      functionTriggers: z.array(
        z.object({
          name: z.string(),
          region: z.string(),
          labels: z.record(z.string(), z.string()).optional(),
          eventTrigger: z.object({ eventType: z.string() }).optional(),
        }),
      ),
    }),
  ),
});

export async function warmEmulatorFunctions(
  env: NodeJS.ProcessEnv = process.env,
): Promise<string[]> {
  const hub = env.FIREBASE_EMULATOR_HUB?.trim();
  if (!hub) {
    throw new Error(
      '[warm-emulator-functions] FIREBASE_EMULATOR_HUB is not set. `firebase emulators:exec` ' +
        'exports it; with `emulators:start`, set it to the hub address the CLI prints.',
    );
  }
  const { functions } = hubSchema.parse(await getJson(`http://${hub}/emulators`));
  if (!functions) return [];

  const base = `http://${functions.host}:${functions.port}`;
  const { backends } = backendsSchema.parse(await getJson(`${base}/backends`));
  // The route each function answers on. `-0` is the emulator's load count, part of
  // an event trigger's key: it grows only when the functions source changes under
  // a running emulator.
  const targets = backends
    .flatMap((backend) => backend.functionTriggers)
    .flatMap((t) => {
      if (t.eventTrigger?.eventType.startsWith('google.cloud.firestore.')) {
        return [{ name: t.name, route: `${t.region}/${t.name}-0` }];
      }
      if (t.labels?.['deployment-callable'] === 'true') {
        return [{ name: t.name, route: `${t.region}/${t.name}` }];
      }
      return [];
    });

  const pending = [...targets];
  await Promise.all(
    Array.from({ length: CONCURRENCY }, async () => {
      for (let next = pending.shift(); next; next = pending.shift()) {
        const url = `${base}/${env.FIREBASE_PROJECT_ID}/${next.route}/__/health`;
        const res = await fetch(url, { signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) });
        if (!res.ok) {
          throw new Error(
            `[warm-emulator-functions] ${next.name} did not start: HTTP ${res.status} ` +
              `${await res.text()}. If the functions were rebuilt, restart the emulators.`,
          );
        }
      }
    }),
  );
  return targets.map((t) => t.name);
}

async function getJson(url: string): Promise<unknown> {
  const res = await fetch(url, { signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) });
  if (!res.ok) throw new Error(`[warm-emulator-functions] GET ${url}: HTTP ${res.status}`);
  return res.json();
}
