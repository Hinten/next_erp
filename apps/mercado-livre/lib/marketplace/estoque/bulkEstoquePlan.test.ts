import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Firestore } from 'firebase-admin/firestore';

// Mock the admin Pipelines subpath with tagged-object builders (the
// firestore-pipelines skill pattern): the pipeline is NEVER executed in unit
// tests — assertions target the stages/expressions the code builds, via a fake
// `db.pipeline()` chain below. Chainable methods live on prototypes so
// `toEqual` structural assertions see only the tag data.
const { mockPipelinesExports, FakeChain, Expr } = vi.hoisted(() => {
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
    arrayContainsAny(values: unknown): Expr {
      return new Expr({ kind: 'arrayContainsAny', l: this, values });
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

  // One recorder for every pipeline shape: `db.pipeline()` chains carry an
  // executor (canned pages); embedded subqueries (`subcollection(...)` and
  // nested `db.pipeline()` chains) are terminated by the to*Expression()
  // calls, freezing their recorded stages into a tagged expression.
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
     * The by-ids SOURCE stage (`fetchStockFamiliesByIds`) — a batch KEY read.
     * Refs are recorded by PATH: an admin `DocumentReference` carries a live
     * Firestore handle, so a structural `toEqual` on the raw object would
     * compare the client rather than the query.
     */
    documents(refs: ReadonlyArray<{ refPath?: string; path?: string; id?: string }>): this {
      return this.push('documents', [refs.map((r) => r.refPath ?? r.path ?? r.id ?? String(r))]);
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
    unnest(selectable: unknown, indexField?: unknown): this {
      return this.push(
        'unnest',
        indexField === undefined ? [selectable] : [selectable, indexField],
      );
    }
    distinct(...groups: unknown[]): this {
      return this.push('distinct', groups);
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
    arrayConcat: (...xs: unknown[]) => new Expr({ kind: 'arrayConcat', xs }),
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

  // `Expr` leaves the hoisted scope for ONE reader: the S1 ⇔ classifier binding
  // below tells a recorded expression from a literal operand by `instanceof`.
  return { mockPipelinesExports, FakeChain, Expr };
});

vi.mock('@google-cloud/firestore/pipelines', () => mockPipelinesExports);

import { ESTADO_PUBLICACAO_ML } from '@delfrance/schemas';

import {
  ESTOQUE_MIN,
  FAMILIES_PER_PROJECTION,
  KEYS_PER_HEADER_READ,
  PROJECTIONS_IN_FLIGHT,
  type FamilyChild,
  type FamilyMember,
  MERCADO_LIVRE_STOCK_SEND_QUEUE,
  PAUSE_REENQUEUE_JITTER_MAX_S,
  type RawVarLinkRow,
  STOCK_KIT_VIRTUAL_SKIP_FLAG_ENV,
  STOCK_MULTIORIGEM_FLAG_ENV,
  STOCK_SYNC_FLAG_ENV,
  STOCK_TASK_ENCODED_BODY_BUDGET_BYTES,
  STOCK_TASK_ENCODED_BODY_WARN_BYTES,
  TAG_MULTIWAREHOUSE,
  TAG_WAREHOUSE_MANAGEMENT,
  type StockFamilyRow,
  anchorPageLimit,
  buildSendTasks,
  concurrentDispatches,
  cursorMaxLookbackHours,
  dailyWindowHours,
  deveEnviarFamilia,
  dispatchesPerSecond,
  disponivelByProdutoIdFrom,
  envFlag,
  envInt,
  estoqueMax,
  fetchMovimentosDaJanela,
  fetchStockFamilies,
  fetchStockFamiliesByIds,
  incrementalWindowMin,
  isStockSyncEnabled,
  kitIncluiEstoqueProprio,
  limiarEstoqueAlto,
  maxPauseReenqueues,
  maxTasksPerSweep,
  podeEnviarEstoque,
  pularKitVirtual,
  quantidadeDoMembro,
  quantidadeParaEnvio,
  quantidadesDaFamilia,
  resolverModoEstoque,
  ratePauseMin,
  stockTaskEncodedBodyBytes,
  quantidadesAnteriores,
  chaveMovimento,
  windowOverlapSec,
  stockVerifyDelayMs,
} from './bulkEstoquePlan';
import { classificarLinkNaoEnumerado } from '../anuncios/linksNaoEnumerados';

/* ------------------------------ fake Firestore ----------------------------- */
// THE query never runs in unit tests: `db.pipeline()` answers from a queue of
// pre-canned pages while recording every execution's stage list; the only
// classic surface needed is `collection().doc()` (the keyset cursor ref built
// through produtoCollection.docRef), which returns a plain tagged object so
// the stage-tree assertions stay structural.

type DocData = Record<string, unknown>;

type RecordedStage = { stage: string; args: unknown[] };

class FakeDb {
  readonly pipelineExecutions: RecordedStage[][] = [];
  private readonly pipelinePages: DocData[][] = [];
  /**
   * Answers each execution from its RECORDED stages when set (the discovery
   * runs several reads per page, some of them concurrently, so a FIFO of pages
   * cannot say which read gets which answer); the queue otherwise.
   */
  responder: ((stages: RecordedStage[]) => DocData[] | Promise<DocData[]>) | null = null;

  queuePipelinePage(rows: DocData[]): void {
    this.pipelinePages.push(rows);
  }

  pipeline(): InstanceType<typeof FakeChain> {
    return new FakeChain(async (stages) => {
      this.pipelineExecutions.push(stages);
      const rows =
        this.responder != null ? await this.responder(stages) : (this.pipelinePages.shift() ?? []);
      return { results: rows.map((d) => ({ data: () => d })) };
    });
  }

  collection(path: string): { doc: (id: string) => { refPath: string } } {
    return { doc: (id: string) => ({ refPath: `${path}/${id}` }) };
  }
}

function asDb(db: FakeDb | Record<string, unknown>): Firestore {
  return db as unknown as Firestore;
}

/* --------------------------------- helpers --------------------------------- */

const DEPOSITO_ID = 'DEP';
const CONTA = 'conta-A';
const FROM_MS = Date.parse('2026-07-24T10:00:00.000Z');
const T1 = Date.parse('2026-07-24T10:05:00.000Z');
const T2 = Date.parse('2026-07-24T10:10:00.000Z');
const T4 = Date.parse('2026-07-24T10:20:00.000Z');

/** Every env var the tests mutate — cleared after each test. */
const TOUCHED_ENV = [
  STOCK_SYNC_FLAG_ENV,
  'MERCADO_LIVRE_STOCK_INCREMENTAL_WINDOW_MIN',
  'MERCADO_LIVRE_STOCK_LIMIAR_ALTO',
  'MERCADO_LIVRE_STOCK_MAX',
  'MERCADO_LIVRE_STOCK_KIT_INCLUI_PROPRIO',
  'MERCADO_LIVRE_STOCK_ANCHOR_PAGE_LIMIT',
  'MERCADO_LIVRE_STOCK_RATE_PAUSE_MIN',
  'ESTOQUE_PLAN_TEST_INT',
  'ESTOQUE_PLAN_TEST_FLAG',
  STOCK_MULTIORIGEM_FLAG_ENV,
  STOCK_KIT_VIRTUAL_SKIP_FLAG_ENV,
];

const PARENT_LINK_REF = 'documents/produtos/PROD/produtoMercadoLivre/link1';
const PARENT_LINK_REF2 = 'documents/produtos/PROD/produtoMercadoLivre/link2';

/* Expected-tree builders (plain objects — the mock Exprs compare structurally). */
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

/** Both accepted depósito *OuterRef forms — the shared `depMatch` predicate. */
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

// Both kit joins are guarded: empty-IN semantics for equalAny are
// undocumented, so a `conditional` short-circuits the empty-key-list
// (non-kit, dominant) path — array fallback `[]`, scalar fallback null.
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

// ARRAY join, no limit(1): a produto can hold SEVERAL live listings on ONE
// conta and every one receives stock (functions.dart:275-282).
const linkSub = () => ({
  kind: 'arraySubquery',
  stages: [
    { stage: 'subcollection', args: ['produtoMercadoLivre'] },
    {
      stage: 'where',
      args: [
        OR(
          eq(f('contaOuterRef'), `documents/integracao/${CONTA}`),
          eq(f('contaOuterRef'), `integracao/${CONTA}`),
        ),
      ],
    },
    {
      stage: 'select',
      args: [
        'id',
        'estado',
        'status',
        'sub_status',
        'isUserProductModel',
        'userProductId',
        alias('linkDocId', docId(f('__name__'))),
      ],
    },
  ],
});

const childrenSub = () => ({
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
        alias('varLinks', {
          kind: 'arraySubquery',
          stages: [
            { stage: 'subcollection', args: ['variacaoMercadoLivre'] },
            // Keeps the probe partition-bounded on production — see the
            // "subcollection probes stay inside their parent" spec.
            { stage: 'sort', args: [asc('__name__')] },
            {
              stage: 'select',
              // `status`/`sub_status` ride along for the UP branch's per-MEMBER gate:
              // under User Products a member is its own ML item, and the parent's
              // folded status ranks `closed` LAST, so the family can read `active`
              // while one member is gone. `userProductId` is the #706 send unit,
              // and `varLinkDocId` is where its lazy stamp lands.
              args: [
                'itemId',
                'estado',
                'id',
                'produtoMercadoLivreOuterRef',
                'status',
                'sub_status',
                'userProductId',
                alias('varLinkDocId', docId(f('__name__'))),
              ],
            },
          ],
        }),
      ],
    },
  ],
});

/**
 * THE query's S1 base terms (page 1 of a fresh sweep).
 *
 * ⚠️ EXACTLY two terms since #1087 — no `eq(f('publicado'), true)`. This list is
 * the ONLY thing standing between a re-added term and a silent regression on
 * BOTH axes: the row assertions elsewhere in this file stay green with the term
 * back in place (they seed published anchors), and Firestore Enterprise does not
 * throw on a missing index — it full-scans and bills the bytes, and the
 * four-field `produtos(paiId, publicado, integracoesComProduto, __name__)`
 * composite that used to serve it has been DELETED (a prefix must be
 * contiguous). Re-adding the term therefore costs money and coverage at once,
 * with nothing red. Same guard as `precoPlan.test.ts`'s "EXACTLY the two terms
 * its index declares".
 */
const s1Terms = () => [eq(f('paiId'), null), contains(f('integracoesComProduto'), CONTA)];
const s1Page1 = () => AND(...s1Terms());
const s1After = (anchorId: string) =>
  AND(
    ...s1Terms(),
    gt(f('__name__'), { kind: 'constant', v: { refPath: `produtos/${anchorId}` } }),
  );

/** The S6 projection's select list — the ONE list both fetchers select with. */
const projectionSelect = () => [
  alias('anchorId', vr('anchorId')),
  'ehKit',
  'ehKitVirtual',
  'publicado',
  'componentesKit',
  'integracoesComProduto',
  'timestamp',
  alias('estoque', ownEstoqueSub()),
  alias('componentEstoques', compEstoquesSub('anchorKitKeys')),
  alias('links', linkSub()),
  alias('children', childrenSub()),
];

/** The recorded `documents()` argument for these produto ids. */
const paths = (ids: readonly string[]) => ids.map((id) => `produtos/${id}`);

/**
 * ONE projection batch: a `documents()` key read of the batch's anchors, the
 * plain define, sort, and THE S6 projection. There is no window term in it —
 * the window was answered before any family was projected.
 */
const projectionStages = (recordedPaths: readonly string[]): RecordedStage[] => [
  { stage: 'documents', args: [recordedPaths] },
  {
    stage: 'define',
    args: [alias('anchorId', docId(f('__name__'))), kitKeysDef('anchorKitKeys')],
  },
  { stage: 'sort', args: [asc('__name__')] },
  { stage: 'select', args: projectionSelect() },
];

/** The reconciliação tier's anchor page: the S1 scan, ids only. */
const forceAllStages = (s1: unknown, limit: number): RecordedStage[] => [
  { stage: 'collection', args: ['produtos'] },
  { stage: 'where', args: [s1] },
  { stage: 'sort', args: [asc('__name__')] },
  { stage: 'limit', args: [limit] },
  { stage: 'select', args: [alias('anchorId', docId(f('__name__')))] },
];

/** The window read: the moved estoques at this depósito, by collection group. */
const windowStages = (changedSinceMs: number): RecordedStage[] => [
  { stage: 'collectionGroup', args: ['estoques'] },
  {
    stage: 'where',
    args: [
      AND(
        inAny(f('depositoOuterRef'), [
          `documents/depositos/${DEPOSITO_ID}`,
          `depositos/${DEPOSITO_ID}`,
        ]),
        gt(f('ultimaModificacao'), changedSinceMs),
      ),
    ],
  },
  { stage: 'select', args: [alias('ref', f('__name__'))] },
];

/** A produto of the fake catalogue. An ABSENT `paiId` key is an absent field. */
interface FakeProduto {
  readonly paiId?: unknown;
  readonly integracoes?: readonly string[];
  /** Extra projected fields for this produto's family row. */
  readonly row?: DocData;
}

interface FakeCatalogue {
  /** The window range's answer: estoque refs (a path string, or any raw value). */
  readonly changedEstoques?: readonly unknown[];
  readonly produtos?: Readonly<Record<string, FakeProduto>>;
  /** The S1 anchor scan's answer, in order (sliced by the recorded `limit`). */
  readonly s1Anchors?: readonly string[];
}

function naoNulo<T>(value: T | null | undefined, what: string): T {
  if (value == null) throw new Error(`expected ${what}`);
  return value;
}

/**
 * The server's side of every discovery read, simulated over plain data and
 * routed by the read's SOURCE stage. It does not evaluate the window range —
 * `changedEstoques` IS the range's answer — but it does evaluate the S1
 * admission the way the server would (`paiId` present and null, the conta in
 * the array), so what the assertions see are the reader's own decisions.
 */
