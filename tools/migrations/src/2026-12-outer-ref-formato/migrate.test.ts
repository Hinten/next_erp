import { FieldPath, Firestore } from 'firebase-admin/firestore';
import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  AgendaVirtual,
  embaralhado,
  maisCedo,
  type Politica,
  ultimoPrimeiro,
} from '../agendaVirtual';
import { BatchWriter, ChangeSink, MigrationArgError, type MigrationContext } from '../runner';
import { ALVOS } from './campos';
import {
  ALVOS_EM_PARALELO,
  DOCS_POR_FATIA,
  emOrdemDeCaminhada,
  LEITURA_POR_PAGINA,
  type OpcoesDoPasse,
  resolverAlvos,
  run,
} from './migrate';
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

interface OpcoesFake {
  perdeCorrida?: ReadonlySet<string>;
  /** Park every RPC here instead of resolving it at once. */
  agenda?: AgendaVirtual;
  latenciaEscrita?: number;
  /** A read of this collection, or a write of this path, fails with the error. */
  falha?: { em: string; erro: Error };
}

function fakeDb(corpus: Doc[], opts: OpcoesFake = {}) {
  const rpc = <T>(rotulo: string, latencia: number, produzir: () => T): Promise<T> => {
    const fn = () => {
      if (opts.falha?.em === rotulo) throw opts.falha.erro;
      return produzir();
    };
    return opts.agenda ? opts.agenda.estacionar(rotulo, latencia, fn) : Promise.resolve().then(fn);
  };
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
    get: () => {
      gets.push(`${st.escopo}:${st.colecao}`);
      return rpc(`leitura:${st.colecao}`, 500, () => ler(st));
    },
  });

  const ler = (st: Estado) => {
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
          update: (data: unknown, options: unknown) =>
            rpc(`escrita:${d.path}`, opts.latenciaEscrita ?? 300, () => {
              if (opts.perdeCorrida?.has(d.path)) {
                throw Object.assign(new Error('FAILED_PRECONDITION'), { code: 9 });
              }
              updates.push({ path: d.path, data, options });
            }),
        },
      }));
    return { empty: docs.length === 0, size: docs.length, docs };
  };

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

