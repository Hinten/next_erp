import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { logger } from 'firebase-functions/v2';

/**
 * The scheduled sweep's BODY — `index.ts` wires both retry lanes into one
 * `onSchedule`. The lanes themselves are tested in
 * `lib/payments/notificacao.test.ts`; what is asserted here is only the wiring,
 * because deleting the deferred-lane call from `index.ts` would leave every
 * `deferred` notification to wait forever and red nothing else: the task would
 * still defer them, and no sweep would ever look again.
 *
 * Kept apart from `index.test.ts` (the declared options) so the two stay small.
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

const lanes = vi.hoisted(() => ({
  hot: vi.fn(async () => ({ processed: 1, outcomes: { reconciled: 1 }, errors: [] })),
  deferred: vi.fn(async () => ({
    processed: 2,
    outcomes: { deferred: 1, reconciled: 1 } as Record<string, number>,
    errors: [] as Array<{ docId: string; message: string }>,
  })),
}));
vi.mock('../../lib/payments/notificacao', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../lib/payments/notificacao')>()),
  reprocessNotifications: lanes.hot,
  reprocessDeferredNotifications: lanes.deferred,
}));

const admin = vi.hoisted(() => ({ db: { __fake: 'db' } }));
vi.mock('./lib/admin', () => ({ getDb: () => admin.db }));

const { reprocessMercadoPagoNotifications } = await import('./index');

/** Fire the scheduled handler once, as Cloud Scheduler would. */
function tick(): Promise<unknown> {
  return (
    reprocessMercadoPagoNotifications as unknown as { run(e: unknown): Promise<unknown> }
  ).run({ scheduleTime: '2026-12-18T12:00:00Z', jobName: 'test' });
}

beforeEach(() => {
  lanes.hot.mockClear();
  lanes.deferred.mockClear();
  vi.spyOn(logger, 'info').mockImplementation(() => {});
  vi.spyOn(logger, 'warn').mockImplementation(() => {});
});

describe('reprocessMercadoPagoNotifications — both retry lanes', () => {
  it('runs the hourly lane AND the deferred lane on every tick, against the same db', async () => {
    await tick();
    expect(lanes.hot).toHaveBeenCalledWith(admin.db);
    expect(lanes.deferred).toHaveBeenCalledWith(admin.db);
  });

  it('logs the deferred lane on its OWN line, never summed into the hourly counts', async () => {
    await tick();
    const info = vi.mocked(logger.info);
    expect(info).toHaveBeenCalledWith(
      '[mercado-pago] reprocess sweep',
      expect.objectContaining({ processed: 1, outcomes: { reconciled: 1 } }),
    );
    expect(info).toHaveBeenCalledWith('[mercado-pago] deferred lane sweep', {
      processed: 2,
      outcomes: { deferred: 1, reconciled: 1 },
      errorCount: 0,
    });
  });

  it('warns with the deferred lane per-doc failures', async () => {
    lanes.deferred.mockResolvedValueOnce({
      processed: 1,
      outcomes: {},
      errors: [{ docId: 'N1', message: 'firestore unavailable' }],
    });
    await tick();
    expect(vi.mocked(logger.warn)).toHaveBeenCalledWith(
      '[mercado-pago] deferred lane sweep had per-doc failures',
      { errors: [{ docId: 'N1', message: 'firestore unavailable' }] },
    );
  });
});
