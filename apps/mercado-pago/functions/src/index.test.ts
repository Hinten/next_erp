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
const {
  processMercadoPagoNotification,
  reprocessMercadoPagoNotifications,
  sweepMercadoPagoLinksExpirados,
  verificarLinkPagamentoExpirado,
} = modulo;
const { SEGREDOS_DO_CODEBASE } = await import('./secrets');
const { MERCADO_PAGO_LINK_EXPIRADO_QUEUE } = await import('../../lib/payments/linkExpiradoTasks');

/**
 * No secret binding declared. An undeclared one reads as the SDK's `ResetValue`
 * (firebase-functions 7.4.1 resets the deployed bindings), never as an array.
 */
function semSegredos(fn: unknown): boolean {
  return !Array.isArray(endpointDe(fn).secretEnvironmentVariables);
}

function endpointDe(fn: unknown): Record<string, unknown> {
  return (fn as { __endpoint: Record<string, unknown> }).__endpoint;
}

/**
 * The `{ key, secret }` bindings an endpoint declares (`[]` when none — an
 * undeclared binding is the SDK's `ResetValue`, never an array; see `semSegredos`).
 */
function segredosDe(fn: unknown): unknown[] {
  const vinculos = endpointDe(fn).secretEnvironmentVariables;
  return Array.isArray(vinculos) ? (vinculos as unknown[]) : [];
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

  it('runs every ten minutes — a warm instance, and an interval longer than the timeout so ticks never overlap', () => {
    const endpoint = (
      reprocessMercadoPagoNotifications as unknown as {
        __endpoint: { scheduleTrigger?: unknown; timeoutSeconds?: unknown };
      }
    ).__endpoint;
    expect(endpoint.scheduleTrigger).toMatchObject({
      schedule: 'every 10 minutes',
      timeZone: 'America/Sao_Paulo',
    });
    // No `timeoutSeconds` declared (the manifest carries the SDK's reset
    // sentinel, not a number): the gen2 default, 60 s, applies.
    const timeoutS = typeof endpoint.timeoutSeconds === 'number' ? endpoint.timeoutSeconds : 60;
    expect(10 * 60).toBeGreaterThan(timeoutS);
  });
});

describe('the expired-link check (2026-12-17)', () => {
  it('pins the queue name the `links/criar` enqueue targets to the export', () => {
    // `__endpoint.id` comes from the EXPORT name only during codebase analysis, so
    // pin the literal: a rename on one side enqueues onto a queue that does not exist.
    expect(MERCADO_PAGO_LINK_EXPIRADO_QUEUE).toBe('verificarLinkPagamentoExpirado');
    expect(verificarLinkPagamentoExpirado).toBeDefined();
  });

  it('the task binds NO secret (Firestore only) and retries a failure with backoff', () => {
    expect(semSegredos(verificarLinkPagamentoExpirado)).toBe(true);
    const trigger = endpointDe(verificarLinkPagamentoExpirado).taskQueueTrigger as {
      retryConfig?: { maxAttempts?: number; minBackoffSeconds?: number };
    };
    expect(trigger.retryConfig).toMatchObject({ maxAttempts: 5, minBackoffSeconds: 60 });
  });

  it('the sweep runs daily at 03:30 São Paulo, binds no secret, and has room for 50 pages', () => {
    expect(semSegredos(sweepMercadoPagoLinksExpirados)).toBe(true);
    const endpoint = endpointDe(sweepMercadoPagoLinksExpirados);
    expect(endpoint.scheduleTrigger).toMatchObject({
      schedule: '30 3 * * *',
      timeZone: 'America/Sao_Paulo',
    });
    expect(endpoint.timeoutSeconds).toBe(540);
  });
});

describe('every deployed function binds only pairs from SEGREDOS_DO_CODEBASE', () => {
  // `secrets.test.ts` checks the named arrays; this reads what each EXPORT really
  // declares, so a new function binding a pair inline (or through the SDK's
  // `secrets:` option, which writes `{ key }` with no `secret`) cannot slip by.
  const funcoes = Object.entries(modulo).filter(
    ([, valor]) => typeof valor === 'function' && '__endpoint' in valor,
  );

  it('finds the six functions the codebase deploys', () => {
    expect(funcoes.map(([nome]) => nome).sort()).toEqual([
      'mercadoPagoApi',
      'processMercadoPagoNotification',
      'receiveMercadoPagoWebhook',
      'reprocessMercadoPagoNotifications',
      'sweepMercadoPagoLinksExpirados',
      'verificarLinkPagamentoExpirado',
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