function ctxFor(
  db: never,
  modo: { apply: boolean; reportOnly?: boolean; targets?: string[]; escritas?: number },
) {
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
      ...(modo.escritas === undefined ? {} : { escritas: modo.escritas }),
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

/** The real pace would hold a thousand writes for seconds. */
const semEspera = { agora: () => 0, esperar: () => Promise.resolve() };

afterEach(() => {
  vi.restoreAllMocks();
});

describe('outer-ref-formato run()', () => {
  it('walks each target at its scope, projected to its ref fields, ordered by key', async () => {
    vi.spyOn(console, 'log').mockImplementation(() => undefined);
    const f = fakeDb(corpus());
    await run(ctxFor(f.db, { apply: false, targets: ['mensagem', 'pedidos'] }).ctx);

    // Largest first, whatever order --target lists them in.
    expect(f.consultas).toEqual([
      { escopo: 'grupo', colecao: 'mensagem' },
      { escopo: 'raiz', colecao: 'pedidos' },
    ]);
    const pedidos = ALVOS.find((a) => a.colecao === 'pedidos')!;
    const mensagem = ALVOS.find((a) => a.colecao === 'mensagem')!;
    expect(f.selects).toEqual([camposLidos(mensagem.campos), camposLidos(pedidos.campos)]);
    expect(f.orderBys).toHaveLength(2);
    for (const o of f.orderBys) expect((o as FieldPath).isEqual(FieldPath.documentId())).toBe(true);
  });

  it('the projection hides nothing: a wrong-shaped parent reaches the log', async () => {
    vi.spyOn(console, 'log').mockImplementation(() => undefined);
    const f = fakeDb([{ path: 'chat/C1/mensagem/M1', data: { audio: 'arquivos/A1' } }]);
    const { ctx, lines } = ctxFor(f.db, { apply: true, targets: ['mensagem'] });
    await run(ctx);
    expect(f.updates).toEqual([]);
    expect(lines).toEqual([
      expect.objectContaining({ kind: 'skip', field: 'audio.audio', value: 'arquivos/A1' }),
    ]);
  });

  it('normalises the legacy parent pointer of an Amazon link, which no schema declares', async () => {
    vi.spyOn(console, 'log').mockImplementation(() => undefined);
    const f = fakeDb([
      {
        path: 'produtos/P2/prodAmazon/L2',
        data: { produtoAmazonPaiOuterRef: 'produtos/P1/prodAmazon/L1' },
      },
    ]);
    await run(ctxFor(f.db, { apply: true, targets: ['prodAmazon'] }).ctx);
    expect(f.updates.map((u) => u.data)).toEqual([
      { produtoAmazonPaiOuterRef: 'documents/produtos/P1/prodAmazon/L1' },
    ]);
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
    expect(f.updates).toHaveLength(5);
    expect(f.updates).toEqual(
      expect.arrayContaining([
        {
          path: 'pedidos/P1',
          data: {
            vendedorPedidoOuterRef: 'documents/usuarios/U1',
            'freteInicial.integracaoFreteOuterRef': 'documents/int_frete/F1',
          },
          options: guard,
        },
        {
          path: 'produtos/X1',
          data: {
            categoriaProdutoOuterRef: 'documents/categorias/C1',
            fotos: [{ arquivoOuterRef: 'documents/arquivos/A1', grupoDeVariacoesOuterRef: null }],
          },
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
      ]),
    );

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
  });

  it('a rewritten array that keeps a native ref in a key outside the table is written raw and logged JSON-safe', async () => {
    vi.spyOn(console, 'log').mockImplementation(() => undefined);
    // `legado` is no ref field of the table and is NATIVE; its sibling
    // grupoDeVariacoesOuterRef is bare and normalizable — so the whole array is
    // rewritten and still carries the DocumentReference.
    const nativa = db0.doc('arquivos/A1');
    const f = fakeDb([
      {
        path: 'produtos/X2',
        data: {
          fotos: [{ legado: nativa, grupoDeVariacoesOuterRef: 'grupoDeVariacoes/G1' }],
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
          fotos: [{ legado: nativa, grupoDeVariacoesOuterRef: 'documents/grupoDeVariacoes/G1' }],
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
            legado: { referenciaNativa: 'arquivos/A1' },
            grupoDeVariacoesOuterRef: 'grupoDeVariacoes/G1',
          },
        ],
        to: [
          {
            legado: { referenciaNativa: 'arquivos/A1' },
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
    expect(new Set(lines.filter((l) => l.kind === 'change').map((l) => l.path))).toEqual(
      new Set([
        'pedidos/P1',
        'produtos/X1',
        'int_frete/F1',
        'chat/C1/mensagem/M1',
        'operacao/O1/regras/R1',
      ]),
    );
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
    expect(texto).toMatch(/fotos\[\]\.arquivoOuterRef/);
    expect(texto).not.toContain('BLOQUEADO');
    expect(texto).toMatch(/desconhecido sem-colecao \(1\), ex\.:\n\s+chat\/C1\/mensagem\/M1/);
    expect(texto).toMatch(/normalizavel por forma: nativa 1/);
  });

  it('pages by key: a target larger than a page is read whole, each doc once', async () => {
    vi.spyOn(console, 'log').mockImplementation(() => undefined);
    const muitos: Doc[] = Array.from({ length: LEITURA_POR_PAGINA + 1 }, (_, i) => ({
      path: `categorias/C${String(i).padStart(4, '0')}`,
      data: { categoriaPaiOuterRef: 'categorias/RAIZ' },
    }));
    const f = fakeDb(muitos);
    const { ctx } = ctxFor(f.db, { apply: true, targets: ['categorias'] });

    const n = LEITURA_POR_PAGINA + 1;
    await expect(run(ctx, { relogio: semEspera })).resolves.toEqual({
      docsScanned: n,
      docsChanged: n,
    });
    expect(f.gets).toEqual(['raiz:categorias', 'raiz:categorias']);
    expect(new Set(f.updates.map((u) => u.path)).size).toBe(n);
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

describe('outer-ref-formato — targets in parallel', () => {
  /** Six targets: two longer than a read, every third doc canonical, some unknown. */
  const COLECOES: ReadonlyArray<readonly [string, string, number]> = [
    ['mensagem', 'usarioMensagemOuterRef', LEITURA_POR_PAGINA + 30],
    ['pagamentos', 'metodoPagamentoOuterRef', DOCS_POR_FATIA + 10],
    ['pedidos', 'vendedorPedidoOuterRef', LEITURA_POR_PAGINA + 10],
    ['clientes', 'userCliente', 40],
    ['categorias', 'categoriaPaiOuterRef', 30],
    ['questionsML', 'contaMercadoLivreQuestionOuterRef', 20],
  ];
  const ALVOS_DO_TESTE = COLECOES.map(([c]) => c);
  const grande = (): Doc[] =>
    COLECOES.flatMap(([colecao, campo, n]) =>
      Array.from({ length: n }, (_, i) => {
        const id = `D${String(i).padStart(4, '0')}`;
        const raiz = ALVOS.find((a) => a.colecao === colecao)!.escopo === 'raiz';
        return {
          path: raiz ? `${colecao}/${id}` : `pai/X/${colecao}/${id}`,
          data: {
            [campo]: i % 3 === 0 ? 'documents/x/1' : i % 50 === 1 ? 'SEM-COLECAO' : `x/${i}`,
          },
        };
      }),
    );
  const colecaoDe = (path: unknown) => String(path).split('/').at(-2)!;

  async function rodar(
    opcoes: {
      politica?: Politica;
      escritas?: number;
      alvosEmParalelo?: OpcoesDoPasse['alvosEmParalelo'];
      aCadaPasso?: (agenda: AgendaVirtual) => void;
    } & Pick<OpcoesFake, 'falha' | 'perdeCorrida' | 'latenciaEscrita'> = {},
  ) {
    const { politica = maisCedo, escritas, alvosEmParalelo, aCadaPasso, ...fake } = opcoes;
    const agenda = new AgendaVirtual();
    const f = fakeDb(grande(), { ...fake, agenda });
    const { ctx, lines } = ctxFor(f.db, {
      apply: true,
      targets: ALVOS_DO_TESTE,
      ...(escritas === undefined ? {} : { escritas }),
    });
    const relogio = {
      agora: () => agenda.agora,
      esperar: (ms: number) => agenda.estacionar('espera', ms, () => undefined),
    };
    const [resultado] = await Promise.allSettled([
      agenda.conduzir(
        run(ctx, { relogio, ...(alvosEmParalelo === undefined ? {} : { alvosEmParalelo }) }),
        politica,
        aCadaPasso,
      ),
    ]);
    const porAlvo = Object.fromEntries(
      ALVOS_DO_TESTE.map((c) => [c, lines.filter((l) => colecaoDe(l.path) === c)]),
    );
    return { ...f, lines, porAlvo, resultado, agenda };
  }

  const ordenados = (us: ReadonlyArray<{ path: string }>) =>
    [...us].sort((a, b) => (a.path < b.path ? -1 : 1));

  it.each([
    ['latency order', maisCedo],
    ['newest first', ultimoPrimeiro],
    ['shuffled', embaralhado(7)],
  ])(
    'writes, counts and logs what the one-at-a-time run does (%s)',
    async (_nome, politica) => {
      vi.spyOn(console, 'log').mockImplementation(() => undefined);
      const perdeCorrida = new Set(['pedidos/D0004', 'pai/X/mensagem/D0500']);
      const um = await rodar({ alvosEmParalelo: 1, perdeCorrida });
      const varios = await rodar({ politica, perdeCorrida });

      expect(um.resultado.status).toBe('fulfilled');
      expect(varios.resultado).toEqual(um.resultado);
      expect(ordenados(varios.updates)).toEqual(ordenados(um.updates));
      // Line for line WITHIN each target; only the interleaving may differ.
      expect(varios.porAlvo).toEqual(um.porAlvo);
      expect(varios.lines).toHaveLength(um.lines.length);
    },
    30_000,
  );

  it('walks ALVOS_EM_PARALELO targets at once, never more', async () => {
    vi.spyOn(console, 'log').mockImplementation(() => undefined);
    let maximo = 0;
    await rodar({
      aCadaPasso: (a) => {
        maximo = Math.max(maximo, a.contar('leitura:'));
      },
    });
    expect(maximo).toBe(ALVOS_EM_PARALELO);
  }, 30_000);

  it('--escritas is ONE budget for every target, not one per target', async () => {
    vi.spyOn(console, 'log').mockImplementation(() => undefined);
    let maximo = 0;
    const alvosEscrevendo = new Set<number>();
    await rodar({
      escritas: 7,
      aCadaPasso: (a) => {
        const escritas = a.pendentes.filter((p) => p.rotulo.startsWith('escrita:'));
        maximo = Math.max(maximo, escritas.length);
        alvosEscrevendo.add(new Set(escritas.map((p) => colecaoDe(p.rotulo))).size);
      },
    });
    expect(maximo).toBe(7);
    // …and it was really shared: several targets had writes out together.
    expect(Math.max(...alvosEscrevendo)).toBeGreaterThan(1);
  }, 30_000);

  it('paces the starts however fast the round trip is', async () => {
    vi.spyOn(console, 'log').mockImplementation(() => undefined);
    // 256 in flight at 10 ms would be 25,600 writes/s unpaced.
    const f = await rodar({ escritas: 256, latenciaEscrita: 10 });
    expect(f.updates.length).toBeGreaterThan(1_000);
    expect(f.updates.length / (f.agenda.agora / 1000)).toBeLessThan(200);
  }, 30_000);

  it.each([
    ['a write', 'escrita:pedidos/D0020'],
    ['a read', 'leitura:pedidos'],
  ])(
    '%s that fails in one target stops all of them, logs every landed write, rethrows the error',
    async (_nome, em) => {
      vi.spyOn(console, 'log').mockImplementation(() => undefined);
      const erro = new Error('UNAVAILABLE');
      // The instant the fault is delivered: no RPC may be ISSUED after it.
      let falhouEm: number | undefined;
      let emitidosDepois = 0;
      const vistos = new Set<number>();
      let anteriores: readonly { id: number; rotulo: string }[] = [];
      const f = await rodar({
        falha: { em, erro },
        aCadaPasso: (a) => {
          if (falhouEm !== undefined) {
            emitidosDepois += a.pendentes.filter((p) => !vistos.has(p.id)).length;
          } else if (
            anteriores.some((p) => p.rotulo === em) &&
            !a.pendentes.some((p) => p.rotulo === em)
          ) {
            falhouEm = a.agora;
          }
          for (const p of a.pendentes) vistos.add(p.id);
          anteriores = a.pendentes;
        },
      });

      expect(f.resultado).toEqual({ status: 'rejected', reason: erro });
      expect((f.resultado as PromiseRejectedResult).reason).toBe(erro);
      expect(falhouEm).toBeDefined();
      expect(emitidosDepois).toBe(0);
      if (em.startsWith('escrita')) expect(f.updates.length).toBeGreaterThan(20);
      // The rollback log: exactly the documents that were written, none missing.
      const logados = f.lines.filter((l) => l.kind === 'change').map((l) => String(l.path));
      expect([...logados].sort()).toEqual(f.updates.map((u) => u.path).sort());
      // The last two targets never started.
      expect(new Set(f.gets.map((g) => g.split(':')[1]))).toEqual(
        new Set(ALVOS_DO_TESTE.slice(0, ALVOS_EM_PARALELO)),
      );
    },
    30_000,
  );

  it('the start order is a permutation of the table, largest first', () => {
    const ordem = emOrdemDeCaminhada(ALVOS);
    expect(new Set(ordem)).toEqual(new Set(ALVOS));
    expect(ordem).toHaveLength(ALVOS.length);
    expect(ordem.slice(0, 4).map((a) => a.colecao)).toEqual([
      'historicoEstadoPedido',
      'mensagem',
      'pagamentos',
      'pedidos',
    ]);
  });

  it('--apply prints the census --report-only prints', async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    const censo = async (modo: { apply: boolean; reportOnly?: boolean }) => {
      await run(ctxFor(fakeDb(corpus()).db, { ...modo, targets: TARGETS }).ctx, {
        relogio: semEspera,
      });
      const linhas = String(log.mock.calls.at(-1)?.[0]).split('\n');
      return linhas.slice(
        1,
        linhas.findIndex((l) => l.includes('precisam de escrita')),
      );
    };
    const relatorio = await censo({ apply: false, reportOnly: true });
    expect(relatorio.length).toBeGreaterThan(TARGETS.length);
    expect(await censo({ apply: true })).toEqual(relatorio);
  });
});
