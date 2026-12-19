import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Firestore } from 'firebase/firestore';
import { FirebaseError } from 'firebase/app';
import {
  dimensoesDoKit,
  estimarDimensoes,
  pesoPedido,
  PROFUNDIDADE_MAX_KIT,
  type ComponentesKit,
} from '@delfrance/schemas';
import {
  fetchMedidasDoPedido,
  fetchProdutoPesoMap,
  KitDimensoesRecusadasError,
  produtoPesoIds,
} from './produtoPeso';
import { getDocsByIds } from '@/lib/data/getDocsByIds';

vi.mock('@/lib/data/getDocsByIds', () => ({ getDocsByIds: vi.fn() }));
const batchMock = vi.mocked(getDocsByIds);

const db = {} as Firestore;

type Row = {
  pesoBrutoKg: number | null;
  pesoLiquidoKg: number | null;
  alturaCm: number | null;
  larguraCm: number | null;
  profundidadeCm: number | null;
  paiId: string | null;
  ehKit?: boolean;
  componentesKit?: ComponentesKit | null;
};
const row = (over: Partial<Row> = {}): Row => ({
  pesoBrutoKg: null,
  pesoLiquidoKg: null,
  alturaCm: null,
  larguraCm: null,
  profundidadeCm: null,
  paiId: null,
  ...over,
});

/**
 * A produto that needs no parent: its own weight and its own box. ⚠️ Gross
 * weight ONLY, deliberately: the pedido rule asks for the parent when BOTH
 * weights are null-or-zero, and the shared loader must apply that rule — not
 * the kit-component one (`precisaDoPaiNoRollup`: EITHER weight null) — to a
 * non-kit root, or every variation lacking only its net weight pays an unread
 * parent wave.
 */
const completo = (over: Partial<Row> = {}): Row =>
  row({ pesoBrutoKg: 5, alturaCm: 10, larguraCm: 10, profundidadeCm: 10, ...over });

const kit = (entries: Record<string, number>): ComponentesKit =>
  Object.fromEntries(
    Object.entries(entries).map(([id, quantidade]) => [
      id,
      { quantidade, limitarEstoque: true, timestamp: null },
    ]),
  );

/** A kit's STORED values, deliberately wrong — nothing on the freight path may read them. */
const ERRADO = {
  pesoBrutoKg: 99,
  pesoLiquidoKg: 98,
  alturaCm: 1,
  larguraCm: 1,
  profundidadeCm: 1,
};

/** Serve each wave from a single catalogue, echoing only the ids asked for. */
function catalogue(docs: Record<string, Row>) {
  batchMock.mockImplementation(async (_db, _handle, ids) => {
    const out = new Map<string, Row>();
    for (const id of ids) if (docs[id]) out.set(id, docs[id]!);
    return out as never;
  });
}

beforeEach(() => {
  batchMock.mockReset();
});

describe('produtoPesoIds', () => {
  it('dedupes, drops empties and normalizes legacy full paths', () => {
    expect(produtoPesoIds(['produtos/p2', 'p1', 'p1', null, undefined, '', 'p2'])).toEqual([
      'p1',
      'p2',
    ]);
  });
});

