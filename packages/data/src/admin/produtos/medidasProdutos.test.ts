import { describe, expect, it, vi } from 'vitest';
import type { Firestore } from 'firebase-admin/firestore';
import { CAMPOS_MEDIDAS_PRODUTO, pesoPedido } from '@delfrance/schemas';

import { MAX_PRODUTOS_POR_LEITURA_MEDIDAS, lerMedidasDosProdutosAdmin } from './medidasProdutos';

/**
 * Per-suite in-memory double, this package's convention — packages/data cannot import from apps/.
 * Only `collection(path).doc(id)` and `getAll(...refs, options)` exist, so any other read fails
 * loudly; every
 * `getAll` is recorded with its ids and options, so "one masked read per wave" means something.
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

const MASCARA = { fieldMask: [...CAMPOS_MEDIDAS_PRODUTO] };

describe('lerMedidasDosProdutosAdmin', () => {
  it('ONE masked read for self-sufficient produtos, projected as stored', async () => {
    const f = new FakeDb().seed('p1', {
      nome: 'never read',
      pesoBrutoKg: 0.25,
      pesoLiquidoKg: null,
      alturaCm: 3,
      larguraCm: 25,
      profundidadeCm: 19,
      paiId: null,
    });

    const medidas = await lerMedidasDosProdutosAdmin(f.db, ['p1', 'produtos/p1', null]);

    expect(f.leituras).toEqual([{ ids: ['p1'], opcoes: MASCARA }]);
    expect(medidas).toEqual({
      p1: {
        pesoBrutoKg: 0.25,
        pesoLiquidoKg: null,
        alturaCm: 3,
        larguraCm: 25,
        profundidadeCm: 19,
        paiId: null,
      },
    });
  });

  it('a missing produto reads null — the read succeeded', async () => {
    const f = new FakeDb();
    expect(await lerMedidasDosProdutosAdmin(f.db, ['nada'])).toEqual({ nada: null });
  });

  it('⭐ a variation with a weight but NO box: its parent in a SECOND masked wave', async () => {
    const f = new FakeDb()
      .seed('v', { pesoBrutoKg: 0.25, paiId: 'pai' })
      .seed('pai', { pesoBrutoKg: 0.3, alturaCm: 3, larguraCm: 25, profundidadeCm: 19 });

    const medidas = await lerMedidasDosProdutosAdmin(f.db, ['v']);

    expect(f.leituras).toEqual([
      { ids: ['v'], opcoes: MASCARA },
      { ids: ['pai'], opcoes: MASCARA },
    ]);
    expect(medidas.pai?.profundidadeCm).toBe(19);
  });

  it('a weightless variation resolves its parent’s weight from the same map', async () => {
    const f = new FakeDb().seed('v', { paiId: 'pai' }).seed('pai', { pesoBrutoKg: 0.4 });
    const medidas = await lerMedidasDosProdutosAdmin(f.db, ['v']);
    expect(pesoPedido([{ produtoUid: 'v', quantidade: 2 }], medidas)).toBe(0.8);
  });

  it('a parent already read in the first wave is not read again', async () => {
    const f = new FakeDb().seed('v', { paiId: 'pai' }).seed('pai', { pesoBrutoKg: 1 });
    await lerMedidasDosProdutosAdmin(f.db, ['v', 'pai']);
    expect(f.leituras).toHaveLength(1);
  });

  it('nothing to read ⇒ no read at all', async () => {
    const f = new FakeDb();
    expect(await lerMedidasDosProdutosAdmin(f.db, [null, undefined, ''])).toEqual({});
    expect(f.getAll).not.toHaveBeenCalled();
  });

  it(`chunks a wave at ${MAX_PRODUTOS_POR_LEITURA_MEDIDAS} ids per read`, async () => {
    const f = new FakeDb();
    const ids = Array.from({ length: MAX_PRODUTOS_POR_LEITURA_MEDIDAS + 1 }, (_, i) => `p${i}`);
    await lerMedidasDosProdutosAdmin(f.db, ids);
    expect(f.leituras.map((l) => l.ids.length)).toEqual([MAX_PRODUTOS_POR_LEITURA_MEDIDAS, 1]);
  });

  it('⚠️ a read failure PROPAGATES — it never reads as "produto missing"', async () => {
    const f = new FakeDb().seed('p1', { pesoBrutoKg: 1 });
    const falha = Object.assign(new Error('unavailable'), { code: 14 });
    f.falha = falha;
    await expect(lerMedidasDosProdutosAdmin(f.db, ['p1'])).rejects.toBe(falha);
  });
});
