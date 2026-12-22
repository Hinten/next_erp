/**
 * `reconciliarNfe` disposition: the queue retries iff the handler throws.
 * Handled outcomes (incl. cStat 656 terminal) and deterministic failures
 * (bad payload, cert-unavailable) RETURN; transient failures (runtime not
 * ready, transport) THROW. 656 must never re-run (SEFAZ-ban risk).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  NFeCertError,
  SEFAZ_SOAP_TIMEOUT_MS,
  timeoutDaChamadaSefaz,
} from '@delfrance/integrations-nfe';

// vi.hoisted so the mock fns exist before the hoisted vi.mock factories run.
const { getNFeRuntime, runReconcile, runReconcileCce } = vi.hoisted(() => ({
  getNFeRuntime: vi.fn(),
  runReconcile: vi.fn(),
  runReconcileCce: vi.fn(),
}));
vi.mock('./lib/admin', () => ({ getDb: () => ({}) }));
vi.mock('../../lib/nfe/runtime', () => ({ getNFeRuntime }));
vi.mock('../../lib/nfe/handlers/runReconcile', () => ({ runReconcile }));
vi.mock('../../lib/nfe/handlers/runReconcileCce', () => ({ runReconcileCce }));
vi.mock('../../lib/nfe/tasks', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../lib/nfe/tasks')>();
  return {
    ...actual,
    createTaskScheduler: vi.fn(() => ({
      async enqueueConsulta() {},
      async enqueueCceVinculo() {},
    })),
  };
});

import { RECONCILE_FUNCTION } from '../../lib/nfe/tasks';
import * as reconciliarModule from './reconciliar';
import { handleReconciliarTask } from './reconciliar';

const PAYLOAD = { kind: 'consulta-lote', filialId: 'F-1', nRec: 'REC-1', tpEmis: 1, attempt: 0 };
const CCE_PAYLOAD = {
  kind: 'cce-vinculo',
  pedidoId: 'PED-1',
  nfeId: 's1',
  cceId: 'cce-1',
  nSeqEvento: 1,
  attempt: 0,
};

beforeEach(() => {
  getNFeRuntime.mockReset();
  getNFeRuntime.mockReturnValue({});
  runReconcile.mockReset();
  runReconcileCce.mockReset();
});

describe('handleReconciliarTask disposition', () => {
  it('returns (no retry) on a malformed payload', async () => {
    await expect(handleReconciliarTask({ kind: 'consulta-lote' })).resolves.toBeUndefined();
    expect(runReconcile).not.toHaveBeenCalled();
  });

  it('returns (no retry) on a handled outcome including cStat 656', async () => {
    runReconcile.mockResolvedValue({
      scanned: 1,
      stillPending: 0,
      recovered: 0,
      errored: 1,
      cStat: '656',
      reEnqueued: false,
    });
    await expect(handleReconciliarTask(PAYLOAD)).resolves.toBeUndefined();
  });

  it('returns (no retry) when the filial cert is unavailable (NFeCertError)', async () => {
    runReconcile.mockRejectedValue(new NFeCertError('sem certificado'));
    await expect(handleReconciliarTask(PAYLOAD)).resolves.toBeUndefined();
  });

  it('throws (queue retries) when the runtime is not ready', async () => {
    getNFeRuntime.mockImplementation(() => {
      throw new Error('chain missing');
    });
    await expect(handleReconciliarTask(PAYLOAD)).rejects.toThrow(/chain missing/);
  });

  it('throws (queue retries) on a transport/unexpected error', async () => {
    runReconcile.mockRejectedValue(new Error('ETIMEDOUT'));
    await expect(handleReconciliarTask(PAYLOAD)).rejects.toThrow(/ETIMEDOUT/);
  });

  it('routes a cce-vinculo task to runReconcileCce (not runReconcile)', async () => {
    runReconcileCce.mockResolvedValue({
      cStat: '135',
      stillPending: false,
      disposition: 'resolved',
      reEnqueued: false,
    });
    await expect(handleReconciliarTask(CCE_PAYLOAD)).resolves.toBeUndefined();
    expect(runReconcileCce).toHaveBeenCalledTimes(1);
    expect(runReconcile).not.toHaveBeenCalled();
  });

  it('throws (queue retries) on a transport error during the CC-e re-check', async () => {
    runReconcileCce.mockRejectedValue(new Error('ETIMEDOUT'));
    await expect(handleReconciliarTask(CCE_PAYLOAD)).rejects.toThrow(/ETIMEDOUT/);
  });
});

// One SEFAZ deadline per task, started at its entry — the same 240 s an apps/nfe
// route gets — so a hung consult ends inside the function's 300 s as a recorded
// transport error, never as a platform 504 (timeoutSefaz.ts). Read through the
// transport's own `timeoutDaChamadaSefaz`, with the clock moved inside the run.
describe('handleReconciliarTask SEFAZ deadline', () => {
  const T0 = Date.UTC(2026, 11, 18, 15, 32, 0);
  const SEM_PRAZO = 10_000_000; // a budget above any deadline: shows the cap
  const ORCAMENTOS: Array<number | null> = [];

  function lerOrcamentosDaRodada(): void {
    ORCAMENTOS.push(timeoutDaChamadaSefaz(SEM_PRAZO));
    vi.setSystemTime(T0 + 239_000);
    ORCAMENTOS.push(timeoutDaChamadaSefaz(SEM_PRAZO));
    vi.setSystemTime(T0 + 240_000);
    ORCAMENTOS.push(timeoutDaChamadaSefaz(SEM_PRAZO));
  }

  beforeEach(() => {
    ORCAMENTOS.length = 0;
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(T0);
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('outside a task a call keeps its own budget (the control)', () => {
    expect(timeoutDaChamadaSefaz(SEM_PRAZO)).toBe(SEM_PRAZO);
  });

  it('a consulta-lote round gets 240 s from entry, then nothing is sent', async () => {
    runReconcile.mockImplementation(async () => {
      lerOrcamentosDaRodada();
      return {
        scanned: 1,
        stillPending: 0,
        recovered: 1,
        errored: 0,
        cStat: '104',
        reEnqueued: false,
      };
    });
    await handleReconciliarTask(PAYLOAD);
    expect(ORCAMENTOS).toEqual([SEFAZ_SOAP_TIMEOUT_MS, 1_000, null]);
  });

  it('a cce-vinculo re-check gets the same deadline', async () => {
    runReconcileCce.mockImplementation(async () => {
      lerOrcamentosDaRodada();
      return { cStat: '135', disposition: 'concluido', reEnqueued: false };
    });
    await handleReconciliarTask(CCE_PAYLOAD);
    expect(ORCAMENTOS).toEqual([SEFAZ_SOAP_TIMEOUT_MS, 1_000, null]);
  });
});

// Rename-safety (#437): the deployed function + auto-provisioned queue name IS the
// `onTaskDispatched` export symbol, but the producer enqueues onto the queue named
// by `RECONCILE_FUNCTION` (a decoupled string). If the export is renamed without
// updating the constant, the producer targets a dead queue and the task silently
// drops — no compile or runtime error at enqueue. This test reads the module's own
// export keys, so it fails closed if the two ever drift.
describe('reconciliarNfe queue-name coupling (#437)', () => {
  it('exports an onTaskDispatched function named exactly by RECONCILE_FUNCTION', () => {
    expect(reconciliarModule).toHaveProperty(RECONCILE_FUNCTION);
    expect(reconciliarModule[RECONCILE_FUNCTION]).toBeDefined();
  });
});
