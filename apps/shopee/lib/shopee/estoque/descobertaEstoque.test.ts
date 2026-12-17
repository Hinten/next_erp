import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Firestore } from 'firebase-admin/firestore';

// The admin Pipelines subpath is mocked with tagged-object builders (the
// `firestore-pipelines` skill pattern, copied from
// `apps/mercado-livre/lib/marketplace/estoque/bulkEstoquePlan.test.ts`): a
// pipeline is NEVER executed in a unit test — it cannot be, not here and not in
// the emulator — so every assertion targets the STAGES and EXPRESSIONS the code
// builds, through a fake `db.pipeline()` chain. Chainable methods live on
// prototypes so a structural `toEqual` sees only the tag data.
const { mockPipelinesExports, FakeChain } = vi.hoisted(() => {
  class Expr {
    constructor(props: Record<string, unknown>) {
      Object.assign(this, props);
    }
    as(name: string): Expr {
      return new Expr({ kind: 'as', name, of: this });
    }
    equalAny(values: unknown): Expr {
      return new Expr({ kind: 'equalAny', l: this, values });
    }
    arrayContains(v: unknown): Expr {
      return new Expr({ kind: 'arrayContains', l: this, v });
    }
    greaterThanOrEqual(r: unknown): Expr {
      return new Expr({ kind: 'gte', l: this, r });
    }
    length(): Expr {
      return new Expr({ kind: 'length', of: this });
    }
    greaterThan(r: unknown): Expr {
      return new Expr({ kind: 'gt', l: this, r });
    }
  }

  type Stage = { stage: string; args: unknown[] };

  class FakeChain {
    readonly stages: Stage[] = [];
    constructor(private readonly exec: ((stages: Stage[]) => Promise<unknown>) | null = null) {}
    private push(stage: string, args: unknown[]): this {
      this.stages.push({ stage, args });
      return this;
    }
    collection(path: string): this {
      return this.push('collection', [path]);
    }
    collectionGroup(id: string): this {
      return this.push('collectionGroup', [id]);
    }
    /**
     * The by-ids SOURCE stage — a batch KEY read. References are recorded by
     * PATH: a real admin `DocumentReference` carries a live Firestore handle, so
     * a structural `toEqual` on the raw object would compare the client rather
     * than the query.
     */
    documents(refs: ReadonlyArray<{ refPath?: string; path?: string }>): this {
      return this.push('documents', [refs.map((r) => r.refPath ?? r.path ?? String(r))]);
    }
    where(condition: unknown): this {
      return this.push('where', [condition]);
    }
    sort(...orderings: unknown[]): this {
      return this.push('sort', orderings);
    }
    limit(n: number): this {
      return this.push('limit', [n]);
    }
    define(...bindings: unknown[]): this {
      return this.push('define', bindings);
    }
    addFields(...fields: unknown[]): this {
      return this.push('addFields', fields);
    }
    select(...selections: unknown[]): this {
      return this.push('select', selections);
    }
    aggregate(...accumulators: unknown[]): this {
      return this.push('aggregate', accumulators);
    }
    toScalarExpression(): Expr {
      return new Expr({ kind: 'scalarSubquery', stages: this.stages });
    }
    toArrayExpression(): Expr {
      return new Expr({ kind: 'arraySubquery', stages: this.stages });
    }
    async execute(): Promise<unknown> {
      if (!this.exec) throw new Error('FakeChain: only db.pipeline() chains are executable');
      return this.exec(this.stages);
    }
  }

  const mockPipelinesExports = {
    field: (name: string) => new Expr({ kind: 'field', name }),
    variable: (name: string) => new Expr({ kind: 'variable', name }),
    constant: (v: unknown) => new Expr({ kind: 'constant', v }),
    equal: (l: unknown, r: unknown) => new Expr({ kind: 'equal', l, r }),
    greaterThan: (l: unknown, r: unknown) => new Expr({ kind: 'gt', l, r }),
    and: (...xs: unknown[]) => new Expr({ kind: 'and', xs }),
    or: (...xs: unknown[]) => new Expr({ kind: 'or', xs }),
    ascending: (f: unknown) => new Expr({ kind: 'asc', f }),
    documentId: (e: unknown) => new Expr({ kind: 'documentId', of: e }),
    coalesce: (...xs: unknown[]) => new Expr({ kind: 'coalesce', xs }),
    conditional: (c: unknown, t: unknown, e: unknown) => new Expr({ kind: 'conditional', c, t, e }),
    array: (elements: unknown[]) => new Expr({ kind: 'array', elements }),
    logicalMaximum: (...xs: unknown[]) => new Expr({ kind: 'logicalMaximum', xs }),
    maximum: (f: unknown) => new Expr({ kind: 'maximum', f }),
    sum: (f: unknown) => new Expr({ kind: 'sum', f }),
    countIf: (b: unknown) => new Expr({ kind: 'countIf', b }),
    not: (b: unknown) => new Expr({ kind: 'not', b }),
    exists: (f: unknown) => new Expr({ kind: 'exists', f }),
    subcollection: (path: string) => {
      const chain = new FakeChain();
      chain.stages.push({ stage: 'subcollection', args: [path] });
      return chain;
    },
  } as Record<string, unknown>;

  return { mockPipelinesExports, FakeChain };
});

vi.mock('@google-cloud/firestore/pipelines', () => mockPipelinesExports);

import { chaveMovimento } from '@delfrance/data/admin/estoque';

import { FAMILIAS_POR_PROJECAO, PROJECOES_EM_PARALELO, anchorPageLimit } from './constantesEstoque';
import {
  buscarFamiliasShopee,
  buscarFamiliasShopeePorIds,
  buscarMovimentosDaJanela,
} from './descobertaEstoque';

/* ------------------------------ fake Firestore ----------------------------- */

type DocData = Record<string, unknown>;
type RecordedStage = { stage: string; args: unknown[] };

class FakeDb {
  readonly pipelineExecutions: RecordedStage[][] = [];
  private readonly pipelinePages: DocData[][] = [];

  queuePipelinePage(rows: DocData[]): void {
    this.pipelinePages.push(rows);
  }

  /**
   * When set, answers every execution from its recorded stages (the discovery
   * runs several reads per call, routed by their source stage) instead of the
   * FIFO page queue.
   */
  responder: ((stages: RecordedStage[]) => DocData[] | Promise<DocData[]>) | null = null;

  pipeline(): InstanceType<typeof FakeChain> {
    return new FakeChain(async (stages) => {
      this.pipelineExecutions.push(stages);
      const rows =
        this.responder !== null ? await this.responder(stages) : (this.pipelinePages.shift() ?? []);
      return { results: rows.map((d) => ({ data: () => d })) };
    });
  }

  // The classic surface the keyset cursor needs: `produtoCollection.docRef`
  // resolves the path and then addresses the document, so the double answers a
  // plain tagged object and the stage-tree assertions stay structural. (Spelled
  // without naming the accessor, which the folder's raw-text discipline bans.)
  collection(path: string): { doc: (id: string) => { refPath: string } } {
    return { doc: (id: string) => ({ refPath: `${path}/${id}` }) };
  }
}

function asDb(db: FakeDb): Firestore {
  return db as unknown as Firestore;
}

/**
 * `noUncheckedIndexedAccess` is on in this app, and an `!` would turn a MISSING
 * execution into a null-deref five lines later. These two say what was expected
 * at the point the expectation fails.
 */
function naoNulo<T>(valor: T | undefined, oQue: string): T {
  if (valor === undefined) throw new Error(`ausente: ${oQue}`);
  return valor;
}

function execucao(db: FakeDb, i: number): RecordedStage[] {
  return naoNulo(db.pipelineExecutions[i], `execução ${i}`);
}

function estagio(db: FakeDb, i: number, j: number): RecordedStage {
  return naoNulo(execucao(db, i)[j], `estágio ${j} da execução ${i}`);
}

/* --------------------------------- fixtures -------------------------------- */