function responderFor(cat: FakeCatalogue): (stages: RecordedStage[]) => DocData[] {
  const produtos = cat.produtos ?? {};
  return (stages) => {
    const source = naoNulo(stages[0], 'source stage');
    if (source.stage === 'collectionGroup') {
      return (cat.changedEstoques ?? []).map((ref) =>
        typeof ref === 'string' ? { ref: { path: ref } } : { ref },
      );
    }
    if (source.stage === 'collection') {
      const limit = stages.find((s) => s.stage === 'limit')?.args[0] as number | undefined;
      return (cat.s1Anchors ?? []).slice(0, limit).map((anchorId) => ({ anchorId }));
    }
    if (source.stage !== 'documents') throw new Error(`unexpected source: ${source.stage}`);

    const ids = (source.args[0] as string[]).map((p) => p.replace(/^produtos\//, ''));
    const present = ids.filter((id) => produtos[id] !== undefined);
    const kinds = stages.map((s) => s.stage);
    if (kinds.includes('define')) {
      return present.map((id) => ({ anchorId: id, ...(produtos[id]?.row ?? {}) }));
    }
    if (kinds.includes('where')) {
      return present
        .filter((id) => {
          const p = naoNulo(produtos[id], id);
          return 'paiId' in p && p.paiId === null && (p.integracoes ?? []).includes(CONTA);
        })
        .map((anchorId) => ({ anchorId }));
    }
    return present.map((id) => {
      const p = naoNulo(produtos[id], id);
      return 'paiId' in p ? { produtoId: id, paiId: p.paiId } : { produtoId: id };
    });
  };
}

function dbWith(cat: FakeCatalogue): FakeDb {
  const db = new FakeDb();
  db.responder = responderFor(cat);
  return db;
}

const estoqueOf = (produtoId: string, estoqueId = 'e1') =>
  `produtos/${produtoId}/estoques/${estoqueId}`;

/** An anchor of this conta — `paiId: null`, the conta in the array. */
const ANCHOR: FakeProduto = { paiId: null, integracoes: [CONTA] };
const childOf = (paiId: string): FakeProduto => ({ paiId });
const anchorsCatalogue = (ids: readonly string[]) =>
  Object.fromEntries(ids.map((id) => [id, ANCHOR]));

/** Every projection batch the run executed, as the list of ids each one read. */
function projectedBatches(db: FakeDb): string[][] {
  return db.pipelineExecutions
    .filter((e) => e.some((s) => s.stage === 'define'))
    .map((e) =>
      (naoNulo(e[0], 'source').args[0] as string[]).map((p) => p.replace(/^produtos\//, '')),
    );
}

/** A fully-defaulted family member for the pure-reducer fixtures. */
function member(produtoId: string, extra: Partial<FamilyMember> = {}): FamilyMember {
  return {
    produtoId,
    ehKit: false,
    ehKitVirtual: false,
    publicado: true,
    componentesKit: null,
    timestampMs: null,
    estoque: null,
    componentEstoques: [],
    ...extra,
  };
}

function child(
  produtoId: string,
  varLinks: RawVarLinkRow[] = [],
  extra: Partial<FamilyMember> = {},
): FamilyChild {
  return { ...member(produtoId, extra), varLinks };
}

interface FamilyRowSpec {
  anchor?: Partial<FamilyMember>;
  integracoes?: string[];
  /** Each entry merges over the default listing; `[]` = conta has no listings. */
  links?: Array<Record<string, unknown>>;
  children?: FamilyChild[];
}

function familyRow(spec: FamilyRowSpec = {}): StockFamilyRow {
  return {
    anchorId: 'PROD',
    anchor: member('PROD', spec.anchor),
    integracoesComProduto: spec.integracoes ?? [CONTA],
    links: (spec.links ?? [{}]).map((link) => ({
      id: 'MLB111',
      estado: 'p',
      status: 'active',
      sub_status: null,
      isUserProductModel: false,
      linkDocId: 'link1',
      ...link,
    })),
    children: spec.children ?? [],
  };
}

function missingStockSnapshot(...produtoIds: string[]) {
  return {
    depositoId: DEPOSITO_ID,
    refs: produtoIds.map((produtoId) => ({ produtoId, estoqueDocId: null })),
  };
}

beforeEach(() => {
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  vi.spyOn(console, 'error').mockImplementation(() => {});
});

afterEach(() => {
  for (const k of TOUCHED_ENV) delete process.env[k];
  vi.restoreAllMocks();
});

/* ---------------------------------- tests ---------------------------------- */

describe('constants', () => {
  it('pure code constants keep their spec values', () => {
    expect(ESTOQUE_MIN).toBe(0);
    expect(PAUSE_REENQUEUE_JITTER_MAX_S).toBe(30);
    expect(STOCK_TASK_ENCODED_BODY_BUDGET_BYTES).toBe(80 * 1024);
    expect(STOCK_TASK_ENCODED_BODY_WARN_BYTES).toBe(64 * 1024);
    expect(MERCADO_LIVRE_STOCK_SEND_QUEUE).toBe('sendMercadoLivreStock');
    expect(STOCK_SYNC_FLAG_ENV).toBe('MERCADO_LIVRE_STOCK_SYNC_ENABLED');
    // #1087: the escape hatch is named for the SKIP, so `envFlag`'s "OFF unless
    // '1'" convention keeps OFF meaning the CORRECTED behaviour. A `SEND_…`
    // spelling would silently invert the default.
    expect(STOCK_KIT_VIRTUAL_SKIP_FLAG_ENV).toBe('MERCADO_LIVRE_STOCK_KIT_VIRTUAL_SKIP_ENABLED');
  });
});

describe('stockTaskEncodedBodyBytes', () => {
  it('measures the firebase-admin `{ data }` UTF-8 body after Base64 encoding', () => {
    const task = { produtoId: 'AÇÃO-📦', quantidade: 7 };
    const expected = Buffer.byteLength(
      Buffer.from(JSON.stringify({ data: task }), 'utf8').toString('base64'),
      'ascii',
    );
    expect(stockTaskEncodedBodyBytes(task)).toBe(expected);
  });

  it('pins the nearest representable payloads below and above the 80 KiB budget', () => {
    let low = 0;
    let high = STOCK_TASK_ENCODED_BODY_BUDGET_BYTES;
    while (low < high) {
      const mid = Math.ceil((low + high) / 2);
      if (
        stockTaskEncodedBodyBytes({ padding: 'x'.repeat(mid) }) <=
        STOCK_TASK_ENCODED_BODY_BUDGET_BYTES
      ) {
        low = mid;
      } else {
        high = mid - 1;
      }
    }
    expect(stockTaskEncodedBodyBytes({ padding: 'x'.repeat(low) })).toBeLessThanOrEqual(
      STOCK_TASK_ENCODED_BODY_BUDGET_BYTES,
    );
    expect(stockTaskEncodedBodyBytes({ padding: 'x'.repeat(low + 1) })).toBeGreaterThan(
      STOCK_TASK_ENCODED_BODY_BUDGET_BYTES,
    );
  });
});

describe('env helpers', () => {
  it('envInt: unset → fallback; valid override wins; read lazily at call time', () => {
    expect(envInt('ESTOQUE_PLAN_TEST_INT', 42)).toBe(42);
    process.env.ESTOQUE_PLAN_TEST_INT = '7';
    expect(envInt('ESTOQUE_PLAN_TEST_INT', 42)).toBe(7);
    process.env.ESTOQUE_PLAN_TEST_INT = '0';
    expect(envInt('ESTOQUE_PLAN_TEST_INT', 42)).toBe(0);
  });

  it('envInt: bad values (non-numeric, negative, fractional, blank) → fallback', () => {
    for (const bad of ['abc', '-3', '1.5', '', '  ']) {
      process.env.ESTOQUE_PLAN_TEST_INT = bad;
      expect(envInt('ESTOQUE_PLAN_TEST_INT', 42), `value ${JSON.stringify(bad)}`).toBe(42);
    }
  });

  it("envFlag: true only on exactly '1'", () => {
    expect(envFlag('ESTOQUE_PLAN_TEST_FLAG')).toBe(false);
    process.env.ESTOQUE_PLAN_TEST_FLAG = 'true';
    expect(envFlag('ESTOQUE_PLAN_TEST_FLAG')).toBe(false);
    process.env.ESTOQUE_PLAN_TEST_FLAG = '1';
    expect(envFlag('ESTOQUE_PLAN_TEST_FLAG')).toBe(true);
  });

  it('config getters expose the documented defaults', () => {
    expect(isStockSyncEnabled()).toBe(false);
    expect(incrementalWindowMin()).toBe(15);
    expect(windowOverlapSec()).toBe(20);
    expect(cursorMaxLookbackHours()).toBe(24);
    expect(dailyWindowHours()).toBe(24);
    expect(limiarEstoqueAlto()).toBe(100);
    expect(estoqueMax()).toBe(99999);
    expect(kitIncluiEstoqueProprio()).toBe(false);
    expect(anchorPageLimit()).toBe(250);
    expect(maxTasksPerSweep()).toBe(2000);
    expect(ratePauseMin()).toBe(5);
    expect(maxPauseReenqueues()).toBe(10);
    expect(dispatchesPerSecond()).toBe(2);
    // ONE, deliberately: ML reverts a write that lands while a sibling's is still
    // being processed, so two dispatches in flight lose writes behind a 200.
    expect(concurrentDispatches()).toBe(1);
    expect(stockVerifyDelayMs()).toBe(3_000);
  });

  it('getters re-read the env on every call (no module-load caching)', () => {
    expect(limiarEstoqueAlto()).toBe(100);
    process.env.MERCADO_LIVRE_STOCK_LIMIAR_ALTO = '9';
    expect(limiarEstoqueAlto()).toBe(9);
    process.env[STOCK_SYNC_FLAG_ENV] = '1';
    expect(isStockSyncEnabled()).toBe(true);
    process.env.MERCADO_LIVRE_STOCK_INCREMENTAL_WINDOW_MIN = '30';
    expect(incrementalWindowMin()).toBe(30);
    process.env.MERCADO_LIVRE_STOCK_RATE_PAUSE_MIN = '10';
    expect(ratePauseMin()).toBe(10);
  });
});

describe('podeEnviarEstoque — listing-status whitelist', () => {
  it('covers every documented status × sub_status plus unknown/null', () => {
    const cases: Array<{
      status: string | null | undefined;
      sub: string[] | null;
      enviar: boolean;
      desconhecido: boolean;
    }> = [
      { status: 'active', sub: null, enviar: true, desconhecido: false },
      { status: 'active', sub: [], enviar: true, desconhecido: false },
      { status: 'active', sub: ['whatever'], enviar: true, desconhecido: false },
      { status: 'paused', sub: ['out_of_stock'], enviar: true, desconhecido: false },
      { status: 'paused', sub: ['paused_by_seller'], enviar: false, desconhecido: false },
      {
        status: 'paused',
        sub: ['picture_downloading_pending'],
        enviar: false,
        desconhecido: false,
      },
      { status: 'paused', sub: null, enviar: false, desconhecido: false },
      { status: 'paused', sub: [], enviar: false, desconhecido: false },
      {
        status: 'paused',
        sub: ['paused_by_seller', 'out_of_stock'],
        enviar: true,
        desconhecido: false,
      },
      { status: 'under_review', sub: ['warning'], enviar: false, desconhecido: false },
      { status: 'under_review', sub: ['waiting_for_patch'], enviar: false, desconhecido: false },
      { status: 'under_review', sub: ['held'], enviar: false, desconhecido: false },
      {
        status: 'under_review',
        sub: ['pending_documentation'],
        enviar: false,
        desconhecido: false,
      },
      { status: 'under_review', sub: ['forbidden'], enviar: false, desconhecido: false },
      { status: 'closed', sub: ['expired'], enviar: false, desconhecido: false },
      { status: 'closed', sub: ['deleted'], enviar: false, desconhecido: false },
      { status: 'closed', sub: ['suspended'], enviar: false, desconhecido: false },
      { status: 'closed', sub: ['freezed'], enviar: false, desconhecido: false },
      // The whitelist is status-scoped: out_of_stock does NOT rescue non-paused.
      { status: 'closed', sub: ['out_of_stock'], enviar: false, desconhecido: false },
      { status: 'inactive', sub: null, enviar: false, desconhecido: false },
      { status: 'payment_required', sub: null, enviar: false, desconhecido: false },
      // Outside the documented set → desconhecido, never enviar.
      { status: 'some_future_status', sub: null, enviar: false, desconhecido: true },
      { status: 'some_future_status', sub: ['out_of_stock'], enviar: false, desconhecido: true },
      { status: null, sub: null, enviar: false, desconhecido: true },
      { status: undefined, sub: ['out_of_stock'], enviar: false, desconhecido: true },
    ];
    for (const c of cases) {
      expect(
        podeEnviarEstoque(c.status, c.sub),
        `status=${String(c.status)} sub=${JSON.stringify(c.sub)}`,
      ).toEqual({ enviar: c.enviar, desconhecido: c.desconhecido });
    }
  });

  // #780 — the contract that keeps the legacy arm confined to `buildSendTasks`.
  // Three of this gate's four callers hand it a LIVE `GET /items` response
  // (#781's send-time verification, the `items` re-arm in `itemsStatusSync`,
  // and the `reverificar-anuncio` route), and `MlItem.status` is
  // `z.string().nullable().optional()` — so a null CAN arrive from ML, meaning
  // "ML reported no status". Answering `enviar: true` there would let
  // `itemsStatusSync`'s `errorsToClear` re-arm a listing #781 had just latched,
  // restarting the very loop it closed. The legacy-doc question is asked in
  // `buildSendTasks` instead, where a null comes from a stored Flutter-written
  // link and means something else entirely.
  it('answers enviar:false for a null status — a live-ML null is NOT a legacy doc', () => {
    for (const status of [null, undefined]) {
      expect(podeEnviarEstoque(status, null), `status=${String(status)}`).toEqual({
        enviar: false,
        desconhecido: true,
      });
      // Not even out_of_stock rescues it: that sub_status is only meaningful
      // alongside `paused`, and here there is no status to scope it to.
      expect(podeEnviarEstoque(status, ['out_of_stock']), `status=${String(status)}`).toEqual({
        enviar: false,
        desconhecido: true,
      });
    }
  });
});

describe('quantidadeParaEnvio — kit math + clamps', () => {
  const base = {
    ehKit: false,
    ehKitVirtual: false,
    componentesKit: null,
    ownDisponivel: 0,
    disponivelByProdutoId: {},
  };

  // ---- #1087: a virtual kit is an ORDINARY kit on this wire ------------------
  //
  // ⚠️ TWO CONTROLS, and the known-BAD one is the whole point. Asserting only
  // that the escape hatch still refuses proves nothing — that path already
  // worked. The default path is the one that was broken: the sweep refused to
  // send, so a virtual kit advertised its publish-time quantity for ever and
  // oversold. It must produce a NUMBER here, and specifically the component-min.
  const KIT_VIRTUAL = {
    ...base,
    ehKit: true,
    ehKitVirtual: true,
    componentesKit: {
      A: { quantidade: 1, limitarEstoque: true, timestamp: null },
      B: { quantidade: 1, limitarEstoque: true, timestamp: null },
    },
    ownDisponivel: 50,
    disponivelByProdutoId: { A: 5, B: 3 },
  };

  it('#1087 default (hatch OFF): a virtual kit takes the ORDINARY kit branch', () => {
    // known-BAD before #1087: this returned null and nothing was ever sent.
    // min(5/1, 3/1) = 3 — the component-min, NOT the produto's own 50.
    expect(quantidadeParaEnvio(KIT_VIRTUAL)).toBe(3);
    expect(quantidadeParaEnvio(KIT_VIRTUAL)).not.toBe(50);
    expect(quantidadeParaEnvio({ ...KIT_VIRTUAL, pularKitVirtual: false })).toBe(3);
  });

  it('#1087 escape hatch ON: the legacy refusal comes back, explicitly or via env', () => {
    // known-GOOD: turning the hatch on must restore the OLD answer exactly.
    expect(quantidadeParaEnvio({ ...KIT_VIRTUAL, pularKitVirtual: true })).toBeNull();
    process.env[STOCK_KIT_VIRTUAL_SKIP_FLAG_ENV] = '1';
    expect(pularKitVirtual()).toBe(true);
    expect(quantidadeParaEnvio(KIT_VIRTUAL)).toBeNull();
    // …and the explicit argument still wins over the env, like its sibling hook.
    expect(quantidadeParaEnvio({ ...KIT_VIRTUAL, pularKitVirtual: false })).toBe(3);
  });

  it('#1087 the hatch reads only the literal `1`, lazily', () => {
    expect(pularKitVirtual()).toBe(false); // unset ⇒ SEND, the corrected default
    for (const nope of ['', '0', 'true', 'yes', '11']) {
      process.env[STOCK_KIT_VIRTUAL_SKIP_FLAG_ENV] = nope;
      expect(pularKitVirtual(), `value=${nope}`).toBe(false);
    }
  });

  // ⚠️ THE NEAR-MISS. Removing the `return null` is only half the fix: the kit
  // branch keys on `ehKit || ehKitVirtual`, and keying it on `ehKit` alone
  // computes NO min and silently falls back to `ownDisponivel`. That produces a
  // WRONG NUMBER rather than a refusal, and nothing anywhere reports it — the
  // failure mode that is strictly worse than the bug being fixed. Publish has
  // always used the OR (`quantidadeParaPublicar`), so this is also the line that
  // keeps the two sides equal.
  it('#1087 near-miss: `ehKitVirtual` alone still constrains, without `ehKit`', () => {
    const semEhKit = { ...KIT_VIRTUAL, ehKit: false };
    expect(quantidadeParaEnvio(semEhKit)).toBe(3);
    expect(quantidadeParaEnvio(semEhKit)).not.toBe(50); // own stock — the silent wrong answer
  });

  it('#1087 a virtual kit with no constraining component falls back to own stock', () => {
    // Same rule as any other kit: a null min means nothing constrains it.
    expect(
      quantidadeParaEnvio({ ...KIT_VIRTUAL, componentesKit: null, disponivelByProdutoId: {} }),
    ).toBe(50);
  });

  it('non-kit: own disponivel floored', () => {
    expect(quantidadeParaEnvio({ ...base, ownDisponivel: 7.9 })).toBe(7);
  });

  it('non-kit: negative clamps to ESTOQUE_MIN (0)', () => {
    expect(quantidadeParaEnvio({ ...base, ownDisponivel: -3.2 })).toBe(0);
  });

  it('non-kit: clamps to the 99999 ceiling, env-overridable', () => {
    expect(quantidadeParaEnvio({ ...base, ownDisponivel: 250000 })).toBe(99999);
    process.env.MERCADO_LIVRE_STOCK_MAX = '500';
    expect(quantidadeParaEnvio({ ...base, ownDisponivel: 250000 })).toBe(500);
  });

  it('kit: min over constraining components of disponivel/quantidade', () => {
    expect(
      quantidadeParaEnvio({
        ...base,
        ehKit: true,
        componentesKit: {
          A: { quantidade: 2, limitarEstoque: true, timestamp: null },
          B: { quantidade: 3, limitarEstoque: true, timestamp: null },
        },
        ownDisponivel: 100,
        disponivelByProdutoId: { A: 10, B: 9 },
      }),
    ).toBe(3); // min(10/2 = 5, 9/3 = 3), own stock NOT added by default
  });

  it('kit: limitarEstoque:false components do not constrain', () => {
    expect(
      quantidadeParaEnvio({
        ...base,
        ehKit: true,
        componentesKit: {
          A: { quantidade: 1, limitarEstoque: false, timestamp: null },
          B: { quantidade: 2, limitarEstoque: true, timestamp: null },
        },
        ownDisponivel: 0,
        disponivelByProdutoId: { A: 0, B: 8 },
      }),
    ).toBe(4);
  });

  it('kit: a component with no resolvable disponivel counts as 0 (#238)', () => {
    expect(
      quantidadeParaEnvio({
        ...base,
        ehKit: true,
        componentesKit: {
          A: { quantidade: 2, limitarEstoque: true, timestamp: null },
          B: { quantidade: 1, limitarEstoque: true, timestamp: null },
        },
        ownDisponivel: 100,
        disponivelByProdutoId: { A: 10 }, // B missing → 0
      }),
    ).toBe(0);
  });

  it('kit: unconstrained (all limitarEstoque:false / empty map) falls back to own stock', () => {
    expect(
      quantidadeParaEnvio({
        ...base,
        ehKit: true,
        componentesKit: { A: { quantidade: 1, limitarEstoque: false, timestamp: null } },
        ownDisponivel: 6.7,
        disponivelByProdutoId: { A: 100 },
      }),
    ).toBe(6);
    expect(
      quantidadeParaEnvio({ ...base, ehKit: true, componentesKit: null, ownDisponivel: 6 }),
    ).toBe(6);
  });

  it('kit: fractional min floors (unrounded min, floored only at the end)', () => {
    expect(
      quantidadeParaEnvio({
        ...base,
        ehKit: true,
        componentesKit: { A: { quantidade: 3, limitarEstoque: true, timestamp: null } },
        ownDisponivel: 0,
        disponivelByProdutoId: { A: 10 },
      }),
    ).toBe(3); // 10/3 = 3.33…
  });

  it('kit: negative min clamps to 0', () => {
    expect(
      quantidadeParaEnvio({
        ...base,
        ehKit: true,
        componentesKit: { A: { quantidade: 1, limitarEstoque: true, timestamp: null } },
        ownDisponivel: 100,
        disponivelByProdutoId: { A: -5 },
      }),
    ).toBe(0);
  });

  it('kit own-stock hook: explicit option wins, env flag sets the default', () => {
    const args = {
      ...base,
      ehKit: true,
      componentesKit: { A: { quantidade: 2, limitarEstoque: true, timestamp: null } },
      ownDisponivel: 4,
      disponivelByProdutoId: { A: 10 },
    };
    expect(quantidadeParaEnvio(args)).toBe(5); // default OFF → min only
    expect(quantidadeParaEnvio({ ...args, incluirEstoqueProprioDoKit: true })).toBe(9);
    expect(quantidadeParaEnvio({ ...args, incluirEstoqueProprioDoKit: false })).toBe(5);
    process.env.MERCADO_LIVRE_STOCK_KIT_INCLUI_PROPRIO = '1';
    expect(quantidadeParaEnvio(args)).toBe(9); // env default ON
    expect(quantidadeParaEnvio({ ...args, incluirEstoqueProprioDoKit: false })).toBe(5);
  });
});

describe('fetchStockFamilies — window first, batched projection (the 60 s deadline)', () => {
  const FS_ARGS = {
    integracaoId: CONTA,
    depositoId: DEPOSITO_ID,
    changedSinceMs: FROM_MS,
  };

  it('a window tick asks the ESTOQUES first: ONE collection-group range, both encodings by equalAny', async () => {
    const db = dbWith({ changedEstoques: [] });

    await fetchStockFamilies(asDb(db), { ...FS_ARGS, pageLimit: 10 });

    expect(db.pipelineExecutions).toEqual([windowStages(FROM_MS)]);
  });

  it('REGRESSION (2026-12-16): a window tick never scans produtos and never aggregates per anchor', async () => {
    // The old shape ran every S1 anchor through two correlated MAX aggregates
    // before the window filter — ~96–128 s on the production conta, past
    // Firestore's 60 s pipeline deadline, so every tick died with
    // `14 UNAVAILABLE`. Nothing in a window tick may grow with the catalogue.
    const db = dbWith({
      changedEstoques: [estoqueOf('A'), estoqueOf('CH1')],
      produtos: { A: ANCHOR, CH1: childOf('A') },
    });

    await fetchStockFamilies(asDb(db), { ...FS_ARGS, pageLimit: 10 });

    const all = JSON.stringify(db.pipelineExecutions);
    expect(db.pipelineExecutions.map((e) => e[0]!.stage)).not.toContain('collection');
    expect(all).not.toContain('"addFields"');
    expect(all).not.toContain('maxOwn');
    expect(all).not.toContain('maxChildren');
    expect(all).not.toContain('"aggregate"');
  });

  it('a moved estoque resolves to its FAMILY: own → itself, child → its paiId; admitted by the S1 terms', async () => {
    const db = dbWith({
      changedEstoques: [
        estoqueOf('A'), // the anchor's own estoque
        estoqueOf('CH-B'), // a child's → anchor B
        estoqueOf('CH-B', 'e2'), // the same produto twice → read once
        estoqueOf('OFF'), // an anchor of ANOTHER conta → refused by S1
        estoqueOf('ORPHAN'), // paiId '' → resolves to nothing
        estoqueOf('GRAND'), // a grandchild → its paiId (a child) → refused by S1
        'depositos/DEP/estoques/x', // not under produtos → no produto at all
        { notARef: true },
      ],
      produtos: {
        A: ANCHOR,
        B: ANCHOR,
        'CH-B': childOf('B'),
        OFF: { paiId: null, integracoes: ['outra'] },
        ORPHAN: { paiId: '' },
        GRAND: childOf('CH-B'),
      },
    });

    const page = await fetchStockFamilies(asDb(db), { ...FS_ARGS, pageLimit: 10 });

    expect(page.rows.map((r) => r.anchorId)).toEqual(['A', 'B']);
    expect(page.nextAfterAnchorId).toBeNull();
    // (2) the header read, by key, of every DISTINCT changed produto, sorted.
    expect(db.pipelineExecutions[1]).toEqual([
      { stage: 'documents', args: [paths(['A', 'CH-B', 'GRAND', 'OFF', 'ORPHAN'])] },
      { stage: 'select', args: [alias('produtoId', docId(f('__name__'))), 'paiId'] },
    ]);
    // (3) the admission read: the candidates, by key, through EXACTLY the S1 terms.
    expect(db.pipelineExecutions[2]).toEqual([
      { stage: 'documents', args: [paths(['A', 'B', 'CH-B', 'OFF'])] },
      { stage: 'where', args: [s1Page1()] },
      { stage: 'select', args: [alias('anchorId', docId(f('__name__')))] },
    ]);
  });

  it(`header reads carry at most ${KEYS_PER_HEADER_READ} keys each`, async () => {
    const ids = Array.from(
      { length: KEYS_PER_HEADER_READ + 1 },
      (_, i) => `P${String(i).padStart(4, '0')}`,
    );
    const db = dbWith({
      changedEstoques: ids.map((id) => estoqueOf(id)),
      produtos: Object.fromEntries(ids.map((id) => [id, { paiId: '' }])),
    });

    await fetchStockFamilies(asDb(db), { ...FS_ARGS, pageLimit: 10 });

    const headerReads = db.pipelineExecutions.filter(
      (e) => e[0]!.stage === 'documents' && e.length === 2,
    );
    expect(headerReads.map((e) => (e[0]!.args[0] as string[]).length)).toEqual([
      KEYS_PER_HEADER_READ,
      1,
    ]);
  });

  it('an empty window reads nothing else and returns an empty, drained page', async () => {
    const db = dbWith({ changedEstoques: [] });

    const page = await fetchStockFamilies(asDb(db), { ...FS_ARGS, pageLimit: 10 });

    expect(page).toEqual({ rows: [], nextAfterAnchorId: null });
    expect(db.pipelineExecutions).toHaveLength(1);
  });

  it(`REGRESSION: the projection runs ${FAMILIES_PER_PROJECTION} families per pipeline, never one pipeline per page`, async () => {
    const anchors = ['A', 'B', 'C', 'D', 'E'];
    const db = dbWith({ s1Anchors: anchors, produtos: anchorsCatalogue(anchors) });

    const page = await fetchStockFamilies(asDb(db), {
      ...FS_ARGS,
      changedSinceMs: -1,
      pageLimit: 10,
    });

    expect(projectedBatches(db)).toEqual([['A', 'B'], ['C', 'D'], ['E']]);
    for (const exec of db.pipelineExecutions.slice(1)) {
      expect(exec).toEqual(projectionStages(naoNulo(exec[0], 'source').args[0] as string[]));
    }
    expect(page.rows.map((r) => r.anchorId)).toEqual(anchors);
  });

  it(`at most ${PROJECTIONS_IN_FLIGHT} projections are in flight, and rows come back in anchor order`, async () => {
    const anchors = Array.from({ length: 30 }, (_, i) => `A${String(i).padStart(2, '0')}`);
    const catalogue = responderFor({ s1Anchors: anchors, produtos: anchorsCatalogue(anchors) });
    let inFlight = 0;
    let peak = 0;
    const db = new FakeDb();
    db.responder = async (stages) => {
      const projection = stages.some((s) => s.stage === 'define');
      if (projection) {
        inFlight += 1;
        peak = Math.max(peak, inFlight);
      }
      // Later batches finish FIRST, so arrival order is reversed.
      const first = (naoNulo(stages[0], 'source').args[0] as string[])[0] ?? '';
      await new Promise((r) =>
        setTimeout(r, projection ? 60 - anchors.indexOf(first.replace('produtos/', '')) : 0),
      );
      if (projection) inFlight -= 1;
      return catalogue(stages);
    };

    const page = await fetchStockFamilies(asDb(db), {
      ...FS_ARGS,
      changedSinceMs: -1,
      pageLimit: 30,
    });

    expect(peak).toBe(PROJECTIONS_IN_FLIGHT);
    expect(page.rows.map((r) => r.anchorId)).toEqual(anchors);
  });

  it('force-all (changedSinceMs < 0): the S1 anchor page itself, ids only, sorted + limited', async () => {
    const db = dbWith({ s1Anchors: [] });

    await fetchStockFamilies(asDb(db), { ...FS_ARGS, changedSinceMs: -1, pageLimit: 10 });

    expect(db.pipelineExecutions).toEqual([forceAllStages(s1Page1(), 10)]);
  });

  it('force-all afterAnchorId (the fed-back cursor) adds the __name__ > docRef term to S1', async () => {
    const db = dbWith({ s1Anchors: [] });

    await fetchStockFamilies(asDb(db), {
      ...FS_ARGS,
      changedSinceMs: -1,
      pageLimit: 10,
      afterAnchorId: 'X',
    });

    expect(db.pipelineExecutions[0]).toEqual(forceAllStages(s1After('X'), 10));
  });

  it('a FULL force-all page returns the last anchor ASKED for — even when its family vanished', async () => {
    // `documents()` silently omits a deleted document; keying the cursor on the
    // ROWS would end a full page early and skip the rest of the backlog.
    const db = dbWith({ s1Anchors: ['A', 'B'], produtos: anchorsCatalogue(['A']) });

    const page = await fetchStockFamilies(asDb(db), {
      ...FS_ARGS,
      changedSinceMs: -1,
      pageLimit: 2,
    });

    expect(page.rows.map((r) => r.anchorId)).toEqual(['A']);
    expect(page.nextAfterAnchorId).toBe('B');
  });

  it('a SHORT force-all page returns nextAfterAnchorId null (backlog drained)', async () => {
    const db = dbWith({ s1Anchors: ['C'], produtos: anchorsCatalogue(['C']) });

    const page = await fetchStockFamilies(asDb(db), {
      ...FS_ARGS,
      changedSinceMs: -1,
      pageLimit: 2,
    });

    expect(page.rows.map((r) => r.anchorId)).toEqual(['C']);
    expect(page.nextAfterAnchorId).toBeNull();
  });

  it('the window pages its own anchor list by keyset: a full page, then the rest', async () => {
    const cat: FakeCatalogue = {
      changedEstoques: ['C', 'A', 'B'].map((id) => estoqueOf(id)),
      produtos: anchorsCatalogue(['A', 'B', 'C']),
    };

    const p1 = await fetchStockFamilies(asDb(dbWith(cat)), { ...FS_ARGS, pageLimit: 2 });
    const p2 = await fetchStockFamilies(asDb(dbWith(cat)), {
      ...FS_ARGS,
      pageLimit: 2,
      afterAnchorId: p1.nextAfterAnchorId,
    });

    expect(p1.rows.map((r) => r.anchorId)).toEqual(['A', 'B']);
    expect(p1.nextAfterAnchorId).toBe('B');
    expect(p2.rows.map((r) => r.anchorId)).toEqual(['C']);
    expect(p2.nextAfterAnchorId).toBeNull();
  });

  it('default page size comes from MERCADO_LIVRE_STOCK_ANCHOR_PAGE_LIMIT, lazily', async () => {
    process.env.MERCADO_LIVRE_STOCK_ANCHOR_PAGE_LIMIT = '3';
    const db = dbWith({ s1Anchors: [] });

    await fetchStockFamilies(asDb(db), { ...FS_ARGS, changedSinceMs: -1 });

    expect(db.pipelineExecutions[0]![3]).toEqual({ stage: 'limit', args: [3] });
  });

  // #1087 — the trapdoor guard. `publicado` stopped being a QUERY term and
  // stopped gating anything, but it must keep riding BOTH projections:
  // `coerceMember` reads an ABSENT field as `false`, and the manual push
  // annotates a sent row from it. Dropping it from `stockFamilyProjection`
  // would make every row silently claim the produto is oculto — with nothing
  // red, because no rung consults it any more.
  it('#1087: `publicado` still rides BOTH fetchers’ S6 projection — the same batched read', async () => {
    const sweepDb = dbWith({ s1Anchors: ['PROD'], produtos: anchorsCatalogue(['PROD']) });
    await fetchStockFamilies(asDb(sweepDb), { ...FS_ARGS, changedSinceMs: -1, pageLimit: 10 });

    const byIdsDb = dbWith({ produtos: anchorsCatalogue(['PROD']) });
    await fetchStockFamiliesByIds(asDb(byIdsDb), {
      integracaoId: CONTA,
      depositoId: DEPOSITO_ID,
      anchorIds: ['PROD'],
    });

    const projectionOf = (db: FakeDb) =>
      naoNulo(
        db.pipelineExecutions.find((e) => e.some((s) => s.stage === 'define')),
        'a projection execution',
      );

    expect(projectionOf(sweepDb).find((s) => s.stage === 'select')!.args).toContain('publicado');
    // …and the two projections are the SAME stage list, which is what keeps a
    // manual row and a sweep row byte-identical.
    expect(projectionOf(byIdsDb)).toEqual(projectionOf(sweepDb));
  });

  it('the manual push projects through the same batches, deduped', async () => {
    const db = dbWith({ produtos: anchorsCatalogue(['A', 'B', 'C']) });

    const rows = await fetchStockFamiliesByIds(asDb(db), {
      integracaoId: CONTA,
      depositoId: DEPOSITO_ID,
      anchorIds: ['A', 'B', 'A', 'C'],
    });

    expect(projectedBatches(db)).toEqual([['A', 'B'], ['C']]);
    expect(rows.map((r) => r.anchorId)).toEqual(['A', 'B', 'C']);
  });

  it('no pedidos subquery anywhere (the sales signal moved to the pre-pass)', async () => {
    const db = dbWith({
      changedEstoques: [estoqueOf('PROD')],
      produtos: anchorsCatalogue(['PROD']),
    });

    await fetchStockFamilies(asDb(db), { ...FS_ARGS, pageLimit: 10 });

    const all = JSON.stringify(db.pipelineExecutions);
    expect(all).not.toContain('pedidos');
    expect(all).not.toContain('temVenda30d');
    expect(all).not.toContain('childIds');
  });

  // ⚠️ The R$ 67 night (2026-12-17). A `subcollection()` probe that projects
  // fields and carries no `where` was served on production from the
  // COLLECTION_GROUP `(__name__)` key index with an UNBOUNDED range and the
  // parent as a residual filter — every variation link of the catalogue read
  // once per child (~2,445 read units each; 85,674 for one 35-child family).
  // `sort(__name__ ASC)` makes the planner take the COLLECTION-scope twin,
  // partition-bounded (205 read units for that family). Nothing fails without
  // it — the rows are identical — so this walks every probe both fetchers build.
  it('subcollection probes stay inside their parent: every where-less probe sorts by __name__ ASC', async () => {
    const sweepDb = dbWith({ s1Anchors: ['PROD'], produtos: anchorsCatalogue(['PROD']) });
    await fetchStockFamilies(asDb(sweepDb), { ...FS_ARGS, changedSinceMs: -1, pageLimit: 10 });
    const byIdsDb = dbWith({ produtos: anchorsCatalogue(['PROD']) });
    await fetchStockFamiliesByIds(asDb(byIdsDb), {
      integracaoId: CONTA,
      depositoId: DEPOSITO_ID,
      anchorIds: ['PROD'],
    });

    type Probe = { path: string; stages: RecordedStage[] };
    const probes: Probe[] = [];
    const walk = (v: unknown): void => {
      if (Array.isArray(v)) return v.forEach(walk);
      if (v == null || typeof v !== 'object') return;
      const o = v as Record<string, unknown>;
      const stages = o.stages as RecordedStage[] | undefined;
      if (
        (o.kind === 'arraySubquery' || o.kind === 'scalarSubquery') &&
        Array.isArray(stages) &&
        stages[0]?.stage === 'subcollection'
      ) {
        probes.push({ path: String(stages[0].args[0]), stages });
      }
      Object.values(o).forEach(walk);
    };

    for (const db of [sweepDb, byIdsDb]) {
      probes.length = 0;
      walk(db.pipelineExecutions);
      const semWhere = probes.filter((p) => !p.stages.some((s) => s.stage === 'where'));
      // Non-vacuous: the walk reached the nested children probe.
      expect(semWhere.map((p) => p.path)).toContain('variacaoMercadoLivre');
      for (const p of semWhere) {
        const select = p.stages.findIndex((s) => s.stage === 'select');
        const sort = p.stages.findIndex(
          (s) => s.stage === 'sort' && JSON.stringify(s.args) === JSON.stringify([asc('__name__')]),
        );
        expect({ probe: p.path, sortedByKeyBeforeSelect: sort > 0 && sort < select }).toEqual({
          probe: p.path,
          sortedByKeyBeforeSelect: true,
        });
      }
    }
  });

  it('maps projected rows: members coerced, children sorted, junk filtered', async () => {
    const db = dbWith({
      s1Anchors: ['PROD', 'PROD2'],
      produtos: {
        PROD: {
          ...ANCHOR,
          row: {
            ehKit: true,
            ehKitVirtual: false,
            publicado: true,
            componentesKit: { A: { quantidade: 2, limitarEstoque: true, timestamp: null } },
            integracoesComProduto: [CONTA, 42], // non-strings filtered out
            timestamp: T1,
            estoque: {
              estoqueDocId: 'legacy-anchor-auto-id',
              quantidade: 5,
              quantidadeReservada: 2,
              ultimaModificacao: T1,
            },
            componentEstoques: [
              {
                estoqueDocId: 'canonical-component-id',
                parentId: 'A',
                quantidade: 10,
                quantidadeReservada: 0,
                ultimaModificacao: T2,
              },
              'junk',
              null,
            ],
            links: [{ id: 'MLB111', linkDocId: 'link1' }, 'junk', null], // non-objects filtered
            children: [
              {
                childId: 'CH2',
                publicado: true,
                timestamp: T2,
                estoque: {
                  estoqueDocId: 'legacy-child-auto-id',
                  quantidade: 3,
                  quantidadeReservada: 1,
                },
                componentEstoques: [],
                varLinks: [
                  { itemId: 'MLB-CH2', produtoMercadoLivreOuterRef: PARENT_LINK_REF },
                  ['array-junk'], // arrays are objects — filtered explicitly
                ],
              },
              { childId: 'CH1', varLinks: 'junk' }, // legacy doc — defaults everywhere
              { childId: '', varLinks: [] }, // junk rows dropped
              'garbage',
            ],
          },
        },
        PROD2: ANCHOR, // minimal row → coerced defaults, joins absent
      },
    });

    const { rows } = await fetchStockFamilies(asDb(db), {
      ...FS_ARGS,
      changedSinceMs: -1,
      pageLimit: 10,
    });

    expect(rows).toEqual([
      {
        anchorId: 'PROD',
        anchor: {
          produtoId: 'PROD',
          ehKit: true,
          ehKitVirtual: false,
          publicado: true,
          componentesKit: { A: { quantidade: 2, limitarEstoque: true, timestamp: null } },
          timestampMs: T1,
          estoque: {
            estoqueDocId: 'legacy-anchor-auto-id',
            quantidade: 5,
            quantidadeReservada: 2,
            ultimaModificacao: T1,
          },
          componentEstoques: [
            {
              estoqueDocId: 'canonical-component-id',
              parentId: 'A',
              quantidade: 10,
              quantidadeReservada: 0,
              ultimaModificacao: T2,
            },
          ],
        },
        integracoesComProduto: [CONTA],
        links: [{ id: 'MLB111', linkDocId: 'link1' }],
        children: [
          {
            produtoId: 'CH1',
            ehKit: false,
            ehKitVirtual: false,
            publicado: false,
            componentesKit: null,
            timestampMs: null,
            estoque: null,
            componentEstoques: [],
            varLinks: [],
          },
          {
            produtoId: 'CH2',
            ehKit: false,
            ehKitVirtual: false,
            publicado: true,
            componentesKit: null,
            timestampMs: T2,
            estoque: {
              estoqueDocId: 'legacy-child-auto-id',
              quantidade: 3,
              quantidadeReservada: 1,
            },
            componentEstoques: [],
            varLinks: [{ itemId: 'MLB-CH2', produtoMercadoLivreOuterRef: PARENT_LINK_REF }],
          },
        ],
      },
      {
        anchorId: 'PROD2',
        anchor: {
          produtoId: 'PROD2',
          ehKit: false,
          ehKitVirtual: false,
          publicado: false,
          componentesKit: null,
          timestampMs: null,
          estoque: null,
          componentEstoques: [],
        },
        integracoesComProduto: [],
        links: [],
        children: [],
      },
    ]);
  });

  it('a projected row with no anchorId is skipped (defensive)', async () => {
    const db = new FakeDb();
    db.responder = (stages) =>
      stages.some((s) => s.stage === 'define') ? [{ publicado: true }] : [{ anchorId: 'A' }];

    const page = await fetchStockFamilies(asDb(db), {
      ...FS_ARGS,
      changedSinceMs: -1,
      pageLimit: 10,
    });

    expect(page.rows).toEqual([]);
  });
});

/**
 * #1200 — S1 ⇔ the link walk's classifier, BOUND.
 *
 * `anuncios/linksNaoEnumerados.classificarLinkNaoEnumerado` is S1 re-derived:
 * it is how the monthly audit (`estoque/auditoriaNaoEnumerados.ts`) decides
 * which produtos this query cannot see — and which of them it heals. The pair
 * used to be held together by a sentence: the classifier's own suite tests the
 * classifier alone, so it cannot notice S1 moving. This evaluates the S1
 * `where` that `fetchStockFamilies` actually RECORDED over the 24-document
 * matrix (`paiId` × `integracoesComProduto`) and asserts, per document,
 * `classifier === null ⇔ S1 matches`. A third S1 term, a `!= null` in the
 * classifier, or a soft `nonEmptyString` on `paiId` each red it.
 * `precoPlan.test.ts` binds the price anchor query to the same classifier over
 * the same matrix.
 *
 * The evaluator models exactly the expression kinds S1 uses, with pipeline
 * semantics: a field the document lacks is ABSENT, and `equal(ABSENT, null)` is
 * FALSE — like the classic `== null`, an absent field satisfies no equality. A
 * non-`Expr` operand is a literal. An `Expr` kind it has no semantics for
 * THROWS, so a new S1 shape has to extend it rather than slip past it.
 */
describe('S1 ⇔ classificarLinkNaoEnumerado — the binding (#1200)', () => {
  const AUSENTE = Symbol('ausente');

  function avaliar(expr: unknown, doc: DocData): unknown {
    if (!(expr instanceof Expr)) return expr; // a literal operand
    const e = expr as unknown as Record<string, unknown>;
    switch (e.kind) {
      case 'field': {
        const nome = e.name as string;
        return Object.prototype.hasOwnProperty.call(doc, nome) ? doc[nome] : AUSENTE;
      }
      case 'constant':
        return e.v;
      case 'and':
        return (e.xs as unknown[]).every((x) => avaliar(x, doc) === true);
      case 'equal': {
        const l = avaliar(e.l, doc);
        const r = avaliar(e.r, doc);
        return l !== AUSENTE && r !== AUSENTE && l === r;
      }
      case 'arrayContains': {
        const l = avaliar(e.l, doc);
        return Array.isArray(l) && l.includes(avaliar(e.v, doc));
      }
      default:
        throw new Error(`avaliar: Expr '${String(e.kind)}' sem semântica — estenda o avaliador`);
    }
  }

  const PAI_IDS: ReadonlyArray<readonly [string, unknown]> = [
    ['null', null],
    ["''", ''],
    ['ausente', AUSENTE],
    ["'X'", 'X'],
  ];
  const INTEGRACOES: ReadonlyArray<readonly [string, unknown]> = [
    ['[conta]', [CONTA]],
    ['[]', []],
    ['ausente', AUSENTE],
    ["['outra']", ['outra']],
    ['[1, null, conta]', [1, null, CONTA]],
    ["'nope'", 'nope'],
  ];
  const MATRIZ = PAI_IDS.flatMap(([pNome, paiId]) =>
    INTEGRACOES.map(([iNome, integracoes]) => {
      const doc: DocData = {};
      if (paiId !== AUSENTE) doc.paiId = paiId;
      if (integracoes !== AUSENTE) doc.integracoesComProduto = integracoes;
      return { caso: `paiId=${pNome} · integracoesComProduto=${iNome}`, doc };
    }),
  );

  /**
   * The S1 expression exactly as `fetchStockFamilies` handed it to the pipeline
   * — and it is handed over TWICE: the force-all page filters the anchor scan
   * with it, and the window tiers admit their candidates through it over a
   * `documents()` key read. Both are recorded, and they must be one expression,
   * or the two tiers would enumerate different catalogues.
   */
  async function s1Gravado(): Promise<unknown> {
    const forceAll = dbWith({ s1Anchors: [] });
    await fetchStockFamilies(asDb(forceAll), {
      integracaoId: CONTA,
      depositoId: DEPOSITO_ID,
      changedSinceMs: -1,
      pageLimit: 10,
    });
    const scan = forceAll.pipelineExecutions[0]!;
    expect(scan[0]).toEqual({ stage: 'collection', args: ['produtos'] });
    expect(scan[1]!.stage).toBe('where');

    const window = dbWith({ changedEstoques: [estoqueOf('A')], produtos: { A: ANCHOR } });
    await fetchStockFamilies(asDb(window), {
      integracaoId: CONTA,
      depositoId: DEPOSITO_ID,
      changedSinceMs: FROM_MS,
      pageLimit: 10,
    });
    const admission = naoNulo(
      window.pipelineExecutions.find((e) => e[0]!.stage === 'documents' && e[1]!.stage === 'where'),
      'the window admission read',
    );
    expect(admission[1]!.args[0]).toEqual(scan[1]!.args[0]);
    return scan[1]!.args[0];
  }

  it('the matrix is the full 4 × 6 cross product', () => {
    expect(MATRIZ).toHaveLength(24);
    expect(new Set(MATRIZ.map((m) => m.caso)).size).toBe(24);
  });

  it('classifier === null exactly where the RECORDED S1 matches — all 24 documents', async () => {
    const s1 = await s1Gravado();

    const divergentes = MATRIZ.flatMap(({ caso, doc }) => {
      const s1Casa = avaliar(s1, doc) === true;
      const codigo = classificarLinkNaoEnumerado(doc, CONTA);
      return s1Casa === (codigo === null)
        ? []
        : [`${caso}: S1 ${s1Casa ? 'casa' : 'não casa'}, classificador ${String(codigo)}`];
    });

    expect(divergentes).toEqual([]);
  });

  it('non-vacuous: S1 matches exactly the two documents a sweep enumerates', async () => {
    const s1 = await s1Gravado();

    expect(MATRIZ.filter(({ doc }) => avaliar(s1, doc) === true).map((m) => m.caso)).toEqual([
      'paiId=null · integracoesComProduto=[conta]',
      'paiId=null · integracoesComProduto=[1, null, conta]',
    ]);
  });

  it('the evaluator refuses an Expr kind it has no semantics for', () => {
    const naoModelado = (mockPipelinesExports.not as (b: unknown) => unknown)(true);

    expect(() => avaliar(naoModelado, {})).toThrow(/sem semântica/);
  });
});

describe('fetchMovimentosDaJanela — the uncorrelated ledger pre-pass', () => {
  const MOV_ARGS = { desdeMs: FROM_MS, depositoId: DEPOSITO_ID };
  const DEP_REF = `documents/depositos/${DEPOSITO_ID}`;

  it('single execution: the documented stage tree (where → grouped aggregate)', async () => {
    const db = new FakeDb();
    db.queuePipelinePage([{ parentId: 'A', depositoOuterRef: DEP_REF, dq: -2, dr: 0 }]);

    await fetchMovimentosDaJanela(asDb(db), MOV_ARGS);

    expect(db.pipelineExecutions).toHaveLength(1);
    expect(db.pipelineExecutions[0]).toEqual([
      { stage: 'collectionGroup', args: ['historicoEstoque'] },
      { stage: 'where', args: [AND(gte(f('timestamp'), FROM_MS), depOr)] },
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

  it('maps rows into a (produto, depósito)-keyed map', async () => {
    const db = new FakeDb();
    db.queuePipelinePage([
      { parentId: 'A', depositoOuterRef: DEP_REF, dq: -2, dr: 1 },
      { parentId: 'B', depositoOuterRef: DEP_REF, dq: 5, dr: 0 },
    ]);

    const movimentos = await fetchMovimentosDaJanela(asDb(db), MOV_ARGS);

    expect(movimentos.get(chaveMovimento('A', DEPOSITO_ID))).toEqual({
      dq: -2,
      dr: 1,
      desconhecido: false,
    });
    expect(movimentos.get(chaveMovimento('B', DEPOSITO_ID))).toEqual({
      dq: 5,
      dr: 0,
      desconhecido: false,
    });
    expect(movimentos.size).toBe(2);
  });

  it('keys on the ARG depósito, so either stored *OuterRef form maps the same', async () => {
    // Readers tolerate the bare form (outerRef.ts invariant); the aggregate is
    // already scoped to one depósito, so the echoed group value is irrelevant.
    const db = new FakeDb();
    db.queuePipelinePage([
      { parentId: 'A', depositoOuterRef: `depositos/${DEPOSITO_ID}`, dq: 3, dr: 0 },
    ]);

    const movimentos = await fetchMovimentosDaJanela(asDb(db), MOV_ARGS);

    expect(movimentos.get(chaveMovimento('A', DEPOSITO_ID))).toEqual({
      dq: 3,
      dr: 0,
      desconhecido: false,
    });
  });

  it('drops rows with no usable parentId, and reads junk sums as 0', async () => {
    const db = new FakeDb();
    db.queuePipelinePage([
      { parentId: null, depositoOuterRef: DEP_REF, dq: 9, dr: 9 },
      { parentId: '', depositoOuterRef: DEP_REF, dq: 9, dr: 9 },
      { parentId: 'A', depositoOuterRef: DEP_REF, dq: 'x', dr: undefined },
    ]);

    const movimentos = await fetchMovimentosDaJanela(asDb(db), MOV_ARGS);

    expect(movimentos.size).toBe(1);
    // A group that cannot be summed contributes nothing rather than a wrong
    // delta — `anterior` then equals `atual` for that pair, and the family is
    // judged on its other members.
    expect(movimentos.get(chaveMovimento('A', DEPOSITO_ID))).toEqual({
      dq: 0,
      dr: 0,
      desconhecido: false,
    });
  });

  it('ACCUMULATES the two *OuterRef encodings of one pair instead of overwriting', async () => {
    // The filter accepts both forms, but the aggregate groups by the RAW value,
    // so a produto whose rows carry a mix comes back as TWO groups. Overwriting
    // would drop one arm and reconstruct a confidently wrong `anterior`.
    const db = new FakeDb();
    db.queuePipelinePage([
      { parentId: 'A', depositoOuterRef: DEP_REF, dq: -2, dr: 1, nDesconhecido: 0 },
      {
        parentId: 'A',
        depositoOuterRef: `depositos/${DEPOSITO_ID}`,
        dq: -5,
        dr: 2,
        nDesconhecido: 0,
      },
    ]);

    const movimentos = await fetchMovimentosDaJanela(asDb(db), MOV_ARGS);

    expect(movimentos.size).toBe(1);
    expect(movimentos.get(chaveMovimento('A', DEPOSITO_ID))).toEqual({
      dq: -7,
      dr: 3,
      desconhecido: false,
    });
  });

  it('an unknown-movement group survives accumulation with the readable one', async () => {
    const db = new FakeDb();
    db.queuePipelinePage([
      { parentId: 'A', depositoOuterRef: DEP_REF, dq: -2, dr: 0, nDesconhecido: 0 },
      {
        parentId: 'A',
        depositoOuterRef: `depositos/${DEPOSITO_ID}`,
        dq: 0,
        dr: 0,
        nDesconhecido: 4,
      },
    ]);

    const movimentos = await fetchMovimentosDaJanela(asDb(db), MOV_ARGS);

    expect(movimentos.get(chaveMovimento('A', DEPOSITO_ID))?.desconhecido).toBe(true);
  });

  it('flags a group whose window holds a row with NO `movimento` key', async () => {
    // A legacy Flutter v1 row: `sum` skips it, so without this counter the
    // window would look like it moved nothing and the sweep would SKIP a real
    // movement. The migrated corpus is full of such v1 rows.
    const db = new FakeDb();
    db.queuePipelinePage([
      { parentId: 'A', depositoOuterRef: DEP_REF, dq: 0, dr: 0, nDesconhecido: 1 },
      { parentId: 'B', depositoOuterRef: DEP_REF, dq: -4, dr: 0, nDesconhecido: 0 },
    ]);

    const movimentos = await fetchMovimentosDaJanela(asDb(db), MOV_ARGS);

    expect(movimentos.get(chaveMovimento('A', DEPOSITO_ID))?.desconhecido).toBe(true);
    expect(movimentos.get(chaveMovimento('B', DEPOSITO_ID))?.desconhecido).toBe(false);
  });

  it('an empty window yields an empty map (no rows moved)', async () => {
    const db = new FakeDb();
    db.queuePipelinePage([]);
    expect((await fetchMovimentosDaJanela(asDb(db), MOV_ARGS)).size).toBe(0);
  });
});

describe('sweep-time quantities — pure reducers', () => {
  it('disponivelByProdutoIdFrom: keyed by parentId, disponivel math, junk skipped', () => {
    expect(
      disponivelByProdutoIdFrom([
        { parentId: 'A', quantidade: 10, quantidadeReservada: 3 },
        { parentId: 'B', quantidade: 5 }, // missing reservada → 0
        { parentId: '', quantidade: 1 }, // junk key skipped
        { quantidade: 2 }, // no parentId skipped
        { parentId: 'C', quantidade: 'x' }, // non-finite → 0
      ]),
    ).toEqual({ A: 7, B: 5, C: 0 });
  });

  it('quantidadeDoMembro: non-kit own disponivel (quantidade − reservada), floored', () => {
    expect(
      quantidadeDoMembro(member('P1', { estoque: { quantidade: 10, quantidadeReservada: 3 } })),
    ).toBe(7);
    expect(quantidadeDoMembro(member('P1', { estoque: { quantidade: 7.5 } }))).toBe(7);
  });

  it('quantidadeDoMembro: missing own estoque reads as 0', () => {
    expect(quantidadeDoMembro(member('P1'))).toBe(0);
  });

  /** A virtual kit constrained to 3 by two components at 5 and 3 (#1087). */
  const membroKitVirtual = () =>
    member('V1', {
      ehKit: true,
      ehKitVirtual: true,
      componentesKit: {
        A: { quantidade: 1, limitarEstoque: true, timestamp: null },
        B: { quantidade: 1, limitarEstoque: true, timestamp: null },
      },
      estoque: { quantidade: 50, quantidadeReservada: 0 },
      componentEstoques: [
        { parentId: 'A', quantidade: 5, quantidadeReservada: 0 },
        { parentId: 'B', quantidade: 3, quantidadeReservada: 0 },
      ],
    });

  it('quantidadeDoMembro: #1087 default — a virtual kit yields its component-min', () => {
    expect(quantidadeDoMembro(membroKitVirtual())).toBe(3);
  });

  it('quantidadeDoMembro: #1087 escape hatch ON → null (the legacy never-send)', () => {
    process.env[STOCK_KIT_VIRTUAL_SKIP_FLAG_ENV] = '1';
    expect(quantidadeDoMembro(membroKitVirtual())).toBeNull();
  });

  it('quantidadeDoMembro: kit min over the joined component rows; missing component = 0', () => {
    const kit = member('KIT', {
      ehKit: true,
      componentesKit: {
        A: { quantidade: 2, limitarEstoque: true, timestamp: null },
        B: { quantidade: 3, limitarEstoque: true, timestamp: null },
      },
      estoque: { quantidade: 5, quantidadeReservada: 1 },
      componentEstoques: [
        { parentId: 'A', quantidade: 10, quantidadeReservada: 0 },
        { parentId: 'B', quantidade: 9, quantidadeReservada: 0 },
      ],
    });
    expect(quantidadeDoMembro(kit)).toBe(3); // min(10/2, 9/3); own 4 NOT added by default

    // B's estoque row missing at this depósito → counts as 0 (#238).
    expect(
      quantidadeDoMembro({
        ...kit,
        componentEstoques: [{ parentId: 'A', quantidade: 10, quantidadeReservada: 0 }],
      }),
    ).toBe(0);
  });

  it('quantidadesDaFamilia: anchor + children keyed by produto id, virtuals INCLUDED', () => {
    // #1087: a virtual child is an ordinary member of the map now. With no
    // constraining component it falls back to its own stock, like any kit.
    const row = familyRow({
      anchor: { estoque: { quantidade: 7, quantidadeReservada: 0 } },
      children: [
        child('CH1', [], { estoque: { quantidade: 4, quantidadeReservada: 1 } }),
        child('CHV', [], { ehKit: true, ehKitVirtual: true, estoque: { quantidade: 9 } }),
      ],
    });
    expect(quantidadesDaFamilia(row)).toEqual(
      new Map([
        ['PROD', 7],
        ['CH1', 3],
        ['CHV', 9],
      ]),
    );
  });

  it('quantidadesDaFamilia: #1087 escape hatch ON → the virtual child is omitted again', () => {
    process.env[STOCK_KIT_VIRTUAL_SKIP_FLAG_ENV] = '1';
    const row = familyRow({
      anchor: { estoque: { quantidade: 7, quantidadeReservada: 0 } },
      children: [
        child('CH1', [], { estoque: { quantidade: 4, quantidadeReservada: 1 } }),
        child('CHV', [], { ehKit: true, ehKitVirtual: true, estoque: { quantidade: 9 } }),
      ],
    });
    expect(quantidadesDaFamilia(row)).toEqual(
      new Map([
        ['PROD', 7],
        ['CH1', 3],
      ]),
    );
  });
});

describe('quantidadesAnteriores + deveEnviarFamilia — the send policy (ADR 0014)', () => {
  const DEP = DEPOSITO_ID;
  const mov = (entries: Array<[string, number]>) =>
    new Map(
      entries.map(([id, dq]) => [chaveMovimento(id, DEP), { dq, dr: 0, desconhecido: false }]),
    );

  /**
   * A plain produto holding 10 − 2 = 8 available.
   *
   * ⚠️ The own estoque row carries **no `parentId`**, because `ownEstoque()`'s
   * `select` does not project one — this fixture mirrors the real projection.
   * It used to hand-write the field, which is precisely what hid #932: the
   * reconstruction was keying off a value production never returns.
   */
  const simples = () =>
    familyRow({
      anchor: { estoque: { quantidade: 10, quantidadeReservada: 2 } },
    });

  it('reconstructs a simple produto: anterior = atual − Σmovimento', () => {
    // atual disponivel = 8; the window took 3 out ⇒ it was 11.
    const anteriores = quantidadesAnteriores(simples(), DEP, mov([['PROD', -3]]));
    expect(anteriores.get('PROD')).toBe(11);
  });

  it('a pair that never moved reconstructs to its current value', () => {
    const anteriores = quantidadesAnteriores(simples(), DEP, new Map());
    expect(anteriores.get('PROD')).toBe(8);
    expect(deveEnviarFamilia(quantidadesDaFamilia(simples()), anteriores, true)).toBe(false);
  });

  it('undoes the RESERVA arm too (disponivel = quantidade − reservada)', () => {
    const anteriores = quantidadesAnteriores(
      simples(),
      DEP,
      new Map([[chaveMovimento('PROD', DEP), { dq: 0, dr: 2, desconhecido: false }]]),
    );
    // The window added 2 to the reservation, so disponivel used to be 8 + 2.
    expect(anteriores.get('PROD')).toBe(10);
  });

  it('⚠️ a reconstruction landing the reservation BELOW ZERO cannot invent stock (#931)', () => {
    // The window both added 3 units and added 3 to the reservation, so
    // `desfazerMovimento` synthesizes quantidadeReservada = 2 − 3 = −1. That
    // negative is legitimate — it is arithmetic, not a stored value — and this
    // is the sweep's one unfloored subtraction. `estoqueDisponivel` flooring it
    // downstream is the ONLY thing that keeps it harmless.
    const janela = new Map([[chaveMovimento('PROD', DEP), { dq: 3, dr: 3, desconhecido: false }]]);
    const anteriores = quantidadesAnteriores(simples(), DEP, janela);

    // Floored: (10−3) − max(0, −1) = 7. UNFLOORED it would be 7 − (−1) = 8 —
    // exactly `atual`, so the sweep would read "nothing changed" and SKIP a
    // movement that certainly happened. A silent skip is the one failure mode
    // ADR 0014 says this design cannot tolerate.
    expect(anteriores.get('PROD')).toBe(7);
    expect(deveEnviarFamilia(quantidadesDaFamilia(simples()), anteriores, true)).toBe(true);
  });

  it('#1087 a virtual kit lands the SAME way in `anteriores` under either hatch state', () => {
    // ⚠️ `kitNaoVerificavel` is consumed HERE as well as by the alarm, and
    // widening `componentesNaoResolvidos` to `ehKit || ehKitVirtual` made it
    // reachable for a virtual kit for the first time — so this is the second
    // path the escape hatch's "restores pre-#1087 byte-for-byte" claim rests on.
    // It was reasoned through in review; this RUNS it.
    //
    // The two routes to absence differ and the outcome must not: with the hatch
    // ON the member now exits early via `kitNaoVerificavel`, where before it
    // fell through and was dropped by `quantidadeDoMembro` returning null. Both
    // leave the key ABSENT, which `deveEnviarFamilia` reads as unknown ⇒ send.
    const virtualNaoVerificavel = () =>
      familyRow({
        children: [
          child('CHV', [], {
            ehKit: true,
            ehKitVirtual: true,
            componentesKit: { COMP: { quantidade: 1, limitarEstoque: true, timestamp: null } },
            estoque: { quantidade: 9, quantidadeReservada: 0 },
            componentEstoques: [],
          }),
        ],
      });

    const semHatch = quantidadesAnteriores(virtualNaoVerificavel(), DEP, new Map());
    process.env[STOCK_KIT_VIRTUAL_SKIP_FLAG_ENV] = '1';
    const comHatch = quantidadesAnteriores(virtualNaoVerificavel(), DEP, new Map());

    // Absent in BOTH — the anchor is all that reconstructs either way.
    expect(comHatch.has('CHV')).toBe(false);
    expect(semHatch.has('CHV')).toBe(false);
    expect([...comHatch]).toEqual([...semHatch]);
  });

  it('OMITS a member whose own movement is unknown, so the policy fails OPEN', () => {
    // A Flutter v1 row landed in this window: the sums cannot account for it,
    // so there is no honest `anterior`. Leaving the member out is what makes
    // `deveEnviarFamilia` send; a fallback to the current value would read as
    // "unchanged" and silently skip a real movement.
    const desconhecido = new Map([
      [chaveMovimento('PROD', DEP), { dq: 0, dr: 0, desconhecido: true }],
    ]);
    const anteriores = quantidadesAnteriores(simples(), DEP, desconhecido);
    expect(anteriores.has('PROD')).toBe(false);
    expect(deveEnviarFamilia(quantidadesDaFamilia(simples()), anteriores, true)).toBe(true);
  });

  it('OMITS a kit whose COMPONENT moved by an unknown amount', () => {
    // The kit's floor is computed from its components, so an unreadable
    // component movement makes the kit's own `anterior` unknowable too.
    const kitRow = familyRow({
      anchor: {
        ehKit: true,
        componentesKit: { COMP: { quantidade: 1, limitarEstoque: true, timestamp: null } },
        // No `parentId` on the own row — the real projection has none (#932).
        estoque: { quantidade: 0, quantidadeReservada: 0 },
        componentEstoques: [{ parentId: 'COMP', quantidade: 10, quantidadeReservada: 0 }],
      },
    });
    const desconhecido = new Map([
      [chaveMovimento('COMP', DEP), { dq: 0, dr: 0, desconhecido: true }],
    ]);
    expect(quantidadesAnteriores(kitRow, DEP, desconhecido).has('PROD')).toBe(false);
    expect(quantidadesAnteriores(kitRow, DEP, mov([['COMP', -1]])).has('PROD')).toBe(true);
  });

  it('⚠️ #932: an own-stock movement is reconstructed and SENT', () => {
    // The regression test for the silent skip. The fixture carries no
    // `parentId` on the own row (production projects none), so this passes ONLY
    // because the reconstruction keys by `member.produtoId`. Reading the row's
    // denorm instead makes `anterior === atual`, and every ordinary produto's
    // stock change is dropped on every tier.
    const atuais = quantidadesDaFamilia(simples());
    const anteriores = quantidadesAnteriores(simples(), DEP, mov([['PROD', -3]]));
    expect(atuais.get('PROD')).toBe(8);
    expect(anteriores.get('PROD')).toBe(11);
    expect(deveEnviarFamilia(atuais, anteriores, true)).toBe(true);
  });

  it('a COMPONENT row with no parentId is unresolvable → the kit SENDS its 0', () => {
    // The denorm is legal-null at rest (#238) and the component join is the one
    // consumer that keys on it. Such a row is invisible twice over: it resolves
    // to no `disponivel` (so the kit floors to 0) AND it cannot be attributed a
    // movement. Reconstructing would rebuild `anterior` from the same broken set
    // and read "unchanged" — so the member is OMITTED and the 0 goes out.
    const kitSemDenorm = familyRow({
      anchor: {
        ehKit: true,
        componentesKit: { COMP: { quantidade: 1, limitarEstoque: true, timestamp: null } },
        estoque: null,
        componentEstoques: [{ quantidade: 10, quantidadeReservada: 0 }],
      },
    });
    const atuais = quantidadesDaFamilia(kitSemDenorm);
    const anteriores = quantidadesAnteriores(kitSemDenorm, DEP, mov([['COMP', -3]]));
    expect(atuais.get('PROD')).toBe(0);
    expect(anteriores.has('PROD')).toBe(false);
    expect(deveEnviarFamilia(atuais, anteriores, true)).toBe(true);
  });

  it('THE #695 case: a component movement that does not change the kit floor', () => {
    // Kit of 1× C1 + 1× C2. C2 is abundant (10 000); C1 is the binding one.
    // A SIBLING kit sold, moving C2 by −1 — this kit's floor is unchanged.
    const kit = familyRow({
      anchor: {
        ehKit: true,
        componentesKit: {
          C1: { quantidade: 1, limitarEstoque: true, timestamp: null },
          C2: { quantidade: 1, limitarEstoque: true, timestamp: null },
        },
        estoque: null,
        componentEstoques: [
          { parentId: 'C1', quantidade: 15, quantidadeReservada: 0 },
          { parentId: 'C2', quantidade: 9_999, quantidadeReservada: 0 },
        ],
      },
    });
    const atuais = quantidadesDaFamilia(kit);
    const anteriores = quantidadesAnteriores(kit, DEP, mov([['C2', -1]]));

    expect(atuais.get('PROD')).toBe(15);
    expect(anteriores.get('PROD')).toBe(15); // min(15, 10 000) either way
    expect(deveEnviarFamilia(atuais, anteriores, true)).toBe(false);
    expect(deveEnviarFamilia(atuais, anteriores, false)).toBe(false); // daily too
  });

  /* ------------- #806 S12: an unverifiable kit publishes 0 ------------------ */

  it('⚠️ an UNVERIFIABLE kit sends 0 even though the ledger says nothing moved', () => {
    // The regression test for the masking, and the one most likely to be
    // "optimized" back into a skip. The kit declares a constraining component
    // that the join never returned (stale `componentesKitKeys`), so it floors to
    // 0 — and the reconstruction, run over the SAME broken component set, would
    // land on 0 too and call it unchanged. Skipping would leave whatever
    // quantity ML already holds; if that is positive, it oversells.
    const kit = familyRow({
      anchor: {
        ehKit: true,
        componentesKit: { COMP: { quantidade: 1, limitarEstoque: true, timestamp: null } },
        estoque: null,
        componentEstoques: [], // the denorm never named COMP, so nothing was fetched
      },
    });
    const atuais = quantidadesDaFamilia(kit);
    const anteriores = quantidadesAnteriores(kit, DEP, new Map()); // ledger: nothing moved

    expect(atuais.get('PROD')).toBe(0);
    expect(anteriores.has('PROD')).toBe(false); // omitted ⇒ unknown ⇒ sends
    expect(deveEnviarFamilia(atuais, anteriores, true)).toBe(true);
    expect(deveEnviarFamilia(atuais, anteriores, false)).toBe(true);
  });

  it('a kit whose component resolved to a real 0 still sends through the normal path', () => {
    // The legitimate out-of-stock case must survive the guard: the component IS
    // resolvable, it just holds nothing. Here the ledger explains the movement,
    // so `anterior` is real (1 before the −1) and the change is what triggers
    // the send — not the unverifiable arm.
    const kit = familyRow({
      anchor: {
        ehKit: true,
        componentesKit: { COMP: { quantidade: 1, limitarEstoque: true, timestamp: null } },
        estoque: null,
        componentEstoques: [{ parentId: 'COMP', quantidade: 0, quantidadeReservada: 0 }],
      },
    });
    const atuais = quantidadesDaFamilia(kit);
    const anteriores = quantidadesAnteriores(kit, DEP, mov([['COMP', -1]]));

    expect(atuais.get('PROD')).toBe(0);
    expect(anteriores.get('PROD')).toBe(1);
    expect(deveEnviarFamilia(atuais, anteriores, true)).toBe(true);
  });

  it('a kit constrained by NOTHING is not "unverifiable" — it falls back to own stock', () => {
    // Every entry is `limitarEstoque: false`, so `kitEstoqueDisponivel` returns
    // null and the kit publishes its OWN stock. There is no floor to verify, so
    // the guard must not fire and steal the family's normal change detection.
    const kit = familyRow({
      anchor: {
        ehKit: true,
        componentesKit: { COMP: { quantidade: 1, limitarEstoque: false, timestamp: null } },
        estoque: { quantidade: 4, quantidadeReservada: 0 },
        componentEstoques: [],
      },
    });
    const atuais = quantidadesDaFamilia(kit);
    const anteriores = quantidadesAnteriores(kit, DEP, new Map());

    expect(atuais.get('PROD')).toBe(4);
    expect(anteriores.get('PROD')).toBe(4); // reconstructed, not omitted
    expect(deveEnviarFamilia(atuais, anteriores, true)).toBe(false);
  });

  it('a PARTIALLY resolved kit is still verifiable — the min is knowable', () => {
    // One of two constraining components came back. The floor is min(0, 5) = 0
    // either way, so the quantity is derivable and the guard must not fire:
    // "unverifiable" means NOT ONE component resolved.
    const kit = familyRow({
      anchor: {
        ehKit: true,
        componentesKit: {
          C1: { quantidade: 1, limitarEstoque: true, timestamp: null },
          C2: { quantidade: 1, limitarEstoque: true, timestamp: null },
        },
        estoque: null,
        componentEstoques: [{ parentId: 'C1', quantidade: 5, quantidadeReservada: 0 }],
      },
    });
    const anteriores = quantidadesAnteriores(kit, DEP, new Map());
    expect(anteriores.get('PROD')).toBe(0); // present ⇒ reconstructed, not omitted
  });

  it('a component movement that DOES change the floor still sends', () => {
    const kit = familyRow({
      anchor: {
        ehKit: true,
        componentesKit: { C1: { quantidade: 1, limitarEstoque: true, timestamp: null } },
        estoque: null,
        componentEstoques: [{ parentId: 'C1', quantidade: 9, quantidadeReservada: 0 }],
      },
    });
    const atuais = quantidadesDaFamilia(kit);
    const anteriores = quantidadesAnteriores(kit, DEP, mov([['C1', -1]]));
    expect(atuais.get('PROD')).toBe(9);
    expect(anteriores.get('PROD')).toBe(10);
    expect(deveEnviarFamilia(atuais, anteriores, true)).toBe(true);
  });

  /* -------------------- the high-stock rule and its guard ------------------- */

  it('incremental: 200 → 199 waits for the daily pass; daily sends it', () => {
    const atuais = new Map([['PROD', 199]]);
    const anteriores = new Map([['PROD', 200]]);
    expect(deveEnviarFamilia(atuais, anteriores, true)).toBe(false);
    expect(deveEnviarFamilia(atuais, anteriores, false)).toBe(true);
  });

  it('the threshold is STRICT: landing exactly on it still sends', () => {
    // The rule is "skip while min(...) > LIMIAR", so a value equal to the
    // threshold is treated as inside the danger zone, not outside it.
    expect(deveEnviarFamilia(new Map([['PROD', 100]]), new Map([['PROD', 101]]), true)).toBe(true);
  });

  it('⚠️ 110 → 95 SENDS on the incremental tier — the crossing guard', () => {
    // This is why the rule is min(anterior, atual) and not `atual` alone:
    // gating on the current value would skip the movement that walks a listing
    // INTO the danger zone, and the next sale oversells.
    expect(deveEnviarFamilia(new Map([['PROD', 95]]), new Map([['PROD', 110]]), true)).toBe(true);
  });

  it('95 → 110 sends too — the guard is symmetric', () => {
    expect(deveEnviarFamilia(new Map([['PROD', 110]]), new Map([['PROD', 95]]), true)).toBe(true);
  });

  it('the threshold is env-tunable and read lazily', () => {
    const atuais = new Map([['PROD', 40]]);
    const anteriores = new Map([['PROD', 41]]);
    expect(deveEnviarFamilia(atuais, anteriores, true)).toBe(true); // 40 <= 100 ⇒ sends
    process.env.MERCADO_LIVRE_STOCK_LIMIAR_ALTO = '10';
    expect(deveEnviarFamilia(atuais, anteriores, true)).toBe(false); // now comfortably high
  });

  it('one LOW sibling justifies the whole send even when another is high', () => {
    const atuais = new Map([
      ['PROD', 999],
      ['CH1', 3],
    ]);
    const anteriores = new Map([
      ['PROD', 1000],
      ['CH1', 4],
    ]);
    expect(deveEnviarFamilia(atuais, anteriores, true)).toBe(true);
  });

  /* ------------------------------- fail open ------------------------------- */

  it('no reconstruction at all → send (first sweep after deploy)', () => {
    expect(deveEnviarFamilia(new Map([['PROD', 8]]), null, true)).toBe(true);
  });

  it('a member missing from the reconstruction → send (unknown, never skip)', () => {
    expect(deveEnviarFamilia(new Map([['PROD', 8]]), new Map(), true)).toBe(true);
  });

  it('nothing to send at all → skip', () => {
    expect(deveEnviarFamilia(new Map(), new Map(), true)).toBe(false);
  });
});

describe('buildSendTasks — decision ladder + task shapes', () => {
  const OPTS = {
    integracaoId: CONTA,
    depositoId: DEPOSITO_ID,
    sweepId: 'sweep-1',
    sweepComputedAtMs: T4,
  };
  const BASE_TASK = {
    integracaoId: CONTA,
    produtoId: 'PROD',
    linkDocId: 'link1',
    sweepId: 'sweep-1',
    sweepComputedAtMs: T4,
    reenqueues: 0,
    estoqueSnapshot: missingStockSnapshot('PROD'),
  };

  function run(row: StockFamilyRow, qty: ReadonlyMap<string, number> = new Map([['PROD', 7]])) {
    return buildSendTasks(row, qty, OPTS);
  }

  it('childless old model happy path → ONE item task carrying the anchor quantity', () => {
    expect(run(familyRow())).toEqual({
      tasks: [
        {
          ...BASE_TASK,
          kind: 'item',
          itemId: 'MLB111',
          variacaoProdutoId: null,
          variationId: null,
          userProductId: null,
          varLinkDocId: null,
          quantidade: 7,
          variations: null,
        },
      ],
      skips: [],
    });
  });

  it('paused + out_of_stock is enviável (ML auto-reactivates on qty > 0)', () => {
    const res = run(familyRow({ links: [{ status: 'paused', sub_status: ['out_of_stock'] }] }));
    expect(res.tasks).toHaveLength(1);
    expect(res.skips).toEqual([]);
  });

  it('⚠️ an unverifiable kit EMITS its 0 and is logged — it is never skipped', () => {
    // #806 S12 asked for a skip here; that is inverted on purpose (ADR 0014).
    // Publishing 0 pauses the listing, which ML undoes by itself on the next
    // positive quantity; skipping leaves a stale positive number selling stock
    // the ERP cannot account for, which nothing undoes.
    const errorSpy = vi.spyOn(console, 'error').mockClear();
    const kit = familyRow({
      anchor: {
        ehKit: true,
        componentesKit: { COMP: { quantidade: 1, limitarEstoque: true, timestamp: null } },
        estoque: null,
        componentEstoques: [],
      },
    });

    const res = run(kit, new Map([['PROD', 0]]));

    expect(res.skips).toEqual([]);
    expect(res.tasks).toEqual([
      {
        ...BASE_TASK,
        estoqueSnapshot: missingStockSnapshot('PROD', 'COMP'),
        kind: 'item',
        itemId: 'MLB111',
        variacaoProdutoId: null,
        variationId: null,
        userProductId: null,
        varLinkDocId: null,
        quantidade: 0,
        variations: null,
      },
    ]);
    // …and the stale denorm is named, since the 0 is legitimate but its cause
    // is a data defect nothing else surfaces.
    expect(errorSpy).toHaveBeenCalledTimes(1);
    expect(errorSpy.mock.calls[0]?.[1]).toMatchObject({
      produtoId: 'PROD',
      componentes: ['COMP'],
    });
  });

  it('conta with no listings (links: []) → single sem-link skip', () => {
    expect(run(familyRow({ links: [] }))).toEqual({
      tasks: [],
      skips: [{ produtoId: 'PROD', reason: 'sem-link' }],
    });
  });

  it('link without a doc id (defensive — server-projected) → sem-link', () => {
    expect(run(familyRow({ links: [{ linkDocId: null }] })).skips).toEqual([
      { produtoId: 'PROD', reason: 'sem-link' },
    ]);
  });

  it('link never published (id null) → sem-item-id', () => {
    expect(run(familyRow({ links: [{ id: null }] })).skips).toEqual([
      { produtoId: 'PROD', reason: 'sem-item-id', linkDocId: 'link1' },
    ]);
  });

  it("estado 'am' (mid-UP-migration, stamped by itemsStatusSync) → aguardando-migracao", () => {
    expect(run(familyRow({ links: [{ estado: 'am' }] })).skips).toEqual([
      { produtoId: 'PROD', reason: 'aguardando-migracao', itemId: 'MLB111', linkDocId: 'link1' },
    ]);
  });

  // #1226: ML REMOVED the listing. Distinct from every rung around it because
  // the remedy is distinct — no retry, no webhook, no "Reverificar" clears it;
  // an operator has to discard or delete the anúncio.
  it("estado 'rm' (removed by ML moderation) → anuncio-removido", () => {
    expect(
      run(
        familyRow({
          links: [{ estado: ESTADO_PUBLICACAO_ML.removidoPorModeracao }],
        }),
      ).skips,
    ).toEqual([
      { produtoId: 'PROD', reason: 'anuncio-removido', itemId: 'MLB111', linkDocId: 'link1' },
    ]);
  });

  it("estado 'rm' is its OWN reason, never status-nao-enviavel", () => {
    // The near-miss that matters. `under_review` is already refused by the
    // whitelist, so a rung placed BELOW it — or omitted entirely — still yields
    // a skip and still sends nothing: the row looks correct and the produto is
    // safe. What it loses is the only thing the operator can act on, because
    // `status-nao-enviavel`'s wording invites waiting for a state that will
    // never change. Assert the reason, not merely the absence of a task.
    const res = run(
      familyRow({
        links: [
          {
            estado: ESTADO_PUBLICACAO_ML.removidoPorModeracao,
            status: 'under_review',
            sub_status: ['forbidden'],
          },
        ],
      }),
    );
    expect(res.tasks).toEqual([]);
    expect(res.skips[0]?.reason).toBe('anuncio-removido');
  });

  it('a listing still under ordinary review keeps status-nao-enviavel (the rung is narrow)', () => {
    // The other half of the pair: `under_review` WITHOUT `forbidden` is savable,
    // so it must not inherit the terminal wording.
    const res = run(
      familyRow({ links: [{ estado: 'p', status: 'under_review', sub_status: ['held'] }] }),
    );
    expect(res.tasks).toEqual([]);
    expect(res.skips[0]?.reason).toBe('status-nao-enviavel');
  });

  // #781: the send handler stamps 'E' only after ML has CONFIRMED the anúncio is
  // healthy — i.e. it was our payload that was refused. Rebuilding that same
  // payload every tick just re-earns the rejection, 96×/day.
  it("estado 'E' (payload refused by a healthy anúncio) → anuncio-em-erro", () => {
    expect(run(familyRow({ links: [{ estado: 'E' }] })).skips).toEqual([
      { produtoId: 'PROD', reason: 'anuncio-em-erro', itemId: 'MLB111', linkDocId: 'link1' },
    ]);
  });

  it("estado 'E' is skipped even while ML still reports the listing active", () => {
    // The exact shape the bug produced: a latched estado next to a status the
    // whitelist happily sends to. Before the rung, this row rebuilt a task.
    const res = run(familyRow({ links: [{ estado: 'E', status: 'active', sub_status: [] }] }));
    expect(res.tasks).toEqual([]);
    expect(res.skips).toEqual([
      { produtoId: 'PROD', reason: 'anuncio-em-erro', itemId: 'MLB111', linkDocId: 'link1' },
    ]);
  });

  it("a healthy estado 'p' on an active listing still sends (the rung is narrow)", () => {
    const res = run(familyRow({ links: [{ estado: 'p', status: 'active' }] }));
    expect(res.tasks).toHaveLength(1);
    expect(res.skips).toEqual([]);
  });

  it('non-enviável documented status → status-nao-enviavel, NO warn', () => {
    const warnSpy = vi.spyOn(console, 'warn').mockClear();
    const res = run(familyRow({ links: [{ status: 'paused', sub_status: ['paused_by_seller'] }] }));
    expect(res.skips).toEqual([
      { produtoId: 'PROD', reason: 'status-nao-enviavel', itemId: 'MLB111', linkDocId: 'link1' },
    ]);
    expect(warnSpy).not.toHaveBeenCalled();
  });

  it('undocumented status → status-nao-enviavel + loud warn (status tracking)', () => {
    const warnSpy = vi.spyOn(console, 'warn').mockClear();
    const res = run(familyRow({ links: [{ status: 'brand_new_status', sub_status: null }] }));
    expect(res.skips).toEqual([
      { produtoId: 'PROD', reason: 'status-nao-enviavel', itemId: 'MLB111', linkDocId: 'link1' },
    ]);
    expect(warnSpy).toHaveBeenCalledWith(
      expect.stringContaining('status'),
      expect.objectContaining({ produtoId: 'PROD', itemId: 'MLB111', status: 'brand_new_status' }),
    );
  });

  // #780 — THE regression this issue is about: before the fix a legacy link
  // (`status == null`, every doc the Flutter app authored) was skipped, so
  // flipping MERCADO_LIVRE_STOCK_SYNC_ENABLED enqueued nothing at all.
  it('legacy link (status == null) IS enqueued — the send backfills the status', () => {
    const res = run(
      familyRow({
        links: [{ status: null, sub_status: null, estado: ESTADO_PUBLICACAO_ML.publicado }],
      }),
    );
    expect(res.skips).toEqual([]);
    expect(res.tasks).toHaveLength(1);
    expect(res.tasks[0]).toMatchObject({ itemId: 'MLB111', linkDocId: 'link1' });
  });

  // Loop termination for a legacy link is #781's, not the legacy arm's: a
  // rejected send is verified against ML on the last attempt and stamps either
  // the listing's real status or `estado: 'E'`, and BOTH are already skipped
  // before the legacy arm is reached. Pinned here because it is the reason the
  // arm needs no `'E'` trim of its own.
  it('legacy link stamped `estado: E` by #781 → anuncio-em-erro, before the legacy arm', () => {
    const res = run(
      familyRow({ links: [{ status: null, sub_status: null, estado: ESTADO_PUBLICACAO_ML.erro }] }),
    );
    expect(res.tasks).toEqual([]);
    expect(res.skips).toEqual([
      { produtoId: 'PROD', reason: 'anuncio-em-erro', itemId: 'MLB111', linkDocId: 'link1' },
    ]);
  });

  // The other #781 outcome: the verification recorded the listing's real status,
  // so the link is no longer legacy at all and the whitelist handles it.
  it('legacy link whose real status #781 recorded → whitelist, not the legacy arm', () => {
    const res = run(
      familyRow({ links: [{ status: 'closed', sub_status: ['deleted'], estado: 'c' }] }),
    );
    expect(res.tasks).toEqual([]);
    expect(res.skips).toEqual([
      { produtoId: 'PROD', reason: 'status-nao-enviavel', itemId: 'MLB111', linkDocId: 'link1' },
    ]);
  });

  it('legacy link on a closed listing (`estado: c`) → skipped, no doomed PUT', () => {
    const res = run(
      familyRow({
        links: [{ status: null, sub_status: null, estado: ESTADO_PUBLICACAO_ML.cancelado }],
      }),
    );
    expect(res.tasks).toEqual([]);
    expect(res.skips).toEqual([
      { produtoId: 'PROD', reason: 'status-nao-enviavel', itemId: 'MLB111', linkDocId: 'link1' },
    ]);
  });

  // Log-noise guard: a missing status is the EXPECTED legacy shape, so it must
  // NOT take the loud `warn` path — at one line per listing per tick it would
  // bury the tick summary on the first sweeps after the cutover. The warn is
  // reserved for a status that is PRESENT and undocumented (the test above).
  it('legacy link does not emit the undocumented-status warn', () => {
    const warnSpy = vi.spyOn(console, 'warn').mockClear();
    run(familyRow({ links: [{ status: null, sub_status: null }] }));
    expect(warnSpy).not.toHaveBeenCalled();
    // …including on the trimmed path, where the listing is skipped.
    run(familyRow({ links: [{ status: null, estado: ESTADO_PUBLICACAO_ML.cancelado }] }));
    expect(warnSpy).not.toHaveBeenCalled();
  });

  // `estado: 'am'` keeps winning over the legacy arm — a listing awaiting
  // migration must not be touched (#441). `itemsStatusSync` stamps that value
  // from ML's own migration tags; it is no longer a Flutter-written one (#1087).
  it('estado `am` still wins over the legacy arm', () => {
    expect(
      run(familyRow({ links: [{ estado: ESTADO_PUBLICACAO_ML.aguardandoMigracao, status: null }] }))
        .skips,
    ).toEqual([
      { produtoId: 'PROD', reason: 'aguardando-migracao', itemId: 'MLB111', linkDocId: 'link1' },
    ]);
  });

  // ---- #1087: a virtual kit SENDS by default -------------------------------
  //
  // ⚠️ TWO CONTROLS, and the known-BAD one is the point. A test that only
  // covered the new default could not show the escape hatch does anything, and
  // a test that only covered the hatch would be the pre-#1087 suite unchanged.
  //
  // The anchor: a virtual kit constrained to 3 by components at 5 and 3, whose
  // own stock is 50 — so a fallback to own stock is visible as 50, not as a
  // near-miss. The quantity map comes from `quantidadesDaFamilia`, never a
  // hand-written Map: the assertion is that the WHOLE chain agrees, not that
  // `buildSendTasks` copies whatever it is handed.
  const ANCHOR_KIT_VIRTUAL: Partial<FamilyMember> = {
    ehKit: true,
    ehKitVirtual: true,
    componentesKit: {
      A: { quantidade: 1, limitarEstoque: true, timestamp: null },
      B: { quantidade: 1, limitarEstoque: true, timestamp: null },
    },
    estoque: { estoqueDocId: 'legacy-kit-stock', quantidade: 50, quantidadeReservada: 0 },
    componentEstoques: [
      { estoqueDocId: 'legacy-a-stock', parentId: 'A', quantidade: 5, quantidadeReservada: 0 },
      { estoqueDocId: 'legacy-b-stock', parentId: 'B', quantidade: 3, quantidadeReservada: 0 },
    ],
  };

  it('#1087 default: an ehKitVirtual anchor SENDS, carrying the component-min', () => {
    // known-BAD before #1087: this emitted NO task and one bare `kit-virtual`
    // skip, so the anúncio kept advertising its publish-time quantity for ever.
    const row = familyRow({ anchor: ANCHOR_KIT_VIRTUAL });
    expect(buildSendTasks(row, quantidadesDaFamilia(row), OPTS)).toEqual({
      tasks: [
        {
          ...BASE_TASK,
          estoqueSnapshot: {
            depositoId: DEPOSITO_ID,
            refs: [
              { produtoId: 'PROD', estoqueDocId: 'legacy-kit-stock' },
              { produtoId: 'A', estoqueDocId: 'legacy-a-stock' },
              { produtoId: 'B', estoqueDocId: 'legacy-b-stock' },
            ],
          },
          kind: 'item',
          itemId: 'MLB111',
          variacaoProdutoId: null,
          variationId: null,
          userProductId: null,
          varLinkDocId: null,
          quantidade: 3,
          variations: null,
        },
      ],
      skips: [],
    });
  });

  it('#1087 escape hatch ON: an ehKitVirtual anchor skips EXACTLY as before', () => {
    // known-GOOD: byte-identical to pre-#1087 production — one bare skip row,
    // no itemId, no linkDocId, no task. That identity is what makes the flag a
    // revert rather than a third behaviour.
    process.env[STOCK_KIT_VIRTUAL_SKIP_FLAG_ENV] = '1';
    const row = familyRow({ anchor: ANCHOR_KIT_VIRTUAL });
    expect(buildSendTasks(row, quantidadesDaFamilia(row), OPTS)).toEqual({
      tasks: [],
      skips: [{ produtoId: 'PROD', reason: 'kit-virtual' }],
    });
  });

  it('#1087 blast radius: a virtual anchor no longer silences its SIBLINGS', () => {
    // The rung was a `return`, not a `continue`, so ONE produto-level flag
    // aborted the entire family — every listing this conta holds AND every
    // variation child — behind a single bare skip row. Both listings must send.
    const row = familyRow({
      anchor: ANCHOR_KIT_VIRTUAL,
      links: [
        { id: 'MLB111', linkDocId: 'link1' },
        { id: 'MLB222', linkDocId: 'link2' },
      ],
    });
    const { tasks, skips } = buildSendTasks(row, quantidadesDaFamilia(row), OPTS);
    expect(skips).toEqual([]);
    expect(tasks.map((t) => [t.itemId, t.linkDocId, t.quantidade])).toEqual([
      ['MLB111', 'link1', 3],
      ['MLB222', 'link2', 3],
    ]);
  });

  it('#1087 the hatch does NOT log "publicando 0" about a member it refuses to send', () => {
    // ⚠️ Found in review, and REPRODUCED before being believed. Widening
    // `componentesNaoResolvidos` to `ehKit || ehKitVirtual` made
    // `kitNaoVerificavel` reachable for a virtual kit for the first time. Under
    // the escape hatch that is a member the very next stage skips as
    // `'kit-virtual'` — so the alarm fired saying "publicando 0" about a produto
    // for which nothing at all is published. A false log line, not merely a
    // spurious one, aimed at whoever reached for the hatch mid-incident.
    //
    // The anchor rung cannot catch it: it tests `row.anchor.ehKitVirtual`, and
    // this member is a virtual CHILD under a NON-virtual anchor.
    const errorSpy = vi.spyOn(console, 'error').mockClear();
    process.env[STOCK_KIT_VIRTUAL_SKIP_FLAG_ENV] = '1';
    const row = familyRow({
      children: [
        child('CHV', [{ id: 102, produtoMercadoLivreOuterRef: PARENT_LINK_REF }], {
          ehKit: true,
          ehKitVirtual: true,
          // A constraining component the join did NOT return — the stale-denorm
          // shape `kitNaoVerificavel` exists to name.
          componentesKit: { COMP: { quantidade: 1, limitarEstoque: true, timestamp: null } },
          estoque: { quantidade: 9, quantidadeReservada: 0 },
          componentEstoques: [],
        }),
      ],
    });

    const res = buildSendTasks(row, quantidadesDaFamilia(row), OPTS);

    expect(res.skips).toEqual([
      { produtoId: 'CHV', reason: 'kit-virtual', itemId: 'MLB111', linkDocId: 'link1' },
    ]);
    expect(errorSpy).not.toHaveBeenCalled();
  });

  it('#1087 …but the SAME kit still alarms once the hatch is off and it IS sent', () => {
    // The control that keeps the guard above from being a blanket mute: with the
    // hatch off the member is sent, the 0 is real, and the stale denorm must
    // still be named. Suppressing this would trade a false log for a missing one.
    const errorSpy = vi.spyOn(console, 'error').mockClear();
    const row = familyRow({
      children: [
        child('CHV', [{ id: 102, produtoMercadoLivreOuterRef: PARENT_LINK_REF }], {
          ehKit: true,
          ehKitVirtual: true,
          componentesKit: { COMP: { quantidade: 1, limitarEstoque: true, timestamp: null } },
          estoque: { quantidade: 9, quantidadeReservada: 0 },
          componentEstoques: [],
        }),
      ],
    });

    const res = buildSendTasks(row, quantidadesDaFamilia(row), OPTS);

    expect(res.skips).toEqual([]);
    expect(res.tasks[0]!.variations).toEqual([
      { id: 102, produtoId: 'CHV', available_quantity: 0 },
    ]);
    expect(errorSpy).toHaveBeenCalledTimes(1);
    expect(errorSpy.mock.calls[0]?.[1]).toMatchObject({ produtoId: 'CHV', componentes: ['COMP'] });
  });

  it('#1087 member level: a virtual CHILD rides the bulk payload, or skips under the hatch', () => {
    const row = () =>
      familyRow({
        children: [
          child('CH1', [{ id: 101, produtoMercadoLivreOuterRef: PARENT_LINK_REF }], {
            estoque: { quantidade: 4, quantidadeReservada: 0 },
          }),
          child('CHV', [{ id: 102, produtoMercadoLivreOuterRef: PARENT_LINK_REF }], {
            ehKit: true,
            ehKitVirtual: true,
            estoque: { quantidade: 9, quantidadeReservada: 0 },
          }),
        ],
      });

    // Default: both children are in `variations`. This also closes one of the
    // three exclusion classes LIVE-TEST.md §5.5 flags against #831 — an omitted
    // variation is a silent data-loss risk if ML deletes it.
    const r1 = row();
    const aberto = buildSendTasks(r1, quantidadesDaFamilia(r1), OPTS);
    expect(aberto.skips).toEqual([]);
    expect(aberto.tasks[0]!.variations).toEqual([
      { id: 101, produtoId: 'CH1', available_quantity: 4 },
      { id: 102, produtoId: 'CHV', available_quantity: 9 },
    ]);

    // Hatch ON: the virtual child alone drops out, and its SIBLING still sends.
    process.env[STOCK_KIT_VIRTUAL_SKIP_FLAG_ENV] = '1';
    const r2 = row();
    const fechado = buildSendTasks(r2, quantidadesDaFamilia(r2), OPTS);
    expect(fechado.skips).toEqual([
      { produtoId: 'CHV', reason: 'kit-virtual', itemId: 'MLB111', linkDocId: 'link1' },
    ]);
    expect(fechado.tasks[0]!.variations).toEqual([
      { id: 101, produtoId: 'CH1', available_quantity: 4 },
    ]);
  });

  // ---- #1087: `publicado` is not part of the decision any more --------------
  //
  // ⚠️ TWO controls, and the KNOWN-BAD one is the point. Asserting only the
  // published case proves nothing — that path already worked. The unpublished
  // case is the one observed live on 2026-08-31 (veste-france-debug): an ERP
  // catalogue flag was silencing an `active`, selling anúncio, which left ML
  // advertising a stale quantity and oversold. It must FAIL before the fix.
  it('#1087: a HIDDEN produto with a live anúncio sends exactly like a published one', () => {
    const esperado = {
      ...BASE_TASK,
      kind: 'item',
      itemId: 'MLB111',
      variacaoProdutoId: null,
      variationId: null,
      userProductId: null,
      varLinkDocId: null,
      quantidade: 7,
      variations: null,
    };

    // known-GOOD: published + live listing is still selected and sent.
    expect(run(familyRow({ anchor: { publicado: true } }))).toEqual({
      tasks: [esperado],
      skips: [],
    });

    // known-BAD: the ERP flag is off and the anúncio is `active`. BYTE-IDENTICAL
    // outcome — that identity is the assertion, not merely "a task exists".
    expect(run(familyRow({ anchor: { publicado: false } }))).toEqual({
      tasks: [esperado],
      skips: [],
    });
  });

  it('#1087: a hidden anchor no longer silences its SIBLING listings', () => {
    // The old rung was a `return`, not a `continue`, so one produto-level flag
    // aborted the ENTIRE family — every listing this conta holds — behind a
    // single bare skip row carrying no itemId and no linkDocId. Both live
    // listings must now send, each with its own writeback target.
    const { tasks, skips } = run(
      familyRow({
        anchor: { publicado: false },
        links: [
          { id: 'MLB111', linkDocId: 'link1' },
          { id: 'MLB222', linkDocId: 'link2' },
        ],
      }),
    );
    expect(skips).toEqual([]);
    expect(tasks.map((t) => [t.itemId, t.linkDocId])).toEqual([
      ['MLB111', 'link1'],
      ['MLB222', 'link2'],
    ]);
  });

  it('#1087: dropping the flag did NOT open the per-listing status gate', () => {
    // `podeEnviarEstoque` is what decides now. A hidden produto whose listing ML
    // will not accept still skips — per LISTING, naming the itemId, instead of
    // vanishing server-side with no row at all (#804's class 1).
    expect(
      run(familyRow({ anchor: { publicado: false }, links: [{ status: 'closed' }] })).skips,
    ).toEqual([
      { produtoId: 'PROD', reason: 'status-nao-enviavel', itemId: 'MLB111', linkDocId: 'link1' },
    ]);
  });

  it('conta not in integracoesComProduto → conta-fora-do-produto', () => {
    // DEFENSIVE-ONLY rung: S1 already filters the conta server-side.
    expect(run(familyRow({ integracoes: ['outra-conta'] })).skips).toEqual([
      { produtoId: 'PROD', reason: 'conta-fora-do-produto' },
    ]);
  });

  it('skip reasons follow the documented evaluation order', () => {
    // Anchor-level rungs run ONCE before the per-listing loop: kit-virtual wins
    // over every per-listing reason (estado 'am', unknown status) — ONE family
    // skip, never one per listing. ⚠️ `publicado: false` is carried here on
    // purpose and is NOT a rung any more (#1087): it must not change the
    // verdict, and it must not add a second skip row.
    //
    // ⚠️ The kit-virtual rung is now reachable ONLY under the escape hatch
    // (#1087), so the ordering it takes part in has to be asserted with the
    // hatch explicitly ON. Leaving this test to the ambient default would have
    // quietly turned it into an assertion about `aguardando-migracao`.
    process.env[STOCK_KIT_VIRTUAL_SKIP_FLAG_ENV] = '1';
    expect(
      run(
        familyRow({
          anchor: { ehKitVirtual: true, publicado: false },
          links: [{ estado: 'am', status: 'weird' }],
        }),
      ).skips,
    ).toEqual([{ produtoId: 'PROD', reason: 'kit-virtual' }]);

    expect(
      run(
        familyRow({
          anchor: { ehKitVirtual: true },
          links: [{ status: 'paused', sub_status: [] }],
        }),
      ).skips,
    ).toEqual([{ produtoId: 'PROD', reason: 'kit-virtual' }]);

    // With the hatch OFF — the DEFAULT — the anchor rung is not reached at all,
    // so the per-listing rungs decide and the family is no longer aborted.
    delete process.env[STOCK_KIT_VIRTUAL_SKIP_FLAG_ENV];
    expect(
      run(
        familyRow({
          anchor: { ehKitVirtual: true, publicado: false },
          links: [{ estado: 'am', status: 'weird' }],
        }),
      ).skips,
    ).toEqual([
      { produtoId: 'PROD', reason: 'aguardando-migracao', itemId: 'MLB111', linkDocId: 'link1' },
    ]);

    // Inside the loop the per-listing rungs keep their order: estado 'am'
    // wins over an unknown status.
    expect(run(familyRow({ links: [{ estado: 'am', status: 'weird' }] })).skips).toEqual([
      { produtoId: 'PROD', reason: 'aguardando-migracao', itemId: 'MLB111', linkDocId: 'link1' },
    ]);
  });

  it('old model + children → ONE bulk item task with numeric variation ids', () => {
    const row = familyRow({
      children: [
        child('CH1', [{ id: 101, produtoMercadoLivreOuterRef: PARENT_LINK_REF }]),
        child('CH2', [
          // A stale link pointing at ANOTHER parent link must be ignored.
          {
            id: 999,
            produtoMercadoLivreOuterRef: 'documents/produtos/OTHER/produtoMercadoLivre/linkX',
          },
          { id: 102, produtoMercadoLivreOuterRef: PARENT_LINK_REF },
        ]),
      ],
    });
    const qty = new Map([
      ['PROD', 7],
      ['CH1', 3],
      ['CH2', 4],
    ]);
    expect(buildSendTasks(row, qty, OPTS)).toEqual({
      tasks: [
        {
          ...BASE_TASK,
          estoqueSnapshot: missingStockSnapshot('CH1', 'CH2'),
          kind: 'item',
          itemId: 'MLB111',
          variacaoProdutoId: null,
          variationId: null,
          userProductId: null,
          varLinkDocId: null,
          quantidade: null,
          variations: [
            { id: 101, produtoId: 'CH1', available_quantity: 3 },
            { id: 102, produtoId: 'CH2', available_quantity: 4 },
          ],
        },
      ],
      skips: [],
    });
  });

  it('bulk snapshot keeps exact auto-ids and deduplicates a shared kit component', () => {
    const sharedComponent = {
      estoqueDocId: 'legacy-shared-component-stock',
      parentId: 'COMP',
      quantidade: 20,
      quantidadeReservada: 0,
    };
    const row = familyRow({
      children: [
        child('KIT-A', [{ id: 101, produtoMercadoLivreOuterRef: PARENT_LINK_REF }], {
          ehKit: true,
          componentesKit: {
            COMP: { quantidade: 2, limitarEstoque: true, timestamp: null },
          },
          estoque: {
            estoqueDocId: 'legacy-kit-a-stock',
            quantidade: 0,
            quantidadeReservada: 0,
          },
          componentEstoques: [sharedComponent],
        }),
        child('KIT-B', [{ id: 102, produtoMercadoLivreOuterRef: PARENT_LINK_REF }], {
          ehKit: true,
          componentesKit: {
            COMP: { quantidade: 4, limitarEstoque: true, timestamp: null },
          },
          estoque: {
            estoqueDocId: 'legacy-kit-b-stock',
            quantidade: 0,
            quantidadeReservada: 0,
          },
          componentEstoques: [sharedComponent],
        }),
      ],
    });

    const result = buildSendTasks(row, quantidadesDaFamilia(row), OPTS);

    expect(result.skips).toEqual([]);
    expect(result.tasks[0]?.estoqueSnapshot).toEqual({
      depositoId: DEPOSITO_ID,
      refs: [
        { produtoId: 'KIT-A', estoqueDocId: 'legacy-kit-a-stock' },
        { produtoId: 'COMP', estoqueDocId: 'legacy-shared-component-stock' },
        { produtoId: 'KIT-B', estoqueDocId: 'legacy-kit-b-stock' },
      ],
    });
    expect(result.tasks[0]?.variations).toEqual([
      { id: 101, produtoId: 'KIT-A', available_quantity: 10 },
      { id: 102, produtoId: 'KIT-B', available_quantity: 5 },
    ]);
  });

  it('old bulk: unmatched / non-numeric-id / quantity-less children skip, siblings ride', () => {
    const row = familyRow({
      children: [
        child('CH1', [{ id: 101, produtoMercadoLivreOuterRef: PARENT_LINK_REF }]),
        child('CH2', []), // no varLink for this parent → sem-link
        child('CH3', [{ id: 'MLB-STRING', produtoMercadoLivreOuterRef: PARENT_LINK_REF }]), // → sem-item-id
        child('CHV', [{ id: 104, produtoMercadoLivreOuterRef: PARENT_LINK_REF }]), // no qty → kit-virtual
      ],
    });
    const qty = new Map([
      ['PROD', 7],
      ['CH1', 3],
      ['CH3', 5],
    ]);
    const res = buildSendTasks(row, qty, OPTS);
    expect(res.tasks).toEqual([
      {
        ...BASE_TASK,
        estoqueSnapshot: missingStockSnapshot('CH1'),
        kind: 'item',
        itemId: 'MLB111',
        variacaoProdutoId: null,
        variationId: null,
        userProductId: null,
        varLinkDocId: null,
        quantidade: null,
        variations: [{ id: 101, produtoId: 'CH1', available_quantity: 3 }],
      },
    ]);
    // Every child skip names the LISTING it was excluded from — a family can
    // hold several anúncios on one conta, so the produto id alone is not
    // actionable for the manual push's per-listing report (#819).
    expect(res.skips).toEqual([
      { produtoId: 'CH2', reason: 'sem-link', itemId: 'MLB111', linkDocId: 'link1' },
      { produtoId: 'CH3', reason: 'sem-item-id', itemId: 'MLB111', linkDocId: 'link1' },
      { produtoId: 'CHV', reason: 'kit-virtual', itemId: 'MLB111', linkDocId: 'link1' },
    ]);
  });

  it('old bulk: encoded body between 64 and 80 KiB builds ONE task + early warn', () => {
    const warnSpy = vi.spyOn(console, 'warn').mockClear();
    const errorSpy = vi.spyOn(console, 'error').mockClear();
    const children: FamilyChild[] = [];
    const qty = new Map<string, number>([['PROD', 7]]);
    for (let i = 1; i <= 550; i++) {
      children.push(child(`CH${i}`, [{ id: i, produtoMercadoLivreOuterRef: PARENT_LINK_REF }]));
      qty.set(`CH${i}`, 1);
    }
    const res = buildSendTasks(familyRow({ children }), qty, OPTS);
    expect(res.tasks).toHaveLength(1);
    expect(res.tasks[0]!.variations).toHaveLength(550);
    expect(res.skips).toEqual([]);
    expect(warnSpy).toHaveBeenCalledWith(
      expect.stringContaining('limite de payload'),
      expect.objectContaining({
        produtoId: 'PROD',
        itemId: 'MLB111',
        variations: 550,
        budgetBytes: STOCK_TASK_ENCODED_BODY_BUDGET_BYTES,
        encodedBodyBytes: expect.any(Number),
      }),
    );
    expect(errorSpy).not.toHaveBeenCalled();
  });

  it('old bulk: 2000 realistic ids exceed the encoded-body budget → NO task', () => {
    const warnSpy = vi.spyOn(console, 'warn').mockClear();
    const errorSpy = vi.spyOn(console, 'error').mockClear();
    const children: FamilyChild[] = [];
    const qty = new Map<string, number>([['PROD', 7]]);
    for (let i = 1; i <= 2000; i++) {
      const produtoId = `01JREALISTICPRODUCTIDENTIFIER${String(i).padStart(21, '0')}`;
      children.push(child(produtoId, [{ id: i, produtoMercadoLivreOuterRef: PARENT_LINK_REF }]));
      qty.set(produtoId, 1);
    }
    const res = buildSendTasks(familyRow({ children }), qty, OPTS);
    expect(res.tasks).toEqual([]);
    expect(res.skips).toEqual([
      {
        produtoId: 'PROD',
        reason: 'task-excede-limite',
        itemId: 'MLB111',
        linkDocId: 'link1',
      },
    ]);
    expect(errorSpy).toHaveBeenCalledWith(
      expect.stringContaining('limite de payload'),
      expect.objectContaining({
        produtoId: 'PROD',
        itemId: 'MLB111',
        variations: 2000,
        budgetBytes: STOCK_TASK_ENCODED_BODY_BUDGET_BYTES,
        encodedBodyBytes: expect.any(Number),
      }),
    );
    expect(warnSpy).not.toHaveBeenCalled(); // the hard guard runs before the warning
  });

  it('the complete scalar task immediately below/above 80 KiB is accepted/refused', () => {
    const candidate = (itemId: string) => ({
      ...BASE_TASK,
      kind: 'item' as const,
      itemId,
      variacaoProdutoId: null,
      variationId: null,
      userProductId: null,
      varLinkDocId: null,
      quantidade: 7,
      variations: null,
    });
    let low = 1;
    let high = STOCK_TASK_ENCODED_BODY_BUDGET_BYTES;
    while (low < high) {
      const mid = Math.ceil((low + high) / 2);
      if (
        stockTaskEncodedBodyBytes(candidate('X'.repeat(mid))) <=
        STOCK_TASK_ENCODED_BODY_BUDGET_BYTES
      ) {
        low = mid;
      } else {
        high = mid - 1;
      }
    }
    const acceptedId = 'X'.repeat(low);
    const refusedId = 'X'.repeat(low + 1);

    expect(stockTaskEncodedBodyBytes(candidate(acceptedId))).toBeLessThanOrEqual(
      STOCK_TASK_ENCODED_BODY_BUDGET_BYTES,
    );
    expect(stockTaskEncodedBodyBytes(candidate(refusedId))).toBeGreaterThan(
      STOCK_TASK_ENCODED_BODY_BUDGET_BYTES,
    );
    expect(run(familyRow({ links: [{ id: acceptedId }] })).tasks).toHaveLength(1);
    expect(run(familyRow({ links: [{ id: refusedId }] }))).toEqual({
      tasks: [],
      skips: [
        {
          produtoId: 'PROD',
          reason: 'task-excede-limite',
          itemId: refusedId,
          linkDocId: 'link1',
        },
      ],
    });
  });

  it('old bulk: EVERY child excluded → no task, only the skips', () => {
    const row = familyRow({ children: [child('CH1', []), child('CH2', [])] });
    expect(buildSendTasks(row, new Map([['PROD', 7]]), OPTS)).toEqual({
      tasks: [],
      skips: [
        { produtoId: 'CH1', reason: 'sem-link', itemId: 'MLB111', linkDocId: 'link1' },
        { produtoId: 'CH2', reason: 'sem-link', itemId: 'MLB111', linkDocId: 'link1' },
      ],
    });
  });

  it('legacy model: a member marked CLOSED is left OUT of variations[] (#707 seam)', () => {
    // THE rung #707 exists for. The prune marks a phantom `status: 'closed'` on
    // its own link; if this branch does not read that, the stale id goes straight
    // back into the payload, ML answers the identical `item.variations.invalid`,
    // and the self-heal heals nothing.
    const row = familyRow({
      children: [
        child('CH1', [
          {
            id: 111,
            produtoMercadoLivreOuterRef: PARENT_LINK_REF,
            status: 'closed',
            sub_status: ['deleted'],
          },
        ]),
        child('CH2', [{ id: 222, produtoMercadoLivreOuterRef: PARENT_LINK_REF }]),
      ],
    });
    const qty = new Map([
      ['PROD', 7],
      ['CH1', 3],
      ['CH2', 4],
    ]);
    const res = buildSendTasks(row, qty, OPTS);
    expect(res.tasks).toEqual([
      {
        ...BASE_TASK,
        estoqueSnapshot: missingStockSnapshot('CH2'),
        kind: 'item',
        itemId: 'MLB111',
        userProductId: null,
        varLinkDocId: null,
        variacaoProdutoId: null,
        variationId: null,
        quantidade: null,
        // 111 is gone — only the live sibling rides the bulk payload.
        variations: [{ id: 222, produtoId: 'CH2', available_quantity: 4 }],
      },
    ]);
    expect(res.skips).toEqual([
      { produtoId: 'CH1', reason: 'status-nao-enviavel', itemId: 'MLB111', linkDocId: 'link1' },
    ]);
  });

  it('legacy model: a member with NO status still rides the payload (#780)', () => {
    // Every Flutter-authored variation link is null here, and gating on the
    // whitelist would be a silent, permanent stock outage for that catalogue.
    const row = familyRow({
      children: [child('CH1', [{ id: 111, produtoMercadoLivreOuterRef: PARENT_LINK_REF }])],
    });
    const res = buildSendTasks(row, new Map([['CH1', 3]]), OPTS);
    expect(res.tasks[0]?.variations).toEqual([
      { id: 111, produtoId: 'CH1', available_quantity: 3 },
    ]);
    expect(res.skips).toEqual([]);
  });

  it('legacy model: EVERY member closed → no task at all, only skips', () => {
    const row = familyRow({
      children: [
        child('CH1', [{ id: 111, produtoMercadoLivreOuterRef: PARENT_LINK_REF, status: 'closed' }]),
      ],
    });
    const res = buildSendTasks(row, new Map([['CH1', 3]]), OPTS);
    expect(res.tasks).toEqual([]);
    expect(res.skips).toHaveLength(1);
  });

  it('UP model: one variationItem task per child, deduped by itemId', () => {
    const row = familyRow({
      links: [{ isUserProductModel: true }],
      children: [
        child('CH1', [{ itemId: 'MLB-CH1', produtoMercadoLivreOuterRef: PARENT_LINK_REF }]),
        child('CH2', [{ itemId: 'MLB-CH2', produtoMercadoLivreOuterRef: PARENT_LINK_REF }]),
        // Duplicate ML item (two children pointing at the same listing) — one call only.
        child('CH3', [{ itemId: 'MLB-CH1', produtoMercadoLivreOuterRef: PARENT_LINK_REF }]),
      ],
    });
    const qty = new Map([
      ['PROD', 7],
      ['CH1', 3],
      ['CH2', 4],
      ['CH3', 5],
    ]);
    expect(buildSendTasks(row, qty, OPTS)).toEqual({
      tasks: [
        {
          ...BASE_TASK,
          estoqueSnapshot: missingStockSnapshot('CH1'),
          kind: 'variationItem',
          itemId: 'MLB-CH1',
          variacaoProdutoId: 'CH1',
          variationId: null,
          userProductId: null,
          varLinkDocId: null,
          quantidade: 3,
          variations: null,
        },
        {
          ...BASE_TASK,
          estoqueSnapshot: missingStockSnapshot('CH2'),
          kind: 'variationItem',
          itemId: 'MLB-CH2',
          variacaoProdutoId: 'CH2',
          variationId: null,
          userProductId: null,
          varLinkDocId: null,
          quantidade: 4,
          variations: null,
        },
      ],
      skips: [],
    });
  });

  it('UP model: per-child sem-link / sem-item-id / kit-virtual skips, siblings sent', () => {
    const row = familyRow({
      links: [{ isUserProductModel: true }],
      children: [
        child('CH1', [{ itemId: 'MLB-CH1', produtoMercadoLivreOuterRef: PARENT_LINK_REF }]),
        child('CH2', []),
        child('CH3', [{ itemId: null, produtoMercadoLivreOuterRef: PARENT_LINK_REF }]),
        child('CHV', [{ itemId: 'MLB-CHV', produtoMercadoLivreOuterRef: PARENT_LINK_REF }]),
      ],
    });
    const qty = new Map([
      ['PROD', 7],
      ['CH1', 3],
      ['CH3', 5],
    ]);
    const res = buildSendTasks(row, qty, OPTS);
    expect(res.tasks).toEqual([
      {
        ...BASE_TASK,
        estoqueSnapshot: missingStockSnapshot('CH1'),
        kind: 'variationItem',
        itemId: 'MLB-CH1',
        variacaoProdutoId: 'CH1',
        variationId: null,
        userProductId: null,
        varLinkDocId: null,
        quantidade: 3,
        variations: null,
      },
    ]);
    // UP model: a child IS its own ML item, so `itemId` is the CHILD's — and it
    // only exists once the varLink resolved one. The two rungs above that point
    // can name the parent link doc but no item.
    expect(res.skips).toEqual([
      { produtoId: 'CH2', reason: 'sem-link', linkDocId: 'link1' },
      { produtoId: 'CH3', reason: 'sem-item-id', linkDocId: 'link1' },
      { produtoId: 'CHV', reason: 'kit-virtual', itemId: 'MLB-CHV', linkDocId: 'link1' },
    ]);
  });

  it('UP model: a member ML reports as CLOSED is skipped, its siblings still send', () => {
    // Under User Products a member is its own ML item, and `foldFamilyStatus`
    // ranks `closed` LAST on purpose — so the PARENT can read `active` while one
    // member is gone. Without a per-member rung that member is sent to on every
    // tick, earns a 4xx and rides the whole #781 ladder, 96× a day, forever.
    // This is also what makes #707's `status: 'closed'` mark actionable.
    const row = familyRow({
      links: [{ isUserProductModel: true }],
      children: [
        child('CH1', [
          {
            itemId: 'MLB-CH1',
            produtoMercadoLivreOuterRef: PARENT_LINK_REF,
            status: 'closed',
            sub_status: ['deleted'],
          },
        ]),
        child('CH2', [
          {
            itemId: 'MLB-CH2',
            produtoMercadoLivreOuterRef: PARENT_LINK_REF,
            status: 'active',
            sub_status: [],
          },
        ]),
      ],
    });
    const qty = new Map([
      ['PROD', 7],
      ['CH1', 3],
      ['CH2', 4],
    ]);
    const res = buildSendTasks(row, qty, OPTS);
    expect(res.tasks).toEqual([
      {
        ...BASE_TASK,
        estoqueSnapshot: missingStockSnapshot('CH2'),
        kind: 'variationItem',
        itemId: 'MLB-CH2',
        userProductId: null,
        varLinkDocId: null,
        variacaoProdutoId: 'CH2',
        variationId: null,
        quantidade: 4,
        variations: null,
      },
    ]);
    expect(res.skips).toEqual([
      { produtoId: 'CH1', reason: 'status-nao-enviavel', itemId: 'MLB-CH1', linkDocId: 'link1' },
    ]);
  });

  it('UP model: a member with NO status sends optimistically (#780, the inherited catalogue)', () => {
    // `status` on a member link arrived with #1142, so EVERY Flutter-authored row
    // is null here — and a listing that never changes never fires an `items`
    // notification, so gating on the whitelist would be a silent, permanent stock
    // outage for the whole migrated catalogue. Same arm the parent link takes.
    const row = familyRow({
      links: [{ isUserProductModel: true }],
      children: [
        child('CH1', [{ itemId: 'MLB-CH1', produtoMercadoLivreOuterRef: PARENT_LINK_REF }]),
      ],
    });
    const res = buildSendTasks(row, new Map([['CH1', 3]]), OPTS);
    expect(res.tasks).toHaveLength(1);
    expect(res.skips).toEqual([]);
  });

  it('UP model: paused + out_of_stock still sends (ML reactivates on qty > 0)', () => {
    const row = familyRow({
      links: [{ isUserProductModel: true }],
      children: [
        child('CH1', [
          {
            itemId: 'MLB-CH1',
            produtoMercadoLivreOuterRef: PARENT_LINK_REF,
            status: 'paused',
            sub_status: ['out_of_stock'],
          },
        ]),
      ],
    });
    expect(buildSendTasks(row, new Map([['CH1', 3]]), OPTS).tasks).toHaveLength(1);
  });

  it('childless UP family degenerates to a single item task with the anchor quantity', () => {
    expect(run(familyRow({ links: [{ isUserProductModel: true }] }))).toEqual({
      tasks: [
        {
          ...BASE_TASK,
          kind: 'item',
          itemId: 'MLB111',
          variacaoProdutoId: null,
          variationId: null,
          userProductId: null,
          varLinkDocId: null,
          quantidade: 7,
          variations: null,
        },
      ],
      skips: [],
    });
  });

  /* ------------- multi-listing: the legacy per-listing loop --------------- */

  it('two ACTIVE listings on one conta (old model) → one item task PER listing, per-link matching', () => {
    // Each listing carries its OWN itemId/linkDocId, and each child variation
    // is matched against THAT listing's docPath (PARENT_LINK_REF vs _REF2).
    const row = familyRow({
      links: [{}, { id: 'MLB222', linkDocId: 'link2' }],
      children: [
        child('CH1', [
          { id: 101, produtoMercadoLivreOuterRef: PARENT_LINK_REF },
          { id: 201, produtoMercadoLivreOuterRef: PARENT_LINK_REF2 },
        ]),
        child('CH2', [
          { id: 102, produtoMercadoLivreOuterRef: PARENT_LINK_REF },
          { id: 202, produtoMercadoLivreOuterRef: PARENT_LINK_REF2 },
        ]),
      ],
    });
    const qty = new Map([
      ['PROD', 7],
      ['CH1', 3],
      ['CH2', 4],
    ]);
    expect(buildSendTasks(row, qty, OPTS)).toEqual({
      tasks: [
        {
          ...BASE_TASK,
          estoqueSnapshot: missingStockSnapshot('CH1', 'CH2'),
          kind: 'item',
          itemId: 'MLB111',
          variacaoProdutoId: null,
          variationId: null,
          userProductId: null,
          varLinkDocId: null,
          quantidade: null,
          variations: [
            { id: 101, produtoId: 'CH1', available_quantity: 3 },
            { id: 102, produtoId: 'CH2', available_quantity: 4 },
          ],
        },
        {
          ...BASE_TASK,
          estoqueSnapshot: missingStockSnapshot('CH1', 'CH2'),
          linkDocId: 'link2',
          kind: 'item',
          itemId: 'MLB222',
          variacaoProdutoId: null,
          variationId: null,
          userProductId: null,
          varLinkDocId: null,
          quantidade: null,
          variations: [
            { id: 201, produtoId: 'CH1', available_quantity: 3 },
            { id: 202, produtoId: 'CH2', available_quantity: 4 },
          ],
        },
      ],
      skips: [],
    });
  });

  it('per-listing status gate: a paused listing skips ALONE, the active sibling still sends', () => {
    const res = run(
      familyRow({
        links: [
          { status: 'paused', sub_status: ['paused_by_seller'] },
          { id: 'MLB222', linkDocId: 'link2' },
        ],
      }),
    );
    expect(res.tasks).toEqual([
      {
        ...BASE_TASK,
        linkDocId: 'link2',
        kind: 'item',
        itemId: 'MLB222',
        variacaoProdutoId: null,
        variationId: null,
        userProductId: null,
        varLinkDocId: null,
        quantidade: 7,
        variations: null,
      },
    ]);
    expect(res.skips).toEqual([
      { produtoId: 'PROD', reason: 'status-nao-enviavel', itemId: 'MLB111', linkDocId: 'link1' },
    ]);
  });

  it('UP dedup across listings: two links resolving the SAME variation itemId emit once', () => {
    // The cycle-wide emittedItemIds set spans the whole per-listing loop —
    // the duplicate drops silently (legacy debug print, no skip).
    const row = familyRow({
      links: [
        { isUserProductModel: true },
        { id: 'MLB222', linkDocId: 'link2', isUserProductModel: true },
      ],
      children: [
        child('CH1', [
          { itemId: 'MLB-CH1', produtoMercadoLivreOuterRef: PARENT_LINK_REF },
          { itemId: 'MLB-CH1', produtoMercadoLivreOuterRef: PARENT_LINK_REF2 },
        ]),
      ],
    });
    const qty = new Map([
      ['PROD', 7],
      ['CH1', 3],
    ]);
    expect(buildSendTasks(row, qty, OPTS)).toEqual({
      tasks: [
        {
          ...BASE_TASK,
          estoqueSnapshot: missingStockSnapshot('CH1'),
          kind: 'variationItem',
          itemId: 'MLB-CH1',
          variacaoProdutoId: 'CH1',
          variationId: null,
          userProductId: null,
          varLinkDocId: null,
          quantidade: 3,
          variations: null,
        },
      ],
      skips: [],
    });
  });
});

describe('resolverModoEstoque (#706)', () => {
  it('no tags at all → items. ML omits the array on some responses, and reading that as "be careful" would refuse every ordinary conta', () => {
    expect(resolverModoEstoque(null)).toEqual({ modo: 'items', recusa: null });
    expect(resolverModoEstoque(undefined)).toEqual({ modo: 'items', recusa: null });
    expect(resolverModoEstoque([])).toEqual({ modo: 'items', recusa: null });
    expect(resolverModoEstoque(['normal', 'user_product_seller'])).toEqual({
      modo: 'items',
      recusa: null,
    });
  });

  it('warehouse_management alone + flag ON → userProduct (ONE depósito, unambiguous)', () => {
    process.env[STOCK_MULTIORIGEM_FLAG_ENV] = '1';
    expect(resolverModoEstoque(['normal', TAG_WAREHOUSE_MANAGEMENT])).toEqual({
      modo: 'userProduct',
      recusa: null,
    });
  });

  it('warehouse_management alone + flag OFF → refused, and the reason says the flag is the remedy', () => {
    expect(resolverModoEstoque([TAG_WAREHOUSE_MANAGEMENT])).toEqual({
      modo: null,
      recusa: 'multiorigem-desabilitado',
    });
  });

  it('⚠️ multiwarehouse ALSO refuses WITH the flag on — the two tags are a hierarchy, not a set', () => {
    // A seller carrying both manages SEVERAL depósitos, and this ERP binds one
    // `depositoOuterRef` per conta, so there is no unambiguous target. Letting
    // the flag through here would write the ERP quantity into whichever
    // warehouse ML listed first. #1177.
    process.env[STOCK_MULTIORIGEM_FLAG_ENV] = '1';
    expect(resolverModoEstoque([TAG_WAREHOUSE_MANAGEMENT, TAG_MULTIWAREHOUSE])).toEqual({
      modo: null,
      recusa: 'multi-deposito',
    });
  });

  it('multiwarehouse WITHOUT warehouse_management is not multiorigin (ML always sends the pair)', () => {
    process.env[STOCK_MULTIORIGEM_FLAG_ENV] = '1';
    expect(resolverModoEstoque([TAG_MULTIWAREHOUSE])).toEqual({ modo: 'items', recusa: null });
  });

  it('the flag is read LAZILY, so a redeploy is enough to turn it on', () => {
    expect(resolverModoEstoque([TAG_WAREHOUSE_MANAGEMENT]).modo).toBeNull();
    process.env[STOCK_MULTIORIGEM_FLAG_ENV] = '1';
    expect(resolverModoEstoque([TAG_WAREHOUSE_MANAGEMENT]).modo).toBe('userProduct');
    process.env[STOCK_MULTIORIGEM_FLAG_ENV] = 'true'; // only '1' counts
    expect(resolverModoEstoque([TAG_WAREHOUSE_MANAGEMENT]).modo).toBeNull();
  });
});

describe('buildSendTasks — multiorigem (modo userProduct, #706)', () => {
  const OPTS = {
    integracaoId: CONTA,
    depositoId: DEPOSITO_ID,
    sweepId: 'sweep-1',
    sweepComputedAtMs: T4,
    modo: 'userProduct' as const,
  };
  const BASE = {
    integracaoId: CONTA,
    produtoId: 'PROD',
    linkDocId: 'link1',
    sweepId: 'sweep-1',
    sweepComputedAtMs: T4,
    reenqueues: 0,
    estoqueSnapshot: missingStockSnapshot('PROD'),
  };

  function run(row: StockFamilyRow, qty: ReadonlyMap<string, number> = new Map([['PROD', 7]])) {
    return buildSendTasks(row, qty, OPTS);
  }

  it('childless listing → ONE userProductStock task carrying the stamped UP id', () => {
    expect(run(familyRow({ links: [{ userProductId: 'MLBU-1' }] }))).toEqual({
      tasks: [
        {
          ...BASE,
          kind: 'userProductStock',
          itemId: 'MLB111',
          userProductId: 'MLBU-1',
          varLinkDocId: null,
          variacaoProdutoId: null,
          variationId: null,
          quantidade: 7,
          variations: null,
        },
      ],
      skips: [],
    });
  });

  it('an UNSTAMPED link still emits — the handler resolves the UP from itemId once and stamps it', () => {
    const res = run(familyRow());
    expect(res.skips).toEqual([]);
    expect(res.tasks).toHaveLength(1);
    expect(res.tasks[0]).toMatchObject({
      kind: 'userProductStock',
      itemId: 'MLB111',
      userProductId: null,
      varLinkDocId: null,
    });
  });

  it('⚠️ NEVER emits a bulk `variations` task, even on the OLD model — PUT /items is ignored here', () => {
    // This is the whole point of the mode: the old-model arm would have built
    // ONE `PUT /items` with a variations array, which ML accepts and discards.
    const row = familyRow({
      links: [{ isUserProductModel: false }],
      children: [
        child('CH1', [
          {
            itemId: 'MLB-CH1',
            userProductId: 'MLBU-A',
            produtoMercadoLivreOuterRef: PARENT_LINK_REF,
          },
        ]),
        child('CH2', [
          {
            itemId: 'MLB-CH2',
            userProductId: 'MLBU-B',
            produtoMercadoLivreOuterRef: PARENT_LINK_REF,
          },
        ]),
      ],
    });
    const res = run(
      row,
      new Map([
        ['CH1', 3],
        ['CH2', 5],
      ]),
    );

    expect(res.tasks.every((t) => t.kind === 'userProductStock')).toBe(true);
    expect(res.tasks.every((t) => t.variations === null)).toBe(true);
    expect(res.tasks.map((t) => [t.userProductId, t.quantidade])).toEqual([
      ['MLBU-A', 3],
      ['MLBU-B', 5],
    ]);
  });

  it('one task per member, each carrying its OWN UP and its OWN quantity', () => {
    const row = familyRow({
      links: [{ isUserProductModel: true }],
      children: [
        child('CH1', [
          {
            itemId: 'MLB-CH1',
            userProductId: 'MLBU-A',
            produtoMercadoLivreOuterRef: PARENT_LINK_REF,
          },
        ]),
        child('CH2', [
          {
            itemId: 'MLB-CH2',
            userProductId: 'MLBU-B',
            produtoMercadoLivreOuterRef: PARENT_LINK_REF,
          },
        ]),
      ],
    });
    const res = run(
      row,
      new Map([
        ['CH1', 3],
        ['CH2', 5],
      ]),
    );

    expect(res.skips).toEqual([]);
    expect(res.tasks).toEqual([
      {
        ...BASE,
        estoqueSnapshot: missingStockSnapshot('CH1'),
        kind: 'userProductStock',
        itemId: 'MLB-CH1',
        userProductId: 'MLBU-A',
        varLinkDocId: null,
        variacaoProdutoId: 'CH1',
        variationId: null,
        quantidade: 3,
        variations: null,
      },
      {
        ...BASE,
        estoqueSnapshot: missingStockSnapshot('CH2'),
        kind: 'userProductStock',
        itemId: 'MLB-CH2',
        userProductId: 'MLBU-B',
        varLinkDocId: null,
        variacaoProdutoId: 'CH2',
        variationId: null,
        quantidade: 5,
        variations: null,
      },
    ]);
  });

  it('⚠️ dedups by USER PRODUCT, not by item — one UP can back several items', () => {
    // Two listings on the same conta whose members resolve to the same UP would
    // otherwise race each other's `x-version` and trade 409s for the whole tick.
    const row = familyRow({
      links: [
        { isUserProductModel: true, linkDocId: 'link1' },
        { isUserProductModel: true, linkDocId: 'link2', id: 'MLB222' },
      ],
      children: [
        child('CH1', [
          {
            itemId: 'MLB-CH1',
            userProductId: 'MLBU-A',
            produtoMercadoLivreOuterRef: PARENT_LINK_REF,
          },
          // A DIFFERENT item, same User Product — the second listing.
          {
            itemId: 'MLB-CH1-B',
            userProductId: 'MLBU-A',
            produtoMercadoLivreOuterRef: PARENT_LINK_REF2,
          },
        ]),
      ],
    });
    const res = run(row, new Map([['CH1', 4]]));

    expect(res.tasks).toHaveLength(1);
    expect(res.tasks[0]).toMatchObject({ userProductId: 'MLBU-A', linkDocId: 'link1' });
  });

  it('⚠️ a legacy variations[] member EMITS, carrying its numeric variation id for the handler to resolve its UP', () => {
    // On a multiorigin account ML gives every variation of a legacy listing its
    // OWN `user_product_id` on `GET /items` (`variations[].user_product_id`; the
    // item root carries none). This member used to be skipped `sem-user-product`
    // on the belief that no such id existed — which left every legacy listing
    // with variations without stock. The handler resolves it from the FAMILY
    // item by this numeric id and stamps it on the member's own link.
    const row = familyRow({
      links: [{ isUserProductModel: false }],
      children: [
        // Legacy: a numeric variation id, no itemId, no UP stamped yet.
        child('CH1', [
          { id: 101, varLinkDocId: 'v1', produtoMercadoLivreOuterRef: PARENT_LINK_REF },
        ]),
        child('CH2', [
          {
            itemId: 'MLB-CH2',
            userProductId: 'MLBU-B',
            produtoMercadoLivreOuterRef: PARENT_LINK_REF,
          },
        ]),
      ],
    });
    const res = run(
      row,
      new Map([
        ['CH1', 3],
        ['CH2', 5],
      ]),
    );

    expect(res.skips).toEqual([]);
    expect(res.tasks).toHaveLength(2);
    expect(res.tasks[0]).toMatchObject({
      kind: 'userProductStock',
      itemId: 'MLB111', // the FAMILY item — the variation lives on it
      userProductId: null,
      variationId: 101,
      varLinkDocId: 'v1', // where the resolved UP gets stamped
      variacaoProdutoId: 'CH1',
      quantidade: 3,
    });
    // A User-Products member resolves from its OWN item, never from variations[].
    expect(res.tasks[1]).toMatchObject({ variacaoProdutoId: 'CH2', variationId: null });
  });

  it('⚠️ every variation of ONE legacy listing gets its own task — the shared item id must not dedup them', () => {
    // All three share `itemId: MLB111` and none has a UP yet, so a dedup keyed
    // on the item alone would send the first and silently drop the other two.
    const row = familyRow({
      links: [{ isUserProductModel: false }],
      children: [
        child('CH1', [{ id: 101, produtoMercadoLivreOuterRef: PARENT_LINK_REF }]),
        child('CH2', [{ id: 102, produtoMercadoLivreOuterRef: PARENT_LINK_REF }]),
        child('CH3', [{ id: 103, produtoMercadoLivreOuterRef: PARENT_LINK_REF }]),
      ],
    });
    const res = run(
      row,
      new Map([
        ['CH1', 1],
        ['CH2', 2],
        ['CH3', 0],
      ]),
    );

    expect(res.skips).toEqual([]);
    expect(res.tasks.map((t) => [t.variacaoProdutoId, t.variationId, t.quantidade])).toEqual([
      ['CH1', 101, 1],
      ['CH2', 102, 2],
      ['CH3', 103, 0],
    ]);
  });

  it('a legacy member whose UP is already stamped sends straight to it — no resolve needed', () => {
    const row = familyRow({
      links: [{ isUserProductModel: false }],
      children: [
        child('CH1', [
          { id: 101, userProductId: 'MLBU-V1', produtoMercadoLivreOuterRef: PARENT_LINK_REF },
        ]),
      ],
    });
    const res = run(row, new Map([['CH1', 4]]));
    expect(res.tasks).toHaveLength(1);
    expect(res.tasks[0]).toMatchObject({
      userProductId: 'MLBU-V1',
      itemId: 'MLB111',
      quantidade: 4,
    });
  });

  it('a legacy member with no id at all skips `sem-item-id` — and its siblings still send', () => {
    const row = familyRow({
      links: [{ isUserProductModel: false }],
      children: [
        child('CH1', [{ produtoMercadoLivreOuterRef: PARENT_LINK_REF }]),
        child('CH2', [{ id: 102, produtoMercadoLivreOuterRef: PARENT_LINK_REF }]),
      ],
    });
    const res = run(
      row,
      new Map([
        ['CH1', 3],
        ['CH2', 5],
      ]),
    );

    expect(res.skips).toEqual([
      { produtoId: 'CH1', reason: 'sem-item-id', itemId: 'MLB111', linkDocId: 'link1' },
    ]);
    expect(res.tasks).toHaveLength(1);
    expect(res.tasks[0]).toMatchObject({ variacaoProdutoId: 'CH2', variationId: 102 });
  });

  it('a member with a UP but no itemId still sends — the id is only needed to RESOLVE one', () => {
    const row = familyRow({
      links: [{ isUserProductModel: true }],
      children: [
        child('CH1', [{ userProductId: 'MLBU-A', produtoMercadoLivreOuterRef: PARENT_LINK_REF }]),
      ],
    });
    const res = run(row, new Map([['CH1', 2]]));
    expect(res.skips).toEqual([]);
    // Falls back to the family's own id for logging.
    expect(res.tasks[0]).toMatchObject({ itemId: 'MLB111', userProductId: 'MLBU-A' });
  });

  it('every rung ABOVE the mode split still applies (estado E, status gate, kit virtual)', () => {
    expect(run(familyRow({ links: [{ estado: 'E' }] })).skips[0]?.reason).toBe('anuncio-em-erro');
    expect(run(familyRow({ links: [{ status: 'closed' }] })).skips[0]?.reason).toBe(
      'status-nao-enviavel',
    );
    expect(run(familyRow(), new Map()).skips[0]?.reason).toBe('kit-virtual');
  });

  it('modo defaults to items, so nothing changes for a conta that never opts in', () => {
    const res = buildSendTasks(familyRow(), new Map([['PROD', 7]]), {
      integracaoId: CONTA,
      depositoId: DEPOSITO_ID,
      sweepId: 'sweep-1',
      sweepComputedAtMs: T4,
    });
    expect(res.tasks[0]).toMatchObject({ kind: 'item', userProductId: null });
  });
});
