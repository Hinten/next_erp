/**
 * `sweepCartasCorrecaoPendentes` — the CC-e backstop sweep (#241), the
 * cartacorrecao analogue of the lote sweep in `runProcessarPendentes`. Asserts
 * the due-gate (respect a future `proximaConsultaEm`, treat null as due), the
 * payload reconstructed from the doc path, the disposition → tally mapping, and
 * per-doc error isolation — for a KNOWN failure class only (#1654, rule 6): an
 * unknown class (a bug) rejects the sweep. The orchestrator re-check is mocked; the scan, the
 * due-gate and the path derivation run REAL against an in-memory fake that
 * supports `collectionGroup` with the `cartacorrecao/{cceId} → nfev4/{nfeId} →
 * pedidos/{pedidoId}` parent chain.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@/lib/nfe/orchestrator/carta-correcao', () => ({
  reconcileCartaCorrecaoVinculo: vi.fn(),
  retomarCartaCorrecaoOrfa: vi.fn(),
}));

import { NFeTransportError } from '@delfrance/integrations-nfe';
import { ESTADO_ENVI_NFE_MSG } from '@delfrance/schemas';

import {
  reconcileCartaCorrecaoVinculo,
  retomarCartaCorrecaoOrfa,
} from '@/lib/nfe/orchestrator/carta-correcao';
import { CCE_RESERVA_ORFA_MS } from '@/lib/nfe/orchestrator/carta-correcao-reserva';
import { sweepCartasCorrecaoPendentes } from '@/lib/nfe/handlers/runProcessarPendentes';
import type { NFeBaseRuntime } from '@/lib/nfe/runtime';

const NOW = new Date('2026-06-25T12:00:00.000Z');
const NOW_MS = NOW.getTime();

/** In-memory Firestore exposing only `collectionGroup` with a recursive parent chain. */
function fakeFs(seed: Record<string, Record<string, unknown>>) {
  function ref(path: string): Record<string, unknown> {
    const segs = path.split('/');
    return {
      path,
      id: segs[segs.length - 1]!,
      parent: {
        path: segs.slice(0, -1).join('/'),
        parent: segs.length > 2 ? ref(segs.slice(0, -2).join('/')) : null,
      },
    };
  }
  function collectionGroup(groupId: string) {
    let filtro: (estado: unknown) => boolean = () => true;
    const q = {
      where(field: string, op: string, value: unknown) {
        if (field === 'estado') {
          filtro =
            op === 'in' && Array.isArray(value)
              ? (e) => (value as unknown[]).includes(e)
              : (e) => e === value;
        }
        return q;
      },
      limit(_n: number) {
        return q;
      },
      async get() {
        const docs = Object.entries(seed)
          .filter(([k]) => k.split('/').at(-2) === groupId)
          .filter(([, v]) => filtro((v as { estado?: unknown }).estado))
          .map(([k, v]) => ({ id: k.split('/').pop()!, ref: ref(k), data: () => v }));
        return { docs };
      },
    };
    return q;
  }
  return { collectionGroup } as never;
}

/** A pending (aguardandoVinculo) CC-e record. */
function cceDoc(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    xCorrecao: 'Correção do endereço de entrega do destinatário.',
    nSeqEvento: 2,
    estado: ESTADO_ENVI_NFE_MSG.aguardandoVinculo,
    retries: 3,
    cStat: '136',
    // Due by default: proximaConsultaEm one minute in the past (µs epoch).
    proximaConsultaEm: (NOW_MS - 60_000) * 1000,
    ...overrides,
  };
}

const PATH = 'pedidos/PED-1/nfev4/s1/cartacorrecao/cce-1';
const baseRt = {} as NFeBaseRuntime;

