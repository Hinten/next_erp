import { describe, expect, it, vi } from 'vitest';
import type { Firestore } from 'firebase-admin/firestore';
import {
  CAMPOS_PRODUTO_PARA_DIMENSOES,
  dimensoesDoKit,
  type ComponentesKit,
} from '@delfrance/schemas';

import {
  CarregadorDimensoes,
  MAX_PRODUTOS_POR_LEITURA_DIMENSOES,
  carregarDimensoesEfetivas,
} from './dimensoes';

/**
 * Per-suite in-memory double, this package's convention (see
 * `medidasProdutos.test.ts`). Only `collection(path).doc(id)` and
 * `getAll(...refs, options)` exist, so any other read fails loudly; every
 * `getAll` is recorded with its ids and options.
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

const kit = (entries: Record<string, number>): ComponentesKit =>
  Object.fromEntries(
    Object.entries(entries).map(([id, quantidade]) => [
      id,
      { quantidade, limitarEstoque: true, timestamp: null },
    ]),
  );

/** A kit whose STORED values are wrong — the loader must never let them through. */
const ERRADO = {
  pesoBrutoKg: 99,
  pesoLiquidoKg: 98,
  alturaCm: 97,
  larguraCm: 96,
  profundidadeCm: 95,
};

const componente = (over: DocData = {}): DocData => ({
  nome: 'never read',
  fotos: ['never read'],
  pesoBrutoKg: 0.5,
  pesoLiquidoKg: 0.4,
  alturaCm: 4,
  larguraCm: 10,
  profundidadeCm: 15,
  paiId: null,
  ehKit: false,
  componentesKit: null,
  ...over,
});

