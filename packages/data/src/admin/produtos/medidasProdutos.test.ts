import { describe, expect, it, vi } from 'vitest';
import type { Firestore } from 'firebase-admin/firestore';
import {
  CAMPOS_PRODUTO_PARA_DIMENSOES,
  dimensoesDoKit,
  estimarDimensoes,
  pesoPedido,
  type ComponentesKit,
} from '@delfrance/schemas';

import { lerMedidasDoPedidoAdmin } from './medidasProdutos';

/**
 * Per-suite in-memory double, this package's convention — packages/data cannot import from apps/.
 * Only `collection(path).doc(id)` and `getAll(...refs, options)` exist, so any other read fails
 * loudly; every `getAll` is recorded with its ids and options, so "one masked read per wave" means
 * something.
 */
type DocData = Record<string, unknown>;

class FakeDb {
  readonly docs = new Map<string, DocData>();
  readonly leituras: { readonly ids: string[]; readonly opcoes: unknown }[] = [];
  falha: unknown = null;

  seed(id: string, data: DocData): this {
    this.docs.set(`produtos/${id}`, data);
    return this;
  }

  collection(colecao: string) {
    return { doc: (id: string) => ({ path: `${colecao}/${id}`, id }) };
  }

  getAll = vi.fn(async (...args: unknown[]) => {
    const opcoes = args.at(-1);
    const refs = args.slice(0, -1) as { path: string; id: string }[];
    this.leituras.push({ ids: refs.map((r) => r.id), opcoes });
    if (this.falha !== null) throw this.falha;
    return refs.map((r) => {
      const data = this.docs.get(r.path);
      return { exists: data !== undefined, data: () => data };
    });
  });

  get db(): Firestore {
    return this as unknown as Firestore;
  }
}

const MASCARA = { fieldMask: [...CAMPOS_PRODUTO_PARA_DIMENSOES] };

const receita = (entries: Record<string, number>): ComponentesKit =>
  Object.fromEntries(
    Object.entries(entries).map(([id, quantidade]) => [
      id,
      { quantidade, limitarEstoque: true, timestamp: null },
    ]),
  );

/** A kit whose STORED values are wrong — the pedido view must never let them through. */
const ERRADO = { pesoBrutoKg: 99, pesoLiquidoKg: 98, alturaCm: 1, larguraCm: 1, profundidadeCm: 1 };

const COMPONENTE = {
  pesoBrutoKg: 0.4,
  pesoLiquidoKg: 0.35,
  alturaCm: 4,
  larguraCm: 25,
  profundidadeCm: 30,
  paiId: null,
};