describe('sweepCartasCorrecaoPendentes (#241)', () => {
  beforeEach(() => {
    vi.mocked(reconcileCartaCorrecaoVinculo).mockReset();
    vi.mocked(retomarCartaCorrecaoOrfa).mockReset();
  });

  it('re-checks a due record with the payload derived from the doc path; pending → stillPending', async () => {
    vi.mocked(reconcileCartaCorrecaoVinculo).mockResolvedValue({
      cStat: '136',
      stillPending: true,
      nextAttempt: 4,
      disposition: 'pending',
    });

    const r = await sweepCartasCorrecaoPendentes({
      fs: fakeFs({ [PATH]: cceDoc() }),
      baseRt,
      batchSize: 100,
      now: NOW,
    });

    expect(r).toMatchObject({ scanned: 1, recovered: 0, stillPending: 1, errors: [] });
    expect(vi.mocked(reconcileCartaCorrecaoVinculo)).toHaveBeenCalledTimes(1);
    expect(vi.mocked(reconcileCartaCorrecaoVinculo)).toHaveBeenCalledWith(
      expect.anything(),
      baseRt,
      // pedidoId + nfeId from the path, cceId = doc id, attempt = doc.retries.
      {
        kind: 'cce-vinculo',
        pedidoId: 'PED-1',
        nfeId: 's1',
        cceId: 'cce-1',
        nSeqEvento: 2,
        attempt: 3,
      },
    );
  });

  it('counts a terminal disposition (resolved) as recovered', async () => {
    vi.mocked(reconcileCartaCorrecaoVinculo).mockResolvedValue({
      cStat: '135',
      stillPending: false,
      disposition: 'resolved',
    });

    const r = await sweepCartasCorrecaoPendentes({
      fs: fakeFs({ [PATH]: cceDoc() }),
      baseRt,
      batchSize: 100,
      now: NOW,
    });

    expect(r).toMatchObject({ scanned: 1, recovered: 1, stillPending: 0, errors: [] });
  });

  it('skips a not-yet-due record (future proximaConsultaEm) without re-checking', async () => {
    const r = await sweepCartasCorrecaoPendentes({
      fs: fakeFs({ [PATH]: cceDoc({ proximaConsultaEm: (NOW_MS + 600_000) * 1000 }) }),
      baseRt,
      batchSize: 100,
      now: NOW,
    });

    expect(r).toMatchObject({ scanned: 1, recovered: 0, stillPending: 1, errors: [] });
    expect(vi.mocked(reconcileCartaCorrecaoVinculo)).not.toHaveBeenCalled();
  });

  it('treats a null proximaConsultaEm (stranded pacing) as due', async () => {
    vi.mocked(reconcileCartaCorrecaoVinculo).mockResolvedValue({
      cStat: '135',
      stillPending: false,
      disposition: 'resolved',
    });

    const r = await sweepCartasCorrecaoPendentes({
      fs: fakeFs({ [PATH]: cceDoc({ proximaConsultaEm: null, retries: null }) }),
      baseRt,
      batchSize: 100,
      now: NOW,
    });

    expect(r).toMatchObject({ scanned: 1, recovered: 1, stillPending: 0 });
    // retries null → attempt defaults to 0.
    expect(vi.mocked(reconcileCartaCorrecaoVinculo)).toHaveBeenCalledWith(
      expect.anything(),
      baseRt,
      expect.objectContaining({ cceId: 'cce-1', attempt: 0 }),
    );
  });

  it('captures a per-doc throw of a KNOWN class in errors without aborting the sweep', async () => {
    vi.mocked(reconcileCartaCorrecaoVinculo)
      .mockRejectedValueOnce(new NFeTransportError('SEFAZ timeout'))
      .mockResolvedValueOnce({ cStat: '135', stillPending: false, disposition: 'resolved' });

    const r = await sweepCartasCorrecaoPendentes({
      fs: fakeFs({
        'pedidos/PED-1/nfev4/s1/cartacorrecao/cce-1': cceDoc(),
        'pedidos/PED-2/nfev4/s1/cartacorrecao/cce-2': cceDoc(),
      }),
      baseRt,
      batchSize: 100,
      now: NOW,
    });

    expect(r.scanned).toBe(2);
    expect(r.recovered).toBe(1);
    expect(r.errors).toHaveLength(1);
    expect(r.errors[0]!.error).toBe('pedidos/PED-1/nfev4/s1/cartacorrecao/cce-1: SEFAZ timeout');
    expect(r.errors[0]!.chave).toBeNull();
  });

  it('an UNKNOWN failure class (a TypeError — a bug) rejects the sweep instead of being recorded (#1654, rule 6)', async () => {
    const bug = new TypeError("Cannot read properties of undefined (reading 'nSeqEvento')");
    vi.mocked(reconcileCartaCorrecaoVinculo)
      .mockRejectedValueOnce(bug)
      .mockResolvedValueOnce({ cStat: '135', stillPending: false, disposition: 'resolved' });

    await expect(
      sweepCartasCorrecaoPendentes({
        fs: fakeFs({
          'pedidos/PED-1/nfev4/s1/cartacorrecao/cce-1': cceDoc(),
          'pedidos/PED-2/nfev4/s1/cartacorrecao/cce-2': cceDoc(),
        }),
        baseRt,
        batchSize: 100,
        now: NOW,
      }),
    ).rejects.toBe(bug);
    // The run stopped at the bug: the second record was never re-checked.
    expect(vi.mocked(reconcileCartaCorrecaoVinculo)).toHaveBeenCalledTimes(1);
  });
});

