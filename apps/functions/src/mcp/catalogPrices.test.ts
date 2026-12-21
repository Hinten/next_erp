import { describe, expect, it } from 'vitest';
import { produtoCollection } from '@delfrance/data/admin/collections';
import { produtoParaDimensoesArmazenado, type Produto } from '@delfrance/schemas';
import { novoMapaDimensoes } from './catalogBase';
import { initialPrices, simularPrecos } from './catalogPrices';
import type { ToolContext } from './types';

/**
 * The MCP price tools weigh a kit through the kit reader (#2358) — from its
 * components, reusing the reads the tool already made — and never price a kit
 * whose weight the reader refuses at the crude 0.25 kg.
 *
 * A minimal in-memory transaction (the same shape as `catalog.test.ts`' harness):
 * reads run the real filters, nothing is mocked to succeed.
 */
type Row = Record<string, unknown>;
const ref = (path: string) => ({ path, id: path.split('/').at(-1)! });
class Collection {
  constructor(readonly path: string) {}
  limitSize = Infinity;
  filters: ((data: Row) => boolean)[] = [];
  doc(id: string) {
    return ref(this.path + '/' + id);
  }
  where(key: string, op: string, value: unknown) {
    if (op !== '==') throw new Error('Operador não implementado');
    this.filters.push((data) => data[key] === value);
    return this;
  }
  limit(n: number) {
    this.limitSize = n;
    return this;
  }
  select() {
    return this;
  }
}

function setup(seed: Record<string, Row>) {
  const snapshot = ({ path, id }: ReturnType<typeof ref>) => {
    const data = seed[path];
    return {
      id,
      exists: !!data,
      data: () => data,
      updateTime: data ? { seconds: 1, nanoseconds: 0 } : undefined,
      ref: { id, path },
    };
  };
  /** The kit reader's own reads: its field-masked `getAll` waves. */
  const leiturasMascaradas: string[][] = [];
  const tx = {
    get: (target: ReturnType<typeof ref> | Collection) => {
      if (!(target instanceof Collection)) return snapshot(target);
      const docs = Object.entries(seed)
        .filter(
          ([path, data]) =>
            path.split('/').slice(0, -1).join('/') === target.path &&
            target.filters.every((fn) => fn(data)),
        )
        .slice(0, target.limitSize)
        .map(([path]) => snapshot(ref(path)));
      return { docs, size: docs.length, empty: !docs.length };
    },
    getAll: (...targets: unknown[]) => {
      const refs = targets.filter(
        (t): t is ReturnType<typeof ref> => typeof t === 'object' && t !== null && 'path' in t,
      );
      if (targets.some((t) => typeof t === 'object' && t !== null && 'fieldMask' in t))
        leiturasMascaradas.push(refs.map((r) => r.id));
      return refs.map(snapshot);
    },
  };
  const ctx = {
    tx,
    id: 'draft',
    now: 1,
    bits: -1n,
    applying: false,
    db: { collection: (path: string) => new Collection(path) },
  } as unknown as ToolContext;
  return { ctx, leiturasMascaradas };
}

/** `T` is a weight-banded fixed fee: ≤ 1 kg → 10, above → 50. */
const lista = {
  'listaDePrecos/varejo': {
    nome: 'Varejo',
    ativo: true,
    formulasCalculoPreco: [
      {
        limiar: 100000,
        formula: 'C + T',
        faixasTaxaFixaPeso: [
          { pesoMinKg: 0, pesoMaxKg: 1, taxaFixa: 10 },
          { pesoMinKg: 1.01, pesoMaxKg: 1000, taxaFixa: 50 },
        ],
      },
    ],
  },
};
/** A STORED kit weight nothing maintains any more — it would land in the ≤ 1 kg band. */
const errado = { pesoBrutoKg: 0.1, pesoLiquidoKg: 0.1 };
const componente = { 'produtos/c': { nome: 'Peça', sku: 'C', custo: 10, pesoBrutoKg: 0.75 } };
const kitDe = (extra: Row = {}) => ({
  ehKit: true,
  componentesKit: { c: { quantidade: 2 } },
  componentesKitKeys: ['c'],
  ...errado,
  ...extra,
});
const recalcular = { produtoIds: ['p'], listaId: 'varejo', regra: { tipo: 'recalcular' } };