describe('lerMedidasDoPedidoAdmin', () => {
  it('ONE masked read for self-sufficient produtos, projected as stored', async () => {
    const f = new FakeDb().seed('p1', {
      nome: 'never read',
      pesoBrutoKg: 0.25,
      pesoLiquidoKg: 0.2,
      alturaCm: 3,
      larguraCm: 25,
      profundidadeCm: 19,
      paiId: null,
    });

    const r = await lerMedidasDoPedidoAdmin(f.db, ['p1', 'produtos/p1', null]);

    expect(f.leituras).toEqual([{ ids: ['p1'], opcoes: MASCARA }]);
    expect({ ...r.medidas }).toEqual({
      p1: {
        pesoBrutoKg: 0.25,
        pesoLiquidoKg: 0.2,
        alturaCm: 3,
        larguraCm: 25,
        profundidadeCm: 19,
        paiId: null,
      },
    });
    expect(r.recusas).toEqual({});
    expect(r.kitsSemCaixa).toEqual([]);
  });

  it('a missing produto reads null — the read succeeded', async () => {
    const r = await lerMedidasDoPedidoAdmin(new FakeDb().db, ['nada']);
    expect({ ...r.medidas }).toEqual({ nada: null });
    expect(r.recusas).toEqual({});
  });

  it('⭐ a kit storing WRONG values weighs and boxes as its components, parent fallback cut', async () => {
    const f = new FakeDb()
      .seed('k', { ehKit: true, componentesKit: receita({ c: 2 }), paiId: 'kpai', ...ERRADO })
      .seed('c', COMPONENTE);

    const r = await lerMedidasDoPedidoAdmin(f.db, ['k']);

    const esperado = { ...dimensoesDoKit(receita({ c: 2 }), { c: COMPONENTE }), paiId: null };
    expect(r.medidas.k).toEqual(esperado);
    const itens = [{ produtoUid: 'k', quantidade: 3 }];
    // 3 × the computed 0.8 kg — never 3 × 99 kg, never the 1 kg guess.
    expect(pesoPedido(itens, r.medidas)).toBeCloseTo(2.4);
    expect(estimarDimensoes(itens, r.medidas)).toEqual(estimarDimensoes(itens, { k: esperado }));
    expect(r.recusas).toEqual({});
    expect(r.kitsSemCaixa).toEqual([]);
    // The kit's own parent is never read: a kit takes nothing from it.
    expect(f.leituras.flatMap((l) => l.ids)).toEqual(['k', 'c']);
  });

  it('a kit whose components give NO box is named in kitsSemCaixa, its stored box never used', async () => {
    const semCaixa = { ...COMPONENTE, alturaCm: null };
    const f = new FakeDb()
      .seed('k', { ehKit: true, componentesKit: receita({ c: 1 }), ...ERRADO })
      .seed('c', semCaixa);

    const r = await lerMedidasDoPedidoAdmin(f.db, ['k']);

    expect(r.kitsSemCaixa).toEqual(['k']);
    expect(r.recusas).toEqual({});
    expect(r.medidas.k).toMatchObject({ pesoBrutoKg: 0.4, alturaCm: null, larguraCm: null });
  });

  it('a component that does not exist takes the 0.3/0.25 kg fallback — no refusal', async () => {
    const f = new FakeDb()
      .seed('k', { ehKit: true, componentesKit: receita({ sumiu: 2 }), ...ERRADO })
      .seed('c', COMPONENTE);
    const r = await lerMedidasDoPedidoAdmin(f.db, ['k']);
    expect(r.medidas.k).toMatchObject({ pesoBrutoKg: 0.6, pesoLiquidoKg: 0.5 });
    expect(r.recusas).toEqual({});
  });

  it('⚠️ a kit in a CYCLE is refused, never weighed', async () => {
    const f = new FakeDb()
      .seed('k1', { ehKit: true, componentesKit: receita({ k2: 1 }), ...ERRADO })
      .seed('k2', { ehKit: true, componentesKit: receita({ k1: 1 }), ...ERRADO });
    const r = await lerMedidasDoPedidoAdmin(f.db, ['k1']);
    expect(r.recusas.k1).toMatchObject({ origem: 'recusado', motivo: 'ciclo' });
  });

  it('⚠️ a variation leaning on a REFUSED kit parent is refused; NEAR-MISS: one that stands alone is not', async () => {
    const f = new FakeDb()
      .seed('pai', { ehKit: true, componentesKit: receita({ pai: 1 }), ...ERRADO })
      .seed('v', { paiId: 'pai', pesoBrutoKg: 0.2 }) // no box → would read the parent
      .seed('w', { ...COMPONENTE, paiId: 'pai' }); // weight and box of its own

    const r = await lerMedidasDoPedidoAdmin(f.db, ['v', 'w']);

    expect(Object.keys(r.recusas)).toEqual(['v']);
    expect(r.recusas.v).toMatchObject({ motivo: 'ciclo' });
  });

  it('near-miss: an ehKit with NO component is a normal produto, its stored values used', async () => {
    const f = new FakeDb().seed('k', { ehKit: true, componentesKit: {}, ...COMPONENTE });
    const r = await lerMedidasDoPedidoAdmin(f.db, ['k']);
    expect(r.medidas.k).toEqual(COMPONENTE);
    expect(r.kitsSemCaixa).toEqual([]);
  });

  it('a variation with a weight but NO box: its parent in a SECOND masked wave', async () => {
    const f = new FakeDb()
      .seed('v', { pesoBrutoKg: 0.25, pesoLiquidoKg: 0.2, paiId: 'pai' })
      .seed('pai', { pesoBrutoKg: 0.3, alturaCm: 3, larguraCm: 25, profundidadeCm: 19 });

    const r = await lerMedidasDoPedidoAdmin(f.db, ['v']);

    expect(f.leituras).toEqual([
      { ids: ['v'], opcoes: MASCARA },
      { ids: ['pai'], opcoes: MASCARA },
    ]);
    expect(r.medidas.pai?.profundidadeCm).toBe(19);
    expect(r.medidas.v?.paiId).toBe('pai');
  });

  it('a weightless variation resolves its parent’s weight from the same map', async () => {
    const f = new FakeDb().seed('v', { paiId: 'pai' }).seed('pai', { pesoBrutoKg: 0.4 });
    const r = await lerMedidasDoPedidoAdmin(f.db, ['v']);
    expect(pesoPedido([{ produtoUid: 'v', quantidade: 2 }], r.medidas)).toBe(0.8);
  });

  it('nothing to read ⇒ no read at all', async () => {
    const f = new FakeDb();
    const r = await lerMedidasDoPedidoAdmin(f.db, [null, undefined, '']);
    expect({ ...r.medidas }).toEqual({});
    expect(f.getAll).not.toHaveBeenCalled();
  });

  it('⚠️ a read failure PROPAGATES — it never reads as "produto missing"', async () => {
    const f = new FakeDb().seed('p1', { pesoBrutoKg: 1 });
    const falha = Object.assign(new Error('unavailable'), { code: 14 });
    f.falha = falha;
    await expect(lerMedidasDoPedidoAdmin(f.db, ['p1'])).rejects.toBe(falha);
  });
});