const DEPOSITO_ID = 'dep-1';
const CONTA = 'int-1';
const DESDE_MS = Date.parse('2026-09-21T10:00:00.000Z');
const PAGE_LIMIT_ENV = 'SHOPEE_STOCK_ANCHOR_PAGE_LIMIT';

/* Expected-tree builders — the mock Exprs compare structurally. */
const f = (name: string) => ({ kind: 'field', name });
const vr = (name: string) => ({ kind: 'variable', name });
const alias = (name: string, of: unknown) => ({ kind: 'as', name, of });
const eq = (l: unknown, r: unknown) => ({ kind: 'equal', l, r });
const gt = (l: unknown, r: unknown) => ({ kind: 'gt', l, r });
const gte = (l: unknown, r: unknown) => ({ kind: 'gte', l, r });
const AND = (...xs: unknown[]) => ({ kind: 'and', xs });
const OR = (...xs: unknown[]) => ({ kind: 'or', xs });
const asc = (name: string) => ({ kind: 'asc', f: f(name) });
const docId = (of: unknown) => ({ kind: 'documentId', of });
const coal = (...xs: unknown[]) => ({ kind: 'coalesce', xs });
const arr = (elements: unknown[]) => ({ kind: 'array', elements });
const sumOf = (fld: string) => ({ kind: 'sum', f: fld });
const countIfOf = (b: unknown) => ({ kind: 'countIf', b });
const notOf = (b: unknown) => ({ kind: 'not', b });
const existsOf = (fld: string) => ({ kind: 'exists', f: fld });
const contains = (l: unknown, v: unknown) => ({ kind: 'arrayContains', l, v });
const inAny = (l: unknown, values: unknown) => ({ kind: 'equalAny', l, values });
const cond = (c: unknown, t: unknown, e: unknown) => ({ kind: 'conditional', c, t, e });
const len = (of: unknown) => ({ kind: 'length', of });

/** Both accepted depósito `*OuterRef` encodings — the shared `depMatch`. */
const depOr = OR(
  eq(f('depositoOuterRef'), `documents/depositos/${DEPOSITO_ID}`),
  eq(f('depositoOuterRef'), `depositos/${DEPOSITO_ID}`),
);

const ownEstoqueSub = () => ({
  kind: 'scalarSubquery',
  stages: [
    { stage: 'subcollection', args: ['estoques'] },
    { stage: 'where', args: [depOr] },
    { stage: 'limit', args: [1] },
    {
      stage: 'select',
      args: [
        alias('estoqueDocId', docId(f('__name__'))),
        'quantidade',
        'quantidadeReservada',
        'ultimaModificacao',
      ],
    },
  ],
});

const compEstoquesSub = (keysVar: string) =>
  cond(
    gt(len(vr(keysVar)), 0),
    {
      kind: 'arraySubquery',
      stages: [
        { stage: 'collectionGroup', args: ['estoques'] },
        { stage: 'where', args: [AND(inAny(f('parentId'), vr(keysVar)), depOr)] },
        {
          stage: 'select',
          args: [
            alias('estoqueDocId', docId(f('__name__'))),
            'parentId',
            'quantidade',
            'quantidadeReservada',
            'ultimaModificacao',
          ],
        },
      ],
    },
    arr([]),
  );

const kitKeysDef = (name: string) => alias(name, coal(f('componentesKitKeys'), arr([])));

/** The parent-link probe: NO `where` — the conta is compared in memory. */
const linksSub = () => ({
  kind: 'arraySubquery',
  stages: [
    { stage: 'subcollection', args: ['prodshopee'] },
    // Keeps the probe partition-bounded on production — see "subcollection
    // probes stay inside their parent".
    { stage: 'sort', args: [asc('__name__')] },
    {
      stage: 'select',
      args: [
        'contaProdutoShopeeOuterRef',
        'item_id',
        'item_status',
        'estadoAnuncio',
        'pausadoPeloErp',
        'category_id',
        'kitNativo',
        'estoqueRecusaEm',
        'estoqueRecusaAte',
        'estoqueRecusaEstado',
        'estoqueRecusaItemStatus',
        'estoqueEnviadoEm',
        alias('linkDocId', docId(f('__name__'))),
      ],
    },
  ],
});

/** The model-link probe: NO `where` either, and `produtoShopeeOuterRef` present. */
const varLinksSub = () => ({
  kind: 'arraySubquery',
  stages: [
    { stage: 'subcollection', args: ['variashopee'] },
    // Keeps the probe partition-bounded on production — see "subcollection
    // probes stay inside their parent".
    { stage: 'sort', args: [asc('__name__')] },
    {
      stage: 'select',
      args: [
        'contaVariacaoShopeeOuterRef',
        'produtoShopeeOuterRef',
        'model_id',
        'tier_index',
        'model_status',
        'modeloAusenteEm',
        alias('varLinkDocId', docId(f('__name__'))),
      ],
    },
  ],
});

const filhosSub = () => ({
  kind: 'arraySubquery',
  stages: [
    { stage: 'collection', args: ['produtos'] },
    { stage: 'where', args: [eq(f('paiId'), vr('anchorId'))] },
    { stage: 'define', args: [kitKeysDef('childKitKeys')] },
    {
      stage: 'select',
      args: [
        alias('childId', docId(f('__name__'))),
        'ehKit',
        'ehKitVirtual',
        'publicado',
        'componentesKit',
        'timestamp',
        alias('estoque', ownEstoqueSub()),
        alias('componentEstoques', compEstoquesSub('childKitKeys')),
        alias('varLinks', varLinksSub()),
      ],
    },
  ],
});

/**
 * THE query's S1 base terms.
 *
 * ⚠️ EXACTLY two terms, and this list is the ONLY thing standing between a
 * re-added `publicado == true` and a silent regression on both axes: every row
 * assertion in this file stays green with the term back in place, and Firestore
 * Enterprise does not throw on a missing index — it full-scans and bills the
 * bytes. Re-adding the term costs money and coverage at once, with nothing red.
 */
const s1Termos = () => [eq(f('paiId'), null), contains(f('integracoesComProduto'), CONTA)];
const s1Pagina1 = () => AND(...s1Termos());
const s1Depois = (anchorId: string) =>
  AND(
    ...s1Termos(),
    gt(f('__name__'), { kind: 'constant', v: { refPath: `produtos/${anchorId}` } }),
  );

const projecaoS6 = () => [
  alias('anchorId', vr('anchorId')),
  'ehKit',
  'ehKitVirtual',
  'publicado',
  'componentesKit',
  'integracoesComProduto',
  'timestamp',
  alias('estoque', ownEstoqueSub()),
  alias('componentEstoques', compEstoquesSub('anchorKitKeys')),
  alias('links', linksSub()),
  alias('children', filhosSub()),
];

/** The window read: ONE collection-group range over both depósito encodings. */
const leituraDaJanela = (desde: number = DESDE_MS, dep: string = DEPOSITO_ID): RecordedStage[] => [
  { stage: 'collectionGroup', args: ['estoques'] },
  {
    stage: 'where',
    args: [
      AND(
        inAny(f('depositoOuterRef'), [`documents/depositos/${dep}`, `depositos/${dep}`]),
        gt(f('ultimaModificacao'), desde),
      ),
    ],
  },
  { stage: 'select', args: [alias('ref', f('__name__'))] },
];

const caminhos = (ids: readonly string[]) => ids.map((id) => `produtos/${id}`);

/** The header read: each moved produto's `paiId`, by key. */
const leituraDeCabecalhos = (ids: readonly string[]): RecordedStage[] => [
  { stage: 'documents', args: [caminhos(ids)] },
  { stage: 'select', args: [alias('produtoId', docId(f('__name__'))), 'paiId'] },
];

