import { FieldPath, Firestore } from 'firebase-admin/firestore';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { BatchWriter, ChangeSink, MigrationArgError, type MigrationContext } from '../runner';
import { ALVOS } from './campos';
import { resolverAlvos, run } from './migrate';
import { camposLidos } from './transform';

/**
 * The walk, driven against a fake Firestore that knows root AND group queries,
 * really projects dotted `select()` paths, pages by key and can lose the
 * `update(data, { lastUpdateTime })` precondition.
 *
 * `transform.test.ts` covers the decision and `campos.test.ts` the table; this
 * pins HOW the walk gets there: scope, projection, order, cursor, the guarded
 * write of exactly the changed fields, the blocked fields, and that a lost
 * precondition, a dry-run or `--report-only` writes nothing.
 *
 * Importing `migrate.ts` is safe under vitest: its entrypoint guard compares
 * `import.meta.url` to `process.argv[1]`, which is the vitest binary here.
 */

interface Doc {
  path: string;
  data: Record<string, unknown>;
}

const UPDATE_TIME = { marker: 'snapshot-update-time' };

// Offline: only builds paths.
const db0 = new Firestore({ projectId: 'demo-outer-ref-formato', databaseId: 'default' });

function lerEm(raiz: unknown, segs: readonly string[]): unknown {
  let atual = raiz;
  for (const s of segs) {
    if (typeof atual !== 'object' || atual === null) return undefined;
    atual = (atual as Record<string, unknown>)[s];
  }
  return atual;
}

function projetar(data: Record<string, unknown>, campos: readonly string[]) {
  const out: Record<string, unknown> = {};
  for (const campo of campos) {
    const segs = campo.split('.');
    const valor = lerEm(data, segs);
    if (valor === undefined) continue;
    let alvo = out;
    for (const s of segs.slice(0, -1)) alvo = (alvo[s] ??= {}) as Record<string, unknown>;
    alvo[segs[segs.length - 1] as string] = valor;
  }
  return out;
}

function fakeDb(corpus: Doc[], opts: { perdeCorrida?: ReadonlySet<string> } = {}) {
  const consultas: Array<{ escopo: 'raiz' | 'grupo'; colecao: string }> = [];
  const selects: string[][] = [];
  const orderBys: unknown[] = [];
  const gets: string[] = [];
  const updates: Array<{ path: string; data: unknown; options: unknown }> = [];

  interface Estado {
    escopo: 'raiz' | 'grupo';
    colecao: string;
    campos: readonly string[] | null;
    limite: number;
    depois: string | null;
  }
  const consulta = (st: Estado): Record<string, unknown> => ({
    select: (...f: string[]) => {
      selects.push(f);
      return consulta({ ...st, campos: f });
    },
    orderBy: (fp: unknown) => {
      orderBys.push(fp);
      return consulta(st);
    },
    limit: (n: number) => consulta({ ...st, limite: n }),
    startAfter: (snap: { ref: { path: string } }) => consulta({ ...st, depois: snap.ref.path }),
    get: async () => {
      gets.push(`${st.escopo}:${st.colecao}`);
      const docs = corpus
        .filter((d) => {
          const segs = d.path.split('/');
          return segs.at(-2) === st.colecao && (st.escopo === 'grupo' || segs.length === 2);
        })
        .sort((a, b) => (a.path < b.path ? -1 : 1))
        .filter((d) => st.depois === null || d.path > st.depois)
        .slice(0, st.limite)
        .map((d) => ({
          id: d.path.split('/').at(-1),
          data: () => (st.campos === null ? d.data : projetar(d.data, st.campos)),
          updateTime: UPDATE_TIME,
          ref: {
            path: d.path,
            update: async (data: unknown, options: unknown) => {
              if (opts.perdeCorrida?.has(d.path)) {
                throw Object.assign(new Error('FAILED_PRECONDITION'), { code: 9 });
              }
              updates.push({ path: d.path, data, options });
            },
          },
        }));
      return { empty: docs.length === 0, size: docs.length, docs };
    },
  });

  const inicio = (escopo: 'raiz' | 'grupo') => (colecao: string) => {
    consultas.push({ escopo, colecao });
    return consulta({ escopo, colecao, campos: null, limite: Infinity, depois: null });
  };
  const db = {
    collection: inicio('raiz'),
    collectionGroup: inicio('grupo'),
    batch: () => {
      throw new Error('this pass never batches — every write is guarded');
    },
  };
  return { db: db as never, consultas, selects, orderBys, gets, updates };
}

