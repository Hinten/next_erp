import { z } from 'zod';

/**
 * Start every Firestore trigger's worker process before the first test.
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
          eventTrigger: z.object({ eventType: z.string() }).optional(),
        }),
      ),
    }),
  ),
});

export async function warmFirestoreTriggers(
  env: NodeJS.ProcessEnv = process.env,
): Promise<string[]> {
  const hub = env.FIREBASE_EMULATOR_HUB?.trim();
  if (!hub) {
    throw new Error(
      '[warm-firestore-triggers] FIREBASE_EMULATOR_HUB is not set. `firebase emulators:exec` ' +
        'exports it; with `emulators:start`, set it to the hub address the CLI prints.',
    );
  }
  const { functions } = hubSchema.parse(await getJson(`http://${hub}/emulators`));
  if (!functions) return [];

  const base = `http://${functions.host}:${functions.port}`;
  const { backends } = backendsSchema.parse(await getJson(`${base}/backends`));
  const triggers = backends
    .flatMap((backend) => backend.functionTriggers)
    .filter((t) => t.eventTrigger?.eventType.startsWith('google.cloud.firestore.'));

  const pending = [...triggers];
  await Promise.all(
    Array.from({ length: CONCURRENCY }, async () => {
      for (let next = pending.shift(); next; next = pending.shift()) {
        // `-0` is the emulator's load count, part of an event trigger's key. It
        // grows only when the functions source changes under a running emulator.
        const url = `${base}/${env.FIREBASE_PROJECT_ID}/${next.region}/${next.name}-0/__/health`;
        const res = await fetch(url, { signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) });
        if (!res.ok) {
          throw new Error(
            `[warm-firestore-triggers] ${next.name} did not start: HTTP ${res.status} ` +
              `${await res.text()}. If the functions were rebuilt, restart the emulators.`,
          );
        }
      }
    }),
  );
  return triggers.map((t) => t.name);
}

async function getJson(url: string): Promise<unknown> {
  const res = await fetch(url, { signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) });
  if (!res.ok) throw new Error(`[warm-firestore-triggers] GET ${url}: HTTP ${res.status}`);
  return res.json();
}
