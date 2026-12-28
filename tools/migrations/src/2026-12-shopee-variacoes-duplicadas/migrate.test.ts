import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { BatchWriter, ChangeSink, type MigrationContext } from '../runner';
import { migrar } from './migrate';
import { idCriadoPeloImport } from './transform';

/**
 * The reads and the one atomic delete, driven against a small fake Firestore.
 * `transform.test.ts` covers the decisions.
 */

const PAI = 'pai-1';
const DUP_P = idCriadoPeloImport(PAI, 11);
const DUP_M = idCriadoPeloImport(PAI, 22);
const CRIADA_MS = 1_800_000_000_000;
const HORA_MS = 60 * 60 * 1000;
const uid = (grupo: string, v: string) => `documents/grupoDeVariacoes/${grupo}/variacoes/${v}`;

type Doc = Record<string, unknown>;
type Resultado = { docs: { ref: { path: string } }[] };
type Consulta = { get: () => Promise<Resultado> };

/** `store` is path → data. A delete is recorded with its precondition. */
function fakeDb(
  store: Record<string, Doc>,
  opcoes: {
    perde?: string;
    respostaPerdida?: boolean;
    /** Runs right before the transaction opens: after every read that decided. */
    antesDaTransacao?: () => void;
    /** Runs after the callback's reads and before its commit, on the first attempt. */
    antesDoCommit?: () => void;
    noCommit?: () => void;
  } = {},
) {
  const apagados: { path: string; lastUpdateTime: unknown }[] = [];
  const consultas: unknown[][] = [];

  const snap = (path: string) => ({
    id: path.split('/').at(-1)!,
    exists: path in store,
    ref: docRef(path),
    updateTime: `ut:${path}`,
    createTime: { toMillis: () => CRIADA_MS },
    data: () => store[path],
    get: (campo: string) => store[path]?.[campo],
  });
  const filhosDe = (col: string) =>
    Object.keys(store).filter(
      (p) => p.startsWith(`${col}/`) && !p.slice(col.length + 1).includes('/'),
    );
  const consulta = (col: string, filtros: [string, string, unknown][]) => ({
    where: (campo: string, op: string, valor: unknown) => {
      consultas.push([col, campo, op, valor]);
      return consulta(col, [...filtros, [campo, op, valor]]);
    },
    orderBy: () => consulta(col, filtros),
    limit: () => consulta(col, filtros),
    get: async () => {
      const docs = filhosDe(col)
        .filter((p) =>
          filtros.every(([campo, op, valor]) => {
            const atual = store[p]![campo];
            if (op === '==') return atual === valor;
            if (op === '>=') return (atual as number) >= (valor as number);
            if (op === 'array-contains') return Array.isArray(atual) && atual.includes(valor);
            throw new Error(`operator ${op}`);
          }),
        )
        .map(snap);
      return { docs, empty: docs.length === 0 };
    },
  });
  const colRef = (col: string) => ({
    id: col.split('/').at(-1)!,
    doc: (id: string) => docRef(`${col}/${id}`),
    ...consulta(col, []),
  });
  function docRef(path: string): unknown {
    return {
      path,
      get: async () => snap(path),
      collection: (nome: string) => colRef(`${path}/${nome}`),
      listCollections: async () =>
        [
          ...new Set(
            Object.keys(store)
              .filter((p) => p.startsWith(`${path}/`))
              .map((p) => p.slice(path.length + 1).split('/')[0]!),
          ),
        ].map((nome) => colRef(`${path}/${nome}`)),
    };
  }
  const db = {
    collection: colRef,
    /** Optimistic, like the real one: a query READ THROUGH `tx` that answers differently at the commit runs the callback again. */
    runTransaction: async (corpo: (tx: unknown) => Promise<unknown>) => {
      opcoes.antesDaTransacao?.();
      for (let tentativa = 1; tentativa <= 5; tentativa += 1) {
        const fila: { path: string; lastUpdateTime: unknown }[] = [];
        const lidas: { q: Consulta; caminhos: string }[] = [];
        const caminhosDe = (r: Resultado) => r.docs.map((d) => d.ref.path).join();
        const resultado = await corpo({
          get: async (q: Consulta) => {
            const r = await q.get();
            lidas.push({ q, caminhos: caminhosDe(r) });
            return r;
          },
          delete: (ref: { path: string }, pre: { lastUpdateTime: unknown }) => {
            fila.push({ path: ref.path, lastUpdateTime: pre.lastUpdateTime });
          },
        });
        if (tentativa === 1) opcoes.antesDoCommit?.();
        const agora = await Promise.all(lidas.map(async (l) => caminhosDe(await l.q.get())));
        if (agora.some((caminhos, i) => caminhos !== lidas[i]!.caminhos)) continue;
        if (fila.some((f) => f.path === opcoes.perde)) {
          throw Object.assign(new Error('stale'), { code: 9 });
        }
        for (const f of fila) delete store[f.path];
        apagados.push(...fila);
        opcoes.noCommit?.();
        if (opcoes.respostaPerdida) throw Object.assign(new Error('deadline'), { code: 4 });
        return resultado;
      }
      throw Object.assign(new Error('contention'), { code: 10 });
    },
  };
  return { db: db as never, apagados, consultas };
}

