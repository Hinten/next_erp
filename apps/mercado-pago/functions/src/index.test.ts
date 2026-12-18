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

const { processMercadoPagoNotification, reprocessMercadoPagoNotifications } =
  await import('./index');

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