/** The admission read: the candidates, by key, through EXACTLY the S1 terms. */
const admissaoS1 = (ids: readonly string[]): RecordedStage[] => [
  { stage: 'documents', args: [caminhos(ids)] },
  { stage: 'where', args: [s1Pagina1()] },
  { stage: 'select', args: [alias('anchorId', docId(f('__name__')))] },
];

/** One projection batch. */
const projecao = (ids: readonly string[]): RecordedStage[] => [
  { stage: 'documents', args: [caminhos(ids)] },
  {
    stage: 'define',
    args: [alias('anchorId', docId(f('__name__'))), kitKeysDef('anchorKitKeys')],
  },
  { stage: 'sort', args: [asc('__name__')] },
  { stage: 'select', args: projecaoS6() },
];

/** The reconciliação tier's anchor page: the S1 scan, ids only. */
const paginaS1 = (s1: unknown, limit: number): RecordedStage[] => [
  { stage: 'collection', args: ['produtos'] },
  { stage: 'where', args: [s1] },
  { stage: 'sort', args: [asc('__name__')] },
  { stage: 'limit', args: [limit] },
  { stage: 'select', args: [alias('anchorId', docId(f('__name__')))] },
];

/** A produto of the fake catalogue. An ABSENT `paiId` key is an absent field. */
interface ProdutoFake {
  readonly paiId?: unknown;
  readonly integracoes?: readonly string[];
  /** Extra projected fields for this produto's family row. */
  readonly linha?: DocData;
}

interface CatalogoFake {
  readonly estoquesAlterados?: readonly unknown[];
  readonly produtos?: Readonly<Record<string, ProdutoFake>>;
  readonly ancorasS1?: readonly string[];
}

/**
 * The server's side of every discovery read, simulated over plain data and
 * routed by the read's SOURCE stage. It does not evaluate the window range —
 * `estoquesAlterados` IS the range's answer — but it does evaluate the S1
 * admission the way the server would (`paiId` present and null, the conta in
 * the array), so what the assertions see are the reader's own decisions.
 */