function loja(): Record<string, Doc> {
  const dup = (id: string, modelo: number, tamanho: string): Record<string, Doc> => ({
    [`produtos/${id}`]: { nome: `Dup ${tamanho}`, paiId: PAI, variacoesUid: [uid('tam', tamanho)] },
    [`produtos/${id}/variashopee/v`]: {
      model_id: modelo,
      produtoShopeeOuterRef: `documents/produtos/${PAI}/prodshopee/l1`,
    },
    [`produtos/${id}/estoques/e`]: { quantidade: 10, quantidadeReservada: 0 },
  });
  const orig = (id: string, tamanho: string): Record<string, Doc> => ({
    [`produtos/${id}`]: {
      nome: `Orig ${tamanho}`,
      paiId: PAI,
      variacoesUid: [uid('tam', tamanho), uid('cor', 'verde')],
    },
    [`produtos/${id}/estoques/e`]: { quantidade: 1, quantidadeReservada: 0 },
  });
  return {
    [`produtos/${PAI}`]: { nome: 'Pai', paiId: null, filhoUnicoId: null },
    [`produtos/${PAI}/prodshopee/l1`]: { item_id: 1 },
    ...orig('orig-p', 'p'),
    ...orig('orig-m', 'm'),
    ...dup(DUP_P, 11, 'p'),
    ...dup(DUP_M, 22, 'm'),
    'pedidos/antigo': {
      ultimaModificacao: (CRIADA_MS - HORA_MS - 1) * 1000,
      itens: { [DUP_P]: [] },
    },
    'pedidos/novo': { ultimaModificacao: (CRIADA_MS + 1) * 1000, itens: { 'orig-p': [] } },
  };
}

const DOS_DOIS = [DUP_P, DUP_M].flatMap((id) => [
  `produtos/${id}/variashopee/v`,
  `produtos/${id}/estoques/e`,
  `produtos/${id}`,
]);

function rodar(
  db: never,
  apply: boolean,
  targets = [`pai=${PAI}`, ...[DUP_P, DUP_M].map((d) => `duplicada=${d}`)],
  linhas: Doc[] = [],
) {
  const stream = { write: (s: string) => linhas.push(JSON.parse(s) as Doc) };
  const ctx: MigrationContext = {
    db,
    apply,
    reportOnly: false,
    sink: new ChangeSink(stream as never),
    writer: new BatchWriter(db, apply),
    args: { projectId: 'p', apply, reportOnly: false, targets },
  };
  return migrar(ctx).then((resumo) => ({ resumo, linhas, writer: ctx.writer }));
}

let saida: string[];
beforeEach(() => {
  saida = [];
  vi.spyOn(console, 'log').mockImplementation((m: string) => void saida.push(m));
});
afterEach(() => {
  vi.restoreAllMocks();
});