describe('sweepCartasCorrecaoPendentes — orphaned reservations (#1676)', () => {
  beforeEach(() => {
    vi.mocked(reconcileCartaCorrecaoVinculo).mockReset();
    vi.mocked(retomarCartaCorrecaoOrfa).mockReset();
  });

  const RESERVA = 'pedidos/PED-1/nfev4/s1/cartacorrecao/cce-02-0';

  /** An `aguardandoEnvio` reservation whose last write was `idadeMs` ago (ms stamp). */
  function reserva(idadeMs: number | null): Record<string, unknown> {
    return {
      xCorrecao: 'Correção do endereço de entrega do destinatário.',
      nSeqEvento: 2,
      estado: ESTADO_ENVI_NFE_MSG.aguardandoEnvio,
      envios: 1,
      cStat: null,
      proximaConsultaEm: null,
      ultima_modificacao: idadeMs === null ? null : NOW_MS - idadeMs,
    };
  }

  function varrer(seed: Record<string, Record<string, unknown>>) {
    return sweepCartasCorrecaoPendentes({ fs: fakeFs(seed), baseRt, batchSize: 100, now: NOW });
  }

  it('an orphan is taken over with the payload derived from the doc path; terminal → recovered', async () => {
    vi.mocked(retomarCartaCorrecaoOrfa).mockResolvedValue({ stillPending: false, estado: '3' });

    const r = await varrer({ [RESERVA]: reserva(11 * 60_000) });

    expect(r).toMatchObject({ scanned: 1, recovered: 1, stillPending: 0, errors: [] });
    expect(vi.mocked(retomarCartaCorrecaoOrfa)).toHaveBeenCalledWith(expect.anything(), baseRt, {
      pedidoId: 'PED-1',
      nfeId: 's1',
      cceId: 'cce-02-0',
    });
    // A reservation is never mistaken for a 136 re-check.
    expect(vi.mocked(reconcileCartaCorrecaoVinculo)).not.toHaveBeenCalled();
  });

  it('a takeover that is still in flight afterwards (a 573 re-read later) counts as still pending', async () => {
    vi.mocked(retomarCartaCorrecaoOrfa).mockResolvedValue({ stillPending: true, estado: '1' });
    const r = await varrer({ [RESERVA]: reserva(11 * 60_000) });
    expect(r).toMatchObject({ scanned: 1, recovered: 0, stillPending: 1 });
  });

  it('a FRESH reservation (its request may still be live) is left alone — one ms short of the grace too', async () => {
    const r = await varrer({ [RESERVA]: reserva(CCE_RESERVA_ORFA_MS - 1) });
    expect(r).toMatchObject({ scanned: 1, recovered: 0, stillPending: 1 });
    expect(vi.mocked(retomarCartaCorrecaoOrfa)).not.toHaveBeenCalled();
  });

  it('a reservation with no stamp is orphaned', async () => {
    vi.mocked(retomarCartaCorrecaoOrfa).mockResolvedValue({ stillPending: false, estado: '3' });
    await varrer({ [RESERVA]: reserva(null) });
    expect(vi.mocked(retomarCartaCorrecaoOrfa)).toHaveBeenCalledTimes(1);
  });

  it('a known failure of one takeover is recorded and the 136 re-check after it still runs', async () => {
    vi.mocked(retomarCartaCorrecaoOrfa).mockRejectedValue(new NFeTransportError('SEFAZ timeout'));
    vi.mocked(reconcileCartaCorrecaoVinculo).mockResolvedValue({
      cStat: '135',
      stillPending: false,
      disposition: 'resolved',
    });

    const r = await varrer({ [RESERVA]: reserva(11 * 60_000), [PATH]: cceDoc() });

    expect(r).toMatchObject({ scanned: 2, recovered: 1 });
    expect(r.errors).toEqual([{ chave: null, error: `${RESERVA}: SEFAZ timeout` }]);
  });

  it('records in other estados are never scanned', async () => {
    const r = await varrer({
      [RESERVA]: { ...reserva(11 * 60_000), estado: ESTADO_ENVI_NFE_MSG.error },
      [PATH]: cceDoc({ estado: ESTADO_ENVI_NFE_MSG.concluido }),
    });
    expect(r.scanned).toBe(0);
  });
});
