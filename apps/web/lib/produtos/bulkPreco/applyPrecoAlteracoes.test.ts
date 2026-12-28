import { describe, expect, it, vi } from 'vitest';
import { FirebaseError } from 'firebase/app';
import type { Firestore } from 'firebase/firestore';
import type { PrecosMap } from '@delfrance/schemas';

import {
  applyPrecoAlteracoes,
  ERRO_PISO_MUDOU,
  type ProdutoPrecosSnapshot,
} from './applyPrecoAlteracoes';
import type { ApplyProgress } from './types';

const db = {} as unknown as Firestore;

function snap(precos: PrecosMap): ProdutoPrecosSnapshot {
  return { precos };
}

describe('applyPrecoAlteracoes', () => {
  it('re-reads each chunk fresh and writes at most chunkSize rows concurrently', async () => {
    const rows = Array.from({ length: 12 }, (_, i) => ({ produtoId: `p${i}`, novoValor: 100 }));
    const fetchFresh = vi.fn(async (_db: Firestore, ids: readonly string[]) => {
      const m = new Map<string, ProdutoPrecosSnapshot>();
      for (const id of ids) m.set(id, snap(null));
      return m;
    });

    let inFlight = 0;
    let maxInFlight = 0;
    const write = vi.fn(async () => {
      inFlight += 1;
      maxInFlight = Math.max(maxInFlight, inFlight);
      await new Promise((resolve) => setTimeout(resolve, 0));
      inFlight -= 1;
    });

    const outcomes = await applyPrecoAlteracoes(db, {
      targetListaId: 'lista1',
      rows,
      fetchFresh,
      write,
      chunkSize: 5,
    });

    expect(outcomes).toHaveLength(12);
    expect(fetchFresh).toHaveBeenCalledTimes(3); // 5 + 5 + 2
    expect(fetchFresh.mock.calls[0]![1]).toEqual(rows.slice(0, 5).map((r) => r.produtoId));
    expect(maxInFlight).toBeGreaterThan(1); // actually concurrent, not serial
    expect(maxInFlight).toBeLessThanOrEqual(5);
  });

  it('reports "Produto não encontrado" when the fresh re-read is missing a doc', async () => {
    const fetchFresh = vi.fn(async () => new Map<string, ProdutoPrecosSnapshot>());
    const write = vi.fn(async () => {});

    const outcomes = await applyPrecoAlteracoes(db, {
      targetListaId: 'lista1',
      rows: [{ produtoId: 'ghost', novoValor: 10 }],
      fetchFresh,
      write,
    });

    expect(outcomes).toEqual([
      { produtoId: 'ghost', status: 'erro', erro: 'Produto não encontrado' },
    ]);
    expect(write).not.toHaveBeenCalled();
  });

  it('skips a row ("pulado") when the gate rejects it, without writing', async () => {
    const fetchFresh = vi.fn(
      async () => new Map<string, ProdutoPrecosSnapshot>([['p1', snap({ lista1: { valor: 5 } })]]),
    );
    const write = vi.fn(async () => {});
    const gate = vi.fn(() => false);

    const outcomes = await applyPrecoAlteracoes(db, {
      targetListaId: 'lista1',
      rows: [{ produtoId: 'p1', novoValor: 10 }],
      fetchFresh,
      write,
      gate,
    });

    expect(outcomes).toEqual([{ produtoId: 'p1', status: 'pulado', erro: null }]);
    expect(gate).toHaveBeenCalledWith(5, 10);
    expect(write).not.toHaveBeenCalled();
  });

  it('reports "semAlteracao" (no write) when the fresh price already equals the target', async () => {
    const fetchFresh = vi.fn(
      async () => new Map<string, ProdutoPrecosSnapshot>([['p1', snap({ lista1: { valor: 10 } })]]),
    );
    const write = vi.fn(async () => {});

    const outcomes = await applyPrecoAlteracoes(db, {
      targetListaId: 'lista1',
      rows: [{ produtoId: 'p1', novoValor: 10 }],
      fetchFresh,
      write,
    });

    expect(outcomes).toEqual([{ produtoId: 'p1', status: 'semAlteracao', erro: null }]);
    expect(write).not.toHaveBeenCalled();
  });

  it('classifies an unchanged row as "semAlteracao" even when a gate would reject the equality', async () => {
    // Regression (Copilot review, PR #610): the no-op check must run BEFORE
    // the gate — `deveAplicar('aplicarTudo', atual, novo)` returns false when
    // atual === novo, which previously reclassified unchanged rows as
    // 'pulado' and skewed the concluído summary buckets.
    const fetchFresh = vi.fn(
      async () => new Map<string, ProdutoPrecosSnapshot>([['p1', snap({ lista1: { valor: 10 } })]]),
    );
    const write = vi.fn(async () => {});
    const equalityRejectingGate = vi.fn(
      (atual: number | null, novo: number) => atual === null || atual !== novo,
    );

    const outcomes = await applyPrecoAlteracoes(db, {
      targetListaId: 'lista1',
      rows: [{ produtoId: 'p1', novoValor: 10 }],
      gate: equalityRejectingGate,
      fetchFresh,
      write,
    });

    expect(outcomes).toEqual([{ produtoId: 'p1', status: 'semAlteracao', erro: null }]);
    expect(write).not.toHaveBeenCalled();
    // The no-op short-circuits before the gate is ever consulted.
    expect(equalityRejectingGate).not.toHaveBeenCalled();
  });

  it('contains a narrowed FirebaseError to its own row — the rest of the run still proceeds', async () => {
    const fetchFresh = vi.fn(
      async () =>
        new Map<string, ProdutoPrecosSnapshot>([
          ['bad', snap(null)],
          ['good', snap(null)],
        ]),
    );
    const write = vi.fn(async (_db: Firestore, produtoId: string) => {
      if (produtoId === 'bad') throw new FirebaseError('permission-denied', 'Sem permissão');
    });

    const outcomes = await applyPrecoAlteracoes(db, {
      targetListaId: 'lista1',
      rows: [
        { produtoId: 'bad', novoValor: 10 },
        { produtoId: 'good', novoValor: 10 },
      ],
      fetchFresh,
      write,
      chunkSize: 5,
    });

    expect(outcomes).toContainEqual({
      produtoId: 'bad',
      status: 'erro',
      erro: 'permission-denied: Sem permissão',
    });
    expect(outcomes).toContainEqual({ produtoId: 'good', status: 'aplicado', erro: null });
  });

  it('rethrows an un-narrowed error instead of containing it', async () => {
    const fetchFresh = vi.fn(
      async () => new Map<string, ProdutoPrecosSnapshot>([['p1', snap(null)]]),
    );
    const write = vi.fn(async () => {
      throw new Error('boom');
    });

    await expect(
      applyPrecoAlteracoes(db, {
        targetListaId: 'lista1',
        rows: [{ produtoId: 'p1', novoValor: 10 }],
        fetchFresh,
        write,
      }),
    ).rejects.toThrow('boom');
  });

  it('stops issuing further chunks once aborted between chunks, returning the partial result', async () => {
    const controller = new AbortController();
    const rows = Array.from({ length: 10 }, (_, i) => ({ produtoId: `p${i}`, novoValor: 10 }));
    const fetchFresh = vi.fn(async (_db: Firestore, ids: readonly string[]) => {
      const m = new Map<string, ProdutoPrecosSnapshot>();
      for (const id of ids) m.set(id, snap(null));
      return m;
    });
    const write = vi.fn(async () => {});

    const outcomes = await applyPrecoAlteracoes(db, {
      targetListaId: 'lista1',
      rows,
      fetchFresh,
      write,
      chunkSize: 5,
      signal: controller.signal,
      onProgress: () => controller.abort(),
    });

    expect(fetchFresh).toHaveBeenCalledTimes(1);
    expect(outcomes).toHaveLength(5);
  });

  it('reports progress monotonically (done/sucesso/erro), ending at the totals', async () => {
    const rows = Array.from({ length: 7 }, (_, i) => ({ produtoId: `p${i}`, novoValor: 10 }));
    const fetchFresh = vi.fn(async (_db: Firestore, ids: readonly string[]) => {
      const m = new Map<string, ProdutoPrecosSnapshot>();
      for (const id of ids) m.set(id, snap(null));
      return m;
    });
    const write = vi.fn(async (_db: Firestore, produtoId: string) => {
      if (produtoId === 'p3') throw new FirebaseError('unavailable', 'Sem conexão');
    });

    const progressCalls: ApplyProgress[] = [];
    const outcomes = await applyPrecoAlteracoes(db, {
      targetListaId: 'lista1',
      rows,
      fetchFresh,
      write,
      chunkSize: 3,
      onProgress: (p) => progressCalls.push({ ...p }),
    });

    expect(outcomes).toHaveLength(7);
    expect(progressCalls).toHaveLength(3); // chunks of 3 + 3 + 1
    for (let i = 1; i < progressCalls.length; i += 1) {
      expect(progressCalls[i]!.done).toBeGreaterThanOrEqual(progressCalls[i - 1]!.done);
      expect(progressCalls[i]!.sucesso).toBeGreaterThanOrEqual(progressCalls[i - 1]!.sucesso);
      expect(progressCalls[i]!.erro).toBeGreaterThanOrEqual(progressCalls[i - 1]!.erro);
    }
    const last = progressCalls[progressCalls.length - 1]!;
    expect(last).toEqual({ done: 7, total: 7, sucesso: 6, erro: 1 });
  });
});

