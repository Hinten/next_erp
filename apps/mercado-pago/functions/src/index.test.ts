import { afterAll, describe, expect, it, vi } from 'vitest';

/**
 * The codebase's declared options that live in `index.ts`. The task's own are
 * asserted in `processNotification.test.ts`; what is asserted HERE is the sweep,
 * which re-drives a failed notification through the same payment refetch — so it
 * needs the same two secrets, or every re-drive crashes the way the task did on
 * the first real payment (2026-12-16) and the notification parks unrecovered.
 *
 * `options.ts` refuses to load without `FUNCTIONS_REGION` and writes
 * `MERCADO_PAGO_TASKS_REGION`; both are restored so nothing leaks into other files.
 */
const originalFunctionsRegion = process.env.FUNCTIONS_REGION;
const originalTasksRegion = process.env.MERCADO_PAGO_TASKS_REGION;
process.env.FUNCTIONS_REGION = 'us-central1';

afterAll(() => {
  for (const [k, v] of [
    ['FUNCTIONS_REGION', originalFunctionsRegion],
    ['MERCADO_PAGO_TASKS_REGION', originalTasksRegion],
  ] as const) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
});

vi.mock('./lib/admin', () => ({ getDb: () => ({ __fake: 'db' }) }));

const modulo = await import('./index');
const { processMercadoPagoNotification, reprocessMercadoPagoNotifications } = modulo;
const { SEGREDOS_DO_CODEBASE } = await import('./secrets');

/** The `{ key, secret }` bindings an endpoint declares (`[]` when none). */
function segredosDe(fn: unknown): unknown[] {
  const endpoint = (fn as { __endpoint: { secretEnvironmentVariables?: unknown[] } }).__endpoint;
  return endpoint.secretEnvironmentVariables ?? [];
}

describe('reprocessMercadoPagoNotifications declared options', () => {
  it('binds the same credentials as the task it re-drives', () => {
    expect(segredosDe(reprocessMercadoPagoNotifications)).toEqual([
      { key: 'MERCADO_PAGO_CLIENT_ID', secret: 'mercado-pago-client-id' },
      { key: 'MERCADO_PAGO_CLIENT_SECRET', secret: 'mercado-pago-client-secret' },
    ]);
    expect(segredosDe(reprocessMercadoPagoNotifications)).toEqual(
      segredosDe(processMercadoPagoNotification),
    );
  });
});

describe('every deployed function binds only pairs from SEGREDOS_DO_CODEBASE', () => {
  // `secrets.test.ts` checks the named arrays; this reads what each EXPORT really
  // declares, so a new function binding a pair inline (or through the SDK's
  // `secrets:` option, which writes `{ key }` with no `secret`) cannot slip by.
  const funcoes = Object.entries(modulo).filter(
    ([, valor]) => typeof valor === 'function' && '__endpoint' in valor,
  );

  it('finds the four functions the codebase deploys', () => {
    expect(funcoes.map(([nome]) => nome).sort()).toEqual([
      'mercadoPagoApi',
      'processMercadoPagoNotification',
      'receiveMercadoPagoWebhook',
      'reprocessMercadoPagoNotifications',
    ]);
  });

  it.each(funcoes)('%s binds rows of the table, nothing else', (_nome, fn) => {
    for (const vinculo of segredosDe(fn)) expect(SEGREDOS_DO_CODEBASE).toContainEqual(vinculo);
  });

  it('together they bind every row of the table', () => {
    const ligados = funcoes.flatMap(([, fn]) => segredosDe(fn));
    for (const linha of SEGREDOS_DO_CODEBASE) expect(ligados).toContainEqual(linha);
  });
});