describe('shopee-variacoes-duplicadas', () => {
  it('a dry run lists every document it would delete and writes nothing', async () => {
    const store = loja();
    const antes = structuredClone(store);
    const { db, apagados } = fakeDb(store);
    const { linhas, resumo } = await rodar(db, false);

    expect(apagados).toEqual([]);
    expect(store).toEqual(antes);
    expect(linhas.map((l) => l.path)).toEqual(DOS_DOIS);
    expect(linhas.every((l) => l.kind === 'change' && l.from !== null && l.to === null)).toBe(true);
    expect(resumo.docsChanged).toBe(6);
  });

  it('--apply deletes only the targets, each under the updateTime it was read with', async () => {
    const store = loja();
    const { db, apagados } = fakeDb(store);
    const { writer } = await rodar(db, true);

    expect(apagados).toEqual(DOS_DOIS.map((path) => ({ path, lastUpdateTime: `ut:${path}` })));
    expect(writer.committed).toBe(6);
    expect(
      Object.keys(store)
        .filter((p) => p.startsWith('produtos/'))
        .sort(),
    ).toEqual(
      [
        `produtos/${PAI}`,
        `produtos/${PAI}/prodshopee/l1`,
        'produtos/orig-m',
        'produtos/orig-m/estoques/e',
        'produtos/orig-p',
        'produtos/orig-p/estoques/e',
      ].sort(),
    );
  });

  it('a second run finds nothing and writes nothing', async () => {
    const store = loja();
    const { db, apagados } = fakeDb(store);
    await rodar(db, true);
    const { linhas, resumo } = await rodar(db, true);

    expect(apagados).toHaveLength(6);
    expect(linhas.map((l) => l.reason)).toEqual(['ja-removida', 'ja-removida']);
    expect(resumo.docsChanged).toBe(0);
  });

  it('⛔ ONE refused target stops them all', async () => {
    const store = loja();
    store[`produtos/${DUP_M}/estoques/e`]!.quantidadeReservada = 1;
    const { db, apagados } = fakeDb(store);
    const { linhas } = await rodar(db, true);

    expect(apagados).toEqual([]);
    expect(linhas).toEqual([
      expect.objectContaining({ path: `produtos/${DUP_M}`, reason: 'estoque-reservado' }),
    ]);
  });

  it('⛔ an order changed since the import that names a target refuses; an older one is not read', async () => {
    const store = loja();
    store['pedidos/novo']!.itens = { [DUP_P]: [{ produtoUid: DUP_P }] };
    const { db, apagados, consultas } = fakeDb(store);
    const { linhas } = await rodar(db, true);

    expect(apagados).toEqual([]);
    expect(linhas.map((l) => l.reason)).toEqual(['em-pedido']);
    // MICROseconds: a millisecond cutoff would read every order ever stored.
    const corte = (CRIADA_MS - HORA_MS) * 1000;
    expect(consultas).toContainEqual(['pedidos', 'ultimaModificacao', '>=', corte]);
  });

  it('⛔ an order import that STARTED before the duplicate existed, and names it, refuses', async () => {
    const store = loja();
    store['pedidos/novo'] = {
      ultimaModificacao: (CRIADA_MS - 2_000) * 1000,
      itens: { [DUP_P]: [{ produtoUid: DUP_P }] },
    };
    const { db, apagados } = fakeDb(store);
    const { linhas } = await rodar(db, true);

    expect(apagados).toEqual([]);
    expect(linhas.map((l) => l.reason)).toEqual(['em-pedido']);
  });

  it('⛔ a mistyped id beside a right one stops the run, and is not called removed', async () => {
    const { db, apagados } = fakeDb(loja());
    const errado = DUP_M.slice(0, -1);
    const { linhas } = await rodar(db, true, [
      `pai=${PAI}`,
      `duplicada=${DUP_P}`,
      `duplicada=${errado}`,
    ]);

    expect(apagados).toEqual([]);
    expect(linhas).toEqual([
      expect.objectContaining({ path: `produtos/${errado}`, reason: 'id-inexistente' }),
    ]);
  });

  it('⛔ a kit component, another channel and another parent each refuse', async () => {
    const casos: [(s: Record<string, Doc>) => void, string][] = [
      [(s) => (s['produtos/kit'] = { componentesKitKeys: [DUP_P] }), 'em-kit'],
      [(s) => (s[`produtos/${DUP_P}/variacaoMercadoLivre/x`] = { id: 1 }), 'outro-canal'],
      [(s) => (s[`produtos/${DUP_P}`]!.paiId = 'outro'), 'filha-de-outro-produto'],
    ];
    for (const [mudar, motivo] of casos) {
      const store = loja();
      mudar(store);
      const { db, apagados } = fakeDb(store);
      const { linhas } = await rodar(db, true);
      expect(apagados, motivo).toEqual([]);
      expect(
        linhas.map((l) => l.reason),
        motivo,
      ).toEqual([motivo]);
    }
  });

  it('⛔ a kit that begins to use a target AFTER the check stops the delete, and says so', async () => {
    // Saving a kit touches the kit alone: no document this script deletes changes.
    for (const quando of ['antesDaTransacao', 'antesDoCommit'] as const) {
      saida = [];
      const store = loja();
      const { db, apagados } = fakeDb(store, {
        [quando]: () => {
          store['produtos/kit'] = { ehKit: true, componentesKitKeys: ['orig-p', DUP_M] };
        },
      });
      const { linhas, resumo, writer } = await rodar(db, true);

      expect(apagados, quando).toEqual([]);
      expect(store[`produtos/${DUP_P}`], quando).toBeDefined();
      expect(linhas.filter((l) => l.kind === 'skip')).toEqual([
        expect.objectContaining({ path: `produtos/${DUP_M}`, reason: 'em-kit' }),
      ]);
      expect([resumo.docsChanged, writer.committed], quando).toEqual([0, 0]);
      expect(saida.at(-1), quando).toContain(`REFUSED: a kit began to use ${DUP_M}`);
    }
  });

  it('NEAR-MISS: a kit saved in between with the ORIGINAL variation stops nothing', async () => {
    const store = loja();
    const { db, apagados } = fakeDb(store, {
      antesDoCommit: () => {
        store['produtos/kit'] = { ehKit: true, componentesKitKeys: ['orig-m', 'orig-p'] };
      },
    });
    const { writer } = await rodar(db, true);
    expect(apagados).toHaveLength(6);
    expect(writer.committed).toBe(6);
  });

  it('⛔ a document changed after it was read fails the whole delete', async () => {
    const store = loja();
    const { db, apagados } = fakeDb(store, { perde: `produtos/${DUP_M}/estoques/e` });
    await expect(rodar(db, true)).rejects.toMatchObject({ code: 9 });
    expect(apagados).toEqual([]);
    expect(store[`produtos/${DUP_P}`]).toBeDefined();
  });

  it('a commit whose answer is lost still leaves every deleted document in the log', async () => {
    const store = loja();
    const antes = structuredClone(store);
    const { db, apagados } = fakeDb(store, { respostaPerdida: true });
    const linhas: Doc[] = [];
    await expect(rodar(db, true, undefined, linhas)).rejects.toMatchObject({ code: 4 });

    expect(apagados).toHaveLength(6);
    expect(linhas.map((l) => [l.path, l.from])).toEqual(DOS_DOIS.map((p) => [p, antes[p]]));
  });

  it('an order that slipped in during the run is printed by id, however early its stamp', async () => {
    // The importer stamps the clock its task STARTED on, long before it commits.
    for (const carimboMs of [CRIADA_MS + 60_000, CRIADA_MS + 1, CRIADA_MS - 2_000]) {
      saida = [];
      const store = loja();
      const { db, apagados } = fakeDb(store, {
        noCommit: () => {
          store['pedidos/corrida'] = { ultimaModificacao: carimboMs * 1000, itensIds: [DUP_P] };
        },
      });
      await rodar(db, true);
      expect(apagados).toHaveLength(6);
      expect(
        saida.some((l) => l.includes('CHECK BY HAND') && l.includes('corrida')),
        String(carimboMs),
      ).toBe(true);
    }
  });

  it('NEAR-MISS: with no new order it asks for no check', async () => {
    const { db } = fakeDb(loja());
    await rodar(db, true);
    expect(saida.some((l) => l.includes('CHECK BY HAND'))).toBe(false);
  });
});