describe('applyPrecoAlteracoes — floor table', () => {
  /** Previewed as 25 calculated, floor 30 → 30; `precos` is what the fresh read finds. */
  async function aplicar(
    precos: PrecosMap,
    over: { novoValor?: number; pisoListaId?: string | null } = {},
  ) {
    const write = vi.fn(async () => {});
    const gate = vi.fn(() => true);
    const outcomes = await applyPrecoAlteracoes(db, {
      targetListaId: 'alvo',
      pisoListaId: over.pisoListaId === undefined ? 'piso' : over.pisoListaId,
      rows: [{ produtoId: 'p1', novoValor: over.novoValor ?? 30, precoCalculado: 25 }],
      fetchFresh: async () => new Map([['p1', snap(precos)]]),
      write,
      gate,
    });
    return { outcome: outcomes[0]!, write, gate };
  }

  it('writes the floored price when the floor did not move', async () => {
    const { outcome, write } = await aplicar({ piso: { valor: 30 } });
    expect(outcome.status).toBe('aplicado');
    expect(write).toHaveBeenCalledWith(db, 'p1', { piso: { valor: 30 }, alvo: { valor: 30 } });
  });

  it.each([
    ['raised', { piso: { valor: 35 } }],
    ['lowered', { piso: { valor: 28 } }],
    ['removed', {}],
  ])('refuses the row when the floor was %s since the preview', async (_caso, precos) => {
    const { outcome, write, gate } = await aplicar(precos);
    expect(outcome).toEqual({ produtoId: 'p1', status: 'erro', erro: ERRO_PISO_MUDOU });
    expect(write).not.toHaveBeenCalled();
    expect(gate).not.toHaveBeenCalled();
  });

  it('refuses it even when the stored price already equals the previewed one', async () => {
    const { outcome } = await aplicar({ alvo: { valor: 30 }, piso: { valor: 35 } });
    expect(outcome.status).toBe('erro');
  });

  it('writes when the floor moved but the final price is the same', async () => {
    // Previewed at 25 with a floor of 20; the floor is now 22, still below 25.
    const { outcome } = await aplicar({ piso: { valor: 22 } }, { novoValor: 25 });
    expect(outcome.status).toBe('aplicado');
  });

  it('ignores every other table when no floor was chosen', async () => {
    const { outcome } = await aplicar({ piso: { valor: 99 } }, { pisoListaId: null });
    expect(outcome.status).toBe('aplicado');
  });
});