describe('CarregadorDimensoes', () => {
  it('⭐ one MASKED getAll per wave: roots → components → the parent a component needs', async () => {
    const f = new FakeDb()
      .seed('k', { ehKit: true, componentesKit: kit({ c: 2, v: 1 }), ...ERRADO })
      .seed('c', componente())
      .seed('v', componente({ alturaCm: null, paiId: 'pai' })) // no box → its parent
      .seed('pai', componente({ alturaCm: 3, larguraCm: 20, profundidadeCm: 25 }));

    const dims = new CarregadorDimensoes(f.db);
    await dims.carregar(['k']);

    expect(f.leituras).toEqual([
      { ids: ['k'], opcoes: MASCARA },
      { ids: ['c', 'v'], opcoes: MASCARA },
      { ids: ['pai'], opcoes: MASCARA },
    ]);
    expect(dims.ondas).toBe(3);
    expect(dims.leituras).toBe(4);

    const r = dims.dimensoes('k');
    const mapa = dims.mapa();
    expect(r).toEqual({
      origem: 'kit',
      dimensoes: dimensoesDoKit(kit({ c: 2, v: 1 }), {
        c: mapa.c!,
        v: mapa.v!,
        pai: mapa.pai!,
      }),
    });
    expect(r.origem === 'kit' && r.dimensoes.pesoBrutoKg).toBe(1.5);
  });

  it('memoizes for the life of the instance: a second carregar reads nothing new', async () => {
    const f = new FakeDb()
      .seed('k1', { ehKit: true, componentesKit: kit({ c: 1 }) })
      .seed('k2', { ehKit: true, componentesKit: kit({ c: 3 }) })
      .seed('c', componente());
    const dims = new CarregadorDimensoes(f.db);
    await dims.carregar(['k1']);
    const antes = f.getAll.mock.calls.length;
    await dims.carregar(['k1', 'produtos/k1']);
    expect(f.getAll.mock.calls.length).toBe(antes);
    await dims.carregar(['k2']); // only k2 itself is new — `c` is shared
    expect(f.leituras.at(-1)).toEqual({ ids: ['k2'], opcoes: MASCARA });
  });

  it('conhecer: seeded roots are never re-read — wave 1 reads only their components', async () => {
    const f = new FakeDb().seed('c', componente());
    const raiz = { ehKit: true, componentesKit: kit({ c: 2 }), ...ERRADO };
    const dims = new CarregadorDimensoes(f.db).conhecer([
      { id: 'k', data: raiz },
      { id: 'produtos/sumiu', data: null }, // read by the caller, does not exist
    ]);
    await dims.carregar(['k', 'sumiu']);
    expect(f.leituras).toEqual([{ ids: ['c'], opcoes: MASCARA }]);
    expect(dims.leituras).toBe(1);
    const r = dims.dimensoes('k');
    expect(r.origem === 'kit' && r.dimensoes.pesoBrutoKg).toBe(1);
    expect(dims.mapa().sumiu).toBeNull();
  });

  it('near miss: conhecer never overwrites an id already loaded', async () => {
    const f = new FakeDb().seed('c', componente());
    const dims = new CarregadorDimensoes(f.db);
    await dims.carregar(['c']);
    dims.conhecer([{ id: 'c', data: componente({ pesoBrutoKg: 7 }) }]);
    expect(dims.mapa().c?.pesoBrutoKg).toBe(0.5);
  });

  it('near miss: a NEW instance reads again — no cross-request cache', async () => {
    const f = new FakeDb().seed('p', componente());
    await new CarregadorDimensoes(f.db).carregar(['p']);
    await new CarregadorDimensoes(f.db).carregar(['p']);
    expect(f.getAll).toHaveBeenCalledTimes(2);
  });

  it('follows a nested kit to its components and computes it — never its stored values', async () => {
    const f = new FakeDb()
      .seed('A', { ehKit: true, componentesKit: kit({ B: 2 }), ...ERRADO })
      .seed('B', { ehKit: true, componentesKit: kit({ c: 1 }), ...ERRADO })
      .seed('c', componente({ pesoBrutoKg: 1, pesoLiquidoKg: 1 }));
    const dims = new CarregadorDimensoes(f.db);
    await dims.carregar(['A']);
    expect(f.leituras.map((l) => l.ids)).toEqual([['A'], ['B'], ['c']]);
    const r = dims.dimensoes('A');
    expect(r.origem === 'kit' && r.dimensoes.pesoBrutoKg).toBe(2);
  });

  it('a missing produto reads null — a component then takes the crude fallback', async () => {
    const f = new FakeDb().seed('k', { ehKit: true, componentesKit: kit({ sumiu: 1 }) });
    const dims = new CarregadorDimensoes(f.db);
    await dims.carregar(['k']);
    expect(dims.mapa().sumiu).toBeNull();
    expect(dims.dimensoes('k', { exigirCaixa: true })).toEqual({
      origem: 'recusado',
      motivo: 'semCaixa',
      ids: ['sumiu'],
    });
  });

  it('a non-kit root: its own values, and its parent loaded under the pedido rule', async () => {
    const f = new FakeDb()
      .seed('v', componente({ pesoBrutoKg: 0, pesoLiquidoKg: 0, paiId: 'pai' }))
      .seed('pai', componente({ pesoBrutoKg: 2 }));
    const dims = new CarregadorDimensoes(f.db);
    await dims.carregar(['v']);
    expect(f.leituras.map((l) => l.ids)).toEqual([['v'], ['pai']]);
    expect(dims.dimensoes('v').origem).toBe('proprio');
    expect(dims.medidasEfetivas().medidas.v?.paiId).toBe('pai');
  });

  it('medidasEfetivas: a kit-variation child carries its computed values with paiId:null', async () => {
    const f = new FakeDb()
      .seed('filho', { paiId: 'kitPai', componentesKit: kit({ c: 1 }), ...ERRADO })
      .seed('c', componente());
    const dims = new CarregadorDimensoes(f.db);
    await dims.carregar(['filho']);
    expect(f.leituras.map((l) => l.ids)).toEqual([['filho'], ['c']]); // never the kit parent
    const { medidas, recusas } = dims.medidasEfetivas();
    expect(recusas).toEqual({});
    expect(medidas.filho).toMatchObject({ pesoBrutoKg: 0.5, paiId: null });
  });

  it('chunks a wide wave at MAX_PRODUTOS_POR_LEITURA_DIMENSOES', async () => {
    const f = new FakeDb();
    const ids = Array.from({ length: MAX_PRODUTOS_POR_LEITURA_DIMENSOES + 1 }, (_, i) => `p${i}`);
    for (const id of ids) f.seed(id, componente());
    await new CarregadorDimensoes(f.db).carregar(ids);
    expect(f.leituras.map((l) => l.ids.length)).toEqual([MAX_PRODUTOS_POR_LEITURA_DIMENSOES, 1]);
  });

  it('a read failure propagates — never a silent "missing"', async () => {
    const f = new FakeDb();
    f.falha = new Error('UNAVAILABLE');
    await expect(new CarregadorDimensoes(f.db).carregar(['p'])).rejects.toThrow('UNAVAILABLE');
  });

  it('shares a computed recipe across kits, but a refusal stays per kit', async () => {
    const f = new FakeDb()
      .seed('k1', { ehKit: true, componentesKit: kit({ c: 1 }) })
      .seed('k2', { ehKit: true, componentesKit: kit({ c: 1 }) })
      .seed('auto', { ehKit: true, componentesKit: kit({ auto: 1 }) })
      .seed('c', componente());
    const dims = new CarregadorDimensoes(f.db);
    await dims.carregar(['k1', 'k2', 'auto']);
    expect(dims.dimensoes('k2')).toBe(dims.dimensoes('k1'));
    expect(dims.dimensoes('auto')).toEqual({
      origem: 'recusado',
      motivo: 'ciclo',
      ids: ['auto', 'auto'],
    });
  });
});

describe('carregarDimensoesEfetivas', () => {
  it('keys the results by normalized id', async () => {
    const f = new FakeDb()
      .seed('k', { ehKit: true, componentesKit: kit({ c: 1 }), ...ERRADO })
      .seed('c', componente());
    const r = await carregarDimensoesEfetivas(f.db, ['produtos/k', null, 'k']);
    expect([...r.keys()]).toEqual(['k']);
    expect(r.get('k')?.origem).toBe('kit');
  });
});