describe('simular_precos — a kit is priced from its COMPUTED weight (#2358)', () => {
  it('a kit with a wrong stored weight is priced from its components, reusing the tool’s reads', async () => {
    const { ctx, leiturasMascaradas } = setup({
      ...lista,
      ...componente,
      'produtos/p': {
        nome: 'Kit',
        sku: 'K01',
        precos: { varejo: { valor: 60 } },
        filhoUnicoId: 'u',
        ...kitDe(),
      },
      'produtos/u': {
        nome: 'Kit',
        sku: 'K01-UN',
        paiId: 'p',
        precos: { varejo: { valor: 60 } },
        ...kitDe(),
      },
    });
    const { preview, blocked } = await simularPrecos.run(ctx, recalcular);
    // 2 × 0.75 kg = 1.5 kg ⇒ fee 50; cost 2 × 10 ⇒ 70. The stored 0.1 kg would give 30.
    expect(blocked).toEqual([]);
    expect((preview as { alteracoes: unknown[] }).alteracoes[0]).toMatchObject({
      produtoId: 'p',
      custo: 20,
      pesoKg: 1.5,
      precoNovo: 70,
      erro: null,
    });
    // `loadComponents` already read the component: the kit reader reads nothing again.
    expect(leiturasMascaradas).toEqual([]);
  });

  it('near miss: a plain produto with the same stored weight is priced from it', async () => {
    const { ctx } = setup({
      ...lista,
      'produtos/p': {
        nome: 'Comum',
        sku: 'N01',
        custo: 20,
        precos: { varejo: { valor: 25 } },
        filhoUnicoId: 'u',
        ...errado,
      },
      'produtos/u': {
        nome: 'Comum',
        sku: 'N01-UN',
        paiId: 'p',
        precos: { varejo: { valor: 25 } },
        ...errado,
      },
    });
    const { preview } = await simularPrecos.run(ctx, recalcular);
    expect((preview as { alteracoes: unknown[] }).alteracoes[0]).toMatchObject({
      pesoKg: 0.1,
      precoNovo: 30,
    });
  });
});

describe('initialPrices — a refused kit gets no price, and the error names it (#2358)', () => {
  const draft = (componentesKit: Row, extra: Row = {}) =>
    produtoCollection.parse({
      nome: 'Kit novo',
      sku: 'KN',
      custo: 20,
      ehKit: true,
      componentesKit,
      ...errado,
      ...extra,
    }) as Produto;
  const custos = (ids: Record<string, number>) => ({
    custoByProdutoId: ids,
    paiByProdutoId: {},
    pesoBrutoByProdutoId: {},
    pesoLiquidoByProdutoId: {},
  });

  it('a kit listing ITSELF is refused as a cycle — never priced at 0.25 kg', async () => {
    const { ctx } = setup(lista);
    await expect(
      initialPrices(
        ctx,
        'draft',
        draft({ draft: { quantidade: 1 } }),
        ['varejo'],
        custos({ draft: 20 }),
      ),
    ).rejects.toThrow(/^Peso do kit não calculado \(ciclo: draft → draft\) - KN - Kit novo$/);
  });

  it('a component that cannot be read is refused (naoCarregado), naming it', async () => {
    const { ctx } = setup(lista);
    await expect(
      initialPrices(
        ctx,
        'draft',
        draft({ 'a/b': { quantidade: 1 } }),
        ['varejo'],
        custos({ 'a/b': 10 }),
      ),
    ).rejects.toThrow(/naoCarregado: a\/b\) - KN - Kit novo/);
  });

  it('a readable kit is priced from its components; the given reads are reused, none repeated', async () => {
    const { ctx, leiturasMascaradas } = setup({ ...lista, ...componente });
    const kit = draft({ c: { quantidade: 2 } });
    const conhecidos = novoMapaDimensoes({
      c: produtoParaDimensoesArmazenado(componente['produtos/c']),
    });
    const comCache = await initialPrices(
      ctx,
      'draft',
      kit,
      ['varejo'],
      custos({ c: 10 }),
      conhecidos,
    );
    expect(comCache.precos).toEqual({ varejo: { valor: 70 } });
    expect(leiturasMascaradas).toEqual([]);
    // Without the caller's reads the reader reads the component itself — still 70.
    const semCache = await initialPrices(ctx, 'draft', kit, ['varejo'], custos({ c: 10 }));
    expect(semCache.precos).toEqual({ varejo: { valor: 70 } });
    expect(leiturasMascaradas).toEqual([['c']]);
  });

  it('no listas ⇒ no reads at all', async () => {
    const { ctx, leiturasMascaradas } = setup({});
    expect(
      await initialPrices(ctx, 'draft', draft({ c: { quantidade: 2 } }), [], custos({})),
    ).toEqual({ precos: null, detalhes: [] });
    expect(leiturasMascaradas).toEqual([]);
  });
});