function ctxFor(db: never, modo: { apply: boolean; reportOnly?: boolean; targets?: string[] }) {
  const lines: Array<Record<string, unknown>> = [];
  const stream = {
    write: (s: string) => {
      lines.push(JSON.parse(s) as Record<string, unknown>);
      return true;
    },
  };
  const ctx: MigrationContext = {
    db,
    apply: modo.apply,
    reportOnly: modo.reportOnly ?? false,
    sink: new ChangeSink(stream as never),
    writer: new BatchWriter(db, modo.apply),
    args: {
      projectId: 'demo',
      apply: modo.apply,
      reportOnly: modo.reportOnly ?? false,
      targets: modo.targets ?? [],
    },
  };
  return { ctx, lines };
}

const corpus = (): Doc[] => [
  {
    path: 'pedidos/P1',
    data: {
      vendedorPedidoOuterRef: 'usuarios/U1',
      freteInicial: { integracaoFreteOuterRef: 'int_frete/F1', valor: 10 },
      estado: 'pago',
    },
  },
  { path: 'pedidos/P2', data: { vendedorPedidoOuterRef: 'documents/usuarios/U1' } },
  {
    path: 'produtos/X1',
    data: {
      categoriaProdutoOuterRef: 'categorias/C1',
      fotos: [{ arquivoOuterRef: 'arquivos/A1', grupoDeVariacoesOuterRef: null }],
      nome: 'Camiseta',
    },
  },
  {
    path: 'chat/C1/mensagem/M1',
    data: { anexoStorage: db0.doc('arquivos/A9'), usarioMensagemOuterRef: 'A-SEM-COLECAO' },
  },
  { path: 'operacao/O1/regras/R1', data: { produtos: ['produtos/P1', 'P2'], categorias: [] } },
  // A root-level doc of a GROUP target is found by the group query too.
  { path: 'int_frete/F1', data: { filialIntegracaoFreteOuterRef: 'filiais/FI1' } },
];

const TARGETS = ['pedidos', 'produtos', 'int_frete', 'mensagem', 'regras'];

afterEach(() => {
  vi.restoreAllMocks();
});