function catalogo(cat: CatalogoFake): (stages: RecordedStage[]) => DocData[] {
  const produtos = cat.produtos ?? {};
  return (stages) => {
    const fonte = naoNulo(stages[0], 'estágio fonte');
    if (fonte.stage === 'collectionGroup') {
      return (cat.estoquesAlterados ?? []).map((ref) =>
        typeof ref === 'string' ? { ref: { path: ref } } : { ref },
      );
    }
    if (fonte.stage === 'collection') {
      return (cat.ancorasS1 ?? []).map((anchorId) => ({ anchorId }));
    }
    if (fonte.stage !== 'documents') throw new Error(`fonte inesperada: ${fonte.stage}`);

    const ids = (fonte.args[0] as string[]).map((p) => p.replace(/^produtos\//, ''));
    const existentes = ids.filter((id) => produtos[id] !== undefined);
    const tipos = stages.map((s) => s.stage);
    if (tipos.includes('define')) {
      return existentes.map((id) => ({ anchorId: id, ...(produtos[id]?.linha ?? {}) }));
    }
    if (tipos.includes('where')) {
      return existentes
        .filter((id) => {
          const p = naoNulo(produtos[id], id);
          return 'paiId' in p && p.paiId === null && (p.integracoes ?? []).includes(CONTA);
        })
        .map((anchorId) => ({ anchorId }));
    }
    return existentes.map((id) => {
      const p = naoNulo(produtos[id], id);
      return 'paiId' in p ? { produtoId: id, paiId: p.paiId } : { produtoId: id };
    });
  };
}

const estoqueDe = (produtoId: string, estoqueId = 'e1') =>
  `produtos/${produtoId}/estoques/${estoqueId}`;

/** An anchor of this conta — `paiId: null`, the conta in the array. */
const ANCORA: ProdutoFake = { paiId: null, integracoes: [CONTA] };
const filhoDe = (paiId: string): ProdutoFake => ({ paiId });

function dbCom(cat: CatalogoFake): FakeDb {
  const db = new FakeDb();
  db.responder = catalogo(cat);
  return db;
}

/** Every projection batch the run executed, as the list of ids each one read. */
function lotesProjetados(db: FakeDb): string[][] {
  return db.pipelineExecutions
    .filter((e) => e.some((s) => s.stage === 'define'))
    .map((e) =>
      (naoNulo(e[0], 'fonte').args[0] as string[]).map((p) => p.replace(/^produtos\//, '')),
    );
}

type ArgDeSelect = { name?: string; of?: { stages?: RecordedStage[] } };

/** The S6 `select` of the first projection batch the run executed. */
function selectDaProjecao(db: FakeDb): RecordedStage {
  const exec = naoNulo(
    db.pipelineExecutions.find((e) => e.some((s) => s.stage === 'define')),
    'uma execução de projeção',
  );
  return naoNulo(
    exec.find((s) => s.stage === 'select'),
    'o select da projeção',
  );
}

/** The `where` of the projection's own-estoque join. */
function whereDoEstoqueProprio(db: FakeDb): unknown {
  return (selectDaProjecao(db).args as ArgDeSelect[])
    .find((a) => a.name === 'estoque')
    ?.of?.stages?.find((s) => s.stage === 'where')?.args[0];
}

/** The model-link probe nested in the children subquery. */
function sondaVarLinks(db: FakeDb): ArgDeSelect | undefined {
  const filhos = (selectDaProjecao(db).args as ArgDeSelect[]).find((a) => a.name === 'children');
  const selectDoFilho = filhos?.of?.stages?.[3];
  return ((selectDoFilho?.args ?? []) as ArgDeSelect[]).find((a) => a.name === 'varLinks');
}

const ARGS = {
  integracaoId: CONTA,
  depositoId: DEPOSITO_ID,
  changedSinceMs: DESDE_MS,
} as const;

const FORCA_TOTAL = { ...ARGS, changedSinceMs: -1 } as const;

const idsDeAncora = (n: number) =>
  Array.from({ length: n }, (_, i) => `a${String(i).padStart(3, '0')}`);
const ancorasDeConta = (ids: readonly string[]) =>
  Object.fromEntries(ids.map((id) => [id, ANCORA]));

beforeEach(() => {
  vi.spyOn(console, 'warn').mockImplementation(() => {});
});

afterEach(() => {
  delete process.env[PAGE_LIMIT_ENV];
  vi.restoreAllMocks();
});

/* ========================================================================== */

describe('buscarFamiliasShopee — a janela pergunta aos ESTOQUES (o tick de 2026-12-16)', () => {
  it('1 · REGRESSÃO: uma janela NUNCA varre as âncoras nem agrega por âncora', async () => {
    // The first enabled production tick died at Firestore's 60 s deadline: ONE
    // pipeline scanned all 1,701 anchors and ran two correlated MAX aggregates
    // per anchor before it filtered by the window. The window is now asked of
    // the estoques, so no execution of a window tick may scan `produtos` or
    // aggregate per anchor, whatever the size of the catalogue.
    const db = dbCom({
      estoquesAlterados: [estoqueDe('filho-1')],
      produtos: { 'filho-1': filhoDe('ancora-1'), 'ancora-1': ANCORA },
    });

    await buscarFamiliasShopee(asDb(db), ARGS);

    expect(execucao(db, 0)).toEqual(leituraDaJanela());
    for (const exec of db.pipelineExecutions) {
      expect(exec[0]).not.toEqual({ stage: 'collection', args: ['produtos'] });
      expect(exec.map((s) => s.stage)).not.toContain('addFields');
      expect(exec.map((s) => s.stage)).not.toContain('aggregate');
    }
  });

  it('2 · a sequência inteira: janela → cabeçalhos → admissão S1 → projeção', async () => {
    const db = dbCom({
      estoquesAlterados: [estoqueDe('filho-1')],
      produtos: { 'filho-1': filhoDe('ancora-1'), 'ancora-1': ANCORA },
    });

    const { rows, nextAfterAnchorId } = await buscarFamiliasShopee(asDb(db), ARGS);

    expect(db.pipelineExecutions).toEqual([
      leituraDaJanela(),
      leituraDeCabecalhos(['filho-1']),
      admissaoS1(['ancora-1']),
      projecao(['ancora-1']),
    ]);
    expect(rows.map((r) => r.anchorId)).toEqual(['ancora-1']);
    expect(nextAfterAnchorId).toBeNull();
  });

  it('3 · a admissão tem EXATAMENTE paiId==null + arrayContains — e NENHUM termo publicado (#804)', async () => {
    const db = dbCom({
      estoquesAlterados: [estoqueDe('ancora-1')],
      produtos: { 'ancora-1': ANCORA },
    });

    await buscarFamiliasShopee(asDb(db), ARGS);

    const where = estagio(db, 2, 1);
    expect(where).toEqual({ stage: 'where', args: [AND(...s1Termos())] });
    // The near-miss stated as data: a third term of ANY shape fails the equality
    // above, and this spells out the one a future "optimisation" would add.
    expect(where.args[0]).not.toEqual(AND(...s1Termos(), eq(f('publicado'), true)));
  });

  it('4 · um produto com publicado:false É descoberto e chega com publicado:false', async () => {
    const db = dbCom({
      estoquesAlterados: [estoqueDe('ancora-1')],
      produtos: { 'ancora-1': { ...ANCORA, linha: { publicado: false } } },
    });

    const { rows } = await buscarFamiliasShopee(asDb(db), ARGS);

    expect(rows).toHaveLength(1);
    expect(naoNulo(rows[0], 'linha 0').anchor.publicado).toBe(false);
  });

  it('5 · PAR: as duas codificações do depósito vão no IN da janela (nunca num or)', async () => {
    const db = dbCom({});

    await buscarFamiliasShopee(asDb(db), ARGS);

    // `IN` is what rides the (depositoOuterRef, ultimaModificacao) index as two
    // exact ranges; the same two values as an `or` made the planner scan every
    // estoque row on production.
    const where = estagio(db, 0, 1).args[0] as { xs: unknown[] };
    expect(where.xs[0]).toEqual(
      inAny(f('depositoOuterRef'), [
        `documents/depositos/${DEPOSITO_ID}`,
        `depositos/${DEPOSITO_ID}`,
      ]),
    );
    expect(where.xs[0]).not.toEqual(depOr);
  });

  it('6 · QUASE-IGUAL: outro depósito e outra janela produzem outra leitura', async () => {
    const db = dbCom({});

    await buscarFamiliasShopee(asDb(db), { ...ARGS, depositoId: 'dep-2', changedSinceMs: 7 });

    expect(execucao(db, 0)).toEqual(leituraDaJanela(7, 'dep-2'));
    expect(execucao(db, 0)).not.toEqual(leituraDaJanela());
  });

  it('7 · uma janela sem movimento executa UMA leitura e devolve vazio', async () => {
    const db = dbCom({});

    const pagina = await buscarFamiliasShopee(asDb(db), ARGS);

    expect(db.pipelineExecutions).toHaveLength(1);
    expect(pagina).toEqual({ rows: [], nextAfterAnchorId: null });
  });

  it('8 · o estoque de um FILHO leva à âncora; o da própria âncora leva a ela mesma', async () => {
    const db = dbCom({
      estoquesAlterados: [estoqueDe('filho-a1'), estoqueDe('filho-a2'), estoqueDe('ancora-b')],
      produtos: {
        'filho-a1': filhoDe('ancora-a'),
        'filho-a2': filhoDe('ancora-a'),
        'ancora-a': ANCORA,
        'ancora-b': ANCORA,
      },
    });

    const { rows } = await buscarFamiliasShopee(asDb(db), ARGS);

    // Two moved children of ONE family are ONE candidate, never two.
    expect(execucao(db, 2)).toEqual(admissaoS1(['ancora-a', 'ancora-b']));
    expect(rows.map((r) => r.anchorId)).toEqual(['ancora-a', 'ancora-b']);
  });

  it('9 · ADR 0014: o estoque de um COMPONENTE leva à família DELE, nunca aos kits que o usam', async () => {
    const db = dbCom({
      estoquesAlterados: [estoqueDe('camiseta-lisa')],
      produtos: {
        'camiseta-lisa': ANCORA,
        'kit-1': { ...ANCORA, linha: { componentesKit: { 'camiseta-lisa': { quantidade: 1 } } } },
      },
    });

    const { rows } = await buscarFamiliasShopee(asDb(db), ARGS);

    expect(rows.map((r) => r.anchorId)).toEqual(['camiseta-lisa']);
    expect(lotesProjetados(db).flat()).not.toContain('kit-1');
  });

  it('10 · a admissão decide: outra conta, paiId ausente e filho-de-si-mesmo ficam fora', async () => {
    const db = dbCom({
      estoquesAlterados: [
        estoqueDe('ancora-ok'),
        estoqueDe('outra-conta'),
        estoqueDe('sem-paiId'),
        estoqueDe('auto-pai'),
      ],
      produtos: {
        'ancora-ok': ANCORA,
        'outra-conta': { paiId: null, integracoes: ['int-2'] },
        'sem-paiId': { integracoes: [CONTA] },
        'auto-pai': { paiId: 'auto-pai', integracoes: [CONTA] },
      },
    });

    const { rows } = await buscarFamiliasShopee(asDb(db), ARGS);

    // All four are ASKED — the reader resolves, the S1 terms decide — and only
    // the real anchor of this conta comes back.
    expect(execucao(db, 2)).toEqual(
      admissaoS1(['ancora-ok', 'auto-pai', 'outra-conta', 'sem-paiId']),
    );
    expect(rows.map((r) => r.anchorId)).toEqual(['ancora-ok']);
  });

  it('11 · um paiId que não pode ser id de documento não vira candidato (o join antigo nunca o casava)', async () => {
    const db = dbCom({
      estoquesAlterados: [
        estoqueDe('vazio'),
        estoqueDe('caminho'),
        estoqueDe('numero'),
        estoqueDe('reservado'),
      ],
      produtos: {
        vazio: { paiId: '', integracoes: [CONTA] },
        caminho: { paiId: 'produtos/ancora-1', integracoes: [CONTA] },
        numero: { paiId: 42, integracoes: [CONTA] },
        reservado: { paiId: '__x__', integracoes: [CONTA] },
        'ancora-1': ANCORA,
      },
    });

    const pagina = await buscarFamiliasShopee(asDb(db), ARGS);

    // Nothing to admit, so the run stops after the header read.
    expect(db.pipelineExecutions).toHaveLength(2);
    expect(pagina).toEqual({ rows: [], nextAfterAnchorId: null });
  });

  it('12 · só um estoque em produtos/<id>/estoques conta — outro pai ou um valor sem caminho somem', async () => {
    const db = dbCom({
      estoquesAlterados: [
        'depositos/d1/estoques/e1',
        'produtos/p1/outra/e1',
        'produtos//estoques/e1',
        { semCaminho: true },
        42,
        estoqueDe('ancora-1'),
      ],
      produtos: { 'ancora-1': ANCORA, p1: ANCORA, d1: ANCORA },
    });

    await buscarFamiliasShopee(asDb(db), ARGS);

    expect(execucao(db, 1)).toEqual(leituraDeCabecalhos(['ancora-1']));
  });

  it('13 · um produto apagado (estoque órfão) some sem derrubar a página', async () => {
    const db = dbCom({
      estoquesAlterados: [estoqueDe('apagado'), estoqueDe('ancora-1')],
      produtos: { 'ancora-1': ANCORA },
    });

    const { rows } = await buscarFamiliasShopee(asDb(db), ARGS);

    expect(rows.map((r) => r.anchorId)).toEqual(['ancora-1']);
  });
});

describe('buscarFamiliasShopee — páginas da janela', () => {
  const sete = ['a', 'b', 'c', 'd', 'e', 'f', 'g'];
  const catalogoDeSete = (): CatalogoFake => ({
    // Out of order on purpose: the keyset order is the reader's, not the wire's.
    estoquesAlterados: [...sete].reverse().map((id) => estoqueDe(id)),
    produtos: ancorasDeConta(sete),
  });

  it('14 · keyset sobre a lista ordenada: o cursor é a última âncora PEDIDA', async () => {
    const db = dbCom(catalogoDeSete());

    const p1 = await buscarFamiliasShopee(asDb(db), { ...ARGS, pageLimit: 3 });
    const p2 = await buscarFamiliasShopee(asDb(db), { ...ARGS, pageLimit: 3, afterAnchorId: 'c' });
    const p3 = await buscarFamiliasShopee(asDb(db), { ...ARGS, pageLimit: 3, afterAnchorId: 'f' });

    expect(p1.rows.map((r) => r.anchorId)).toEqual(['a', 'b', 'c']);
    expect(p1.nextAfterAnchorId).toBe('c');
    expect(p2.rows.map((r) => r.anchorId)).toEqual(['d', 'e', 'f']);
    expect(p2.nextAfterAnchorId).toBe('f');
    expect(p3.rows.map((r) => r.anchorId)).toEqual(['g']);
    expect(p3.nextAfterAnchorId).toBeNull();
  });

  it('15 · uma página que esgota EXATAMENTE a lista devolve cursor null (sem página vazia a mais)', async () => {
    const db = dbCom(catalogoDeSete());

    const p = await buscarFamiliasShopee(asDb(db), { ...ARGS, pageLimit: 7 });

    expect(p.rows).toHaveLength(7);
    expect(p.nextAfterAnchorId).toBeNull();
  });

  it('16 · o tamanho padrão vem de anchorPageLimit(), lido PREGUIÇOSAMENTE', async () => {
    process.env[PAGE_LIMIT_ENV] = '2';
    const db = dbCom(catalogoDeSete());

    const p = await buscarFamiliasShopee(asDb(db), ARGS);

    expect(anchorPageLimit()).toBe(2);
    expect(p.rows.map((r) => r.anchorId)).toEqual(['a', 'b']);
    expect(p.nextAfterAnchorId).toBe('b');
  });

  it('17 · uma âncora apagada entre a admissão e a projeção não encurta a página', async () => {
    const db = new FakeDb();
    const base = catalogo(catalogoDeSete());
    db.responder = (stages) =>
      stages.some((s) => s.stage === 'define')
        ? base(stages).filter((r) => r.anchorId !== 'b')
        : base(stages);

    const p = await buscarFamiliasShopee(asDb(db), { ...ARGS, pageLimit: 3 });

    expect(p.rows.map((r) => r.anchorId)).toEqual(['a', 'c']);
    // The cursor is the last anchor ASKED for, so page 2 still starts after `c`.
    expect(p.nextAfterAnchorId).toBe('c');
  });
});

describe('buscarFamiliasShopee — força-total (reconciliação)', () => {
  it('18 · changedSinceMs -1: a página S1 só de ids, sem leitura de janela', async () => {
    const db = dbCom({ ancorasS1: ['a1', 'a2'], produtos: ancorasDeConta(['a1', 'a2']) });

    const p = await buscarFamiliasShopee(asDb(db), { ...FORCA_TOTAL, pageLimit: 3 });

    expect(db.pipelineExecutions).toEqual([paginaS1(s1Pagina1(), 3), projecao(['a1', 'a2'])]);
    expect(p.rows.map((r) => r.anchorId)).toEqual(['a1', 'a2']);
    expect(p.nextAfterAnchorId).toBeNull();
  });

  it('19 · QUALQUER janela negativa é força-total — e 0 ainda é uma janela', async () => {
    const negativa = dbCom({ ancorasS1: [] });
    await buscarFamiliasShopee(asDb(negativa), { ...ARGS, changedSinceMs: -5 });
    expect(estagio(negativa, 0, 0)).toEqual({ stage: 'collection', args: ['produtos'] });

    const zero = dbCom({});
    await buscarFamiliasShopee(asDb(zero), { ...ARGS, changedSinceMs: 0 });
    expect(execucao(zero, 0)).toEqual(leituraDaJanela(0));
  });

  it('20 · o termo de keyset aparece SÓ quando afterAnchorId é dado', async () => {
    const db = dbCom({ ancorasS1: [] });
    await buscarFamiliasShopee(asDb(db), { ...FORCA_TOTAL, pageLimit: 2 });
    await buscarFamiliasShopee(asDb(db), { ...FORCA_TOTAL, pageLimit: 2, afterAnchorId: 'prod-9' });

    expect(execucao(db, 0)).toEqual(paginaS1(s1Pagina1(), 2));
    expect(execucao(db, 1)).toEqual(paginaS1(s1Depois('prod-9'), 2));
  });

  it('21 · página S1 CHEIA devolve o último id como cursor; curta devolve null', async () => {
    const cheia = dbCom({ ancorasS1: ['a', 'b'], produtos: ancorasDeConta(['a', 'b']) });
    const p1 = await buscarFamiliasShopee(asDb(cheia), { ...FORCA_TOTAL, pageLimit: 2 });
    expect(p1.nextAfterAnchorId).toBe('b');

    const curta = dbCom({ ancorasS1: ['a'], produtos: ancorasDeConta(['a']) });
    const p2 = await buscarFamiliasShopee(asDb(curta), { ...FORCA_TOTAL, pageLimit: 2 });
    expect(p2.nextAfterAnchorId).toBeNull();
  });

  it('22 · força-total inclui uma âncora SEM estoque nenhum (o coalesce antigo a deixava passar)', async () => {
    const db = dbCom({ ancorasS1: ['sem-estoque'], produtos: ancorasDeConta(['sem-estoque']) });

    const { rows } = await buscarFamiliasShopee(asDb(db), FORCA_TOTAL);

    expect(rows.map((r) => r.anchorId)).toEqual(['sem-estoque']);
    expect(naoNulo(rows[0], 'linha 0').anchor.estoque).toBeNull();
  });
});

describe('a projeção — em lotes, nunca uma pipeline por página', () => {
  const doze = idsDeAncora(12);

  it('23 · REGRESSÃO: 12 âncoras são projetadas em lotes de FAMILIAS_POR_PROJECAO', async () => {
    // One 250-family pipeline is ~2 minutes on production (~65 ms per variation
    // child) and Firestore kills a pipeline at 60 s, so no batch may carry more
    // than the measured bound, however large the page.
    const db = dbCom({ ancorasS1: doze, produtos: ancorasDeConta(doze) });

    const { rows } = await buscarFamiliasShopee(asDb(db), { ...FORCA_TOTAL, pageLimit: 50 });

    expect(FAMILIAS_POR_PROJECAO).toBe(5);
    expect(lotesProjetados(db)).toEqual([doze.slice(0, 5), doze.slice(5, 10), doze.slice(10)]);
    expect(rows.map((r) => r.anchorId)).toEqual(doze);
  });

  it('24 · no máximo PROJECOES_EM_PARALELO lotes em voo ao mesmo tempo', async () => {
    // Two batches more than the width, so the pool must hold some back.
    const muitas = idsDeAncora(FAMILIAS_POR_PROJECAO * (PROJECOES_EM_PARALELO + 2));
    const db = new FakeDb();
    const base = catalogo({ ancorasS1: muitas, produtos: ancorasDeConta(muitas) });
    let emVoo = 0;
    let pico = 0;
    db.responder = async (stages) => {
      if (!stages.some((s) => s.stage === 'define')) return base(stages);
      emVoo += 1;
      pico = Math.max(pico, emVoo);
      await new Promise((resolve) => setImmediate(resolve));
      emVoo -= 1;
      return base(stages);
    };

    const { rows } = await buscarFamiliasShopee(asDb(db), {
      ...FORCA_TOTAL,
      pageLimit: muitas.length,
    });

    expect(rows).toHaveLength(muitas.length);
    expect(pico).toBe(PROJECOES_EM_PARALELO);
  });

  it('25 · as linhas voltam na ordem das âncoras, mesmo quando um lote termina antes do anterior', async () => {
    const db = new FakeDb();
    const base = catalogo({ ancorasS1: doze, produtos: ancorasDeConta(doze) });
    db.responder = async (stages) => {
      const fonte = naoNulo(stages[0], 'fonte');
      const primeiroLote =
        fonte.stage === 'documents' && (fonte.args[0] as string[])[0] === 'produtos/a000';
      // The FIRST batch answers last: two extra turns of the event loop.
      if (stages.some((s) => s.stage === 'define') && primeiroLote) {
        await new Promise((resolve) => setImmediate(resolve));
        await new Promise((resolve) => setImmediate(resolve));
      }
      return base(stages);
    };

    const { rows } = await buscarFamiliasShopee(asDb(db), { ...FORCA_TOTAL, pageLimit: 50 });

    expect(rows.map((r) => r.anchorId)).toEqual(doze);
  });

  it('26 · cada lote é a árvore documentada documents → define → sort → select(S6)', async () => {
    const db = dbCom({ ancorasS1: ['a1'], produtos: ancorasDeConta(['a1']) });

    await buscarFamiliasShopee(asDb(db), FORCA_TOTAL);

    expect(execucao(db, 1)).toEqual(projecao(['a1']));
  });

  it('27 · as DUAS sondas de link não carregam where algum (C-p)', async () => {
    const db = dbCom({ ancorasS1: ['a1'], produtos: ancorasDeConta(['a1']) });

    await buscarFamiliasShopee(asDb(db), FORCA_TOTAL);

    const links = (selectDaProjecao(db).args as ArgDeSelect[]).find((a) => a.name === 'links');
    // No `where` (C-p) — but a `sort` on the key, which keeps each probe inside
    // its parent on production (spec 38).
    expect(links?.of?.stages?.map((s) => s.stage)).toEqual(['subcollection', 'sort', 'select']);
    expect(sondaVarLinks(db)?.of?.stages?.map((s) => s.stage)).toEqual([
      'subcollection',
      'sort',
      'select',
    ]);
  });

  it('28 · a projeção S6 é exatamente esta lista de campos, nesta ordem', async () => {
    const db = dbCom({ ancorasS1: ['a1'], produtos: ancorasDeConta(['a1']) });

    await buscarFamiliasShopee(asDb(db), FORCA_TOTAL);

    const nomes = (selectDaProjecao(db).args as Array<string | { name?: string }>).map((a) =>
      typeof a === 'string' ? a : (a.name ?? '?'),
    );
    expect(nomes).toEqual([
      'anchorId',
      'ehKit',
      'ehKitVirtual',
      'publicado',
      'componentesKit',
      'integracoesComProduto',
      'timestamp',
      'estoque',
      'componentEstoques',
      'links',
      'children',
    ]);
  });

  it('29 · o link do MODELO projeta produtoShopeeOuterRef — dois prodshopee não trocam modelos', async () => {
    const db = dbCom({ ancorasS1: ['a1'], produtos: ancorasDeConta(['a1']) });

    await buscarFamiliasShopee(asDb(db), FORCA_TOTAL);

    expect(sondaVarLinks(db)?.of?.stages?.[2]).toEqual({
      stage: 'select',
      args: [
        'contaVariacaoShopeeOuterRef',
        'produtoShopeeOuterRef',
        'model_id',
        'tier_index',
        'model_status',
        'modeloAusenteEm',
        alias('varLinkDocId', docId(f('__name__'))),
      ],
    });
  });

  it('30 · varLinks é projetado para TODO filho — nunca uma lista ausente (para o planner)', async () => {
    const db = dbCom({ ancorasS1: ['a1'], produtos: ancorasDeConta(['a1']) });

    await buscarFamiliasShopee(asDb(db), FORCA_TOTAL);

    const filhos = (selectDaProjecao(db).args as ArgDeSelect[]).find((a) => a.name === 'children');
    const nomes = ((filhos?.of?.stages?.[3]?.args ?? []) as Array<string | { name?: string }>).map(
      (a) => (typeof a === 'string' ? a : (a.name ?? '?')),
    );
    // `sem-modelos` vs the no-model `model_id: 0` write is a DATA distinction the
    // planner cannot make if this projection ever goes missing — it would read an
    // absent list as "this listing has no models" and write the simple-item shape.
    expect(nomes).toEqual([
      'childId',
      'ehKit',
      'ehKitVirtual',
      'publicado',
      'componentesKit',
      'timestamp',
      'estoque',
      'componentEstoques',
      'varLinks',
    ]);
  });

  it('31 · PAR: as duas codificações de depositoOuterRef são O MESMO depósito no join', async () => {
    const db = dbCom({ ancorasS1: ['a1'], produtos: ancorasDeConta(['a1']) });

    await buscarFamiliasShopee(asDb(db), FORCA_TOTAL);

    expect(whereDoEstoqueProprio(db)).toEqual(depOr);
  });

  it('32 · QUASE-IGUAL: outro id de depósito produz outro predicado no join', async () => {
    const db = dbCom({ ancorasS1: ['a1'], produtos: ancorasDeConta(['a1']) });

    await buscarFamiliasShopee(asDb(db), { ...FORCA_TOTAL, depositoId: 'dep-2' });

    expect(whereDoEstoqueProprio(db)).not.toEqual(depOr);
    expect(whereDoEstoqueProprio(db)).toEqual(
      OR(
        eq(f('depositoOuterRef'), 'documents/depositos/dep-2'),
        eq(f('depositoOuterRef'), 'depositos/dep-2'),
      ),
    );
  });
});

describe('buscarFamiliasShopee — mapeamento das linhas', () => {
  it('33 · mapeia a linha projetada: membros coagidos, filhos ordenados, lixo filtrado', async () => {
    const db = dbCom({
      estoquesAlterados: [estoqueDe('prod-1')],
      produtos: {
        'prod-1': {
          ...ANCORA,
          linha: {
            ehKit: true,
            ehKitVirtual: 'sim',
            publicado: true,
            componentesKit: { 'comp-1': { quantidade: 2 } },
            integracoesComProduto: [CONTA, 42, 'int-2'],
            timestamp: 1_700_000_000_000,
            estoque: { estoqueDocId: 'e1', quantidade: 9, quantidadeReservada: 1 },
            componentEstoques: [{ parentId: 'comp-1', quantidade: 4 }, 'lixo', null],
            links: [{ linkDocId: 'l1', item_id: 2500139861 }, 7, ['x']],
            children: [
              { childId: 'prod-z', varLinks: [{ model_id: 2000458802, varLinkDocId: 'v1' }, null] },
              { childId: 'prod-a', varLinks: 'nao-e-lista' },
              { childId: '', varLinks: [] },
              'nao-e-objeto',
            ],
          },
        },
      },
    });

    const { rows } = await buscarFamiliasShopee(asDb(db), ARGS);

    expect(rows).toHaveLength(1);
    const linha = naoNulo(rows[0], 'linha 0');
    expect(linha.anchorId).toBe('prod-1');
    expect(linha.anchor.ehKit).toBe(true);
    // Coerced with `=== true`: a truthy STRING is not a boolean true.
    expect(linha.anchor.ehKitVirtual).toBe(false);
    expect(linha.anchor.timestampMs).toBe(1_700_000_000_000);
    expect(linha.anchor.estoque).toEqual({
      estoqueDocId: 'e1',
      quantidade: 9,
      quantidadeReservada: 1,
    });
    expect(linha.anchor.componentEstoques).toEqual([{ parentId: 'comp-1', quantidade: 4 }]);
    expect(linha.integracoesComProduto).toEqual([CONTA, 'int-2']);
    expect(linha.links).toEqual([{ linkDocId: 'l1', item_id: 2500139861 }]);
    // Children sorted by produtoId (output determinism); the id-less one is gone.
    expect(linha.children.map((c) => c.produtoId)).toEqual(['prod-a', 'prod-z']);
    expect(naoNulo(linha.children[0], 'filho 0').varLinks).toEqual([]);
    expect(naoNulo(linha.children[1], 'filho 1').varLinks).toEqual([
      { model_id: 2000458802, varLinkDocId: 'v1' },
    ]);
  });

  it('34 · uma linha projetada sem anchorId legível é descartada, não derruba a página', async () => {
    const db = new FakeDb();
    const base = catalogo({
      estoquesAlterados: [estoqueDe('prod-1')],
      produtos: { 'prod-1': ANCORA },
    });
    db.responder = (stages) =>
      stages.some((s) => s.stage === 'define')
        ? ([{ anchorId: '' }, null, ...base(stages), { naoTem: true }] as unknown as DocData[])
        : base(stages);

    const { rows } = await buscarFamiliasShopee(asDb(db), ARGS);

    expect(rows.map((r) => r.anchorId)).toEqual(['prod-1']);
  });

  it('35 · campos ausentes leem como o valor neutro (publicado false, estoque null)', async () => {
    const db = dbCom({ estoquesAlterados: [estoqueDe('prod-1')], produtos: { 'prod-1': ANCORA } });

    const { rows } = await buscarFamiliasShopee(asDb(db), ARGS);

    const linha = naoNulo(rows[0], 'linha 0');
    expect(linha.anchor).toEqual({
      produtoId: 'prod-1',
      ehKit: false,
      ehKitVirtual: false,
      publicado: false,
      componentesKit: null,
      timestampMs: null,
      estoque: null,
      componentEstoques: [],
    });
    expect(linha.links).toEqual([]);
    expect(linha.children).toEqual([]);
    expect(linha.integracoesComProduto).toEqual([]);
  });
});

describe('buscarFamiliasShopeePorIds — o empurrão manual', () => {
  it('36 · usa documents() como estágio FONTE, com a MESMA projeção S6 e sem janela', async () => {
    const db = new FakeDb();
    db.queuePipelinePage([{ anchorId: 'prod-1' }]);

    await buscarFamiliasShopeePorIds(asDb(db), {
      integracaoId: CONTA,
      depositoId: DEPOSITO_ID,
      produtoIds: ['prod-1', 'prod-2'],
    });

    expect(db.pipelineExecutions).toHaveLength(1);
    expect(execucao(db, 0)).toEqual([
      { stage: 'documents', args: [['produtos/prod-1', 'produtos/prod-2']] },
      {
        stage: 'define',
        args: [alias('anchorId', docId(f('__name__'))), kitKeysDef('anchorKitKeys')],
      },
      { stage: 'sort', args: [asc('__name__')] },
      { stage: 'select', args: projecaoS6() },
    ]);
  });

  it('37 · NENHUM termo de âncora e NENHUM addFields — é força-envio por definição', async () => {
    const db = new FakeDb();
    db.queuePipelinePage([]);

    await buscarFamiliasShopeePorIds(asDb(db), {
      integracaoId: CONTA,
      depositoId: DEPOSITO_ID,
      produtoIds: ['prod-1'],
    });

    const estagios = execucao(db, 0).map((s) => s.stage);
    expect(estagios).not.toContain('addFields');
    expect(estagios).not.toContain('where');
    expect(estagios).not.toContain('collection');
  });

  it('38 · DEDUPLICA os ids — documents() exige uma lista sem repetição', async () => {
    const db = new FakeDb();
    db.queuePipelinePage([]);

    await buscarFamiliasShopeePorIds(asDb(db), {
      integracaoId: CONTA,
      depositoId: DEPOSITO_ID,
      produtoIds: ['prod-1', 'prod-2', 'prod-1'],
    });

    expect(estagio(db, 0, 0)).toEqual({
      stage: 'documents',
      args: [['produtos/prod-1', 'produtos/prod-2']],
    });
  });

  it('39 · RECUSA uma lista vazia em vez de deixar uma fonte de coleção varrer tudo', async () => {
    const db = new FakeDb();

    await expect(
      buscarFamiliasShopeePorIds(asDb(db), {
        integracaoId: CONTA,
        depositoId: DEPOSITO_ID,
        produtoIds: [],
      }),
    ).rejects.toThrow('produtoIds vazio');
    expect(db.pipelineExecutions).toHaveLength(0);
  });

  it('40 · um documento inexistente simplesmente não volta — a linha some, sem erro', async () => {
    // `documents()` silently omits a missing document; the caller reports the
    // requested anchor that came back with no row.
    const db = new FakeDb();
    db.queuePipelinePage([{ anchorId: 'prod-1' }]);

    const rows = await buscarFamiliasShopeePorIds(asDb(db), {
      integracaoId: CONTA,
      depositoId: DEPOSITO_ID,
      produtoIds: ['prod-1', 'prod-sumido'],
    });

    expect(rows.map((r) => r.anchorId)).toEqual(['prod-1']);
  });
});

describe('buscarMovimentosDaJanela — a pré-passagem do ledger', () => {
  const ARGS_MOV = { desdeMs: DESDE_MS, depositoId: DEPOSITO_ID };
  const DEP_REF = `documents/depositos/${DEPOSITO_ID}`;

  it('41 · UMA execução: where → aggregate agrupado, com o contador de falha-aberta', async () => {
    const db = new FakeDb();
    db.queuePipelinePage([{ parentId: 'prod-1', depositoOuterRef: DEP_REF, dq: -2, dr: 0 }]);

    await buscarMovimentosDaJanela(asDb(db), ARGS_MOV);

    expect(db.pipelineExecutions).toHaveLength(1);
    expect(execucao(db, 0)).toEqual([
      { stage: 'collectionGroup', args: ['historicoEstoque'] },
      { stage: 'where', args: [AND(gte(f('timestamp'), DESDE_MS), depOr)] },
      {
        stage: 'aggregate',
        args: [
          {
            accumulators: [
              alias('dq', sumOf('movimento')),
              alias('dr', sumOf('movimentoReservada')),
              alias('nDesconhecido', countIfOf(notOf(existsOf('movimento')))),
            ],
            groups: ['parentId', 'depositoOuterRef'],
          },
        ],
      },
    ]);
  });

  it('42 · PAR: os dois grupos de UM mesmo par são ACUMULADOS, nunca sobrescritos', async () => {
    // The filter accepts both encodings but the aggregate groups on the RAW
    // value, so one pair can come back as two groups. A `set` would drop
    // whichever arrived first and reconstruct a confidently wrong `anterior`.
    const db = new FakeDb();
    db.queuePipelinePage([
      { parentId: 'prod-1', depositoOuterRef: DEP_REF, dq: -2, dr: 1, nDesconhecido: 0 },
      {
        parentId: 'prod-1',
        depositoOuterRef: `depositos/${DEPOSITO_ID}`,
        dq: -5,
        dr: 2,
        nDesconhecido: 0,
      },
    ]);

    const movimentos = await buscarMovimentosDaJanela(asDb(db), ARGS_MOV);

    expect(movimentos.size).toBe(1);
    expect(movimentos.get(chaveMovimento('prod-1', DEPOSITO_ID))).toEqual({
      dq: -7,
      dr: 3,
      desconhecido: false,
    });
  });

  it('43 · QUASE-IGUAL: dois produtos DIFERENTES no mesmo depósito ficam separados', async () => {
    const db = new FakeDb();
    db.queuePipelinePage([
      { parentId: 'prod-1', depositoOuterRef: DEP_REF, dq: -2, dr: 1, nDesconhecido: 0 },
      {
        parentId: 'prod-2',
        depositoOuterRef: `depositos/${DEPOSITO_ID}`,
        dq: -5,
        dr: 2,
        nDesconhecido: 0,
      },
    ]);

    const movimentos = await buscarMovimentosDaJanela(asDb(db), ARGS_MOV);

    expect(movimentos.size).toBe(2);
    expect(movimentos.get(chaveMovimento('prod-1', DEPOSITO_ID))?.dq).toBe(-2);
    expect(movimentos.get(chaveMovimento('prod-2', DEPOSITO_ID))?.dq).toBe(-5);
  });

  it('44 · nDesconhecido > 0 marca o par como desconhecido — mesmo chegando ANTES do grupo legível', async () => {
    // ⚠️ The ORDER is the whole test. The unknown group arrives FIRST and a
    // readable one follows, so a reducer that SETS instead of OR-ing loses the
    // flag — and a lost flag is the fail-CLOSED direction: the pair would read
    // as a known movement, `anterior` would be reconstructed from a sum that
    // silently skipped rows, and the policy would SKIP a real change. Shopee's
    // aggregate documents no group ordering, so both arrival orders are live.
    const db = new FakeDb();
    db.queuePipelinePage([
      { parentId: 'prod-1', depositoOuterRef: DEP_REF, dq: 0, dr: 0, nDesconhecido: 4 },
      {
        parentId: 'prod-1',
        depositoOuterRef: `depositos/${DEPOSITO_ID}`,
        dq: -2,
        dr: 0,
        nDesconhecido: 0,
      },
      { parentId: 'prod-2', depositoOuterRef: DEP_REF, dq: -4, dr: 0, nDesconhecido: 0 },
    ]);

    const movimentos = await buscarMovimentosDaJanela(asDb(db), ARGS_MOV);

    expect(movimentos.get(chaveMovimento('prod-1', DEPOSITO_ID))?.desconhecido).toBe(true);
    expect(movimentos.get(chaveMovimento('prod-2', DEPOSITO_ID))?.desconhecido).toBe(false);
  });

  it('45 · a chave é o depósito do ARGUMENTO, então qualquer codificação guardada mapeia igual', async () => {
    const db = new FakeDb();
    db.queuePipelinePage([
      { parentId: 'prod-1', depositoOuterRef: `depositos/${DEPOSITO_ID}`, dq: 3, dr: 0 },
    ]);

    const movimentos = await buscarMovimentosDaJanela(asDb(db), ARGS_MOV);

    expect(movimentos.get(chaveMovimento('prod-1', DEPOSITO_ID))).toEqual({
      dq: 3,
      dr: 0,
      desconhecido: false,
    });
  });

  it('46 · linhas sem parentId usável somem, e somas ilegíveis leem 0 (nunca NaN)', async () => {
    const db = new FakeDb();
    db.queuePipelinePage([
      { parentId: null, depositoOuterRef: DEP_REF, dq: 9, dr: 9 },
      { parentId: '', depositoOuterRef: DEP_REF, dq: 9, dr: 9 },
      'nao-e-objeto',
      { parentId: 'prod-1', depositoOuterRef: DEP_REF, dq: 'x', dr: undefined },
    ] as unknown as Record<string, unknown>[]);

    const movimentos = await buscarMovimentosDaJanela(asDb(db), ARGS_MOV);

    expect(movimentos.size).toBe(1);
    expect(movimentos.get(chaveMovimento('prod-1', DEPOSITO_ID))).toEqual({
      dq: 0,
      dr: 0,
      desconhecido: false,
    });
  });

  it('47 · uma janela sem movimento devolve um mapa vazio (nada mudou)', async () => {
    const db = new FakeDb();
    db.queuePipelinePage([]);
    expect((await buscarMovimentosDaJanela(asDb(db), ARGS_MOV)).size).toBe(0);
  });

  it('48 · o predicado de depósito do ledger é O MESMO objeto de predicado do join', async () => {
    // The template declares this disjunction TWICE — once in the joins, once in
    // the ledger — and asserts in a comment that the two agree. This is that
    // claim as a structural fact instead: both call sites are compared against
    // each other, so a change to one that is not a change to the other reds
    // here. The failure it prevents is silent and fails CLOSED: a bare-form
    // `depositoOuterRef` stops matching ONE reader, the window then sees no
    // movement for that pair, and the send policy skips a real change.
    const db = new FakeDb();
    db.queuePipelinePage([]);
    await buscarFamiliasShopeePorIds(asDb(db), {
      integracaoId: CONTA,
      depositoId: DEPOSITO_ID,
      produtoIds: ['prod-1'],
    });
    db.queuePipelinePage([]);
    await buscarMovimentosDaJanela(asDb(db), ARGS_MOV);

    const doJoin = whereDoEstoqueProprio(db);
    const doLedger = (estagio(db, 1, 1).args[0] as { xs: unknown[] }).xs[1];

    expect(doJoin).toEqual(doLedger);
    // …and it really is the shared fold, not two independently-correct copies
    // that happen to agree on THIS depósito id.
    expect(doJoin).toEqual(depOr);
  });
});

// ⚠️ A noite de 2026-12-17. Uma sonda `subcollection()` que projeta campos e não
// tem `where` foi servida em produção pelo índice-chave COLLECTION_GROUP
// `(__name__)` com faixa ILIMITADA e o pai como filtro residual: `prodshopee`
// 1.686 linhas / 151 unidades de leitura por âncora, `variashopee` 15.647 linhas
// / 1.113 por FILHO. `sort(__name__ ASC)` faz o planner usar o gêmeo de escopo
// COLLECTION, limitado à partição (1 e 3 unidades; as mesmas linhas). Nada falha
// sem ele — as linhas são idênticas —, então esta spec percorre todas as sondas
// que os dois leitores montam.
describe('sondas de subcoleção ficam dentro do pai (2026-12-17)', () => {
  it('38 · toda sonda sem where ordena por __name__ ASC antes do select — varredura E empurrão manual', async () => {
    const varredura = dbCom({
      estoquesAlterados: [estoqueDe('filho-1')],
      produtos: { 'filho-1': filhoDe('ancora-1'), 'ancora-1': ANCORA },
    });
    await buscarFamiliasShopee(asDb(varredura), ARGS);
    const manual = new FakeDb();
    manual.queuePipelinePage([{ anchorId: 'prod-1' }]);
    await buscarFamiliasShopeePorIds(asDb(manual), {
      integracaoId: CONTA,
      depositoId: DEPOSITO_ID,
      produtoIds: ['prod-1'],
    });

    type Sonda = { caminho: string; estagios: RecordedStage[] };
    const coletar = (v: unknown, saida: Sonda[]): Sonda[] => {
      if (Array.isArray(v)) {
        v.forEach((x) => coletar(x, saida));
        return saida;
      }
      if (v == null || typeof v !== 'object') return saida;
      const o = v as Record<string, unknown>;
      const estagios = o.stages as RecordedStage[] | undefined;
      if (
        (o.kind === 'arraySubquery' || o.kind === 'scalarSubquery') &&
        Array.isArray(estagios) &&
        estagios[0]?.stage === 'subcollection'
      ) {
        saida.push({ caminho: String(estagios[0].args[0]), estagios });
      }
      Object.values(o).forEach((x) => coletar(x, saida));
      return saida;
    };

    for (const db of [varredura, manual]) {
      const semWhere = coletar(db.pipelineExecutions, []).filter(
        (s) => !s.estagios.some((e) => e.stage === 'where'),
      );
      // Não-vácua: alcançou a sonda do pai E a aninhada no subquery dos filhos.
      expect(semWhere.map((s) => s.caminho).sort()).toEqual(['prodshopee', 'variashopee']);
      for (const s of semWhere) {
        const select = s.estagios.findIndex((e) => e.stage === 'select');
        const sort = s.estagios.findIndex(
          (e) => e.stage === 'sort' && JSON.stringify(e.args) === JSON.stringify([asc('__name__')]),
        );
        expect({ sonda: s.caminho, ordenadaAntesDoSelect: sort > 0 && sort < select }).toEqual({
          sonda: s.caminho,
          ordenadaAntesDoSelect: true,
        });
      }
    }
  });
});