describe('fetchProdutoPesoMap', () => {
  it('projects the weight fields and marks a missing produto as null', async () => {
    catalogue({ p1: row({ pesoBrutoKg: 2 }) });

    const map = await fetchProdutoPesoMap(db, ['p1', 'ghost']);

    expect(map).toEqual({
      p1: row({ pesoBrutoKg: 2 }),
      ghost: null,
    });
  });

  it('batches instead of reading one produto at a time', async () => {
    catalogue({
      p1: row({ pesoBrutoKg: 1 }),
      p2: row({ pesoBrutoKg: 2 }),
      p3: row({ pesoBrutoKg: 3 }),
    });

    await fetchProdutoPesoMap(db, ['p1', 'p2', 'p3']);

    // One call for the whole wave — `getDocsByIds` chunks internally.
    expect(batchMock).toHaveBeenCalledTimes(1);
    expect(batchMock.mock.calls[0]![2]).toEqual(['p1', 'p2', 'p3']);
  });

  it('fetches the parent of a zero-weight variation in a second wave', async () => {
    catalogue({
      child: row({ pesoBrutoKg: 0, pesoLiquidoKg: 0, paiId: 'parent' }),
      parent: row({ pesoBrutoKg: 4 }),
    });

    const map = await fetchProdutoPesoMap(db, ['child']);

    expect(batchMock).toHaveBeenCalledTimes(2);
    expect(batchMock.mock.calls[1]![2]).toEqual(['parent']);
    expect(map.parent).toEqual(row({ pesoBrutoKg: 4 }));
  });

  it('spends no second wave when every produto is self-sufficient', async () => {
    catalogue({ child: completo({ paiId: 'parent' }) });

    await fetchProdutoPesoMap(db, ['child']);

    // `paiId` is set but unused — the child has both its own weight and its own
    // box, so the parent is never needed and must not cost a query.
    expect(batchMock).toHaveBeenCalledTimes(1);
  });

  it('fetches the parent of a produto that has a weight but NO dimensions', async () => {
    // The dimension half of the wave-2 predicate: a variation very commonly
    // carries a weight and no box. Gating the wave on the weight alone would
    // leave `estimarDimensoes` with no parent to fall back to.
    catalogue({
      child: row({ pesoBrutoKg: 5, paiId: 'parent' }),
      parent: completo(),
    });

    await fetchProdutoPesoMap(db, ['child']);

    expect(batchMock).toHaveBeenCalledTimes(2);
    expect(batchMock.mock.calls[1]![2]).toEqual(['parent']);
  });

  it('does not re-fetch a parent already present in the first wave', async () => {
    catalogue({
      child: row({ pesoBrutoKg: 0, pesoLiquidoKg: 0, paiId: 'parent' }),
      parent: row({ pesoBrutoKg: 4 }),
    });

    await fetchProdutoPesoMap(db, ['child', 'parent']);

    expect(batchMock).toHaveBeenCalledTimes(1);
  });

  it('forces the server on both waves so an offline read cannot read as "missing"', async () => {
    catalogue({
      child: row({ pesoBrutoKg: 0, pesoLiquidoKg: 0, paiId: 'parent' }),
      parent: row({ pesoBrutoKg: 4 }),
    });

    await fetchProdutoPesoMap(db, ['child']);

    // A cache-backed snapshot would report an uncached produto as absent,
    // which `toPesoInfo` maps to null → a fabricated 1kg weight, persisted.
    expect(batchMock.mock.calls[0]![4]).toEqual({ source: 'server' });
    expect(batchMock.mock.calls[1]![4]).toEqual({ source: 'server' });
  });

  it('propagates a read failure instead of reporting the produtos as missing', async () => {
    batchMock.mockRejectedValue(new FirebaseError('permission-denied', 'denied'));

    await expect(fetchProdutoPesoMap(db, ['p1'])).rejects.toBeInstanceOf(FirebaseError);
  });
});