describe('outer-ref-formato run()', () => {
  it('walks each target at its scope, projected to its ref fields, ordered by key', async () => {
    vi.spyOn(console, 'log').mockImplementation(() => undefined);
    const f = fakeDb(corpus());
    await run(ctxFor(f.db, { apply: false, targets: ['mensagem', 'pedidos'] }).ctx);

    // Walk order is the table's, whatever order --target lists them in.
    expect(f.consultas).toEqual([
      { escopo: 'raiz', colecao: 'pedidos' },
      { escopo: 'grupo', colecao: 'mensagem' },
    ]);
    const pedidos = ALVOS.find((a) => a.colecao === 'pedidos')!;
    const mensagem = ALVOS.find((a) => a.colecao === 'mensagem')!;
    expect(f.selects).toEqual([camposLidos(pedidos.campos), camposLidos(mensagem.campos)]);
    expect(f.orderBys).toHaveLength(2);
    for (const o of f.orderBys) expect((o as FieldPath).isEqual(FieldPath.documentId())).toBe(true);
  });

  it('an unknown --target is refused before anything is read', () => {
    expect(() => resolverAlvos(['pedidos', 'pedido'])).toThrow(MigrationArgError);
    expect(resolverAlvos([])).toBe(ALVOS);
  });

  it('writes exactly the changed fields per document, guarded by the snapshot', async () => {
    vi.spyOn(console, 'log').mockImplementation(() => undefined);
    const f = fakeDb(corpus());
    const { ctx, lines } = ctxFor(f.db, { apply: true, targets: TARGETS });

    await expect(run(ctx)).resolves.toEqual({ docsScanned: 6, docsChanged: 5 });

    const guard = { lastUpdateTime: UPDATE_TIME };
    expect(f.updates).toEqual([
      {
        path: 'pedidos/P1',
        data: {
          vendedorPedidoOuterRef: 'documents/usuarios/U1',
          'freteInicial.integracaoFreteOuterRef': 'documents/int_frete/F1',
        },
        options: guard,
      },
      // fotos[].arquivoOuterRef is still idRefSchema → blocked; the category is not.
      {
        path: 'produtos/X1',
        data: { categoriaProdutoOuterRef: 'documents/categorias/C1' },
        options: guard,
      },
      {
        path: 'int_frete/F1',
        data: { filialIntegracaoFreteOuterRef: 'documents/filiais/FI1' },
        options: guard,
      },
      {
        path: 'chat/C1/mensagem/M1',
        data: { anexoStorage: 'documents/arquivos/A9' },
        options: guard,
      },
      { path: 'operacao/O1/regras/R1', data: { produtos: ['P1', 'P2'] }, options: guard },
    ]);

    expect(lines).toContainEqual({
      kind: 'change',
      path: 'chat/C1/mensagem/M1',
      field: 'anexoStorage',
      from: { referenciaNativa: 'arquivos/A9' },
      to: 'documents/arquivos/A9',
    });
    expect(lines).toContainEqual(
      expect.objectContaining({
        kind: 'skip',
        path: 'chat/C1/mensagem/M1',
        field: 'usarioMensagemOuterRef',
        value: 'A-SEM-COLECAO',
      }),
    );
    // A blocked field is never logged per value: it would flood the JSONL.
    expect(lines.filter((l) => String(l.field).startsWith('fotos'))).toEqual([]);
  });

  it('a rewritten array that keeps a native ref in a blocked key is written raw and logged JSON-safe', async () => {
    vi.spyOn(console, 'log').mockImplementation(() => undefined);
    // fotos[].arquivoOuterRef is blocked (idRefSchema) and NATIVE; its sibling
    // grupoDeVariacoesOuterRef is bare and normalizable — so the whole array is
    // rewritten and still carries the DocumentReference.
    const nativa = db0.doc('arquivos/A1');
    const f = fakeDb([
      {
        path: 'produtos/X2',
        data: {
          fotos: [{ arquivoOuterRef: nativa, grupoDeVariacoesOuterRef: 'grupoDeVariacoes/G1' }],
        },
      },
    ]);
    const { ctx, lines } = ctxFor(f.db, { apply: true, targets: ['produtos'] });

    await expect(run(ctx)).resolves.toEqual({ docsScanned: 1, docsChanged: 1 });

    // Firestore gets the reference itself, untouched — not its logged form.
    expect(f.updates).toEqual([
      {
        path: 'produtos/X2',
        data: {
          fotos: [
            { arquivoOuterRef: nativa, grupoDeVariacoesOuterRef: 'documents/grupoDeVariacoes/G1' },
          ],
        },
        options: { lastUpdateTime: UPDATE_TIME },
      },
    ]);
    expect(lines).toEqual([
      {
        kind: 'change',
        path: 'produtos/X2',
        field: 'fotos',
        from: [
          {
            arquivoOuterRef: { referenciaNativa: 'arquivos/A1' },
            grupoDeVariacoesOuterRef: 'grupoDeVariacoes/G1',
          },
        ],
        to: [
          {
            arquivoOuterRef: { referenciaNativa: 'arquivos/A1' },
            grupoDeVariacoesOuterRef: 'documents/grupoDeVariacoes/G1',
          },
        ],
      },
    ]);
  });

  it('dry-run logs the same intent and sends no write', async () => {
    vi.spyOn(console, 'log').mockImplementation(() => undefined);
    const f = fakeDb(corpus());
    const { ctx, lines } = ctxFor(f.db, { apply: false, targets: TARGETS });
    await run(ctx);
    expect(f.updates).toEqual([]);
    expect([...new Set(lines.filter((l) => l.kind === 'change').map((l) => l.path))]).toEqual([
      'pedidos/P1',
      'produtos/X1',
      'int_frete/F1',
      'chat/C1/mensagem/M1',
      'operacao/O1/regras/R1',
    ]);
  });

  it('a lost precondition is reported, never retried blind and never counted as a change', async () => {
    vi.spyOn(console, 'log').mockImplementation(() => undefined);
    const f = fakeDb(corpus(), { perdeCorrida: new Set(['pedidos/P1']) });
    const { ctx, lines } = ctxFor(f.db, { apply: true, targets: ['pedidos'] });

    await expect(run(ctx)).resolves.toEqual({ docsScanned: 2, docsChanged: 0 });
    expect(f.updates).toEqual([]);
    expect(lines.filter((l) => l.kind === 'change')).toEqual([]);
    expect(lines).toContainEqual(
      expect.objectContaining({
        kind: 'skip',
        path: 'pedidos/P1',
        field: 'vendedorPedidoOuterRef,freteInicial.integracaoFreteOuterRef',
      }),
    );
  });

  it('--report-only counts and prints, without writing or logging', async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    const f = fakeDb(corpus());
    const { ctx, lines } = ctxFor(f.db, { apply: false, reportOnly: true, targets: TARGETS });

    await expect(run(ctx)).resolves.toEqual({ docsScanned: 6, docsChanged: 0 });
    expect(f.updates).toEqual([]);
    expect(lines).toEqual([]);

    const texto = String(log.mock.calls.at(-1)?.[0]);
    expect(texto).toMatch(/pedidos \(raiz\) — 2 documento\(s\)/);
    expect(texto).toMatch(/fotos\[\]\.arquivoOuterRef {2}⛔ BLOQUEADO/);
    expect(texto).toMatch(/desconhecido sem-colecao \(1\), ex\.:\n\s+chat\/C1\/mensagem\/M1/);
    expect(texto).toMatch(/normalizavel por forma: nativa 1/);
  });

  it('pages by key: a target larger than a page is read whole, each doc once', async () => {
    vi.spyOn(console, 'log').mockImplementation(() => undefined);
    const muitos: Doc[] = Array.from({ length: 301 }, (_, i) => ({
      path: `categorias/C${String(i).padStart(3, '0')}`,
      data: { categoriaPaiOuterRef: 'categorias/RAIZ' },
    }));
    const f = fakeDb(muitos);
    const { ctx } = ctxFor(f.db, { apply: true, targets: ['categorias'] });

    await expect(run(ctx)).resolves.toEqual({ docsScanned: 301, docsChanged: 301 });
    expect(f.gets).toEqual(['raiz:categorias', 'raiz:categorias']);
    expect(new Set(f.updates.map((u) => u.path)).size).toBe(301);
  });

  it('a second pass over the written result plans nothing', async () => {
    vi.spyOn(console, 'log').mockImplementation(() => undefined);
    const f = fakeDb(corpus());
    await run(ctxFor(f.db, { apply: true, targets: TARGETS }).ctx);

    // Apply each update the way Firestore does — a dotted key is a nested path —
    // copy-on-write, since a native reference cannot be structuredClone'd.
    const gravar = (
      raiz: Record<string, unknown>,
      segs: readonly string[],
      valor: unknown,
    ): Record<string, unknown> => {
      const [primeiro = '', ...resto] = segs;
      const filho = (raiz[primeiro] ?? {}) as Record<string, unknown>;
      return { ...raiz, [primeiro]: resto.length === 0 ? valor : gravar(filho, resto, valor) };
    };
    const depois = corpus().map((d) => {
      const u = f.updates.find((x) => x.path === d.path);
      if (!u) return d;
      const data = Object.entries(u.data as Record<string, unknown>).reduce(
        (acc, [chave, valor]) => gravar(acc, chave.split('.'), valor),
        d.data,
      );
      return { path: d.path, data };
    });
    const g = fakeDb(depois);
    await expect(run(ctxFor(g.db, { apply: true, targets: TARGETS }).ctx)).resolves.toEqual({
      docsScanned: 6,
      docsChanged: 0,
    });
    expect(g.updates).toEqual([]);
  });
});
