/**
 * `nfeReconcileSweep`: one SEFAZ deadline per run, started at its entry — the
 * same 240 s the `processar-pendentes` route gets — inside the function's 300 s
 * (timeoutSefaz.ts). Once it is spent the docs left are refused before anything
 * is sent and wait for the next tick. Read through the transport's own
 * `timeoutDaChamadaSefaz`, with the clock moved inside the run.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { SEFAZ_SOAP_TIMEOUT_MS, timeoutDaChamadaSefaz } from '@delfrance/integrations-nfe';

const { getNFeRuntime, runProcessarPendentes } = vi.hoisted(() => ({
  getNFeRuntime: vi.fn(),
  runProcessarPendentes: vi.fn(),
}));
vi.mock('./lib/admin', () => ({ getDb: () => ({}) }));
vi.mock('../../lib/nfe/runtime', () => ({ getNFeRuntime }));
vi.mock('../../lib/nfe/handlers/runProcessarPendentes', () => ({ runProcessarPendentes }));

import { handleReconcileSweep } from './sweep';

const T0 = Date.UTC(2026, 11, 18, 16, 0, 0);
const SEM_PRAZO = 10_000_000; // a budget above any deadline: shows the cap
const VAZIO = { scanned: 0, recovered: 0, stillPending: 0, errors: [] };

beforeEach(() => {
  getNFeRuntime.mockReset();
  getNFeRuntime.mockReturnValue({});
  runProcessarPendentes.mockReset();
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(T0);
});
afterEach(() => {
  vi.useRealTimers();
});

describe('handleReconcileSweep SEFAZ deadline', () => {
  it('outside a run a call keeps its own budget (the control)', () => {
    expect(timeoutDaChamadaSefaz(SEM_PRAZO)).toBe(SEM_PRAZO);
  });

  it('gives the whole run 240 s from entry, then nothing is sent', async () => {
    const orcamentos: Array<number | null> = [];
    runProcessarPendentes.mockImplementation(async () => {
      orcamentos.push(timeoutDaChamadaSefaz(SEM_PRAZO));
      vi.setSystemTime(T0 + 239_000);
      orcamentos.push(timeoutDaChamadaSefaz(SEM_PRAZO));
      vi.setSystemTime(T0 + 240_000);
      orcamentos.push(timeoutDaChamadaSefaz(SEM_PRAZO));
      return VAZIO;
    });
    await handleReconcileSweep();
    expect(orcamentos).toEqual([SEFAZ_SOAP_TIMEOUT_MS, 1_000, null]);
  });

  it('still runs the core with the base runtime and no params', async () => {
    runProcessarPendentes.mockResolvedValue(VAZIO);
    await handleReconcileSweep();
    expect(runProcessarPendentes).toHaveBeenCalledTimes(1);
    expect(runProcessarPendentes).toHaveBeenCalledWith({ fs: {}, baseRt: {}, params: {} });
  });

  it('throws when the runtime is not ready (the next tick retries)', async () => {
    getNFeRuntime.mockImplementation(() => {
      throw new Error('chain missing');
    });
    await expect(handleReconcileSweep()).rejects.toThrow(/chain missing/);
    expect(runProcessarPendentes).not.toHaveBeenCalled();
  });
});