describe('fetchMedidasDoPedido — kit lines are computed from their components (#2358)', () => {
  const c1 = row({
    pesoBrutoKg: 2,
    pesoLiquidoKg: 1.5,
    alturaCm: 10,
    larguraCm: 10,
    profundidadeCm: 10,
  });

  it('⭐ a kit storing a WRONG weight and box reads the computed values, paiId null', async () => {
    const componentesKit = kit({ c1: 2 });
    catalogue({ k: row({ ...ERRADO, ehKit: true, componentesKit, paiId: 'kitPai' }), c1 });

    const { medidas, recusas, kitsSemCaixa } = await fetchMedidasDoPedido(db, ['k']);

    const esperado = { ...dimensoesDoKit(componentesKit, { c1 }), paiId: null };
    expect(medidas.k).toEqual(esperado);
    expect(medidas.k!.pesoBrutoKg).toBe(4);
    expect(recusas).toEqual({});
    expect(kitsSemCaixa).toEqual([]);
    // The kit line stays ONE line — its computed box enters the pedido estimate
    // once, so the 0.7 allowance is applied once, as the stored rollup's quote.
    const itens = [{ produtoUid: 'k', quantidade: 1 }];
    expect(pesoPedido(itens, medidas)).toBe(4);
    expect(estimarDimensoes(itens, medidas)).toEqual(
      estimarDimensoes(itens, { k: { ...esperado } }),
    );
    expect(JSON.stringify(medidas)).not.toContain('99');
  });

  it('reads components in ONE batched wave after the roots, all from the server', async () => {
    catalogue({
      k: row({ ...ERRADO, ehKit: true, componentesKit: kit({ c1: 1, c2: 1 }) }),
      c1,
      c2: c1,
    });

    await fetchMedidasDoPedido(db, ['k']);

    expect(batchMock).toHaveBeenCalledTimes(2);
    expect([...batchMock.mock.calls[1]![2]].sort()).toEqual(['c1', 'c2']);
    for (const call of batchMock.mock.calls) expect(call[4]).toEqual({ source: 'server' });
  });

  it('a component that does not exist takes the 0.3/0.25 kg fallback, no box', async () => {
    catalogue({ k: row({ ...ERRADO, ehKit: true, componentesKit: kit({ ghost: 2 }) }) });

    const { medidas, recusas, kitsSemCaixa } = await fetchMedidasDoPedido(db, ['k']);

    expect(recusas).toEqual({});
    expect(medidas.k).toMatchObject({ pesoBrutoKg: 0.6, pesoLiquidoKg: 0.5, alturaCm: null });
    expect(kitsSemCaixa).toEqual(['k']);
  });

  it('a kit whose components carry no box contributes NO box — never its stored one', async () => {
    catalogue({
      k: row({ ...ERRADO, ehKit: true, componentesKit: kit({ c: 1 }) }),
      c: row({ pesoBrutoKg: 1 }),
    });

    const { medidas, kitsSemCaixa } = await fetchMedidasDoPedido(db, ['k']);

    expect(kitsSemCaixa).toEqual(['k']);
    expect(medidas.k).toMatchObject({ alturaCm: null, larguraCm: null, profundidadeCm: null });
    expect(estimarDimensoes([{ produtoUid: 'k', quantidade: 1 }], medidas).aviso).toBe(
      'semDimensoes',
    );
  });

  it('near-miss: a non-kit with a stale componentesKit keeps its stored values', async () => {
    catalogue({ p: completo({ ehKit: false, componentesKit: kit({ c1: 1 }) }) });

    const { medidas } = await fetchMedidasDoPedido(db, ['p']);

    expect(medidas.p).toEqual(row({ ...completo() }));
    expect(batchMock).toHaveBeenCalledTimes(1);
  });

  it('near-miss: an ehKit with NO components is a normal produto (owner decision 4)', async () => {
    catalogue({ k: row({ ...ERRADO, ehKit: true, componentesKit: {} }) });

    const { medidas, kitsSemCaixa } = await fetchMedidasDoPedido(db, ['k']);

    expect(medidas.k).toEqual(row(ERRADO));
    expect(kitsSemCaixa).toEqual([]);
  });

  it('a nested kit is computed recursively', async () => {
    const interno = kit({ c1: 3 });
    catalogue({
      A: row({ ...ERRADO, ehKit: true, componentesKit: kit({ B: 2 }) }),
      B: row({ ...ERRADO, ehKit: true, componentesKit: interno }),
      c1,
    });

    const { medidas } = await fetchMedidasDoPedido(db, ['A']);

    const b = { ...dimensoesDoKit(interno, { c1 }), paiId: null };
    expect(medidas.A).toEqual({ ...dimensoesDoKit(kit({ B: 2 }), { B: b }), paiId: null });
  });

  it('a cycle is refused — named, never a number', async () => {
    catalogue({
      A: row({ ...ERRADO, ehKit: true, componentesKit: kit({ B: 1 }) }),
      B: row({ ...ERRADO, ehKit: true, componentesKit: kit({ A: 1 }) }),
    });

    const { recusas } = await fetchMedidasDoPedido(db, ['A']);
    expect(recusas.A).toMatchObject({ origem: 'recusado', motivo: 'ciclo' });

    // The bare-map entry point (the label cart) rejects instead of pricing 1 kg.
    await expect(fetchProdutoPesoMap(db, ['A'])).rejects.toBeInstanceOf(KitDimensoesRecusadasError);
  });

  it(`nesting beyond ${PROFUNDIDADE_MAX_KIT} kit levels is refused`, async () => {
    const docs: Record<string, Row> = { c1 };
    const niveis = PROFUNDIDADE_MAX_KIT + 2;
    for (let i = 0; i < niveis; i++) {
      const filho = i === niveis - 1 ? 'c1' : `k${i + 1}`;
      docs[`k${i}`] = row({ ...ERRADO, ehKit: true, componentesKit: kit({ [filho]: 1 }) });
    }
    catalogue(docs);

    const { recusas } = await fetchMedidasDoPedido(db, ['k0']);
    expect(recusas.k0).toMatchObject({ motivo: 'profundidade' });
  });

  it('a variation leaning on a REFUSED kit parent is refused too, not weighed 1 kg', async () => {
    catalogue({
      filho: row({ paiId: 'A' }),
      A: row({ ...ERRADO, ehKit: true, componentesKit: kit({ A: 1 }) }),
    });

    const { recusas } = await fetchMedidasDoPedido(db, ['filho']);
    expect(recusas.filho).toMatchObject({ motivo: 'ciclo' });
  });

  it("a variation of a kit parent falls back to the parent's COMPUTED values", async () => {
    catalogue({
      filho: row({ paiId: 'kitPai' }),
      kitPai: row({ ...ERRADO, ehKit: true, componentesKit: kit({ c1: 1 }) }),
      c1,
    });

    const { medidas, recusas } = await fetchMedidasDoPedido(db, ['filho']);

    expect(recusas).toEqual({});
    expect(pesoPedido([{ produtoUid: 'filho', quantidade: 1 }], medidas)).toBe(2);
  });
});
