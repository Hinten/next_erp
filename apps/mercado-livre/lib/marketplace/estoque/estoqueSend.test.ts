import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { z } from 'zod';
import { Timestamp, type Firestore } from 'firebase-admin/firestore';
import { logger } from 'firebase-functions/logger';
import {
  MercadoLivreHttpError,
  MercadoLivreNetworkError,
  MercadoLivreReauthRequiredError,
  type MlItem,
  type MlUserProductStock,
} from '@delfrance/integrations-mercado-livre';
import { estoqueMercadoLivreSyncCollection } from '@delfrance/data/admin/collections';
import { makeEstoqueUid } from '@delfrance/schemas';

import {
  PAUSE_REENQUEUE_JITTER_MAX_S,
  STOCK_KIT_VIRTUAL_SKIP_FLAG_ENV,
  STOCK_SEND_MAX_ATTEMPTS,
  STOCK_SYNC_FLAG_ENV,
  type StockFamilyRow,
  buildSendTasks,
} from './bulkEstoquePlan';
import { MlTasksDisabledError } from '../notificacoes/mlTasks';
import {
  AumentoNaoConfirmadoError,
  EscritaRevertidaPeloMlError,
  type MlStockSendTask,
  STOCK_REVERT_MAX_RESENDS,
  STOCK_SENT_JA_SINCRONIZADO,
  type StockContextLoader,
  type StockSendDeps,
  type StockSendContext,
  mlStockSendTaskSchema,
  processStockSendTask,
} from './estoqueSend';

/* ------------------------------ fake Firestore ----------------------------- */
// Doc-level fake: `collection(path).doc(id)` with get / set({ merge }) + an
// opLog. The handler makes no collection queries on the HAPPY path — payloads
// carry the sweep-computed quantities AND the writeback target — so the only
// Firestore surface a successful send touches is the pause-state doc get and the
// two merge writebacks.
//
// The TERMINAL 4xx branch is the exception, and it needs three more capabilities
// (mirroring the fake in itemsStatusSync.test.ts): a whole-collection read (the
// UP member lookup), a collectionGroup query whose docs carry
// `ref.parent.parent.id` (the family sibling read), and a transaction with REAL
// optimistic concurrency — a pass-through would report green for exactly the
// unguarded read-modify-write #707's prune runs inside a transaction to avoid.

type DocData = Record<string, unknown>;

interface FakeSnap {
  updateTime?: Timestamp;
  exists: boolean;
  id: string;
  data: () => DocData | undefined;
}

interface FakeRef {
  id: string;
  __path: string;
}

interface FakeQuery {
  __isQuery: true;
  get(): Promise<{ docs: FakeQueryDoc[]; empty: boolean; size: number }>;
}

interface FakeQueryDoc {
  updateTime?: Timestamp;
  id: string;
  __path: string;
  exists: boolean;
  data: () => DocData;
  ref: { id: string; __path: string; parent: { parent: { id: string } } };
}

interface FakeTx {
  get(target: FakeRef | FakeQuery): Promise<unknown>;
  set(ref: FakeRef, data: DocData, opts?: { merge?: boolean }): void;
  update(ref: FakeRef, patch: DocData): void;
}

/** `produtos/<id>/variacaoMercadoLivre` → `<id>`. */
function parentDocId(colPath: string): string {
  const segs = colPath.split('/').filter(Boolean);
  return segs[segs.length - 2] ?? '';
}

class FakeDb {
  readonly cols = new Map<string, Map<string, DocData>>();
  readonly opLog: Array<{ op: 'get' | 'set' | 'update'; path: string }> = [];
  readonly batchGets: Array<{ paths: string[]; fieldMask: string[] }> = [];
  getAllError: unknown = null;
  /** Document versions — what makes `runTransaction` below a real OCC loop. */
  readonly versions = new Map<string, number>();
  /** Runs inside the read→commit window, so a test can interleave a competing writer. */
  onBeforeCommit: (() => void | Promise<void>) | null = null;

  col(path: string): Map<string, DocData> {
    let c = this.cols.get(path);
    if (!c) this.cols.set(path, (c = new Map()));
    return c;
  }

  seed(path: string, id: string, data: DocData): void {
    this.col(path).set(id, data);
  }
  docs(path: string): Map<string, DocData> {
    return this.col(path);
  }
  /**
   * A competing writer, for the `onBeforeCommit` race hook: merges a patch AND
   * bumps the version, which is what makes the reading transaction lose at
   * commit. `seed()` deliberately does neither — a seed is initial state, and
   * bumping there would make every transaction retry once.
   */
  raceWrite(path: string, id: string, patch: DocData): void {
    this.col(path).set(id, { ...(this.col(path).get(id) ?? {}), ...patch });
    this.bump(path, id);
  }
  private bump(path: string, id: string): void {
    const k = `${path}/${id}`;
    this.versions.set(k, (this.versions.get(k) ?? 0) + 1);
  }

  private snapOf(entries: Array<[string, DocData, string]>) {
    return {
      docs: entries.map(([id, d, colPath]) => ({
        id,
        __path: colPath,
        updateTime: Timestamp.fromMillis(this.versions.get(`${colPath}/${id}`) ?? 0),
        exists: true,
        data: () => d,
        ref: { id, __path: colPath, parent: { parent: { id: parentDocId(colPath) } } },
      })),
      empty: entries.length === 0,
      size: entries.length,
    };
  }

  collection(path: string): {
    doc: (id: string) => FakeDocRef;
    get: () => Promise<{ docs: FakeQueryDoc[]; empty: boolean; size: number }>;
  } {
    const self = this;
    return {
      // The UP member lookup reads the CHILD's whole `variacaoMercadoLivre`
      // subcollection and filters in code — no `where`, hence no index.
      get: async () => {
        self.opLog.push({ op: 'get', path });
        return self.snapOf([...self.col(path)].map(([id, d]) => [id, d, path]));
      },
      doc(id: string): FakeDocRef {
        const col = self.col(path);
        return {
          id,
          __path: path,
          path: `${path}/${id}`,
          get: async () => {
            self.opLog.push({ op: 'get', path: `${path}/${id}` });
            return {
              exists: col.has(id),
              id,
              updateTime: Timestamp.fromMillis(self.versions.get(`${path}/${id}`) ?? 0),
              data: () => col.get(id),
            };
          },
          set: (data: DocData, opts?: { merge?: boolean }) => {
            self.opLog.push({ op: 'set', path: `${path}/${id}` });
            if (opts?.merge) col.set(id, { ...(col.get(id) ?? {}), ...data });
            else col.set(id, { ...data });
            self.bump(path, id);
          },
          // `update()` backs both the parent-denorm arm of `applyItemStatusToLink`
          // and every `mergeIfExists` link writeback. The missing-doc failure
          // MUST carry gRPC code 5, because that is what `isNotFound` narrows on
          // — a bare Error would make `mergeIfExists` rethrow instead of
          // resolving false, and the ghost-doc regression would go unnoticed.
          // FieldValue sentinels are stored verbatim (the denorm's own semantics
          // are covered in itemsStatusSync.test.ts).
          update: async (data: DocData) => {
            self.opLog.push({ op: 'update', path: `${path}/${id}` });
            if (!col.has(id)) {
              throw Object.assign(new Error(`NOT_FOUND: ${path}/${id}`), { code: 5 });
            }
            col.set(id, { ...(col.get(id) ?? {}), ...data });
            self.bump(path, id);
          },
        };
      },
    };
  }

  async getAll(
    ...args: Array<FakeDocRef | { fieldMask?: readonly string[] }>
  ): Promise<FakeSnap[]> {
    if (this.getAllError != null) throw this.getAllError;
    const last = args.at(-1);
    const readOptions =
      last && !('__path' in last) ? (args.pop() as { fieldMask?: readonly string[] }) : undefined;
    const refs = args as FakeDocRef[];
    const fieldMask = [...(readOptions?.fieldMask ?? [])];
    this.batchGets.push({
      paths: refs.map((ref) => ref.path),
      fieldMask,
    });
    return refs.map((ref) => {
      const raw = this.cols.get(ref.__path)?.get(ref.id);
      const data =
        raw == null || fieldMask.length === 0
          ? raw
          : Object.fromEntries(
              fieldMask.filter((field) => field in raw).map((field) => [field, raw[field]]),
            );
      return { exists: raw != null, id: ref.id, data: () => data };
    });
  }

  collectionGroup(groupId: string): FakeQuery {
    const self = this;
    const clauses: Array<[string, unknown]> = [];
    let cap: number | null = null;
    const q: FakeQuery & {
      where: (f: string, op: string, v: unknown) => FakeQuery;
      limit: (n: number) => FakeQuery;
    } = {
      __isQuery: true,
      where(field: string, _op: string, value: unknown) {
        clauses.push([field, value]);
        return q;
      },
      limit(n: number) {
        cap = n;
        return q;
      },
      // ⚠️ Re-evaluated per call, never captured. A transaction retry MUST see
      // what the winning writer committed; a frozen snapshot would make an OCC
      // guard look broken and, worse, make a missing one look fine.
      async get() {
        const entries: Array<[string, DocData, string]> = [];
        for (const [path, col] of self.cols) {
          if (path.split('/').pop() !== groupId) continue;
          for (const [id, d] of col) {
            if (clauses.every(([f, v]) => d[f] === v)) entries.push([id, d, path]);
          }
        }
        return self.snapOf(cap == null ? entries : entries.slice(0, cap));
      },
    };
    return q;
  }

  /**
   * A transaction fake with REAL optimistic concurrency, not a pass-through.
   * Records the version of every document the callback READS and re-checks them
   * at commit; a competing write re-runs the callback against the new state,
   * which is what makes #707's "re-derive the plan from `tx.get`" guard testable
   * rather than decorative. Copied from the fake in itemsStatusSync.test.ts.
   */
  async runTransaction<T>(fn: (tx: FakeTx) => Promise<T>): Promise<T> {
    for (let attempt = 0; attempt < 5; attempt += 1) {
      const readVersions = new Map<string, number>();
      const writes: Array<() => void> = [];
      const self = this;
      const note = (path: string, id: string) =>
        readVersions.set(`${path}/${id}`, self.versions.get(`${path}/${id}`) ?? 0);
      const tx: FakeTx = {
        get: async (target: FakeRef | FakeQuery) => {
          if ('__isQuery' in target) {
            const snap = await target.get();
            for (const d of snap.docs) note(d.__path, d.id);
            return snap;
          }
          note(target.__path, target.id);
          const col = self.cols.get(target.__path);
          return {
            exists: col?.has(target.id) ?? false,
            id: target.id,
            data: () => col?.get(target.id),
          };
        },
        set: (ref: FakeRef, data: DocData, opts?: { merge?: boolean }) => {
          writes.push(() => {
            const col = self.col(ref.__path);
            col.set(ref.id, opts?.merge ? { ...(col.get(ref.id) ?? {}), ...data } : { ...data });
            self.opLog.push({ op: 'set', path: `${ref.__path}/${ref.id}` });
            self.bump(ref.__path, ref.id);
          });
        },
        update: (ref: FakeRef, patch: DocData) => {
          writes.push(() => {
            const col = self.col(ref.__path);
            if (!col.has(ref.id)) throw Object.assign(new Error('NOT_FOUND'), { code: 5 });
            col.set(ref.id, { ...(col.get(ref.id) ?? {}), ...patch });
            self.opLog.push({ op: 'update', path: `${ref.__path}/${ref.id}` });
            self.bump(ref.__path, ref.id);
          });
        },
      };
      const out = await fn(tx);
      // The race window: a competing writer commits after our reads and before
      // our commit. Fires ONCE so a retry is not itself raced forever.
      const hook = this.onBeforeCommit;
      this.onBeforeCommit = null;
      if (hook) await hook();
      const stale = [...readVersions].some(([k, v]) => (this.versions.get(k) ?? 0) !== v);
      if (stale) continue; // OCC conflict → re-run against fresh state
      for (const w of writes) w();
      return out;
    }
    throw new Error('transaction failed after 5 attempts');
  }
}

interface FakeDocRef {
  id: string;
  __path: string;
  path: string;
  get: () => Promise<FakeSnap>;
  set: (data: DocData, opts?: { merge?: boolean }) => void;
  update: (data: DocData) => Promise<void>;
}

function asDb(db: FakeDb): Firestore {
  return db as unknown as Firestore;
}

/* --------------------------------- helpers --------------------------------- */

const CONTA = 'conta-A';
const DEP_REF = 'documents/depositos/DEP';
const NOW_MS = Date.parse('2026-07-24T12:00:00.000Z');
const NOW_US = NOW_MS * 1000;
/** The 0-based attempt index on which the 4xx branch stops retrying and records. */
const LAST_ATTEMPT = STOCK_SEND_MAX_ATTEMPTS - 1;
/** When "the sweep" computed the payload's quantities — 42s before NOW. */
const SWEEP_MS = NOW_MS - 42_000;

const STATE_PATH = estoqueMercadoLivreSyncCollection.resolvePath({});
const LINK_PATH = 'produtos/PROD/produtoMercadoLivre';

function seedProduto(db: FakeDb, produtoId: string, extra: DocData = {}): void {
  db.seed('produtos', produtoId, {
    ehKit: false,
    ehKitVirtual: false,
    componentesKit: null,
    ...extra,
  });
}

function seedEstoque(
  db: FakeDb,
  produtoId: string,
  quantidade: unknown,
  quantidadeReservada: unknown = 0,
  estoqueDocId = makeEstoqueUid(produtoId, 'DEP'),
): void {
  db.seed(`produtos/${produtoId}/estoques`, estoqueDocId, {
    quantidade,
    quantidadeReservada,
  });
}

function estoqueSnapshot(
  ...refs: Array<[produtoId: string, estoqueDocId: string | null]>
): NonNullable<MlStockSendTask['estoqueSnapshot']> {
  return {
    depositoId: 'DEP',
    refs: refs.map(([produtoId, estoqueDocId]) => ({ produtoId, estoqueDocId })),
  };
}

function payload(over: Partial<MlStockSendTask> = {}): MlStockSendTask {
  return {
    integracaoId: CONTA,
    produtoId: 'PROD',
    itemId: 'MLB111',
    kind: 'item',
    userProductId: null,
    varLinkDocId: null,
    variacaoProdutoId: null,
    variationId: null,
    linkDocId: 'link1',
    quantidade: 10,
    variations: null,
    estoqueSnapshot: null,
    sweepComputedAtMs: SWEEP_MS,
    sweepId: 'sweep-1',
    reenqueues: 0,
    ...over,
  };
}

/**
 * ML's own words for a watermarked cover photo, as this path would store them.
 * Module-scoped: both the success writeback and the terminal-4xx branch assert
 * on it, and they live in different describes.
 */
const MODERACAO = {
  nome: 'WATERMARK',
  dataCriacao: null,
  motivo: "A foto de capa contém marcas d'água.",
  remedio: 'Corrija suas fotos de capa.',
  secoes: ['pictures'],
  evidencias: [],
};

/** Seed the writeback-target link doc (only the writeback/error tests need it). */
function seedLink(db: FakeDb, extra: DocData = {}): void {
  db.seed(LINK_PATH, 'link1', {
    contaOuterRef: `documents/integracao/${CONTA}`,
    id: 'MLB111',
    estado: 'p',
    status: 'active',
    sub_status: null,
    isUserProductModel: false,
    ...extra,
  });
}

/**
 * A legacy-model listing as `GET /items/{id}` reports it — #831's completion
 * read. Every live variation sits at quantity 2, so a carried-over entry is
 * distinguishable from any payload value the specs use.
 */
function vivo(ids: readonly (number | string)[]): MlItem {
  return {
    id: 'MLB111',
    status: 'active',
    sub_status: [],
    variations: ids.map((id) => ({ id, available_quantity: 2 })),
  } as MlItem;
}

interface HarnessOpts {
  /** The integração doc the context loader resolves (default: has the depósito). */
  conta?: DocData;
  updateItem?: (id: string, body: Record<string, unknown>) => Promise<MlItem>;
  /**
   * The terminal 4xx branch AND (#831) the legacy `variations[]` completion
   * read. Default: a healthy listing with NO `variations` — which is why every
   * bulk-send spec must supply its own live array.
   */
  getItem?: (id: string) => Promise<MlItem>;
  /** #706 multiorigem: the read-before-write. Default: one seller_warehouse, version '7'. */
  getUserProductStock?: (
    userProductId: string,
  ) => Promise<{ stock: MlUserProductStock; version: string | null }>;
  putUserProductSellerWarehouseStock?: (
    userProductId: string,
    version: string,
    locations: ReadonlyArray<{ store_id: string; network_node_id: string; quantity: number }>,
  ) => Promise<{ stock: MlUserProductStock | null; version: string | null }>;
  resolveChannelContext?: StockSendContext['resolveChannelContext'];
  jitterSec?: (maxS: number) => number;
  /**
   * Cloud Tasks attempt index. Defaults to 0 — the FIRST attempt, exactly as a
   * fresh dispatch arrives — so a spec that wants the terminal branch has to say
   * `retryCount: LAST_ATTEMPT` out loud.
   */
  retryCount?: number;
  /** True only for the Cloud Tasks wrapper; inline/manual retries keep payload quantities. */
  refreshStockOnRetry?: boolean;
  /** The multiorigin confirmation wait. Default: resolves at once. */
  sleep?: (ms: number) => Promise<void>;
}

function makeHarness(opts: HarnessOpts = {}) {
  const db = new FakeDb();
  const updateItem = vi.fn(
    opts.updateItem ??
      (async (_id: string, _body: Record<string, unknown>): Promise<MlItem> => ({
        id: 'MLB111',
        status: 'active',
        sub_status: [],
      })),
  );
  const getItem = vi.fn(
    opts.getItem ??
      (async (_id: string): Promise<MlItem> => ({
        id: 'MLB111',
        status: 'active',
        sub_status: [],
      })),
  );
  /**
   * What the DEFAULT stock read reports per User Product: 3 until a write
   * succeeds, then what that write carried — so the confirmation read that
   * follows every real write sees ML keep it, as a healthy ML does. A spec that
   * overrides `getUserProductStock` owns its own answers.
   */
  const estoqueNoMl = new Map<string, number>();
  const getUserProductStock = vi.fn(
    opts.getUserProductStock ??
      (async (userProductId: string) => ({
        stock: {
          id: userProductId,
          locations: [
            {
              type: 'seller_warehouse',
              store_id: 'STORE-1',
              network_node_id: 'NODE-1',
              quantity: estoqueNoMl.get(userProductId) ?? 3,
            },
          ],
        } as MlUserProductStock,
        version: '7' as string | null,
      })),
  );
  const putPadrao = async (
    userProductId: string,
    _version: string,
    locations: ReadonlyArray<{ store_id: string; network_node_id: string; quantity: number }>,
  ) => ({
    stock: {
      id: userProductId,
      locations: locations.map((l) => ({ ...l, type: 'seller_warehouse' })),
    } as MlUserProductStock,
    // A successful write earns a NEW version; the handler ignores it today.
    version: '8' as string | null,
  });
  const putUserProductSellerWarehouseStock = vi.fn(
    async (
      userProductId: string,
      version: string,
      locations: ReadonlyArray<{ store_id: string; network_node_id: string; quantity: number }>,
    ) => {
      const resp = await (opts.putUserProductSellerWarehouseStock ?? putPadrao)(
        userProductId,
        version,
        locations,
      );
      const escrito = locations[0]?.quantity;
      if (escrito != null) estoqueNoMl.set(userProductId, escrito);
      return resp;
    },
  );
  const apiFactory = vi.fn((_cfg: { getAccessToken: () => Promise<string> }) => ({
    updateItem,
    getItem,
    getUserProductStock,
    putUserProductSellerWarehouseStock,
  }));
  const contextLoader: StockContextLoader = vi.fn(async () => ({
    conta: opts.conta ?? { depositoOuterRef: DEP_REF },
    resolveChannelContext:
      opts.resolveChannelContext ??
      (async () => ({
        accessToken: 'tok',
        getAccessToken: async () => 'tok',
        invalidateAccessToken: vi.fn(),
      })),
  }));
  const enqueue = vi.fn(async () => {});
  const jitterSec = vi.fn(opts.jitterSec ?? ((_maxS: number) => 0));
  /** The multiorigin confirmation wait — instant here, but recorded. */
  const sleep = vi.fn(opts.sleep ?? (async (_ms: number) => {}));
  const deps: StockSendDeps = {
    scheduler: { enqueue },
    nowMs: NOW_MS,
    contextLoader,
    apiFactory,
    jitterSec,
    retryCount: opts.retryCount ?? 0,
    refreshStockOnRetry: opts.refreshStockOnRetry ?? false,
    sleep,
  };
  return {
    db,
    deps,
    enqueue,
    sleep,
    updateItem,
    getItem,
    getUserProductStock,
    putUserProductSellerWarehouseStock,
    apiFactory,
    jitterSec,
  };
}

type Harness = ReturnType<typeof makeHarness>;

function run(h: Harness, p: unknown = payload()) {
  return processStockSendTask(asDb(h.db), p, h.deps);
}

beforeEach(() => {
  // The handler is gated on the master flag (#805), which is unset in this
  // process — without this every spec below would short-circuit into the gate.
  vi.stubEnv(STOCK_SYNC_FLAG_ENV, '1');
  vi.spyOn(logger, 'info').mockImplementation(() => {});
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  vi.spyOn(console, 'error').mockImplementation(() => {});
});

afterEach(() => {
  // `restoreAllMocks` does NOT unstub envs — both calls are required.
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

/* ---------------------------------- tests ---------------------------------- */

describe('mlStockSendTaskSchema', () => {
  it('fills the defaults and rejects junk', () => {
    const parsed = mlStockSendTaskSchema.parse({
      integracaoId: CONTA,
      produtoId: 'PROD',
      itemId: 'MLB111',
      kind: 'item',
      linkDocId: 'link1',
      sweepComputedAtMs: SWEEP_MS,
      sweepId: 'sweep-1',
    });
    expect(parsed).toEqual(payload({ quantidade: null }));
    expect(() => mlStockSendTaskSchema.parse({ integracaoId: CONTA })).toThrow();
    expect(() => mlStockSendTaskSchema.parse(payload({ kind: 'family' as never }))).toThrow();
    expect(() => mlStockSendTaskSchema.parse(payload({ quantidade: 1.5 }))).toThrow();
    expect(() =>
      mlStockSendTaskSchema.parse(
        payload({ quantidade: null, variations: [{ id: 101, available_quantity: -1 }] }),
      ),
    ).toThrow();
  });

  it('accepts both modern and pre-#693 bulk entries while preserving child metadata', () => {
    const modern = mlStockSendTaskSchema.parse(
      payload({
        quantidade: null,
        variations: [{ id: 101, produtoId: 'CHILD', available_quantity: 4 }],
      }),
    );
    const legacy = mlStockSendTaskSchema.parse(
      payload({ quantidade: null, variations: [{ id: 101, available_quantity: 4 }] }),
    );

    expect(modern.variations).toEqual([{ id: 101, produtoId: 'CHILD', available_quantity: 4 }]);
    expect(legacy.variations).toEqual([{ id: 101, available_quantity: 4 }]);
  });

  it('accepts a buildSendTasks draft verbatim (the sweep-side wire contract)', () => {
    const row: StockFamilyRow = {
      anchorId: 'PROD',
      anchor: {
        produtoId: 'PROD',
        ehKit: false,
        ehKitVirtual: false,
        publicado: true,
        componentesKit: null,
        timestampMs: null,
        estoque: null,
        componentEstoques: [],
      },
      integracoesComProduto: [CONTA],
      links: [
        {
          id: 'MLB111',
          estado: 'p',
          status: 'active',
          sub_status: [],
          isUserProductModel: false,
          linkDocId: 'link1',
        },
      ],
      children: [],
    };
    const built = buildSendTasks(row, new Map([['PROD', 7]]), {
      integracaoId: CONTA,
      depositoId: 'DEP',
      sweepId: 'sweep-1',
      sweepComputedAtMs: SWEEP_MS,
    });
    expect(built.skips).toEqual([]);
    expect(built.tasks).toHaveLength(1);
    // The compile-time half of the contract: a draft IS a valid schema input
    // (field names/nullability drift fails typecheck on this assignment).
    const drafts: Array<z.input<typeof mlStockSendTaskSchema>> = built.tasks;
    expect(mlStockSendTaskSchema.parse(drafts[0])).toEqual(
      payload({ quantidade: 7, estoqueSnapshot: estoqueSnapshot(['PROD', null]) }),
    );
  });
});

describe('member hot-path budget (#1285)', () => {
  it.each(['variationItem', 'userProductStock'] as const)(
    '%s adds no member reads or writes',
    async (kind) => {
      const h = makeHarness();
      seedLink(h.db, { isUserProductModel: true });
      h.db.seed(varPath('CHILD'), 'v1', {
        itemId: 'MLB111',
        estado: 'E',
        errors: ['queued before the latch'],
      });
      await run(
        h,
        payload({
          kind,
          variacaoProdutoId: 'CHILD',
          varLinkDocId: 'v1',
          userProductId: kind === 'userProductStock' ? 'MLBU-1' : null,
        }),
      );
      expect(h.db.batchGets).toEqual([]);
      expect(h.db.opLog).toEqual([
        { op: 'get', path: `${STATE_PATH}/${CONTA}` },
        { op: 'update', path: `${LINK_PATH}/link1` },
      ]);
      expect(h.db.docs(varPath('CHILD')).get('v1')).toMatchObject({ estado: 'E' }); // queued tasks may finish, never erase a later error
      expect(h.getItem).not.toHaveBeenCalled();
      expect(h.updateItem).toHaveBeenCalledTimes(kind === 'variationItem' ? 1 : 0);
      // Two ML reads, zero Firestore ones: the read-before-write, and the
      // confirmation that ML kept the write (it silently reverts some).
      expect(h.getUserProductStock).toHaveBeenCalledTimes(kind === 'userProductStock' ? 2 : 0);
      expect(h.putUserProductSellerWarehouseStock).toHaveBeenCalledTimes(
        kind === 'userProductStock' ? 1 : 0,
      );
    },
  );
});

describe('processStockSendTask — payload parse', () => {
  it('malformed payload → dropped, nothing read, nothing enqueued, no ML call', async () => {
    const h = makeHarness();
    const res = await run(h, { integracaoId: CONTA, topic: 'not-a-stock-task' });
    expect(res).toEqual({ outcome: 'dropped', reason: 'payload-invalido' });
    expect(h.db.opLog).toHaveLength(0);
    expect(h.enqueue).not.toHaveBeenCalled();
    expect(h.apiFactory).not.toHaveBeenCalled();
    expect(vi.mocked(console.error)).toHaveBeenCalledTimes(1);
  });
});

describe('processStockSendTask — master flag (#805)', () => {
  // '0' is the acceptance criterion's own wording ("flipping the flag to 0");
  // unset is the DEPLOYED steady state, since the flag ships off. `envFlag` is
  // true only on exactly '1', so both are off — and an already-enqueued backlog
  // must reach ML on neither.
  for (const [label, value] of [
    ['flipped to 0', '0'],
    ['unset', undefined],
  ] as const) {
    it(`${label} → skipped, zero Firestore reads, no token resolve, no ML call`, async () => {
      vi.stubEnv(STOCK_SYNC_FLAG_ENV, value);
      const h = makeHarness();

      const res = await run(h);

      expect(res).toEqual({ outcome: 'skipped', reason: 'sync-desabilitado' });
      // The gate sits before the pause-gate get, so a drained task reads nothing.
      expect(h.db.opLog).toHaveLength(0);
      // No API client is ever built ⇒ no access token is resolved or refreshed.
      expect(h.apiFactory).not.toHaveBeenCalled();
      expect(h.updateItem).not.toHaveBeenCalled();
      expect(h.enqueue).not.toHaveBeenCalled();
      // The conta has to be identifiable in the log — an operator draining a
      // backlog needs to know WHICH conta went quiet.
      expect(vi.mocked(console.warn)).toHaveBeenCalledWith(
        expect.stringContaining(STOCK_SYNC_FLAG_ENV),
        expect.objectContaining({ integracaoId: CONTA, itemId: 'MLB111', sweepId: 'sweep-1' }),
      );
    });
  }

  it("stays enabled on exactly '1' — the gate does not swallow a live send", async () => {
    vi.stubEnv(STOCK_SYNC_FLAG_ENV, '1');
    const h = makeHarness();
    seedLink(h.db);

    const res = await run(h);

    expect(res).toEqual({ outcome: 'sent', reason: null });
    expect(h.updateItem).toHaveBeenCalledWith('MLB111', { available_quantity: 10 });
  });
});

describe('processStockSendTask — pause gate', () => {
  it('paused conta → re-enqueues itself past the pause with the injected jitter', async () => {
    const h = makeHarness({ jitterSec: () => 7 });
    // 90.5s of pause remaining → ceil = 91s, + 7s jitter = 98s.
    h.db.seed(STATE_PATH, CONTA, { pausedUntilUs: NOW_US + 90_500_000 });

    const res = await run(h, payload({ reenqueues: 2 }));

    expect(res).toEqual({ outcome: 'paused-requeued', reason: null });
    expect(h.jitterSec).toHaveBeenCalledWith(PAUSE_REENQUEUE_JITTER_MAX_S);
    expect(h.enqueue).toHaveBeenCalledExactlyOnceWith(payload({ reenqueues: 3 }), {
      scheduleDelaySeconds: 98,
    });
    expect(h.apiFactory).not.toHaveBeenCalled();
    expect(h.updateItem).not.toHaveBeenCalled();
  });

  it('re-enqueue cap (default 10) → dropped loudly, next sweep re-covers', async () => {
    const h = makeHarness();
    h.db.seed(STATE_PATH, CONTA, { pausedUntilUs: NOW_US + 60_000_000 });

    const res = await run(h, payload({ reenqueues: 10 }));

    expect(res).toEqual({ outcome: 'dropped', reason: 'pausa-reenqueues-esgotados' });
    expect(h.enqueue).not.toHaveBeenCalled();
    expect(h.updateItem).not.toHaveBeenCalled();
    expect(vi.mocked(console.error)).toHaveBeenCalledTimes(1);
  });

  it('paused + MERCADO_LIVRE_TASKS_DISABLED → clean drop, never a retry-looping throw', async () => {
    const h = makeHarness();
    h.db.seed(STATE_PATH, CONTA, { pausedUntilUs: NOW_US + 60_000_000 });
    h.enqueue.mockRejectedValueOnce(new MlTasksDisabledError());

    const res = await run(h, payload({ reenqueues: 1 }));

    expect(res).toEqual({ outcome: 'dropped', reason: 'tasks-desabilitadas' });
    expect(h.updateItem).not.toHaveBeenCalled();
    expect(vi.mocked(console.warn)).toHaveBeenCalledTimes(1);
  });

  it('an EXPIRED pause does not gate — the task sends normally', async () => {
    const h = makeHarness();
    h.db.seed(STATE_PATH, CONTA, { pausedUntilUs: NOW_US - 1 });

    const res = await run(h);

    expect(res).toEqual({ outcome: 'sent', reason: null });
    expect(h.enqueue).not.toHaveBeenCalled();
    expect(h.updateItem).toHaveBeenCalledExactlyOnceWith('MLB111', { available_quantity: 10 });
  });
});

describe('processStockSendTask — deterministic skips', () => {
  it('integração sem depósito → skipped before any token/ML work', async () => {
    const h = makeHarness({ conta: { nome: 'sem depósito' } });

    const res = await run(h);

    expect(res).toEqual({ outcome: 'skipped', reason: 'sem-deposito' });
    expect(h.apiFactory).not.toHaveBeenCalled();
    expect(h.updateItem).not.toHaveBeenCalled();
    expect(vi.mocked(console.warn)).toHaveBeenCalledWith(expect.stringContaining('sem depósito'), {
      integracaoId: CONTA,
      itemId: 'MLB111',
    });
  });
});

describe('processStockSendTask — request bodies (payload verbatim)', () => {
  it('quantidade → exactly { available_quantity }, and ONLY the state-doc read', async () => {
    const h = makeHarness();
    seedLink(h.db);

    const res = await run(h, payload({ quantidade: 7 }));

    expect(res).toEqual({ outcome: 'sent', reason: null });
    expect(h.updateItem).toHaveBeenCalledExactlyOnceWith('MLB111', { available_quantity: 7 });
    // The WHOLE Firestore op log: the pause-state get before the call, then
    // the link writeback — no produto/link/children/estoque read anywhere. The
    // writeback is an `update` (mergeIfExists), never a `set`: a link deleted
    // mid-flight must not be resurrected as a ghost.
    expect(h.db.opLog).toEqual([
      { op: 'get', path: `${STATE_PATH}/${CONTA}` },
      { op: 'update', path: `${LINK_PATH}/link1` },
    ]);
  });

  it('variations → the array is COMPLETED against the live listing (#831)', async () => {
    // NOT "passes through untouched", which is what this spec used to assert.
    // ML deletes every variation a `variations[]` body omits, so the payload is
    // a patch and the wire body has to name every live variation.
    const h = makeHarness({ getItem: async () => vivo([101, 102]) });
    const variations = [
      { id: 101, available_quantity: 5 },
      { id: 102, available_quantity: 0 },
    ];

    const res = await run(h, payload({ quantidade: null, variations }));

    expect(res).toEqual({ outcome: 'sent', reason: null });
    expect(h.getItem).toHaveBeenCalledExactlyOnceWith('MLB111');
    // NEAR-MISS CONTROL: the payload was already complete, so the body is
    // byte-identical to the pre-#831 one. The completion must not disturb the
    // ordinary path.
    expect(h.updateItem).toHaveBeenCalledExactlyOnceWith('MLB111', { variations });
  });

  it('a variation the payload OMITS rides along at ML own quantity', async () => {
    // The routine case: `buildSendTasks` dropped child 102 as `kit-virtual` or
    // `status-nao-enviavel`. Before #831 this body deleted it.
    const h = makeHarness({ getItem: async () => vivo([101, 102]) });

    const res = await run(
      h,
      payload({ quantidade: null, variations: [{ id: 101, available_quantity: 5 }] }),
    );

    expect(res).toEqual({ outcome: 'sent', reason: null });
    expect(h.updateItem).toHaveBeenCalledExactlyOnceWith('MLB111', {
      variations: [
        { id: 101, available_quantity: 5 },
        { id: 102, available_quantity: 2 },
      ],
    });
  });

  it('a live variation we hold NO link for is preserved — no local check can see it', async () => {
    // There is no child row for 999, so nothing is skip-logged and the array
    // looks complete by every planner-side measure while the PUT deletes it.
    const h = makeHarness({ getItem: async () => vivo([101, 999]) });

    await run(h, payload({ quantidade: null, variations: [{ id: 101, available_quantity: 5 }] }));

    expect(h.updateItem.mock.calls[0]?.[1]).toEqual({
      variations: [
        { id: 101, available_quantity: 5 },
        { id: 999, available_quantity: 2 },
      ],
    });
  });

  it('the completion read FAILS → the partial array is never sent', async () => {
    // No fallback. A body that cannot be proven complete is a body that deletes,
    // so this rides the queue backoff instead.
    const h = makeHarness({
      getItem: async () => {
        throw new MercadoLivreHttpError('boom', 500, {});
      },
    });

    await expect(
      run(h, payload({ quantidade: null, variations: [{ id: 101, available_quantity: 5 }] })),
    ).rejects.toThrow('boom');
    expect(h.updateItem).not.toHaveBeenCalled();
  });

  it.each([
    ['a User-Products listing', { id: 'MLB111', family_name: 'Camiseta', variations: [] }],
    ['a listing reporting no variations', { id: 'MLB111', variations: [] }],
  ])('%s → skipped/modelo-divergente, no PUT', async (_label, item) => {
    const h = makeHarness({ getItem: async () => item as MlItem });

    const res = await run(
      h,
      payload({ quantidade: null, variations: [{ id: 101, available_quantity: 5 }] }),
    );

    expect(res).toEqual({ outcome: 'skipped', reason: 'modelo-divergente' });
    expect(h.updateItem).not.toHaveBeenCalled();
  });

  it('a live variation with no usable available_quantity → skipped, no PUT', async () => {
    // Inventing 0 for it would PAUSE that variation (out_of_stock); omitting it
    // would delete it. Neither is acceptable, so nothing is sent.
    const h = makeHarness({
      getItem: async () =>
        ({
          id: 'MLB111',
          variations: [
            { id: 101, available_quantity: 2 },
            { id: 102, available_quantity: null },
          ],
        }) as MlItem,
    });

    const res = await run(
      h,
      payload({ quantidade: null, variations: [{ id: 101, available_quantity: 5 }] }),
    );

    expect(res).toEqual({ outcome: 'skipped', reason: 'quantidade-viva-ausente' });
    expect(h.updateItem).not.toHaveBeenCalled();
  });

  it('a payload id ML no longer reports is omitted, logged, AND pruned', async () => {
    // Completing the array is exactly what stops ML from ever answering
    // `item.variations.invalid` about this id, so the prune cannot be driven by
    // a rejection any more — it runs from the completion read instead, which
    // holds stronger evidence: it SEES the stale id rather than inferring it.
    const h = makeHarness({ getItem: async () => vivo([101]) });
    seedLink(h.db);
    seedMembro(h.db, 'C1', 'v1', { id: 101 });
    seedMembro(h.db, 'C2', 'v2', { id: 404 });

    await run(
      h,
      payload({
        quantidade: null,
        variations: [
          { id: 101, available_quantity: 5 },
          { id: 404, available_quantity: 1 },
        ],
      }),
    );

    expect(h.updateItem).toHaveBeenCalledExactlyOnceWith('MLB111', {
      variations: [{ id: 101, available_quantity: 5 }],
    });
    expect(vi.mocked(console.warn)).toHaveBeenCalledWith(
      expect.stringContaining('que o ML não reporta mais'),
      expect.objectContaining({ itemId: 'MLB111', fantasmas: ['404'] }),
    );
    // The self-heal, now evidence-led: the stale member is marked, so
    // `membroPodeEnviar` drops it and the NEXT sweep builds a clean payload.
    expect(h.db.docs(varPath('C2')).get('v2')).toMatchObject({
      status: 'closed',
      sub_status: ['deleted'],
    });
    expect(h.db.docs(varPath('C1')).get('v1')).not.toHaveProperty('status');
  });

  it('a send that DROPPED part of its intent does not clear the #781 diagnosis', async () => {
    // ML accepted a body carrying less than we meant to send, so this is not the
    // healed listing #781 is about. Clearing here would erase the diagnosis on
    // the very write that failed to apply.
    const h = makeHarness({ getItem: async () => vivo([101]) });
    seedLink(h.db, {
      errors: ['diagnóstico anterior'],
      causas: [{ code: 'item.variations.invalid', mensagem: 'x' }],
    });
    seedMembro(h.db, 'C2', 'v2', { id: 404 });

    const res = await run(
      h,
      payload({
        quantidade: null,
        variations: [
          { id: 101, available_quantity: 5 },
          { id: 404, available_quantity: 1 },
        ],
      }),
    );

    expect(res).toEqual({ outcome: 'sent', reason: null });
    expect(h.db.docs(LINK_PATH).get('link1')).toMatchObject({ errors: ['diagnóstico anterior'] });
  });

  it('NEAR-MISS CONTROL: with NO fantasma the same send DOES clear it', async () => {
    // Without this pair the spec above would pass just as well against a build
    // that never clears at all.
    const h = makeHarness({ getItem: async () => vivo([101]) });
    seedLink(h.db, {
      errors: ['diagnóstico anterior'],
      causas: [{ code: 'item.variations.invalid', mensagem: 'x' }],
    });

    await run(h, payload({ quantidade: null, variations: [{ id: 101, available_quantity: 5 }] }));

    expect(h.db.docs(LINK_PATH).get('link1')).toMatchObject({ errors: [], causas: [] });
  });

  it('EVERY payload id stale → no PUT at all, and the diagnosis survives', async () => {
    // The limit case. The completed array would be ML's own values handed
    // straight back: a write that changes nothing, reports `sent`, and — before
    // this was fixed — cleared the failure diagnosis on the way out.
    const h = makeHarness({ getItem: async () => vivo([900]) });
    seedLink(h.db, { errors: ['diagnóstico anterior'], causas: [] });
    seedMembro(h.db, 'C1', 'v1', { id: 101 });
    seedMembro(h.db, 'C2', 'v2', { id: 102 });

    const res = await run(
      h,
      payload({
        quantidade: null,
        variations: [
          { id: 101, available_quantity: 5 },
          { id: 102, available_quantity: 7 },
        ],
      }),
    );

    expect(res).toEqual({ outcome: 'skipped', reason: 'todas-variacoes-fantasma' });
    expect(h.updateItem).not.toHaveBeenCalled();
    expect(h.db.docs(LINK_PATH).get('link1')).toMatchObject({ errors: ['diagnóstico anterior'] });
    // Both stale members pruned, so the next sweep stops re-sending ids ML does
    // not have — and the listing's silence becomes visible instead of looking
    // like a healthy sync.
    for (const [child, doc] of [
      ['C1', 'v1'],
      ['C2', 'v2'],
    ] as const) {
      expect(h.db.docs(varPath(child)).get(doc)).toMatchObject({
        status: 'closed',
        sub_status: ['deleted'],
      });
    }
    expect(vi.mocked(console.error)).toHaveBeenCalledWith(
      expect.stringContaining('nenhuma das variações do payload existe no ML'),
      expect.objectContaining({ itemId: 'MLB111' }),
    );
  });

  it('409 on the PUT → RE-READS and re-derives; the stale body is never resent', async () => {
    // Root `CLAUDE.md` rule 7. If what changed underneath us was a variation
    // being ADDED, resending the captured array deletes it — the exact defect
    // this whole block exists to prevent, reintroduced by the retry.
    let leituras = 0;
    const h = makeHarness({
      getItem: async () => (++leituras === 1 ? vivo([101]) : vivo([101, 777])),
      updateItem: vi
        .fn()
        .mockRejectedValueOnce(new MercadoLivreHttpError('conflict', 409, {}))
        .mockResolvedValueOnce({ id: 'MLB111', status: 'active', sub_status: [] } as MlItem),
    });

    const res = await run(
      h,
      payload({ quantidade: null, variations: [{ id: 101, available_quantity: 5 }] }),
    );

    expect(res).toEqual({ outcome: 'sent', reason: null });
    expect(h.getItem).toHaveBeenCalledTimes(2);
    expect(h.updateItem.mock.calls[0]?.[1]).toEqual({
      variations: [{ id: 101, available_quantity: 5 }],
    });
    // The second body carries the variation that appeared between the two reads.
    expect(h.updateItem.mock.calls[1]?.[1]).toEqual({
      variations: [
        { id: 101, available_quantity: 5 },
        { id: 777, available_quantity: 2 },
      ],
    });
  });

  it('a PERSISTENT 409 rethrows instead of latching a healthy listing', async () => {
    // ML's own remedy for `item optimistic locking error` is to WAIT, which is
    // what the queue's backoff is. Falling into the terminal-4xx ladder would
    // spend every attempt on it and then stamp `estado 'E'`.
    const h = makeHarness({
      getItem: async () => vivo([101]),
      updateItem: async () => {
        throw new MercadoLivreHttpError('conflict', 409, {});
      },
    });

    await expect(
      run(h, payload({ quantidade: null, variations: [{ id: 101, available_quantity: 5 }] })),
    ).rejects.toThrow('conflict');
  });

  it('a scalar send still costs exactly ONE ML call — no completion read', async () => {
    const h = makeHarness();

    await run(h, payload({ quantidade: 7 }));

    expect(h.getItem).not.toHaveBeenCalled();
  });

  it('quantidade AND variations both null → dropped, no ML call', async () => {
    const h = makeHarness();

    const res = await run(h, payload({ quantidade: null, variations: null }));

    expect(res).toEqual({ outcome: 'dropped', reason: 'payload-sem-quantidade' });
    expect(h.updateItem).not.toHaveBeenCalled();
    expect(vi.mocked(console.error)).toHaveBeenCalledTimes(1);
  });

  it('quantidade AND variations both non-null → variations win, loudly', async () => {
    const h = makeHarness({ getItem: async () => vivo([101]) });
    const variations = [{ id: 101, available_quantity: 3 }];

    const res = await run(h, payload({ quantidade: 9, variations }));

    expect(res).toEqual({ outcome: 'sent', reason: null });
    expect(h.updateItem).toHaveBeenCalledExactlyOnceWith('MLB111', { variations });
    expect(vi.mocked(console.warn)).toHaveBeenCalledWith(
      expect.stringContaining('variations vence'),
      expect.objectContaining({ integracaoId: CONTA, itemId: 'MLB111' }),
    );
  });

  it("every 'sent' logs ageMs = now − sweepComputedAtMs (staleness observability)", async () => {
    const h = makeHarness();

    await run(h, payload({ sweepComputedAtMs: NOW_MS - 90_000 }));

    expect(vi.mocked(logger.info)).toHaveBeenCalledWith(
      expect.stringContaining('enviado'),
      expect.objectContaining({ ageMs: 90_000, itemId: 'MLB111', sweepId: 'sweep-1' }),
    );
  });
});

describe('processStockSendTask — retry stock refresh (#693)', () => {
  it('first attempts of every protocol perform zero produto/estoque BatchGets', async () => {
    const item = makeHarness();
    await run(item, payload({ quantidade: 7, estoqueSnapshot: estoqueSnapshot(['PROD', null]) }));

    const variationItem = makeHarness();
    await run(
      variationItem,
      payload({
        kind: 'variationItem',
        itemId: 'MLB-CHILD',
        variacaoProdutoId: 'CHILD',
        quantidade: 8,
        estoqueSnapshot: estoqueSnapshot(['CHILD', null]),
      }),
    );

    const bulk = makeHarness({ getItem: async () => vivo([101]) });
    await run(
      bulk,
      payload({
        quantidade: null,
        estoqueSnapshot: estoqueSnapshot(['CHILD', null]),
        variations: [{ id: 101, produtoId: 'CHILD', available_quantity: 9 }],
      }),
    );

    const userProduct = makeHarness();
    await run(
      userProduct,
      payload({
        kind: 'userProductStock',
        userProductId: 'MLBU-1',
        variacaoProdutoId: 'CHILD',
        quantidade: 10,
        estoqueSnapshot: estoqueSnapshot(['CHILD', null]),
      }),
    );

    for (const h of [item, variationItem, bulk, userProduct]) {
      expect(h.db.batchGets).toEqual([]);
    }
    expect(vi.mocked(logger.info)).toHaveBeenCalledWith(
      expect.stringContaining('fonte da quantidade'),
      expect.objectContaining({
        stockRefresh: expect.objectContaining({
          refreshed: false,
          source: 'payload',
          produtoReadCount: 0,
          estoqueReadCount: 0,
          componentRefCount: 0,
        }),
      }),
    );
    expect(item.updateItem).toHaveBeenCalledWith('MLB111', { available_quantity: 7 });
    expect(variationItem.updateItem).toHaveBeenCalledWith('MLB-CHILD', {
      available_quantity: 8,
    });
    expect(bulk.updateItem).toHaveBeenCalledWith('MLB111', {
      variations: [{ id: 101, available_quantity: 9 }],
    });
    expect(userProduct.putUserProductSellerWarehouseStock).toHaveBeenCalledWith('MLBU-1', '7', [
      expect.objectContaining({ quantity: 10 }),
    ]);
  });

  it('a real Cloud Tasks retry replaces the scalar quantity with two bounded BatchGets', async () => {
    const h = makeHarness({ retryCount: 1, refreshStockOnRetry: true });
    seedProduto(h.db, 'PROD');
    seedEstoque(h.db, 'PROD', 19, 2);

    const res = await run(h, payload({ quantidade: 99 }));

    expect(res).toEqual({ outcome: 'sent', reason: null });
    expect(h.updateItem).toHaveBeenCalledWith('MLB111', { available_quantity: 17 });
    expect(h.db.batchGets).toEqual([
      {
        paths: ['produtos/PROD'],
        fieldMask: ['ehKit', 'ehKitVirtual', 'componentesKit'],
      },
      {
        paths: [`produtos/PROD/estoques/${makeEstoqueUid('PROD', 'DEP')}`],
        fieldMask: ['quantidade', 'quantidadeReservada'],
      },
    ]);
    expect(vi.mocked(logger.info)).toHaveBeenCalledWith(
      expect.stringContaining('fonte da quantidade'),
      expect.objectContaining({
        stockRefresh: expect.objectContaining({
          refreshed: true,
          source: 'cloud-task-retry',
          produtoReadCount: 1,
          estoqueReadCount: 1,
        }),
      }),
    );
  });

  it('a modern retry reads the exact legacy auto-id captured by the sweep', async () => {
    const h = makeHarness({ retryCount: 1, refreshStockOnRetry: true });
    seedProduto(h.db, 'PROD');
    seedEstoque(h.db, 'PROD', 21, 3, 'legacy-auto-stock-row');

    await run(
      h,
      payload({
        quantidade: 99,
        estoqueSnapshot: estoqueSnapshot(['PROD', 'legacy-auto-stock-row']),
      }),
    );

    expect(h.db.batchGets[1]).toEqual({
      paths: ['produtos/PROD/estoques/legacy-auto-stock-row'],
      fieldMask: ['quantidade', 'quantidadeReservada'],
    });
    expect(h.updateItem).toHaveBeenCalledExactlyOnceWith('MLB111', {
      available_quantity: 18,
    });
    expect(vi.mocked(logger.info)).toHaveBeenCalledWith(
      expect.stringContaining('fonte da quantidade'),
      expect.objectContaining({
        stockRefresh: expect.objectContaining({
          locatorSource: 'snapshot',
          legacyEstoqueRefCount: 1,
          missingLocatorCount: 0,
        }),
      }),
    );
  });

  it('a null locator detects canonical stock created after the sweep', async () => {
    const h = makeHarness({ retryCount: 1, refreshStockOnRetry: true });
    seedProduto(h.db, 'PROD');
    seedEstoque(h.db, 'PROD', 12, 1);

    await run(h, payload({ quantidade: 80, estoqueSnapshot: estoqueSnapshot(['PROD', null]) }));

    expect(h.updateItem).toHaveBeenCalledExactlyOnceWith('MLB111', {
      available_quantity: 11,
    });
  });

  it('an old task with no canonical stock falls back to its whole original payload', async () => {
    const h = makeHarness({ retryCount: 1, refreshStockOnRetry: true });
    seedProduto(h.db, 'PROD');
    seedEstoque(h.db, 'PROD', 99, 0, 'legacy-auto-not-discoverable-by-point-id');

    const res = await run(h, payload({ quantidade: 37 }));

    expect(res).toEqual({ outcome: 'sent', reason: null });
    expect(h.updateItem).toHaveBeenCalledExactlyOnceWith('MLB111', {
      available_quantity: 37,
    });
    expect(vi.mocked(console.warn)).toHaveBeenCalledWith(
      expect.stringContaining('payload original inteiro'),
      expect.objectContaining({
        reason: 'refresh-sem-snapshot-legado',
        stockRefresh: expect.objectContaining({ refreshed: false, missingLocatorCount: 1 }),
      }),
    );
  });

  it('a deleted exact stock row is authoritative zero, never an old-payload fallback', async () => {
    const h = makeHarness({ retryCount: 1, refreshStockOnRetry: true });
    seedProduto(h.db, 'PROD');

    await run(
      h,
      payload({
        quantidade: 44,
        estoqueSnapshot: estoqueSnapshot(['PROD', 'legacy-row-deleted-after-sweep']),
      }),
    );

    expect(h.db.batchGets[1]?.paths).toEqual([
      'produtos/PROD/estoques/legacy-row-deleted-after-sweep',
    ]);
    expect(h.updateItem).toHaveBeenCalledExactlyOnceWith('MLB111', {
      available_quantity: 0,
    });
    expect(vi.mocked(console.warn)).not.toHaveBeenCalledWith(
      expect.stringContaining('payload original inteiro'),
      expect.anything(),
    );
  });

  it('a snapshot from another depósito skips before any produto or estoque BatchGet', async () => {
    const h = makeHarness({ retryCount: 1, refreshStockOnRetry: true });

    const res = await run(
      h,
      payload({
        quantidade: 44,
        estoqueSnapshot: {
          depositoId: 'DEP-ANTIGO',
          refs: [{ produtoId: 'PROD', estoqueDocId: 'legacy-row' }],
        },
      }),
    );

    expect(res).toEqual({ outcome: 'skipped', reason: 'refresh-deposito-alterado' });
    expect(h.db.batchGets).toEqual([]);
    expect(h.apiFactory).not.toHaveBeenCalled();
  });

  it('a new constraining component without a locator falls back before stock reads', async () => {
    const h = makeHarness({ retryCount: 1, refreshStockOnRetry: true });
    seedProduto(h.db, 'PROD', {
      ehKit: true,
      componentesKit: { COMP: { quantidade: 2, limitarEstoque: true, timestamp: null } },
    });

    await run(h, payload({ quantidade: 31, estoqueSnapshot: estoqueSnapshot(['PROD', null]) }));

    expect(h.db.batchGets).toEqual([
      {
        paths: ['produtos/PROD'],
        fieldMask: ['ehKit', 'ehKitVirtual', 'componentesKit'],
      },
    ]);
    expect(h.updateItem).toHaveBeenCalledExactlyOnceWith('MLB111', {
      available_quantity: 31,
    });
    expect(vi.mocked(console.warn)).toHaveBeenCalledWith(
      expect.stringContaining('payload original inteiro'),
      expect.objectContaining({ reason: 'refresh-localizador-incompleto' }),
    );
  });

  it('one missing bulk locator falls back atomically without mixing fresh quantities', async () => {
    const h = makeHarness({
      retryCount: 1,
      refreshStockOnRetry: true,
      getItem: async () => vivo([101, 102]),
    });
    seedProduto(h.db, 'A');
    seedProduto(h.db, 'B');
    seedEstoque(h.db, 'A', 90);
    seedEstoque(h.db, 'B', 80);

    await run(
      h,
      payload({
        quantidade: null,
        estoqueSnapshot: estoqueSnapshot(['A', makeEstoqueUid('A', 'DEP')]),
        variations: [
          { id: 101, produtoId: 'A', available_quantity: 3 },
          { id: 102, produtoId: 'B', available_quantity: 4 },
        ],
      }),
    );

    expect(h.db.batchGets).toHaveLength(1);
    expect(h.updateItem).toHaveBeenCalledExactlyOnceWith('MLB111', {
      variations: [
        { id: 101, available_quantity: 3 },
        { id: 102, available_quantity: 4 },
      ],
    });
  });

  it('conflicting duplicate locators also cause one whole-payload fallback', async () => {
    const h = makeHarness({ retryCount: 1, refreshStockOnRetry: true });
    seedProduto(h.db, 'PROD');

    await run(
      h,
      payload({
        quantidade: 29,
        estoqueSnapshot: estoqueSnapshot(['PROD', 'legacy-a'], ['PROD', 'legacy-b']),
      }),
    );

    expect(h.db.batchGets).toHaveLength(1);
    expect(h.updateItem).toHaveBeenCalledExactlyOnceWith('MLB111', {
      available_quantity: 29,
    });
    expect(vi.mocked(console.warn)).toHaveBeenCalledWith(
      expect.stringContaining('payload original inteiro'),
      expect.objectContaining({ reason: 'refresh-localizador-incompleto' }),
    );
  });

  it('malformed locator metadata stays parseable and falls back without a bad doc path', async () => {
    const h = makeHarness({ retryCount: 1, refreshStockOnRetry: true });
    seedProduto(h.db, 'PROD');

    await run(
      h,
      payload({ quantidade: 27, estoqueSnapshot: estoqueSnapshot(['PROD', 'bad/path']) }),
    );

    expect(h.db.batchGets).toHaveLength(1);
    expect(h.updateItem).toHaveBeenCalledExactlyOnceWith('MLB111', {
      available_quantity: 27,
    });
    expect(vi.mocked(console.warn)).toHaveBeenCalledWith(
      expect.stringContaining('payload original inteiro'),
      expect.objectContaining({ reason: 'refresh-localizador-incompleto' }),
    );
  });

  it('the manual retry ladder keeps its just-computed payload verbatim', async () => {
    const h = makeHarness({ retryCount: 1, refreshStockOnRetry: false });

    await run(h, payload({ quantidade: 23 }));

    expect(h.db.batchGets).toEqual([]);
    expect(h.updateItem).toHaveBeenCalledWith('MLB111', { available_quantity: 23 });
  });

  it('a pause re-enqueue refreshes even when the Cloud Tasks attempt index reset to zero', async () => {
    const h = makeHarness({ retryCount: 0, refreshStockOnRetry: false });
    seedProduto(h.db, 'PROD');
    seedEstoque(h.db, 'PROD', 14, 3);

    await run(h, payload({ reenqueues: 1, quantidade: 70 }));

    expect(h.updateItem).toHaveBeenCalledWith('MLB111', { available_quantity: 11 });
    expect(h.db.batchGets).toHaveLength(2);
    expect(vi.mocked(logger.info)).toHaveBeenCalledWith(
      expect.stringContaining('fonte da quantidade'),
      expect.objectContaining({
        stockRefresh: expect.objectContaining({ source: 'pause-reenqueue', reenqueues: 1 }),
      }),
    );
  });

  it('an account that is still paused re-enqueues before any refresh read', async () => {
    const h = makeHarness({ retryCount: 2, refreshStockOnRetry: true });
    h.db.seed(STATE_PATH, CONTA, { pausedUntilUs: NOW_US + 60_000_000 });

    const res = await run(h, payload({ reenqueues: 1 }));

    expect(res).toEqual({ outcome: 'paused-requeued', reason: null });
    expect(h.db.batchGets).toEqual([]);
    expect(h.apiFactory).not.toHaveBeenCalled();
  });

  it('the first dispatch after a pause expires reads fresh stock', async () => {
    const h = makeHarness();
    h.db.seed(STATE_PATH, CONTA, { pausedUntilUs: NOW_US - 1 });
    seedProduto(h.db, 'PROD');
    seedEstoque(h.db, 'PROD', 6);

    await run(h, payload({ reenqueues: 1, quantidade: 88 }));

    expect(h.updateItem).toHaveBeenCalledWith('MLB111', { available_quantity: 6 });
    expect(h.db.batchGets).toHaveLength(2);
  });

  it('variationItem and userProductStock both target the child produto', async () => {
    const variation = makeHarness({ retryCount: 1, refreshStockOnRetry: true });
    seedProduto(variation.db, 'CHILD');
    seedEstoque(variation.db, 'CHILD', 12, 2);
    await run(
      variation,
      payload({ kind: 'variationItem', variacaoProdutoId: 'CHILD', quantidade: 77 }),
    );

    const up = makeHarness({ retryCount: 1, refreshStockOnRetry: true });
    seedProduto(up.db, 'CHILD');
    seedEstoque(up.db, 'CHILD', 9, 1);
    await run(
      up,
      payload({
        kind: 'userProductStock',
        userProductId: 'MLBU-1',
        variacaoProdutoId: 'CHILD',
        quantidade: 66,
      }),
    );

    expect(variation.db.batchGets[0]?.paths).toEqual(['produtos/CHILD']);
    expect(variation.updateItem).toHaveBeenCalledWith('MLB111', { available_quantity: 10 });
    expect(up.db.batchGets[0]?.paths).toEqual(['produtos/CHILD']);
    expect(up.putUserProductSellerWarehouseStock).toHaveBeenCalledWith('MLBU-1', '7', [
      expect.objectContaining({ store_id: 'STORE-1', network_node_id: 'NODE-1', quantity: 8 }),
    ]);
  });

  it('bulk refresh deduplicates repeated produto ids and never sends internal metadata to ML', async () => {
    const h = makeHarness({
      retryCount: 1,
      refreshStockOnRetry: true,
      getItem: async () => vivo([101, 102]),
    });
    seedProduto(h.db, 'CHILD');
    seedEstoque(h.db, 'CHILD', 13);

    await run(
      h,
      payload({
        quantidade: null,
        variations: [
          { id: 101, produtoId: 'CHILD', available_quantity: 1 },
          { id: 102, produtoId: 'CHILD', available_quantity: 2 },
        ],
      }),
    );

    expect(h.db.batchGets.map((batch) => batch.paths)).toEqual([
      ['produtos/CHILD'],
      [`produtos/CHILD/estoques/${makeEstoqueUid('CHILD', 'DEP')}`],
    ]);
    expect(h.updateItem).toHaveBeenCalledWith('MLB111', {
      variations: [
        { id: 101, available_quantity: 13 },
        { id: 102, available_quantity: 13 },
      ],
    });
  });

  it('shared kit components are read once and each kit uses its own component minimum', async () => {
    const h = makeHarness({
      retryCount: 1,
      refreshStockOnRetry: true,
      getItem: async () => vivo([101, 102]),
    });
    seedProduto(h.db, 'KIT-A', {
      ehKit: true,
      componentesKit: { COMP: { quantidade: 2, limitarEstoque: true, timestamp: null } },
    });
    seedProduto(h.db, 'KIT-B', {
      ehKit: true,
      componentesKit: { COMP: { quantidade: 4, limitarEstoque: true, timestamp: null } },
    });
    seedEstoque(h.db, 'COMP', 20);

    await run(
      h,
      payload({
        quantidade: null,
        estoqueSnapshot: estoqueSnapshot(
          ['KIT-A', null],
          ['COMP', makeEstoqueUid('COMP', 'DEP')],
          ['KIT-B', null],
        ),
        variations: [
          { id: 101, produtoId: 'KIT-A', available_quantity: 99 },
          { id: 102, produtoId: 'KIT-B', available_quantity: 99 },
        ],
      }),
    );

    expect(h.db.batchGets[1]?.paths).toEqual([
      `produtos/KIT-A/estoques/${makeEstoqueUid('KIT-A', 'DEP')}`,
      `produtos/KIT-B/estoques/${makeEstoqueUid('KIT-B', 'DEP')}`,
      `produtos/COMP/estoques/${makeEstoqueUid('COMP', 'DEP')}`,
    ]);
    expect(vi.mocked(logger.info)).toHaveBeenCalledWith(
      expect.stringContaining('fonte da quantidade'),
      expect.objectContaining({
        stockRefresh: expect.objectContaining({ componentRefCount: 1, estoqueReadCount: 3 }),
      }),
    );
    expect(h.updateItem).toHaveBeenCalledWith('MLB111', {
      variations: [
        { id: 101, available_quantity: 10 },
        { id: 102, available_quantity: 5 },
      ],
    });
  });

  it('stock tolerance preserves zeroing, negative-reservation safety, floor and max clamp', async () => {
    vi.stubEnv('MERCADO_LIVRE_STOCK_MAX', '500');
    const ids = ['MISSING', 'NEG-RES', 'NEGATIVE', 'HIGH'];
    const h = makeHarness({
      retryCount: 1,
      refreshStockOnRetry: true,
      getItem: async () => vivo([101, 102, 103, 104]),
    });
    for (const id of ids) seedProduto(h.db, id);
    seedEstoque(h.db, 'NEG-RES', 8.9, -20);
    seedEstoque(h.db, 'NEGATIVE', -4.2, 0);
    seedEstoque(h.db, 'HIGH', 250_000, Number.NaN);

    await run(
      h,
      payload({
        quantidade: null,
        estoqueSnapshot: estoqueSnapshot(
          ['MISSING', null],
          ['NEG-RES', makeEstoqueUid('NEG-RES', 'DEP')],
          ['NEGATIVE', makeEstoqueUid('NEGATIVE', 'DEP')],
          ['HIGH', makeEstoqueUid('HIGH', 'DEP')],
        ),
        variations: ids.map((produtoId, index) => ({
          id: 101 + index,
          produtoId,
          available_quantity: 40,
        })),
      }),
    );

    expect(h.updateItem).toHaveBeenCalledWith('MLB111', {
      variations: [
        { id: 101, available_quantity: 0 },
        { id: 102, available_quantity: 8 },
        { id: 103, available_quantity: 0 },
        { id: 104, available_quantity: 500 },
      ],
    });
  });

  it('virtual kits send by default; the escape hatch skips scalar and filters bulk children', async () => {
    const normal = makeHarness({ retryCount: 1, refreshStockOnRetry: true });
    seedProduto(normal.db, 'PROD', {
      ehKit: true,
      ehKitVirtual: true,
      componentesKit: { COMP: { quantidade: 2, limitarEstoque: true, timestamp: null } },
    });
    seedEstoque(normal.db, 'COMP', 9);
    await run(
      normal,
      payload({
        quantidade: 70,
        estoqueSnapshot: estoqueSnapshot(['PROD', null], ['COMP', makeEstoqueUid('COMP', 'DEP')]),
      }),
    );
    expect(normal.updateItem).toHaveBeenCalledWith('MLB111', { available_quantity: 4 });

    vi.stubEnv(STOCK_KIT_VIRTUAL_SKIP_FLAG_ENV, '1');
    const scalar = makeHarness({ retryCount: 1, refreshStockOnRetry: true });
    seedProduto(scalar.db, 'PROD', { ehKit: true, ehKitVirtual: true });
    const scalarResult = await run(
      scalar,
      payload({ estoqueSnapshot: estoqueSnapshot(['PROD', null]) }),
    );
    expect(scalarResult).toEqual({ outcome: 'skipped', reason: 'kit-virtual' });
    expect(scalar.apiFactory).not.toHaveBeenCalled();

    const bulk = makeHarness({
      retryCount: 1,
      refreshStockOnRetry: true,
      getItem: async () => vivo([101, 102]),
    });
    seedProduto(bulk.db, 'VIRTUAL', { ehKit: true, ehKitVirtual: true });
    seedProduto(bulk.db, 'PLAIN');
    seedEstoque(bulk.db, 'PLAIN', 7);
    await run(
      bulk,
      payload({
        quantidade: null,
        estoqueSnapshot: estoqueSnapshot(
          ['VIRTUAL', null],
          ['PLAIN', makeEstoqueUid('PLAIN', 'DEP')],
        ),
        variations: [
          { id: 101, produtoId: 'VIRTUAL', available_quantity: 90 },
          { id: 102, produtoId: 'PLAIN', available_quantity: 90 },
        ],
      }),
    );
    expect(bulk.updateItem).toHaveBeenCalledWith('MLB111', {
      variations: [
        { id: 101, available_quantity: 2 },
        { id: 102, available_quantity: 7 },
      ],
    });

    const allBulk = makeHarness({ retryCount: 1, refreshStockOnRetry: true });
    seedProduto(allBulk.db, 'VIRTUAL', { ehKit: true, ehKitVirtual: true });
    const allBulkResult = await run(
      allBulk,
      payload({
        quantidade: null,
        estoqueSnapshot: estoqueSnapshot(['VIRTUAL', null]),
        variations: [{ id: 101, produtoId: 'VIRTUAL', available_quantity: 90 }],
      }),
    );
    expect(allBulkResult).toEqual({ outcome: 'skipped', reason: 'kit-virtual' });
    expect(allBulk.apiFactory).not.toHaveBeenCalled();
  });

  it('read-set samples stop at 20 entries and mark truncation without losing exact counts', async () => {
    const ids = Array.from({ length: 21 }, (_, index) => `P-${index + 1}`);
    const h = makeHarness({
      retryCount: 1,
      refreshStockOnRetry: true,
      getItem: async () => vivo(ids.map((_, index) => 101 + index)),
    });
    for (const id of ids) {
      seedProduto(h.db, id);
      seedEstoque(h.db, id, 1);
    }

    await run(
      h,
      payload({
        quantidade: null,
        variations: ids.map((produtoId, index) => ({
          id: 101 + index,
          produtoId,
          available_quantity: 20,
        })),
      }),
    );

    expect(vi.mocked(logger.info)).toHaveBeenCalledWith(
      expect.stringContaining('fonte da quantidade'),
      expect.objectContaining({
        stockRefresh: expect.objectContaining({
          produtoReadCount: 21,
          estoqueReadCount: 21,
          produtoIdsSample: ids.slice(0, 20),
          estoquePathsSample: ids
            .slice(0, 20)
            .map((id) => `produtos/${id}/estoques/${makeEstoqueUid(id, 'DEP')}`),
          readSetTruncated: true,
        }),
      }),
    );
  });

  it('old bulk tasks without produtoId skip without scans, stock reads or ML calls', async () => {
    const h = makeHarness({ retryCount: 1, refreshStockOnRetry: true });

    const res = await run(
      h,
      payload({ quantidade: null, variations: [{ id: 101, available_quantity: 8 }] }),
    );

    expect(res).toEqual({ outcome: 'skipped', reason: 'refresh-sem-produto-id' });
    expect(h.db.batchGets).toEqual([]);
    expect(h.apiFactory).not.toHaveBeenCalled();
    expect(h.updateItem).not.toHaveBeenCalled();
  });

  it('a missing target produto skips the whole send before the estoque batch', async () => {
    const h = makeHarness({ retryCount: 1, refreshStockOnRetry: true });

    const res = await run(h);

    expect(res).toEqual({ outcome: 'skipped', reason: 'refresh-produto-ausente' });
    expect(h.db.batchGets).toEqual([
      {
        paths: ['produtos/PROD'],
        fieldMask: ['ehKit', 'ehKitVirtual', 'componentesKit'],
      },
    ]);
    expect(h.apiFactory).not.toHaveBeenCalled();
  });

  it('a Firestore BatchGet failure is rethrown for Cloud Tasks to retry', async () => {
    const h = makeHarness({ retryCount: 1, refreshStockOnRetry: true });
    const boom = new Error('batch unavailable');
    h.db.getAllError = boom;

    await expect(run(h)).rejects.toBe(boom);

    expect(h.apiFactory).not.toHaveBeenCalled();
  });
});

describe('processStockSendTask — writeback', () => {
  it('a SUCCESSFUL member send writes no status to the family link', () => {
    // The same one-member-speaks-for-the-family failure as the terminal branch,
    // in the success direction: `resp` describes ONE member while `linkDocId`
    // names the FAMILY. Writing `resp.status` there means a member coming back
    // `paused` on an accepted PUT makes the next sweep skip EVERY sibling as
    // `status-nao-enviavel`.
    const h = makeHarness({
      updateItem: async (): Promise<MlItem> => ({
        id: 'MLB-MEMBER-1',
        status: 'paused',
        sub_status: [],
      }),
    });
    h.db.seed(LINK_PATH, 'link1', {
      contaOuterRef: `documents/integracao/${CONTA}`,
      id: 'FAM-9',
      estado: 'p',
      status: 'active',
      sub_status: [],
      isUserProductModel: true,
      errors: ['uma falha antiga'],
    });

    return run(
      h,
      payload({
        kind: 'variationItem',
        itemId: 'MLB-MEMBER-1',
        variacaoProdutoId: 'CHILD-1',
        quantidade: 7,
      }),
    ).then((res) => {
      expect(res).toEqual({ outcome: 'sent', reason: null });
      const link = h.db.docs(LINK_PATH).get('link1');
      // The family keeps whatever the fold last concluded — one member's `paused`
      // does not become the family's.
      expect(link).toMatchObject({ estado: 'p', status: 'active' });
      // ...but the heal and the stamp are legitimately family-wide.
      expect(link).toMatchObject({ errors: [], causas: [], ultimaModificacao: NOW_MS });
    });
  });

  it('a successful SIMPLE send still writes the status through (unchanged)', async () => {
    const h = makeHarness({
      updateItem: async (): Promise<MlItem> => ({
        id: 'MLB111',
        status: 'paused',
        sub_status: ['out_of_stock'],
      }),
    });
    seedLink(h.db);

    const res = await run(h);

    expect(res).toEqual({ outcome: 'sent', reason: null });
    expect(h.db.docs(LINK_PATH).get('link1')).toMatchObject({
      estado: 'pa',
      status: 'paused',
      sub_status: ['out_of_stock'],
    });
  });

  it('merges the fresh ML status onto the payload-addressed link doc', async () => {
    const h = makeHarness({
      updateItem: async (): Promise<MlItem> => ({
        id: 'MLB111',
        status: 'paused',
        sub_status: ['out_of_stock'],
      }),
    });
    seedLink(h.db, { title: 'Produto PROD' });

    await run(h);

    expect(h.db.docs(LINK_PATH).get('link1')).toMatchObject({
      estado: 'pa', // estadoFromMlStatus('paused')
      status: 'paused',
      sub_status: ['out_of_stock'],
      ultimaModificacao: NOW_MS,
      // Merge discipline: untouched fields survive.
      contaOuterRef: `documents/integracao/${CONTA}`,
      title: 'Produto PROD',
      id: 'MLB111',
    });
  });

  it('the target comes from the payload — linkDocId under produtoId, never re-resolved', async () => {
    const h = makeHarness();
    h.db.seed('produtos/OTHER/produtoMercadoLivre', 'lk9', {
      contaOuterRef: `documents/integracao/${CONTA}`,
      id: 'MLB111',
      estado: 'p',
    });

    await run(h, payload({ produtoId: 'OTHER', linkDocId: 'lk9' }));

    expect(h.db.docs('produtos/OTHER/produtoMercadoLivre').get('lk9')).toMatchObject({
      estado: 'p',
      status: 'active',
      ultimaModificacao: NOW_MS,
    });
  });

  it('a link deleted mid-flight is NOT recreated — the writeback resolves to nothing', async () => {
    const h = makeHarness();
    // No seedLink: the sweep enqueued this task, then the link doc was deleted
    // (produto delete cascade, an operator unlinking, the UP-migration prune).
    const res = await run(h, payload({ quantidade: 7 }));

    // The send itself still succeeded — only the writeback had nowhere to land.
    expect(res).toEqual({ outcome: 'sent', reason: null });
    // The ghost regression: `merge` would have CREATED this doc holding only
    // the writeback keys — no contaOuterRef, no title, no id.
    expect(h.db.docs(LINK_PATH).has('link1')).toBe(false);
    expect(vi.mocked(console.warn)).toHaveBeenCalledWith(
      expect.stringContaining('link removido durante o envio'),
      expect.objectContaining({ linkDocId: 'link1', produtoId: 'PROD' }),
    );
  });

  it('a response without sub_status writes [] (never undefined on the wire)', async () => {
    const h = makeHarness({
      updateItem: async (): Promise<MlItem> => ({ id: 'MLB111', status: 'active' }),
    });
    seedLink(h.db);

    await run(h);

    expect(h.db.docs(LINK_PATH).get('link1')).toMatchObject({
      estado: 'p',
      status: 'active',
      sub_status: [],
      ultimaModificacao: NOW_MS,
    });
  });
});

describe('processStockSendTask — error policy', () => {
  it('429 WITH Retry-After → pause stamped from the header, counter bumped, RETHROW', async () => {
    const boom = new MercadoLivreHttpError('rate limited', 429, {}, 17);
    const h = makeHarness({
      updateItem: async (): Promise<MlItem> => {
        throw boom;
      },
    });
    seedLink(h.db);
    h.db.seed(STATE_PATH, CONTA, { pauseCount: 3 });

    await expect(run(h)).rejects.toBe(boom);

    expect(h.db.docs(STATE_PATH).get(CONTA)).toMatchObject({
      pausedUntilUs: (NOW_MS + 17_000) * 1000,
      pauseCount: 4,
      lastError: 'rate limited',
      lastErrorAtUs: NOW_US,
    });
    // The link is NOT error-stamped on a 429 (transient, not deterministic).
    expect(h.db.docs(LINK_PATH).get('link1')).toMatchObject({ estado: 'p' });
  });

  it('429 WITHOUT Retry-After → default ratePauseMin (5 min) pause, RETHROW', async () => {
    const boom = new MercadoLivreHttpError('rate limited', 429, {});
    const h = makeHarness({
      updateItem: async (): Promise<MlItem> => {
        throw boom;
      },
    });
    seedLink(h.db);

    await expect(run(h)).rejects.toBe(boom);

    expect(h.db.docs(STATE_PATH).get(CONTA)).toMatchObject({
      pausedUntilUs: (NOW_MS + 5 * 60 * 1000) * 1000,
      pauseCount: 1,
    });
  });

  it('4xx before the last attempt → RETHROW, nothing written, no verification GET', async () => {
    const boom = new MercadoLivreHttpError('ML 400: invalid', 400, null);
    for (const retryCount of [0, LAST_ATTEMPT - 1]) {
      const h = makeHarness({
        retryCount,
        updateItem: async (): Promise<MlItem> => {
          throw boom;
        },
      });
      seedLink(h.db);

      await expect(run(h)).rejects.toBe(boom);

      // ML answers 4xx for transient reasons too — one sample latches nothing.
      expect(h.db.docs(LINK_PATH).get('link1')).toMatchObject({ estado: 'p', status: 'active' });
      expect(h.db.docs(LINK_PATH).get('link1')).not.toHaveProperty('errors');
      // ...and it must not burn a quota call verifying something it will retry.
      expect(h.getItem).not.toHaveBeenCalled();
    }
  });

  it('5xx → RETHROW, nothing stamped anywhere', async () => {
    const boom = new MercadoLivreHttpError('ML 500: boom', 500, null);
    const h = makeHarness({
      updateItem: async (): Promise<MlItem> => {
        throw boom;
      },
    });
    seedLink(h.db);

    await expect(run(h)).rejects.toBe(boom);

    expect(h.db.docs(STATE_PATH).has(CONTA)).toBe(false);
    expect(h.db.docs(LINK_PATH).get('link1')).toMatchObject({ estado: 'p' });
  });

  it('network error → RETHROW (transient, queue retries)', async () => {
    const boom = new MercadoLivreNetworkError('fetch falhou');
    const h = makeHarness({
      updateItem: async (): Promise<MlItem> => {
        throw boom;
      },
    });
    seedLink(h.db);

    await expect(run(h)).rejects.toBe(boom);
  });

  it('reauth (dead credential) → NO rethrow, lastError on the state doc', async () => {
    const h = makeHarness({
      resolveChannelContext: async () => {
        throw new MercadoLivreReauthRequiredError('refresh_failed', 'reconecte a conta');
      },
    });
    seedLink(h.db);

    const res = await run(h);

    expect(res).toEqual({ outcome: 'erro-registrado', reason: 'reauth' });
    expect(h.db.docs(STATE_PATH).get(CONTA)).toMatchObject({
      lastError: 'reconecte a conta',
      lastErrorAtUs: NOW_US,
    });
    expect(h.updateItem).not.toHaveBeenCalled();
    expect(vi.mocked(console.error)).toHaveBeenCalledTimes(1);
  });

  describe('a 401 from ML itself', () => {
    const RECUSADO = { message: 'invalid access token', error: 'unauthorized', status: 401 };
    const comErro = (body: unknown, retryCount = 0) => {
      const err = new MercadoLivreReauthRequiredError('refresh_failed', 'recusado', 401, body);
      const h = makeHarness({
        retryCount,
        updateItem: async (): Promise<MlItem> => {
          throw err;
        },
      });
      seedLink(h.db);
      return { h, err };
    };

    it('refused ACCESS token → RETHROW, so the retry runs with a new token', async () => {
      for (let retryCount = 0; retryCount < STOCK_SEND_MAX_ATTEMPTS - 1; retryCount++) {
        const { h, err } = comErro(RECUSADO, retryCount);
        await expect(run(h)).rejects.toBe(err);
        expect(h.db.docs(STATE_PATH).has(CONTA)).toBe(false);
      }
    });

    it('refused on the LAST attempt → recorded, never an endless retry', async () => {
      const { h } = comErro(RECUSADO, STOCK_SEND_MAX_ATTEMPTS - 1);
      expect(await run(h)).toEqual({ outcome: 'erro-registrado', reason: 'reauth' });
      expect(h.db.docs(STATE_PATH).get(CONTA)).toMatchObject({ lastError: 'recusado' });
    });

    it('any other 401 (permissions) is still terminal on the first attempt', async () => {
      const { h } = comErro({ message: 'caller is not authorized', error: 'unauthorized' });
      expect(await run(h)).toEqual({ outcome: 'erro-registrado', reason: 'reauth' });
    });
  });
});

/**
 * #781. The old handler answered every 4xx by writing `estado: 'E'` and nothing
 * else — leaving `status: 'active'` on the link, which is the value the sweep's
 * gate reads. So the next tick rebuilt the identical payload and re-sent it, 96×
 * a day, forever. The fix asks ML what the listing actually IS and records THAT,
 * so the existing status whitelist can do its job.
 */
describe('processStockSendTask — terminal 4xx (last attempt verifies with ML)', () => {
  /** A 4xx from the PUT, with whatever the verification GET should then answer. */
  function terminal(getItem: HarnessOpts['getItem'], linkExtra: DocData = {}) {
    const h = makeHarness({
      retryCount: LAST_ATTEMPT,
      updateItem: async (): Promise<MlItem> => {
        throw new MercadoLivreHttpError('ML 400: invalid quantity', 400, null);
      },
      getItem,
    });
    seedLink(h.db, linkExtra);
    return h;
  }

  /**
   * ⚠️ #1252, and this path has BETTER evidence than the success writeback: the
   * verification GET above is a real `GET /items`, not a PUT echo. So a stored
   * reason ML no longer reports is stale here for exactly the same reason, and
   * clearing it costs nothing.
   *
   * Before this, the branch wrote a fresh `status` and left `moderacoes`
   * standing — producing `{ estado: 'E', status: 'active', sub_status: [],
   * moderacoes: [ … ] }`, a lifted reason sitting next to a status that says
   * there is none. That is precisely the contradiction the invariant forbids.
   */
  it('CLEARS a lifted reason on the verification GET, alongside the latch', async () => {
    const h = terminal(async () => ({ id: 'MLB111', status: 'active', sub_status: [] }), {
      moderacoes: [MODERACAO],
    });

    await run(h);

    // One object: the reason and the status it explains move together, and the
    // `estado 'E'` latch — our diagnosis of OUR payload — rides along without
    // changing what ML reported.
    expect(h.db.docs(LINK_PATH).get('link1')).toMatchObject({
      estado: 'E',
      status: 'active',
      moderacoes: [],
    });
  });

  /**
   * ⚠️ The other arm. ML is still reporting the moderation, so this branch —
   * which made no `/moderations` read — must leave the stored reason alone
   * rather than invent a verdict.
   */
  it('leaves a reason the verification GET is STILL reporting', async () => {
    const h = terminal(
      async () => ({ id: 'MLB111', status: 'active', sub_status: ['poor_quality_thumbnail'] }),
      { moderacoes: [MODERACAO] },
    );

    await run(h);

    expect(h.db.docs(LINK_PATH).get('link1')).toMatchObject({
      sub_status: ['poor_quality_thumbnail'],
      moderacoes: [MODERACAO],
    });
  });

  it("ML says the listing is HEALTHY → our payload is the problem → estado 'E'", async () => {
    const h = terminal(async () => ({ id: 'MLB111', status: 'active', sub_status: [] }));

    const res = await run(h);

    expect(res).toEqual({ outcome: 'erro-registrado', reason: 'payload-rejeitado' });
    expect(h.db.docs(LINK_PATH).get('link1')).toMatchObject({
      // The one case that genuinely needs a latch: ML is fine, we are not.
      estado: 'E',
      status: 'active',
      errors: ['ML 400: invalid quantity'],
      ultimaModificacao: NOW_MS,
    });
  });

  it.each([
    ['closed', 'c', null],
    ['under_review', 'v', null],
    ['inactive', 'E', null],
    ['paused', 'pa', null],
  ])(
    'ML says %s → the REAL status is recorded (estado %s), no payload latch',
    async (mlStatus, estado, subStatus) => {
      const h = terminal(async () => ({
        id: 'MLB111',
        status: mlStatus,
        sub_status: subStatus ?? [],
      }));

      const res = await run(h);

      expect(res).toEqual({ outcome: 'erro-registrado', reason: 'anuncio-nao-enviavel' });
      expect(h.db.docs(LINK_PATH).get('link1')).toMatchObject({
        estado,
        status: mlStatus,
        errors: ['ML 400: invalid quantity'],
      });
    },
  );

  it('a listing ML still reports as sendable via paused+out_of_stock IS latched', async () => {
    // `podeEnviarEstoque` sends to this one, so leaving it unlatched would loop.
    const h = terminal(async () => ({
      id: 'MLB111',
      status: 'paused',
      sub_status: ['out_of_stock'],
    }));

    const res = await run(h);

    expect(res).toEqual({ outcome: 'erro-registrado', reason: 'payload-rejeitado' });
    expect(h.db.docs(LINK_PATH).get('link1')).toMatchObject({ estado: 'E', status: 'paused' });
  });

  it('the verification GET 404s (listing gone) → recorded as closed, NOT left active', async () => {
    // syncItemStatus answers 'item-gone' and writes nothing; doing that here
    // would leave `status: 'active'` standing and the sweep looping.
    const h = terminal(async () => {
      throw new MercadoLivreHttpError('ML 404: item not found', 404, null);
    });

    const res = await run(h);

    expect(res).toEqual({ outcome: 'erro-registrado', reason: 'anuncio-inexistente' });
    expect(h.db.docs(LINK_PATH).get('link1')).toMatchObject({
      estado: 'c',
      status: 'closed',
      sub_status: [],
      errors: ['ML 400: invalid quantity'],
    });
  });

  /**
   * ⚠️ #1087, and the ONE hole in this module's self-healing. Everywhere else a
   * stale moderation is refreshed by the next `items` delivery, because a
   * moderation lifting changes the item's status — but a listing ML has DELETED
   * fires no notification ever again. Left untouched, a moderated listing that
   * reaches this branch keeps its reason forever, sitting next to
   * `status: 'closed'`.
   *
   * This is one of exactly two writers allowed to blank `moderacoes` without
   * having read `/moderations` (`reverificarAnuncio`'s 404 branch is the other),
   * and it qualifies because a 404 from `GET /items` IS an answer about the
   * listing — `/moderations` would 404 for it too.
   */
  it('a listing ML DELETED loses its moderation — nothing can ever refresh it', async () => {
    const h = terminal(async () => {
      throw new MercadoLivreHttpError('ML 404: item not found', 404, null);
    });
    seedLink(h.db, {
      estado: 'p',
      moderacoes: [
        {
          nome: 'DENYLIST',
          dataCriacao: null,
          motivo: 'Seu anúncio foi cancelado por falsificação.',
          remedio: null,
          secoes: ['title'],
          evidencias: [],
        },
      ],
    });

    await run(h);

    expect(h.db.docs(LINK_PATH).get('link1')).toMatchObject({
      status: 'closed',
      moderacoes: [],
    });
  });

  it('the verification GET itself fails → conservative stop, never a false verdict', async () => {
    const h = terminal(async () => {
      throw new MercadoLivreHttpError('ML 503: unavailable', 503, null);
    });

    const res = await run(h);

    expect(res).toEqual({ outcome: 'erro-registrado', reason: 'verificacao-indisponivel' });
    const link = h.db.docs(LINK_PATH).get('link1');
    // `estado 'E'` still stops the loop, but nothing was CONFIRMED, so the
    // unverified status must not be overwritten with a guess.
    expect(link).toMatchObject({ estado: 'E', errors: ['ML 400: invalid quantity'] });
    expect(link).toMatchObject({ status: 'active' });
  });

  it('a non-ML failure during verification RETHROWS (Firestore / coding bug)', async () => {
    const boom = new TypeError('db exploded');
    const h = terminal(async () => {
      throw boom;
    });

    await expect(run(h)).rejects.toBe(boom);
  });
});

/* -------------------- #707 phantom-variation self-heal --------------------- */

/** The canonical outer ref of the payload's parent link — the sibling join key. */
const PARENT_REF = `documents/${LINK_PATH}/link1`;
const varPath = (childId: string) => `produtos/${childId}/variacaoMercadoLivre`;

/** ML's refusal when the `variations[]` we sent name an id it no longer has. */
function variationsInvalidError(): MercadoLivreHttpError {
  return new MercadoLivreHttpError('ML 400: Validation error', 400, {
    message: 'Validation error',
    error: 'validation_error',
    cause: [
      {
        department: 'catalog',
        cause_id: 100,
        type: 'error',
        code: 'item.variations.invalid',
        references: ['item.variations'],
        message: 'The variations are invalid',
      },
    ],
  });
}

/** Seed one legacy-model member link under its own child produto. */
function seedMembro(db: FakeDb, childId: string, docId: string, raw: DocData = {}): void {
  db.seed(varPath(childId), docId, {
    id: 101,
    itemId: null,
    produtoMercadoLivreOuterRef: PARENT_REF,
    produtoVariacaoOuterRef: `documents/produtos/${childId}`,
    ...raw,
  });
}

/**
 * ⚠️ **#831 narrowed how this branch is REACHED in production, and these specs
 * do not show that.** Every `updateItem` below throws unconditionally, but the
 * real ML no longer sees the phantom id at all: the completion read filters it
 * out of the body, so a payload whose only fault was a stale variation id can no
 * longer earn `item.variations.invalid`. The prune logic is still correct and
 * still worth pinning — a listing can grow a phantom between the read and the
 * write, and ML can refuse for other variation reasons — but the everyday signal
 * for a stale link is now the COMPLETION READ, which prunes directly because it
 * can see the id — see `a payload id ML no longer reports is omitted, logged,
 * AND pruned` in the request-bodies block. Do not read a green suite here as
 * "the prune still runs from a rejection as often".
 *
 * ⚠️ That second trigger is why `podadasAntes` exists. `planejarPoda` is
 * idempotent, so a member the completion already marked `closed` is skipped
 * here — this branch's own count reads ZERO for a payload that WAS repaired, and
 * the latch arm would stamp `estado 'E'` on a listing already fixed. The counts
 * are added, never re-derived; `marks the phantom member closed…` below is the
 * spec that fails if they are not.
 */
describe('processStockSendTask — terminal 4xx, item.variations.invalid (#707)', () => {
  /** A bulk send that ML refuses with `item.variations.invalid`. */
  function bulkTerminal(getItem: HarnessOpts['getItem']) {
    const h = makeHarness({
      retryCount: LAST_ATTEMPT,
      updateItem: async (): Promise<MlItem> => {
        throw variationsInvalidError();
      },
      getItem,
    });
    seedLink(h.db);
    return h;
  }

  const bulkPayload = () =>
    payload({
      quantidade: null,
      variations: [
        { id: 101, available_quantity: 3 },
        { id: 999, available_quantity: 4 },
      ],
    });

  it('marks the phantom member closed, leaves the live one, and does NOT latch', async () => {
    // ML still lists 101; 999 is gone. Legacy pruned exactly this difference.
    const h = bulkTerminal(async () => ({
      id: 'MLB111',
      status: 'active',
      sub_status: [],
      variations: [{ id: 101 }],
    }));
    seedMembro(h.db, 'C1', 'v1', { id: 101 });
    seedMembro(h.db, 'C2', 'v2', { id: 999 });

    const res = await run(h, bulkPayload());

    expect(res).toEqual({ outcome: 'erro-registrado', reason: 'variacoes-podadas' });
    expect(h.db.docs(varPath('C2')).get('v2')).toMatchObject({
      status: 'closed',
      sub_status: ['deleted'],
    });
    // The LIVE member is untouched — no status field invented for it.
    expect(h.db.docs(varPath('C1')).get('v1')).not.toHaveProperty('status');
    // ⚠️ The whole point of the prune: `estado 'E'` is what `buildSendTasks`
    // skips on, so latching a payload we just repaired would leave the corrected
    // send unmade until a human clicks "Reverificar anúncio".
    const link = h.db.docs(LINK_PATH).get('link1');
    expect(link).toMatchObject({
      status: 'active',
      errors: ['error · item.variations.invalid — The variations are invalid [item.variations]'],
    });
    expect(link?.estado).not.toBe('E');
  });

  it('prunes NOTHING when every id we sent is still live → #781 latch stands', async () => {
    // The cause named variations but the diff finds no phantom, so the payload
    // was refused for some other reason. Re-sending it unchanged only re-earns
    // the rejection, which is exactly what the latch exists to stop.
    const h = bulkTerminal(async () => ({
      id: 'MLB111',
      status: 'active',
      sub_status: [],
      variations: [{ id: 101 }, { id: 999 }],
    }));
    seedMembro(h.db, 'C1', 'v1', { id: 101 });
    seedMembro(h.db, 'C2', 'v2', { id: 999 });

    const res = await run(h, bulkPayload());

    expect(res).toEqual({ outcome: 'erro-registrado', reason: 'payload-rejeitado' });
    expect(h.db.docs(LINK_PATH).get('link1')).toMatchObject({ estado: 'E' });
    expect(h.db.docs(varPath('C2')).get('v2')).not.toHaveProperty('status');
  });

  it('a User-Products family is NEVER pruned — now refused one rung EARLIER', async () => {
    // `.old/…/produtos.dart:454` opens with `if (consulta['family_name'] != null)
    // return;`. Under UP there is no `variations[]` at all and members are keyed
    // by `itemId`, so a legacy-shaped diff would mark live members closed.
    //
    // ⚠️ #831 moved WHERE that is decided, not WHETHER: the completion read runs
    // before the PUT and refuses on the same `family_name`, so the bulk body is
    // never sent and there is no rejection to prune from. The invariant this
    // spec exists for is unchanged — a UP family is not pruned — and the listing
    // is no longer latched for a payload it never received.
    const h = bulkTerminal(async () => ({
      id: 'MLB111',
      status: 'active',
      sub_status: [],
      family_name: 'Camiseta',
      variations: [],
    }));
    seedMembro(h.db, 'C2', 'v2', { id: 999 });

    const res = await run(h, bulkPayload());

    expect(res).toEqual({ outcome: 'skipped', reason: 'modelo-divergente' });
    expect(h.updateItem).not.toHaveBeenCalled();
    expect(h.db.docs(varPath('C2')).get('v2')).not.toHaveProperty('status');
  });

  it('a rejection naming a DIFFERENT cause prunes nothing', async () => {
    const h = makeHarness({
      retryCount: LAST_ATTEMPT,
      updateItem: async (): Promise<MlItem> => {
        throw new MercadoLivreHttpError('ML 400: Validation error', 400, {
          error: 'validation_error',
          cause: [{ code: 'item.variations.not_updatable', message: 'nope' }],
        });
      },
      // ⚠️ Both ids the payload names must be LIVE here, or #831's completion
      // read refuses before the PUT and this spec stops exercising the cause it
      // is named after. The fixture used to report no `variations` at all, which
      // was invisible while `getItem` was only the terminal branch's.
      getItem: async () => ({
        id: 'MLB111',
        status: 'active',
        sub_status: [],
        variations: [{ id: 101 }, { id: 999 }],
      }),
    });
    seedLink(h.db);
    seedMembro(h.db, 'C2', 'v2', { id: 999 });

    const res = await run(h, bulkPayload());

    expect(res).toEqual({ outcome: 'erro-registrado', reason: 'payload-rejeitado' });
    expect(h.db.docs(varPath('C2')).get('v2')).not.toHaveProperty('status');
  });

  it('a SINGLE-item payload never prunes — only a bulk send carries variations', async () => {
    const h = bulkTerminal(async () => ({
      id: 'MLB111',
      status: 'active',
      sub_status: [],
      variations: [],
    }));
    seedMembro(h.db, 'C2', 'v2', { id: 999 });

    // `quantidade`, not `variations` — this shape cannot earn the cause.
    const res = await run(h, payload({ quantidade: 5, variations: null }));

    expect(res).toEqual({ outcome: 'erro-registrado', reason: 'payload-rejeitado' });
    expect(h.db.docs(varPath('C2')).get('v2')).not.toHaveProperty('status');
  });

  it('re-derives the plan inside the transaction — a racing writer is not lost', async () => {
    // Rule 7 / ADR 0011, class B: ML's live id set crosses the network, so the
    // STORED half must come from `tx.get`. A publish landing in the window
    // re-points v2 at a variation that IS live; a plan captured before the
    // transaction would mark it closed and silently stop its stock.
    const h = bulkTerminal(async () => ({
      id: 'MLB111',
      status: 'active',
      sub_status: [],
      variations: [{ id: 101 }],
    }));
    seedMembro(h.db, 'C1', 'v1', { id: 101 });
    seedMembro(h.db, 'C2', 'v2', { id: 999 });
    h.db.onBeforeCommit = () => {
      h.db.raceWrite(varPath('C2'), 'v2', { id: 101 });
    };

    const res = await run(h, bulkPayload());

    expect(res).toEqual({ outcome: 'erro-registrado', reason: 'payload-rejeitado' });
    // The retry re-read v2, found it live, and planned nothing.
    expect(h.db.docs(varPath('C2')).get('v2')).not.toHaveProperty('status');
  });
});

it('THE SEAM: what the prune writes is what the next sweep leaves out', () => {
  // Every other prune spec asserts the mark is WRITTEN. None of them proved the
  // planner READS it — and it did not: the gate first landed on the UP branch
  // while the prune only ever marks LEGACY links, so the phantom went straight
  // back into `variations[]` and the self-heal healed nothing. This spec joins
  // the two halves, so a gate on the wrong branch can never pass again.
  const marcado = { id: 999, status: 'closed', sub_status: ['deleted'] };
  const row: StockFamilyRow = {
    anchorId: 'PROD',
    anchor: {
      produtoId: 'PROD',
      ehKit: false,
      ehKitVirtual: false,
      publicado: true,
      componentesKit: null,
      timestampMs: null,
      estoque: null,
      componentEstoques: [],
    },
    integracoesComProduto: [CONTA],
    links: [
      {
        id: 'MLB111',
        estado: 'p',
        status: 'active',
        sub_status: [],
        isUserProductModel: false,
        linkDocId: 'link1',
      },
    ],
    children: [
      {
        produtoId: 'C1',
        ehKit: false,
        ehKitVirtual: false,
        publicado: true,
        componentesKit: null,
        timestampMs: null,
        estoque: null,
        componentEstoques: [],
        varLinks: [{ id: 101, produtoMercadoLivreOuterRef: PARENT_REF }],
      },
      {
        produtoId: 'C2',
        ehKit: false,
        ehKitVirtual: false,
        publicado: true,
        componentesKit: null,
        timestampMs: null,
        estoque: null,
        componentEstoques: [],
        // ⚠️ Exactly the patch `podarVariacoesFantasma` merges — spelled as the
        // stored doc, so a change to either side breaks this.
        varLinks: [{ ...marcado, produtoMercadoLivreOuterRef: PARENT_REF }],
      },
    ],
  };

  const built = buildSendTasks(
    row,
    new Map([
      ['C1', 3],
      ['C2', 4],
    ]),
    {
      integracaoId: CONTA,
      depositoId: 'DEP',
      sweepId: 'sweep-2',
      sweepComputedAtMs: SWEEP_MS,
    },
  );

  // The phantom is gone; the live sibling still ships.
  expect(built.tasks).toHaveLength(1);
  expect(built.tasks[0]?.variations).toEqual([{ id: 101, produtoId: 'C1', available_quantity: 3 }]);
  expect(built.skips).toEqual([
    { produtoId: 'C2', reason: 'status-nao-enviavel', itemId: 'MLB111', linkDocId: 'link1' },
  ]);
});

/* ------------- terminal 4xx on ONE User-Products family member ------------- */

describe('processStockSendTask — terminal 4xx on a UP family member (#1142)', () => {
  const CHILD = 'CHILD-1';
  const MEMBER_ITEM = 'MLB-MEMBER-1';

  /** The task the sweep emits per UP member: parent link + the MEMBER's item. */
  const memberPayload = () =>
    payload({
      kind: 'variationItem',
      itemId: MEMBER_ITEM,
      variacaoProdutoId: CHILD,
      quantidade: 7,
    });

  function memberTerminal(getItem: HarnessOpts['getItem']) {
    const h = makeHarness({
      retryCount: LAST_ATTEMPT,
      updateItem: async (): Promise<MlItem> => {
        throw new MercadoLivreHttpError('ML 400: invalid quantity', 400, null);
      },
      getItem,
    });
    // The parent link carries the FAMILY id, never a member's (publish.ts).
    seedLink(h.db, { id: 'FAM-9', isUserProductModel: true });
    return h;
  }

  /** One UP member link under its own child produto. */
  function seedUpMember(db: FakeDb, childId: string, docId: string, raw: DocData = {}): void {
    db.seed(varPath(childId), docId, {
      id: null,
      itemId: `MLB-${docId}`,
      produtoMercadoLivreOuterRef: PARENT_REF,
      produtoVariacaoOuterRef: `documents/produtos/${childId}`,
      ...raw,
    });
  }

  it('a 404 on ONE member closes THAT member — never the family (silent-outage guard)', async () => {
    // The regression this whole block exists for: writing the member's verdict
    // to the parent gives it `estado 'c'`, which fails `linkHasLiveListing` and
    // drops the conta from `integracoesComProduto` — the anchor pre-filter BOTH
    // sweeps open with. The produto simply stops being selected, silently.
    const h = memberTerminal(async () => {
      throw new MercadoLivreHttpError('ML 404: not found', 404, null);
    });
    seedUpMember(h.db, CHILD, 'm1', { itemId: MEMBER_ITEM, status: 'active' });
    seedUpMember(h.db, 'CHILD-2', 'm2', { itemId: 'MLB-m2', status: 'active' });

    const res = await run(h, memberPayload());

    expect(res).toEqual({ outcome: 'erro-registrado', reason: 'membro-inexistente' });
    expect(h.db.docs(varPath(CHILD)).get('m1')).toMatchObject({ status: 'closed' });
    const link = h.db.docs(LINK_PATH).get('link1');
    // The sibling is still `active`, so the fold keeps the family live.
    expect(link).toMatchObject({ status: 'active', errors: ['ML 400: invalid quantity'] });
    expect(link?.estado).not.toBe('c');
  });

  it('the family DOES close once its last member is gone', async () => {
    // The other half of the fold's contract: `closed` ranks last, but when it is
    // all that is left it must still win — otherwise a dead family stays selected.
    const h = memberTerminal(async () => {
      throw new MercadoLivreHttpError('ML 404: not found', 404, null);
    });
    seedUpMember(h.db, CHILD, 'm1', { itemId: MEMBER_ITEM, status: 'active' });
    seedUpMember(h.db, 'CHILD-2', 'm2', { itemId: 'MLB-m2', status: 'closed' });
    // The parent carries a moderation and the members carry none — so the write
    // below DOES land (estado moves to 'c'), and only the field-level gate keeps
    // a caller that never read `/moderations` from blanking it on the way past.
    h.db.docs(LINK_PATH).set('link1', {
      ...h.db.docs(LINK_PATH).get('link1'),
      moderacoes: [{ codigo: 'poor_quality_thumbnail', motivo: 'Foto ruim' }],
    });

    await run(h, memberPayload());

    expect(h.db.docs(LINK_PATH).get('link1')).toMatchObject({ estado: 'c', status: 'closed' });
    expect(h.db.docs(LINK_PATH).get('link1')?.moderacoes).toEqual([
      { codigo: 'poor_quality_thumbnail', motivo: 'Foto ruim' },
    ]);
  });

  it('a healthy refused member latches ONLY itself, never the family or a member-keyed denorm', async () => {
    const h = memberTerminal(async () => ({ id: MEMBER_ITEM, status: 'active', sub_status: [] }));
    seedUpMember(h.db, CHILD, 'm1', { itemId: MEMBER_ITEM, status: null });

    const res = await run(h, memberPayload());

    expect(h.updateItem).toHaveBeenCalledTimes(2); // Third queue attempt plus ONE extra.
    expect(h.getItem).toHaveBeenCalledTimes(1);
    expect(res).toEqual({ outcome: 'erro-registrado', reason: 'payload-rejeitado' });
    expect(h.db.docs(LINK_PATH).get('link1')).toMatchObject({ estado: 'p' });
    // The member's own status is backfilled from the verification GET (#780's
    // "the send is its own backfill", now true for members too).
    expect(h.db.docs(varPath(CHILD)).get('m1')).toMatchObject({
      status: 'active',
      estado: 'E',
      errors: ['ML 400: invalid quantity'],
    });
    // ⚠️ The denorm key is the parent's own `id`. A member id reaching
    // `updateParentDenorm` would arrayUnion an entry nothing can ever remove.
    expect(h.db.docs('produtos').get('PROD')).toBeUndefined();
    expect(h.db.opLog.filter((o) => o.path === 'produtos/PROD')).toEqual([]);
  });

  it.each([undefined, 'userProduct' as const])(
    'refusal → persisted member gate → sibling REALLY sends (mode %s)',
    async (modo) => {
      const h = memberTerminal(async () => ({ id: MEMBER_ITEM, status: 'active', sub_status: [] }));
      seedUpMember(h.db, CHILD, 'm1', {
        itemId: MEMBER_ITEM,
        status: 'active',
        userProductId: 'MLBU-A',
      });
      seedUpMember(h.db, 'CHILD-2', 'm2', {
        itemId: 'MLB-m2',
        status: 'active',
        userProductId: 'MLBU-B',
      });
      await run(h, memberPayload());
      const anchor = {
        produtoId: 'PROD',
        ehKit: false,
        ehKitVirtual: false,
        publicado: true,
        componentesKit: null,
        timestampMs: null,
        estoque: null,
        componentEstoques: [],
      };
      const row: StockFamilyRow = {
        anchorId: 'PROD',
        anchor,
        integracoesComProduto: [CONTA],
        links: [{ ...h.db.docs(LINK_PATH).get('link1'), linkDocId: 'link1' }],
        children: [CHILD, 'CHILD-2'].map((produtoId, i) => ({
          ...anchor,
          produtoId,
          varLinks: [
            { ...h.db.docs(varPath(produtoId)).get(`m${i + 1}`), varLinkDocId: `m${i + 1}` },
          ],
        })),
      };
      const built = buildSendTasks(
        row,
        new Map([
          [CHILD, 7],
          ['CHILD-2', 12],
        ]),
        {
          integracaoId: CONTA,
          depositoId: 'DEP',
          sweepId: 'next',
          sweepComputedAtMs: NOW_MS,
          modo,
        },
      );
      expect(built.tasks).toHaveLength(1);
      expect(built.tasks[0]).toMatchObject({ itemId: 'MLB-m2', quantidade: 12 });
      expect(built.skips).toEqual([
        {
          produtoId: CHILD,
          itemId: MEMBER_ITEM,
          linkDocId: 'link1',
          reason: 'membro-com-falha-estoque',
        },
      ]);
      h.updateItem.mockResolvedValue({ id: 'MLB-m2', status: 'active' });
      await run(h, built.tasks[0]!);
      if (modo === 'userProduct') {
        expect(h.putUserProductSellerWarehouseStock).toHaveBeenCalledWith('MLBU-B', '7', [
          { store_id: 'STORE-1', network_node_id: 'NODE-1', quantity: 12 },
        ]);
      } else expect(h.updateItem).toHaveBeenLastCalledWith('MLB-m2', { available_quantity: 12 });
      expect(h.db.docs(varPath(CHILD)).get('m1')).toMatchObject({ estado: 'E' });
    },
  );

  it('three failed queue attempts precede exactly ONE verified extra send', async () => {
    let calls = 0;
    const h = makeHarness({
      retryCount: 0,
      getItem: async () => ({ id: MEMBER_ITEM, status: 'active' }),
      updateItem: async () => {
        if (++calls <= 3) throw new MercadoLivreHttpError('refused', 400, null);
        return { id: MEMBER_ITEM, status: 'active' };
      },
    });
    seedLink(h.db, { id: 'FAM-9', isUserProductModel: true });
    seedUpMember(h.db, CHILD, 'm1', { itemId: MEMBER_ITEM });
    await expect(
      processStockSendTask(asDb(h.db), memberPayload(), { ...h.deps, retryCount: 0 }),
    ).rejects.toMatchObject({ status: 400 });
    await expect(
      processStockSendTask(asDb(h.db), memberPayload(), { ...h.deps, retryCount: 1 }),
    ).rejects.toMatchObject({ status: 400 });
    expect(h.getItem).not.toHaveBeenCalled();
    expect(
      await processStockSendTask(asDb(h.db), memberPayload(), {
        ...h.deps,
        retryCount: LAST_ATTEMPT,
      }),
    ).toEqual({ outcome: 'sent', reason: null });
    expect(h.updateItem).toHaveBeenCalledTimes(4);
    expect(h.getItem).toHaveBeenCalledTimes(1);
    expect(h.db.docs(varPath(CHILD)).get('m1')?.estado).not.toBe('E');
  });

  it.each([400, 500, 503])(
    'final HTTP %s blocks only the member after verification and extra send',
    async (status) => {
      const h = makeHarness({
        retryCount: LAST_ATTEMPT,
        getItem: async () => ({ id: MEMBER_ITEM, status: 'active' }),
        updateItem: async () => {
          throw new MercadoLivreHttpError('refused', status, null);
        },
      });
      seedLink(h.db, { id: 'FAM-9', isUserProductModel: true });
      seedUpMember(h.db, CHILD, 'm1', { itemId: MEMBER_ITEM });
      await run(h, memberPayload());
      expect(h.updateItem).toHaveBeenCalledTimes(2);
      expect(h.db.docs(varPath(CHILD)).get('m1')).toMatchObject({
        estado: 'E',
        errors: ['refused'],
      });
      expect(h.db.docs(LINK_PATH).get('link1')?.estado).not.toBe('E');
    },
  );

  it.each([
    new MercadoLivreNetworkError('timeout'),
    new MercadoLivreHttpError('timeout', 408, null),
    new MercadoLivreHttpError('rate', 429, null, 17),
    new MercadoLivreHttpError('conflict', 409, null),
  ])('extra-send exception %s never latches a member', async (boom) => {
    let calls = 0;
    const h = makeHarness({
      retryCount: LAST_ATTEMPT,
      getItem: async () => ({ id: MEMBER_ITEM, status: 'active' }),
      updateItem: async () => {
        throw ++calls === 1 ? new MercadoLivreHttpError('refused', 400, null) : boom;
      },
    });
    seedLink(h.db, { id: 'FAM-9', isUserProductModel: true });
    seedUpMember(h.db, CHILD, 'm1', { itemId: MEMBER_ITEM });
    await expect(run(h, memberPayload())).rejects.toBe(boom);
    expect(h.db.docs(varPath(CHILD)).get('m1')?.estado).not.toBe('E');
    expect(h.db.docs(LINK_PATH).get('link1')?.estado).not.toBe('E');
    if (boom instanceof MercadoLivreHttpError && boom.status === 429)
      expect(h.db.docs(STATE_PATH).get(CONTA)?.pausedUntilUs).toBe((NOW_MS + 17_000) * 1000);
  });

  it.each([
    new MercadoLivreNetworkError('offline'),
    new MercadoLivreHttpError('unavailable', 503, null),
    new MercadoLivreHttpError('rate', 429, null, 17),
  ])('verification exception %s never latches or issues the extra send', async (boom) => {
    const h = memberTerminal(async () => {
      throw boom;
    });
    seedUpMember(h.db, CHILD, 'm1', { itemId: MEMBER_ITEM });
    await expect(run(h, memberPayload())).rejects.toBe(boom);
    expect(h.updateItem).toHaveBeenCalledTimes(1);
    expect(h.db.docs(varPath(CHILD)).get('m1')?.estado).not.toBe('E');
    expect(h.db.docs(LINK_PATH).get('link1')?.estado).not.toBe('E');
  });

  it('a later member write during the final ML call wins over the stale latch', async () => {
    const h = memberTerminal(async () => ({ id: MEMBER_ITEM, status: 'active' }));
    seedUpMember(h.db, CHILD, 'm1', { itemId: MEMBER_ITEM });
    h.db.onBeforeCommit = () =>
      h.db.raceWrite(varPath(CHILD), 'm1', { estado: null, status: 'paused' });
    expect(await run(h, memberPayload())).toEqual({
      outcome: 'skipped',
      reason: 'leitura-membro-obsoleta',
    });
    expect(h.db.docs(varPath(CHILD)).get('m1')).toMatchObject({ estado: null, status: 'paused' });
  });

  it.each([false, true])(
    'multiorigin verifies and re-reads its version for the one extra send (recover=%s)',
    async (recover) => {
      let writes = 0;
      const h = makeHarness({
        retryCount: LAST_ATTEMPT,
        getItem: async () => ({ id: MEMBER_ITEM, status: 'active' }),
        putUserProductSellerWarehouseStock: async () => {
          if (++writes === 1 || !recover)
            throw new MercadoLivreHttpError('stock refused', 400, null);
          return { stock: null, version: '8' };
        },
      });
      seedLink(h.db, { id: 'FAM-9', isUserProductModel: true });
      seedUpMember(h.db, CHILD, 'm1', { itemId: MEMBER_ITEM, userProductId: 'MLBU-A' });
      const result = await run(h, {
        ...memberPayload(),
        kind: 'userProductStock',
        userProductId: 'MLBU-A',
        varLinkDocId: 'm1',
      });
      expect(result.outcome).toBe(recover ? 'sent' : 'erro-registrado');
      // Read, re-read for the extra send, and — only when it was accepted — the
      // confirmation read.
      expect(h.getUserProductStock).toHaveBeenCalledTimes(recover ? 3 : 2);
      expect(h.putUserProductSellerWarehouseStock).toHaveBeenCalledTimes(2);
      expect(h.getItem).toHaveBeenCalledTimes(1);
      expect(h.updateItem).not.toHaveBeenCalled();
      if (!recover)
        expect(h.db.docs(varPath(CHILD)).get('m1')).toMatchObject({
          estado: 'E',
          errors: ['stock refused'],
        });
      else expect(h.db.docs(varPath(CHILD)).get('m1')?.estado).not.toBe('E');
      expect(h.db.docs(LINK_PATH).get('link1')?.estado).not.toBe('E');
    },
  );

  it('Firestore failure during terminal persistence propagates without a partial latch', async () => {
    const h = memberTerminal(async () => ({ id: MEMBER_ITEM, status: 'active' }));
    seedUpMember(h.db, CHILD, 'm1', { itemId: MEMBER_ITEM });
    const boom = Object.assign(new Error('database unavailable'), { code: 14 });
    h.db.onBeforeCommit = () => {
      throw boom;
    };
    await expect(run(h, memberPayload())).rejects.toBe(boom);
    expect(h.db.docs(varPath(CHILD)).get('m1')?.estado).not.toBe('E');
    expect(h.db.docs(LINK_PATH).get('link1')?.estado).not.toBe('E');
  });

  it('reauth on the extra send is an account diagnosis, never a member payload error', async () => {
    let calls = 0;
    const h = makeHarness({
      retryCount: LAST_ATTEMPT,
      getItem: async () => ({ id: MEMBER_ITEM, status: 'active' }),
      updateItem: async () => {
        throw ++calls === 1
          ? new MercadoLivreHttpError('refused', 400, null)
          : new MercadoLivreReauthRequiredError('refresh_failed', 'reconnect');
      },
    });
    seedLink(h.db, { id: 'FAM-9', isUserProductModel: true });
    seedUpMember(h.db, CHILD, 'm1', { itemId: MEMBER_ITEM });
    expect(await run(h, memberPayload())).toEqual({ outcome: 'erro-registrado', reason: 'reauth' });
    expect(h.db.docs(STATE_PATH).get(CONTA)?.lastError).toBe('reconnect');
    expect(h.db.docs(varPath(CHILD)).get('m1')?.estado).not.toBe('E');
  });

  it('a member ML reports as NOT sendable records its status without latching', async () => {
    const h = memberTerminal(async () => ({ id: MEMBER_ITEM, status: 'under_review' }));
    seedUpMember(h.db, CHILD, 'm1', { itemId: MEMBER_ITEM, status: 'active' });
    seedUpMember(h.db, 'CHILD-2', 'm2', { itemId: 'MLB-m2', status: 'active' });

    const res = await run(h, memberPayload());

    expect(res).toEqual({ outcome: 'erro-registrado', reason: 'anuncio-nao-enviavel' });
    expect(h.db.docs(varPath(CHILD)).get('m1')).toMatchObject({ status: 'under_review' });
    expect(h.db.docs(LINK_PATH).get('link1')?.estado).not.toBe('E');
  });

  it('an unresolvable member takes the conservative stop, never the family cancel', async () => {
    // No member link matches (a cascade deleted it mid-flight, or the ref drifted).
    // `estado 'E'` stops the loop and stays visible; `estado 'c'` would be silent.
    const h = memberTerminal(async () => {
      throw new MercadoLivreHttpError('ML 404: not found', 404, null);
    });

    const res = await run(h, memberPayload());

    expect(res).toEqual({ outcome: 'erro-registrado', reason: 'membro-nao-encontrado' });
    expect(h.db.docs(LINK_PATH).get('link1')).toMatchObject({ estado: 'E' });
  });

  it('a member 404 does NOT blank the FAMILY moderacoes (#1087 × #1142)', () => {
    // The merge decision this pins. The non-member 404 arm blanks `moderacoes`
    // because the LISTING is gone and no further `items` notification can ever
    // arrive to heal it (#1087). A MEMBER disappearing says nothing of the sort:
    // the family listing is still there, still notifiable, and possibly still
    // moderated — blanking on one member's 404 erases a live reason for every
    // sibling.
    const h = memberTerminal(async () => {
      throw new MercadoLivreHttpError('ML 404: not found', 404, null);
    });
    h.db.seed(LINK_PATH, 'link1', {
      contaOuterRef: `documents/integracao/${CONTA}`,
      id: 'FAM-9',
      estado: 'p',
      status: 'active',
      sub_status: [],
      isUserProductModel: true,
      moderacoes: [{ codigo: 'poor_quality_thumbnail', motivo: 'Foto ruim' }],
    });
    seedUpMember(h.db, CHILD, 'm1', { itemId: MEMBER_ITEM, status: 'active' });
    seedUpMember(h.db, 'CHILD-2', 'm2', { itemId: 'MLB-m2', status: 'active' });

    return run(h, memberPayload()).then(() => {
      expect(h.db.docs(LINK_PATH).get('link1')?.moderacoes).toEqual([
        { codigo: 'poor_quality_thumbnail', motivo: 'Foto ruim' },
      ]);
      // ...and the member link gains no invented moderation either.
      expect(h.db.docs(varPath(CHILD)).get('m1')).not.toHaveProperty('moderacoes');
    });
  });

  it('a NON-member 404 still blanks moderacoes (main #1087, unchanged)', async () => {
    const h = makeHarness({
      retryCount: LAST_ATTEMPT,
      updateItem: async (): Promise<MlItem> => {
        throw new MercadoLivreHttpError('ML 400: invalid quantity', 400, null);
      },
      getItem: async () => {
        throw new MercadoLivreHttpError('ML 404: not found', 404, null);
      },
    });
    seedLink(h.db, { moderacoes: [{ codigo: 'x', motivo: 'y' }] });

    const res = await run(h);

    expect(res).toEqual({ outcome: 'erro-registrado', reason: 'anuncio-inexistente' });
    expect(h.db.docs(LINK_PATH).get('link1')).toMatchObject({
      status: 'closed',
      moderacoes: [],
    });
  });

  it('a member link belonging to ANOTHER listing is not mistaken for this one', async () => {
    const h = memberTerminal(async () => ({ id: MEMBER_ITEM, status: 'active', sub_status: [] }));
    seedUpMember(h.db, CHILD, 'm1', {
      itemId: MEMBER_ITEM,
      produtoMercadoLivreOuterRef: 'documents/produtos/OUTRO/produtoMercadoLivre/link9',
    });

    const res = await run(h, memberPayload());

    expect(res).toEqual({ outcome: 'erro-registrado', reason: 'membro-nao-encontrado' });
    expect(h.db.docs(varPath(CHILD)).get('m1')).not.toHaveProperty('status');
  });
});

describe('processStockSendTask — success clears the previous diagnosis', () => {
  it('a landed send wipes the errors a past failure left on the link', async () => {
    const h = makeHarness();
    seedLink(h.db, { estado: 'E', errors: ['ML 400: invalid quantity'] });

    await run(h);

    expect(h.db.docs(LINK_PATH).get('link1')).toMatchObject({
      estado: 'p',
      status: 'active',
      errors: [],
    });
  });

  /**
   * ⚠️ #1087, and it is the OPPOSITE of the rule above. A successful stock
   * update proves our payload was fine; it proves nothing about ML's POLICY
   * verdict on the listing. The case is real, not hypothetical: a
   * `poor_quality_thumbnail` moderation leaves the listing `active`, and an
   * active listing accepts stock updates — so a send lands on a moderated
   * listing routinely.
   *
   * Clearing `moderacoes` on the SEND's authority would erase a live, still-true
   * reason and show a clean listing that is really still penalised. Hiding a real
   * problem is worse than the "no explanation" bug the field was added to fix.
   *
   * ⚠️ The `sub_status` on the RESPONSE is what makes this test mean anything
   * (#1252). It used to be absent — the harness answered a bare `active` — so the
   * assertion held for the wrong reason: the code simply never touched the field.
   * That version passed against a writer that cleared unconditionally on success,
   * which is precisely the bug it claims to guard. Now the response reports the
   * moderation ML is still applying, and survival is a real verdict.
   */
  it('does NOT clear a moderation ML is STILL reporting', async () => {
    const h = makeHarness({
      updateItem: async () => ({
        id: 'MLB111',
        status: 'active',
        sub_status: ['poor_quality_thumbnail'],
      }),
    });
    seedLink(h.db, {
      estado: 'p',
      errors: ['ML 400: invalid quantity'],
      moderacoes: [MODERACAO],
    });

    await run(h);

    const link = h.db.docs(LINK_PATH).get('link1');
    // The stock diagnosis cleared…
    expect(link).toMatchObject({ errors: [] });
    // …and the policy reason survived untouched.
    expect(link).toMatchObject({ moderacoes: [MODERACAO] });
    // ⚠️ Deliberately NOT `expect(api.getLastModeration).toBeUndefined()`. The
    // fake API is a fixed literal with no such key, so that assertion could
    // never fail — it would read as a guard while checking nothing. What
    // actually proves "no lookup" here is that the surface has no moderation
    // endpoint at all, so a call would throw; this pins the calls it DOES make.
    expect(h.updateItem).toHaveBeenCalledTimes(1);
  });

  /**
   * ⚠️ THE OTHER HALF, and the one #1252 exists for. A reason ML has LIFTED is
   * worse than no reason at all: a stale moderação on a healthy listing is
   * indistinguishable from a real one, so the operator edits a listing that has
   * nothing wrong with it.
   *
   * The clear is free — `precisaConsultarModeracao` is pure, so `resp` alone
   * settles it and no `/moderations` call is made. That is what lets a path which
   * never asks ML about moderation still be trusted to clear one.
   */
  it('CLEARS a reason ML has stopped reporting, without asking ML anything', async () => {
    // The harness default: `active`, no sub_status — ML reporting nothing.
    const h = makeHarness();
    seedLink(h.db, { estado: 'p', moderacoes: [MODERACAO] });

    await run(h);

    expect(h.db.docs(LINK_PATH).get('link1')).toMatchObject({
      status: 'active',
      moderacoes: [],
    });
  });

  /**
   * ⚠️ A `variationItem` task carries the FAMILY's `linkDocId` next to a MEMBER's
   * `itemId`, so `resp` describes one member while the write targets the parent.
   * That is why this arm writes no status — and the clear has to sit inside the
   * same guard, or one member's verdict would clear the whole family's reason.
   */
  it('a member send clears nothing on the family link', async () => {
    const h = makeHarness();
    seedLink(h.db, { estado: 'p', moderacoes: [MODERACAO] });

    await run(h, payload({ kind: 'variationItem', variacaoProdutoId: 'child-1' }));

    const link = h.db.docs(LINK_PATH).get('link1');
    expect(link).toMatchObject({ moderacoes: [MODERACAO] });
    // The status half is absent for the same reason.
    expect(link).toMatchObject({ estado: 'p' });
  });
});

describe('processStockSendTask — multiorigem / seller_warehouse (#706)', () => {
  const UP = payload({ kind: 'userProductStock', userProductId: 'MLBU-1', quantidade: 12 });

  function seedLink(db: FakeDb, over: DocData = {}): void {
    db.seed(LINK_PATH, 'link1', {
      id: 'MLB111',
      estado: 'p',
      status: 'active',
      errors: ['falha anterior'],
      ...over,
    });
  }

  it('reads the stock for the version, then PUTs the ECHOED identifiers with the new quantity', async () => {
    const h = makeHarness();
    seedLink(h.db);

    await expect(run(h, UP)).resolves.toEqual({ outcome: 'sent', reason: null });

    expect(h.getUserProductStock).toHaveBeenCalledWith('MLBU-1');
    // ⚠️ `locations` REPLACES the seller_warehouse set, so the identifiers must
    // come back verbatim from the read — inventing or omitting them zeroes a
    // warehouse nobody asked to touch.
    expect(h.putUserProductSellerWarehouseStock).toHaveBeenCalledWith('MLBU-1', '7', [
      { store_id: 'STORE-1', network_node_id: 'NODE-1', quantity: 12 },
    ]);
    // …and never through the item endpoint, which ML would silently discard.
    expect(h.updateItem).not.toHaveBeenCalled();
  });

  it('the writeback clears the diagnosis but writes NO listing status — the PUT does not return one', async () => {
    const h = makeHarness();
    seedLink(h.db, { estado: 'E' });

    await run(h, UP);

    const link = h.db.docs(LINK_PATH).get('link1');
    expect(link).toMatchObject({ errors: [], ultimaModificacao: NOW_MS });
    // Inventing a status here would feed `podeEnviarEstoque` next tick. The
    // `items` webhook and the daily sweep own that data.
    expect(link?.status).toBe('active'); // untouched, as seeded
    expect(link?.estado).toBe('E'); // untouched — only clearFalha() applies
  });

  it('resolves an unstamped User Product from the item ONCE and stamps it into the same writeback', async () => {
    const h = makeHarness({
      getItem: async () => ({ id: 'MLB111', user_product_id: 'MLBU-RESOLVED' }),
    });
    seedLink(h.db);

    await expect(run(h, payload({ kind: 'userProductStock', quantidade: 4 }))).resolves.toEqual({
      outcome: 'sent',
      reason: null,
    });

    expect(h.getItem).toHaveBeenCalledWith('MLB111');
    expect(h.getUserProductStock).toHaveBeenCalledWith('MLBU-RESOLVED');
    // The stamp is what makes the resolve a ONE-TIME cost rather than per tick,
    // and it rides the writeback that was happening anyway — zero extra writes.
    expect(h.db.docs(LINK_PATH).get('link1')).toMatchObject({ userProductId: 'MLBU-RESOLVED' });
  });

  it('an already-stamped task never pays the resolve GET', async () => {
    const h = makeHarness();
    seedLink(h.db);
    await run(h, UP);
    expect(h.getItem).not.toHaveBeenCalled();
    expect(h.db.docs(LINK_PATH).get('link1')).not.toHaveProperty('userProductId');
  });

  it('an item ML gives no user_product_id is stopped terminally — no retry can fix it', async () => {
    const h = makeHarness({ getItem: async () => ({ id: 'MLB111' }) });
    seedLink(h.db);

    const res = await run(h, payload({ kind: 'userProductStock', quantidade: 4 }));

    expect(res).toEqual({ outcome: 'erro-registrado', reason: 'sem-user-product' });
    expect(h.getUserProductStock).not.toHaveBeenCalled();
    // `estado 'E'` is what makes the sweep's gate skip it next tick instead of
    // re-earning this 96 times a day.
    expect(h.db.docs(LINK_PATH).get('link1')).toMatchObject({ estado: 'E' });
  });

  it('⚠️ a Fulfillment listing is SKIPPED, not sent — a seller_warehouse write there succeeds and does nothing', async () => {
    const h = makeHarness({
      getUserProductStock: async (id) => ({
        stock: { id, locations: [{ type: 'meli_facility', quantity: 9 }] } as MlUserProductStock,
        version: '3',
      }),
    });
    seedLink(h.db);

    const res = await run(h, UP);

    expect(res).toEqual({ outcome: 'skipped', reason: 'estoque-full-gerenciado-pelo-ml' });
    expect(h.putUserProductSellerWarehouseStock).not.toHaveBeenCalled();
    // A skip, not a failure: the listing is healthy, its stock is simply ML's.
    expect(h.db.docs(LINK_PATH).get('link1')).not.toMatchObject({ estado: 'E' });
  });

  it('a User Product with NO locations at all is an operator-actionable error', async () => {
    const h = makeHarness({
      getUserProductStock: async (id) => ({
        stock: { id, locations: [] } as MlUserProductStock,
        version: '3',
      }),
    });
    seedLink(h.db);

    const res = await run(h, UP);

    expect(res).toEqual({ outcome: 'erro-registrado', reason: 'sem-deposito-no-ml' });
    expect(h.putUserProductSellerWarehouseStock).not.toHaveBeenCalled();
    expect((h.db.docs(LINK_PATH).get('link1')?.errors as string[])[0]).toContain(
      'painel do Mercado Livre',
    );
  });

  it('⚠️ more than one seller_warehouse REFUSES rather than guessing which building the stock is in', async () => {
    const h = makeHarness({
      getUserProductStock: async (id) => ({
        stock: {
          id,
          locations: [
            { type: 'seller_warehouse', store_id: 'A', network_node_id: 'NA', quantity: 1 },
            { type: 'seller_warehouse', store_id: 'B', network_node_id: 'NB', quantity: 2 },
          ],
        } as MlUserProductStock,
        version: '3',
      }),
    });
    seedLink(h.db);

    const res = await run(h, UP);

    expect(res).toEqual({ outcome: 'erro-registrado', reason: 'multi-deposito-nao-suportado' });
    expect(h.putUserProductSellerWarehouseStock).not.toHaveBeenCalled();
  });

  it('⚠️ a missing x-version RETHROWS for the queue — it must not latch a healthy listing', async () => {
    const h = makeHarness({
      getUserProductStock: async (id) => ({
        stock: {
          id,
          locations: [
            { type: 'seller_warehouse', store_id: 'A', network_node_id: 'NA', quantity: 1 },
          ],
        } as MlUserProductStock,
        version: null,
      }),
    });
    seedLink(h.db, { estado: 'p' });

    // ML's reference calls this header always-present, so its absence is far
    // likelier a proxy or a hiccup than a property of this listing. Latching on
    // attempt 0 with no verification is what #781's ladder exists to prevent —
    // and the sweep would then refuse the very retry the operator is told to make.
    await expect(run(h, UP)).rejects.toThrow(/x-version/);
    expect(h.putUserProductSellerWarehouseStock).not.toHaveBeenCalled();
    expect(h.db.docs(LINK_PATH).get('link1')?.estado).toBe('p');
  });

  it('…but the LAST attempt stops the listing, so it cannot loop forever', async () => {
    // The other half of the #781 ladder: retrying has demonstrably failed, so
    // this stops instead of re-earning three attempts every 15 minutes.
    const h = makeHarness({
      getUserProductStock: async (id) => ({
        stock: {
          id,
          locations: [
            { type: 'seller_warehouse', store_id: 'A', network_node_id: 'NA', quantity: 1 },
          ],
        } as MlUserProductStock,
        version: null,
      }),
      retryCount: LAST_ATTEMPT,
    });
    seedLink(h.db, { estado: 'p' });

    const res = await run(h, UP);

    expect(res).toEqual({ outcome: 'erro-registrado', reason: 'sem-x-version' });
    expect(h.db.docs(LINK_PATH).get('link1')?.estado).toBe('E');
  });

  it('⚠️ a 404 from the stock read is `sem-deposito-no-ml`, not a generic 4xx', async () => {
    // A UP whose stock was never initialised answers `stock-locations not found`,
    // NOT an empty locations array. Left to the generic arm it would burn all
    // three queue attempts and then be recorded with a message about the ITEM,
    // when the actionable truth is "configure the depósito in the ML panel".
    const h = makeHarness({
      getUserProductStock: async () => {
        throw new MercadoLivreHttpError('stock-locations not found', 404, null);
      },
    });
    seedLink(h.db);

    const res = await run(h, UP);

    expect(res).toEqual({ outcome: 'erro-registrado', reason: 'sem-deposito-no-ml' });
    expect((h.db.docs(LINK_PATH).get('link1')?.errors as string[])[0]).toContain(
      'painel do Mercado Livre',
    );
  });

  it('⚠️ a MEMBER task stamps the resolved UP on the MEMBER link, never on the family link', async () => {
    // `produtoId`/`linkDocId` are always the ANCHOR's. Stamping there would put a
    // member's MLBU on the family's link (#1142) AND would never be read back by
    // `buildSendTasks`, which takes a member's id off `varLink.userProductId` —
    // so the GET would repeat every tick instead of once.
    const h = makeHarness({
      getItem: async () => ({ id: 'MLB-CH1', user_product_id: 'MLBU-CHILD' }),
    });
    seedLink(h.db);
    h.db.seed('produtos/CH1/variacaoMercadoLivre', 'v1', { itemId: 'MLB-CH1' });

    await run(
      h,
      payload({
        kind: 'userProductStock',
        itemId: 'MLB-CH1',
        quantidade: 4,
        variacaoProdutoId: 'CH1',
        varLinkDocId: 'v1',
      }),
    );

    expect(h.db.docs('produtos/CH1/variacaoMercadoLivre').get('v1')).toMatchObject({
      userProductId: 'MLBU-CHILD',
    });
    expect(h.db.docs(LINK_PATH).get('link1')).not.toHaveProperty('userProductId');
  });

  describe('a LEGACY variations[] member (multiorigem) — its UP lives on the VARIATION', () => {
    // On a multiorigin account ML gives every variation of a legacy listing its
    // own `user_product_id` on `GET /items` (observed live). The task carries the
    // FAMILY item id plus the numeric variation id; the root's id, when present,
    // is NOT this member's stock identity.
    const legacyItem = {
      id: 'MLB111',
      user_product_id: 'MLBU-ROOT',
      variations: [
        { id: 101, available_quantity: 3, user_product_id: 'MLBU-V1' },
        { id: 102, available_quantity: 9, user_product_id: 'MLBU-V2' },
        { id: 103, available_quantity: 1 },
      ],
    };
    const membro = (variationId: number) =>
      payload({
        kind: 'userProductStock',
        itemId: 'MLB111',
        quantidade: 4,
        variationId,
        variacaoProdutoId: 'CH2',
        varLinkDocId: 'v2',
      });

    it("resolves the VARIATION's UP, writes stock to it, and stamps it on the member link", async () => {
      const h = makeHarness({ getItem: async () => legacyItem });
      seedLink(h.db, { estado: 'p' });
      h.db.seed('produtos/CH2/variacaoMercadoLivre', 'v2', { id: 102 });

      await expect(run(h, membro(102))).resolves.toEqual({ outcome: 'sent', reason: null });

      expect(h.getItem).toHaveBeenCalledWith('MLB111');
      expect(h.getUserProductStock).toHaveBeenCalledWith('MLBU-V2');
      expect(h.putUserProductSellerWarehouseStock).toHaveBeenCalledWith(
        'MLBU-V2',
        expect.anything(),
        [expect.objectContaining({ quantity: 4 })],
      );
      // Never the root's — that would move another unit's stock.
      expect(h.getUserProductStock).not.toHaveBeenCalledWith('MLBU-ROOT');
      expect(h.db.docs('produtos/CH2/variacaoMercadoLivre').get('v2')).toMatchObject({
        userProductId: 'MLBU-V2',
      });
      expect(h.db.docs(LINK_PATH).get('link1')).not.toHaveProperty('userProductId');
    });

    it('a variation gone from the listing is SKIPPED — never a latch that would stop its siblings', async () => {
      const h = makeHarness({ getItem: async () => legacyItem });
      seedLink(h.db, { estado: 'p' });

      const res = await run(h, membro(999));

      expect(res).toEqual({ outcome: 'skipped', reason: 'variacao-ausente-no-anuncio' });
      expect(h.getUserProductStock).not.toHaveBeenCalled();
      expect(h.putUserProductSellerWarehouseStock).not.toHaveBeenCalled();
      expect(h.db.docs(LINK_PATH).get('link1')).toMatchObject({ estado: 'p' });
    });

    it('a variation ML gives no user_product_id is SKIPPED loudly — the family is not latched', async () => {
      const errorSpy = vi.spyOn(console, 'error').mockClear();
      const h = makeHarness({ getItem: async () => legacyItem });
      seedLink(h.db, { estado: 'p' });

      const res = await run(h, membro(103));

      expect(res).toEqual({ outcome: 'skipped', reason: 'sem-user-product' });
      expect(h.getUserProductStock).not.toHaveBeenCalled();
      expect(h.db.docs(LINK_PATH).get('link1')).toMatchObject({ estado: 'p' });
      expect(errorSpy).toHaveBeenCalledWith(
        expect.stringContaining('variação sem user_product_id'),
        expect.objectContaining({ variationId: 103 }),
      );
    });

    describe('a final rejection of ONE variation never latches the family', () => {
      // Its member link has no `itemId` of its own (the variation lives on the
      // family item), so the User-Products member recovery could never find it
      // and fell back to `estado 'E'` on the FAMILY link — stopping every healthy
      // sibling. And a latch on the member link would be sticky: "Reverificar
      // anúncio" only re-reads members that HAVE an item. So the family item is
      // verified, family-level truth is recorded on the family, and the
      // variation itself is never latched.
      const terminal = (getItem: () => Promise<unknown>) =>
        makeHarness({
          retryCount: LAST_ATTEMPT,
          getItem: getItem as never,
          putUserProductSellerWarehouseStock: async () => {
            throw new MercadoLivreHttpError('ML 400: invalid stock', 400, null);
          },
        });
      const stamped = () =>
        payload({
          kind: 'userProductStock',
          itemId: 'MLB111',
          userProductId: 'MLBU-V2',
          quantidade: 4,
          variationId: 102,
          variacaoProdutoId: 'CH2',
          varLinkDocId: 'v2',
        });
      const vivo = { ...legacyItem, status: 'active', sub_status: [] };

      it('healthy listing, variation still there → diagnosis recorded, family NOT latched', async () => {
        const h = terminal(async () => vivo);
        seedLink(h.db, { estado: 'p' });
        h.db.seed('produtos/CH2/variacaoMercadoLivre', 'v2', {
          id: 102,
          produtoMercadoLivreOuterRef: 'documents/produtos/PROD/produtoMercadoLivre/link1',
        });

        const res = await run(h, stamped());

        expect(res).toEqual({ outcome: 'erro-registrado', reason: 'payload-rejeitado' });
        expect(h.getItem).toHaveBeenCalledWith('MLB111');
        const link = h.db.docs(LINK_PATH).get('link1');
        expect(link?.estado).not.toBe('E');
        expect((link?.errors as string[])[0]).toContain('invalid stock');
        expect(h.db.docs('produtos/CH2/variacaoMercadoLivre').get('v2')).not.toHaveProperty(
          'estado',
        );
      });

      it('the listing is paused on ML → its real status is recorded, without a latch', async () => {
        const h = terminal(async () => ({ ...vivo, status: 'paused', sub_status: [] }));
        seedLink(h.db, { estado: 'p' });

        const res = await run(h, stamped());

        expect(res).toEqual({ outcome: 'erro-registrado', reason: 'anuncio-nao-enviavel' });
        expect(h.db.docs(LINK_PATH).get('link1')).toMatchObject({ status: 'paused' });
        expect(h.db.docs(LINK_PATH).get('link1')?.estado).not.toBe('E');
      });

      it('the listing is gone (404) → the family is recorded closed, like any classic listing', async () => {
        const h = terminal(async () => {
          throw new MercadoLivreHttpError('ML 404: not found', 404, null);
        });
        seedLink(h.db, { estado: 'p' });

        const res = await run(h, stamped());

        expect(res).toEqual({ outcome: 'erro-registrado', reason: 'anuncio-inexistente' });
        expect(h.db.docs(LINK_PATH).get('link1')).toMatchObject({ status: 'closed' });
      });

      it('the variation is gone from a healthy listing → skipped, nothing latched', async () => {
        const h = terminal(async () => ({
          ...vivo,
          variations: vivo.variations.filter((v) => v.id !== 102),
        }));
        seedLink(h.db, { estado: 'p' });

        const res = await run(h, stamped());

        expect(res).toEqual({ outcome: 'skipped', reason: 'variacao-ausente-no-anuncio' });
        expect(h.db.docs(LINK_PATH).get('link1')?.estado).toBe('p');
      });
    });
  });

  it('a location without store_id / network_node_id is refused, never sent as empty strings', async () => {
    const h = makeHarness({
      getUserProductStock: async (id) => ({
        stock: {
          id,
          locations: [{ type: 'seller_warehouse', quantity: 1 }],
        } as MlUserProductStock,
        version: '3',
      }),
    });
    seedLink(h.db);

    const res = await run(h, UP);

    expect(res).toEqual({ outcome: 'erro-registrado', reason: 'deposito-sem-identificadores' });
    expect(h.putUserProductSellerWarehouseStock).not.toHaveBeenCalled();
  });

  it('a 409 re-reads the version and retries ONCE — the ordinary outcome of a read-before-write', async () => {
    let version = '7';
    let noMl = 1;
    const put = vi.fn(
      async (
        id: string,
        v: string,
        locations: ReadonlyArray<{ store_id: string; network_node_id: string; quantity: number }>,
      ) => {
        if (v !== '9') throw new MercadoLivreHttpError('version mismatch', 409, null);
        noMl = locations[0]!.quantity;
        return {
          stock: { id, locations: [] } as MlUserProductStock,
          version: '10' as string | null,
        };
      },
    );
    const h = makeHarness({
      getUserProductStock: async (id) => {
        const v = version;
        version = '9'; // the second read sees the winner's version
        return {
          stock: {
            id,
            locations: [
              { type: 'seller_warehouse', store_id: 'S', network_node_id: 'N', quantity: noMl },
            ],
          } as MlUserProductStock,
          version: v,
        };
      },
      putUserProductSellerWarehouseStock: put,
    });
    seedLink(h.db);

    await expect(run(h, UP)).resolves.toEqual({ outcome: 'sent', reason: null });

    // Read, re-read after the conflict, and the confirmation read.
    expect(h.getUserProductStock).toHaveBeenCalledTimes(3);
    expect(put).toHaveBeenNthCalledWith(1, 'MLBU-1', '7', expect.anything());
    expect(put).toHaveBeenNthCalledWith(2, 'MLBU-1', '9', expect.anything());
  });

  it('⚠️ the 409 retry RE-DERIVES its body — a warehouse that appeared meanwhile must not be zeroed', async () => {
    // The body REPLACES the seller_warehouse set. Re-sending the pre-conflict
    // one-element body would zero the newcomer AND skip the `> 1 depósito`
    // refusal that exists to prevent exactly that. Root CLAUDE.md rule 7:
    // re-derive from the read that won.
    let leituras = 0;
    const put = vi.fn(async () => {
      throw new MercadoLivreHttpError('version mismatch', 409, null);
    });
    const h = makeHarness({
      getUserProductStock: async (id) => {
        leituras += 1;
        const locations =
          leituras === 1
            ? [{ type: 'seller_warehouse', store_id: 'S1', network_node_id: 'N1', quantity: 1 }]
            : [
                { type: 'seller_warehouse', store_id: 'S1', network_node_id: 'N1', quantity: 1 },
                { type: 'seller_warehouse', store_id: 'S2', network_node_id: 'N2', quantity: 4 },
              ];
        return { stock: { id, locations } as MlUserProductStock, version: `v${leituras}` };
      },
      putUserProductSellerWarehouseStock: put,
    });
    seedLink(h.db);

    const res = await run(h, UP);

    // The retry saw two warehouses and REFUSED instead of writing one of them.
    expect(res).toEqual({ outcome: 'erro-registrado', reason: 'multi-deposito-nao-suportado' });
    expect(put).toHaveBeenCalledTimes(1);
  });

  it('⚠️ a SECOND 409 rethrows for the queue and must NOT latch the listing with estado E', async () => {
    // The generic 4xx ladder would spend all three attempts and then mark a
    // perfectly healthy listing as failed, which only an `items` webhook or a
    // human clears. A version conflict is not evidence of anything being wrong.
    const h = makeHarness({
      putUserProductSellerWarehouseStock: async () => {
        throw new MercadoLivreHttpError('version mismatch', 409, null);
      },
      retryCount: LAST_ATTEMPT,
    });
    seedLink(h.db, { errors: [] });

    await expect(run(h, UP)).rejects.toMatchObject({
      constructor: MercadoLivreHttpError,
      status: 409,
    });

    expect(h.db.docs(LINK_PATH).get('link1')?.estado).toBe('p');
    expect(h.getItem).not.toHaveBeenCalled(); // the #781 verification never ran
  });

  it('a 429 still pauses the conta on this path too', async () => {
    const h = makeHarness({
      putUserProductSellerWarehouseStock: async () => {
        throw new MercadoLivreHttpError('rate limited', 429, null, 60);
      },
    });
    seedLink(h.db);

    await expect(run(h, UP)).rejects.toMatchObject({ status: 429 });
    expect(h.db.docs(STATE_PATH).get(CONTA)?.pausedUntilUs).toBe((NOW_MS + 60_000) * 1000);
  });

  it('a task with no quantity is dropped, never sent as 0', async () => {
    const h = makeHarness();
    seedLink(h.db);
    const res = await run(h, payload({ kind: 'userProductStock', quantidade: null }));
    expect(res).toEqual({ outcome: 'dropped', reason: 'payload-sem-quantidade' });
    expect(h.getUserProductStock).not.toHaveBeenCalled();
  });

  it('quantity 0 IS sent — ML re-activates an out_of_stock listing by itself on the next positive value', async () => {
    const h = makeHarness();
    seedLink(h.db);
    await run(h, payload({ kind: 'userProductStock', userProductId: 'MLBU-1', quantidade: 0 }));
    expect(h.putUserProductSellerWarehouseStock).toHaveBeenCalledWith('MLBU-1', '7', [
      { store_id: 'STORE-1', network_node_id: 'NODE-1', quantity: 0 },
    ]);
  });

  it('the master flag still gates this path', async () => {
    vi.stubEnv(STOCK_SYNC_FLAG_ENV, '');
    const h = makeHarness();
    const res = await run(h, UP);
    expect(res.outcome).toBe('skipped');
    expect(h.getUserProductStock).not.toHaveBeenCalled();
  });
});

/* ------------------- ML silently reverts sibling writes ------------------- */

/**
 * A Mercado Livre that behaves the way the production one did on 2026-12-16.
 *
 * Every `seller_warehouse` PUT answers 200 and echoes the new quantity. A REAL
 * change (a no-op is ignored outright) then starts ML's processing of the
 * listing, which takes {@link MlQueReverte.processamentoMs}; when it settles it
 * writes back the quantities it saw when it STARTED, for every variation of the
 * listing. A write that lands on a sibling while that processing is running gets
 * no processing of its own and is reverted when the running one settles — the
 * only shape that matched the measurement (13 of 25 serial writes ~0.4 s apart
 * lost, each landed write followed by exactly one `items` webhook ~1.2–2.1 s
 * later, the lost ones by none).
 *
 * Time is VIRTUAL: every API call costs {@link MlQueReverte.latenciaMs}, and the
 * handler's injected `sleep` advances the same clock.
 */
class MlQueReverte {
  agoraMs = 0;
  readonly latenciaMs = 150;
  readonly processamentoMs = 1_500;
  /** One entry per PUT that changed something — `absorvida` = it will be lost. */
  readonly escritas: Array<{ up: string; quantidade: number; absorvida: boolean }> = [];
  private readonly ups = new Map<string, { item: string; quantidade: number; versao: number }>();
  private readonly processando = new Map<string, { fimMs: number; foto: Map<string, number> }>();

  constructor(itens: Record<string, Record<string, number>>) {
    for (const [item, ups] of Object.entries(itens)) {
      for (const [up, quantidade] of Object.entries(ups)) {
        this.ups.set(up, { item, quantidade, versao: 1 });
      }
    }
  }

  readonly sleep = async (ms: number): Promise<void> => {
    this.agoraMs += ms;
    this.assentar();
  };

  readonly getUserProductStock = async (up: string) => {
    this.passo();
    const e = this.up(up);
    return { stock: this.corpo(up, e.quantidade), version: String(e.versao) as string | null };
  };

  readonly putUserProductSellerWarehouseStock = async (
    up: string,
    version: string,
    locations: ReadonlyArray<{ store_id: string; network_node_id: string; quantity: number }>,
  ) => {
    this.passo();
    const e = this.up(up);
    if (version !== String(e.versao)) {
      throw new MercadoLivreHttpError('version mismatch', 409, null);
    }
    const quantidade = locations[0]!.quantity;
    if (quantidade !== e.quantidade) {
      e.quantidade = quantidade;
      e.versao += 1;
      const absorvida = this.processando.has(e.item);
      if (!absorvida) {
        const foto = new Map<string, number>();
        for (const [id, outro] of this.ups)
          if (outro.item === e.item) foto.set(id, outro.quantidade);
        this.processando.set(e.item, { fimMs: this.agoraMs + this.processamentoMs, foto });
      }
      this.escritas.push({ up, quantidade, absorvida });
    }
    return { stock: this.corpo(up, e.quantidade), version: String(e.versao) as string | null };
  };

  /** A buyer takes `unidades` — ML decrements the UP's stock on its own. */
  vender(up: string, unidades: number): void {
    const e = this.up(up);
    e.quantidade -= unidades;
    e.versao += 1;
  }

  /** What ML holds once everything in flight has settled. */
  quantidadeFinal(up: string): number {
    this.agoraMs += 60_000;
    this.assentar();
    return this.up(up).quantidade;
  }

  private passo(): void {
    this.agoraMs += this.latenciaMs;
    this.assentar();
  }

  private assentar(): void {
    for (const [item, p] of [...this.processando]) {
      if (p.fimMs > this.agoraMs) continue;
      for (const [up, quantidade] of p.foto) {
        const e = this.up(up);
        if (e.quantidade !== quantidade) {
          e.quantidade = quantidade;
          e.versao += 1;
        }
      }
      this.processando.delete(item);
    }
  }

  private up(id: string) {
    const e = this.ups.get(id);
    if (e == null) throw new Error(`UP desconhecido no fake: ${id}`);
    return e;
  }

  private corpo(id: string, quantidade: number): MlUserProductStock {
    return {
      id,
      locations: [
        { type: 'seller_warehouse', store_id: 'S', network_node_id: 'N', quantity: quantidade },
      ],
    } as MlUserProductStock;
  }
}

describe('processStockSendTask — ML silently reverts a sibling write (multiorigem)', () => {
  /** One legacy listing, six variations, each with its own User Product at 5. */
  const UPS = ['MLBU-1', 'MLBU-2', 'MLBU-3', 'MLBU-4', 'MLBU-5', 'MLBU-6'];
  const ERP = [2, 0, 4, 1, 3, 6];
  const tarefa = (i: number) =>
    payload({
      kind: 'userProductStock',
      itemId: 'MLB111',
      userProductId: UPS[i]!,
      variationId: 101 + i,
      quantidade: ERP[i]!,
    });
  const mlComSeis = () => new MlQueReverte({ MLB111: Object.fromEntries(UPS.map((u) => [u, 5])) });
  const harnessSobre = (ml: MlQueReverte, opts: HarnessOpts = {}) => {
    const h = makeHarness({
      getUserProductStock: ml.getUserProductStock,
      putUserProductSellerWarehouseStock: ml.putUserProductSellerWarehouseStock,
      sleep: ml.sleep,
      ...opts,
    });
    h.db.seed(LINK_PATH, 'link1', { id: 'MLB111', estado: 'p', status: 'active', errors: [] });
    return h;
  };

  it('⚠️ every sibling write of one listing survives — written one task after another, as the queue dispatches them', async () => {
    // The production failure, reproduced: a sweep (or the manual push) sends one
    // task per variation, back to back. Without spacing, ML is still processing
    // the first write when the next ones land, and settles them back to 5 — while
    // every task reports `sent`.
    const ml = mlComSeis();
    const h = harnessSobre(ml);

    for (let i = 0; i < UPS.length; i++) {
      await expect(run(h, tarefa(i))).resolves.toMatchObject({ outcome: 'sent' });
    }

    expect(UPS.map((up) => ml.quantidadeFinal(up))).toEqual(ERP);
  });

  it('the confirmation wait is what spaces them: no write lands inside another one’s processing', async () => {
    const ml = mlComSeis();
    const h = harnessSobre(ml);

    for (let i = 0; i < UPS.length; i++) await run(h, tarefa(i));

    expect(ml.escritas).toHaveLength(UPS.length);
    expect(ml.escritas.filter((e) => e.absorvida)).toEqual([]);
    expect(h.sleep).toHaveBeenCalledTimes(UPS.length);
    expect(h.sleep).toHaveBeenCalledWith(3_000);
  });

  it('a write ML reverted is re-sent and confirmed — another writer had the listing busy', async () => {
    const ml = mlComSeis();
    // Someone else (an operator's manual push, ML's own processing) just wrote a
    // sibling, so ML is busy with the listing when this task's write lands.
    const outro = await ml.getUserProductStock('MLBU-6');
    await ml.putUserProductSellerWarehouseStock('MLBU-6', outro.version!, [
      { store_id: 'S', network_node_id: 'N', quantity: 6 },
    ]);
    const h = harnessSobre(ml);
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});

    await expect(run(h, tarefa(0))).resolves.toEqual({ outcome: 'sent', reason: null });

    expect(ml.escritas.filter((e) => e.up === 'MLBU-1')).toEqual([
      { up: 'MLBU-1', quantidade: 2, absorvida: true },
      { up: 'MLBU-1', quantidade: 2, absorvida: false },
    ]);
    expect(ml.quantidadeFinal('MLBU-1')).toBe(2);
    expect(warn).toHaveBeenCalledWith(
      expect.stringContaining('reverteu a escrita'),
      expect.objectContaining({ userProductId: 'MLBU-1', quantidadeNoMl: 5, reenvio: 1 }),
    );
    expect(h.db.docs(LINK_PATH).get('link1')).toMatchObject({ ultimaModificacao: NOW_MS });
  });

  it('⚠️ a sale between the read-back and the re-send stops the re-send — the 409 re-read must not replay the target', async () => {
    // 5 → write 2 → ML reverts to 5 → the read-back sees 5 (a revert) → a buyer
    // takes 4 units (ML: 1) → the re-send's version is stale (409) → the re-read
    // shows 1. That is a THIRD value, a sale: writing 2 over it hands a unit back.
    const ml = mlComSeis();
    const outro = await ml.getUserProductStock('MLBU-6');
    await ml.putUserProductSellerWarehouseStock('MLBU-6', outro.version!, [
      { store_id: 'S', network_node_id: 'N', quantity: 6 },
    ]);
    let lidas = 0;
    const h = harnessSobre(ml, {
      getUserProductStock: vi.fn(async (up: string) => {
        const lida = await ml.getUserProductStock(up);
        // The confirmation read returns the revert; the sale lands right after it.
        if (++lidas === 2) ml.vender(up, 4);
        return lida;
      }),
    });
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});

    await expect(run(h, tarefa(0))).resolves.toEqual({ outcome: 'sent', reason: null });

    expect(ml.escritas.filter((e) => e.up === 'MLBU-1')).toEqual([
      { up: 'MLBU-1', quantidade: 2, absorvida: true },
    ]);
    expect(ml.quantidadeFinal('MLBU-1')).toBe(1); // the sale stands
    expect(warn).toHaveBeenCalledWith(
      expect.stringContaining('mudou a quantidade antes do reenvio'),
      expect.objectContaining({ userProductId: 'MLBU-1', quantidade: 2, quantidadeNoMl: 1 }),
    );
  });

  describe('an ML that reverts EVERY write', () => {
    // The read-back always shows the old value, whatever was written.
    const sempreReverte = (opts: HarnessOpts = {}) =>
      makeHarness({
        getUserProductStock: async (id) => ({
          stock: {
            id,
            locations: [
              { type: 'seller_warehouse', store_id: 'S', network_node_id: 'N', quantity: 5 },
            ],
          } as MlUserProductStock,
          version: '7',
        }),
        ...opts,
      });

    it('re-sends a bounded number of times, then hands the task back to the queue', async () => {
      const h = sempreReverte();
      h.db.seed(LINK_PATH, 'link1', { id: 'MLB111', estado: 'p', errors: ['anterior'] });

      await expect(run(h, tarefa(0))).rejects.toBeInstanceOf(EscritaRevertidaPeloMlError);

      expect(h.putUserProductSellerWarehouseStock).toHaveBeenCalledTimes(
        1 + STOCK_REVERT_MAX_RESENDS,
      );
      // ML does not hold our number, so nothing may say it was delivered.
      expect(h.db.docs(LINK_PATH).get('link1')).toMatchObject({ errors: ['anterior'] });
      expect(h.db.docs(LINK_PATH).get('link1')).not.toHaveProperty('ultimaModificacao');
    });

    it('…and on the LAST attempt records it without latching — ML’s race is not the listing’s fault', async () => {
      const h = sempreReverte({ retryCount: LAST_ATTEMPT });
      h.db.seed(LINK_PATH, 'link1', { id: 'MLB111', estado: 'p', errors: [] });

      await expect(run(h, tarefa(0))).resolves.toEqual({
        outcome: 'erro-registrado',
        reason: 'escrita-revertida',
      });

      const link = h.db.docs(LINK_PATH).get('link1');
      expect(link?.estado).toBe('p'); // no `estado 'E'`: the next sweep may try again
      expect(link).not.toHaveProperty('ultimaModificacao');
      expect(h.getItem).not.toHaveBeenCalled(); // not the #781 verification either
    });
  });

  it('⚠️ a THIRD value on the read-back is left alone — it is a sale, and overwriting it oversells', async () => {
    let lidas = 0;
    const h = makeHarness({
      getUserProductStock: async (id) => ({
        stock: {
          id,
          locations: [
            {
              type: 'seller_warehouse',
              store_id: 'S',
              network_node_id: 'N',
              // 5 before the write; 4 after it — neither ours (2) nor the old 5.
              quantity: ++lidas === 1 ? 5 : 4,
            },
          ],
        } as MlUserProductStock,
        version: '7',
      }),
    });
    h.db.seed(LINK_PATH, 'link1', { id: 'MLB111', estado: 'p', errors: [] });

    await expect(run(h, tarefa(0))).resolves.toEqual({ outcome: 'sent', reason: null });

    expect(h.putUserProductSellerWarehouseStock).toHaveBeenCalledTimes(1);
  });

  describe('⚠️ an INCREASE that reads back at the old value — a sale looks exactly like a revert', () => {
    // ML holds 5, the ERP says 6, the write lands, and a buyer takes one unit
    // during the confirmation wait: ML now holds 5, which is also what a revert
    // would show. Re-sending 6 would hand the sold unit back — an oversell.
    const vendeDuranteAEspera = (ml: MlQueReverte) => async (ms: number) => {
      await ml.sleep(ms);
      ml.vender('MLBU-6', 1);
    };

    it('the manual push records it and re-sends nothing — its own retry would reuse the same number', async () => {
      const ml = mlComSeis();
      const h = harnessSobre(ml, { sleep: vi.fn(vendeDuranteAEspera(ml)) });
      vi.spyOn(console, 'warn').mockImplementation(() => {});

      await expect(run(h, tarefa(5))).resolves.toEqual({
        outcome: 'erro-registrado',
        reason: 'aumento-nao-confirmado',
      });

      expect(ml.escritas).toEqual([{ up: 'MLBU-6', quantidade: 6, absorvida: false }]);
      expect(ml.quantidadeFinal('MLBU-6')).toBe(5); // the sale stands
      const link = h.db.docs(LINK_PATH).get('link1');
      expect(link?.estado).toBe('p'); // no latch
      expect(link).not.toHaveProperty('ultimaModificacao'); // not delivered either
    });

    it('the queue hands it to its backoff, whose retry re-reads the ERP quantity first', async () => {
      const ml = mlComSeis();
      const h = harnessSobre(ml, {
        sleep: vi.fn(vendeDuranteAEspera(ml)),
        refreshStockOnRetry: true,
      });
      vi.spyOn(console, 'warn').mockImplementation(() => {});

      await expect(run(h, tarefa(5))).rejects.toBeInstanceOf(AumentoNaoConfirmadoError);

      expect(ml.escritas).toHaveLength(1);
      expect(ml.quantidadeFinal('MLBU-6')).toBe(5);
    });

    describe('a confirmation read that FAILS after the write was accepted', () => {
      // The write landed (200), a buyer took a unit during the wait, and then
      // the read-back failed. Throwing would hand the task to a retry — and the
      // manual push's retry re-sends the SAME number, erasing that sale.
      const leituraQueFalha = (ml: MlQueReverte, erro: Error) => {
        let lidas = 0;
        return vi.fn(async (up: string) => {
          if (++lidas === 2) throw erro;
          return ml.getUserProductStock(up);
        });
      };

      it.each([
        ['a network failure', new MercadoLivreNetworkError('fetch falhou')],
        ['a 5xx', new MercadoLivreHttpError('Service Unavailable', 503, null)],
      ])('%s is inconclusive — the write stands, nothing is replayed', async (_rotulo, erro) => {
        const ml = mlComSeis();
        const h = harnessSobre(ml, {
          sleep: vi.fn(vendeDuranteAEspera(ml)),
          getUserProductStock: leituraQueFalha(ml, erro),
        });
        const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});

        // Resolving — not throwing — is what keeps the manual ladder from
        // re-running the PUT: it retries only on a throw.
        await expect(run(h, tarefa(5))).resolves.toEqual({ outcome: 'sent', reason: null });

        expect(ml.escritas).toEqual([{ up: 'MLBU-6', quantidade: 6, absorvida: false }]);
        expect(ml.quantidadeFinal('MLBU-6')).toBe(5); // the sale stands
        expect(warn).toHaveBeenCalledWith(
          expect.stringContaining('leitura de confirmação falhou'),
          expect.objectContaining({ userProductId: 'MLBU-6', quantidade: 6 }),
        );
      });

      it('a 429 still propagates — the pause path owns it, and nothing is re-sent from here', async () => {
        const ml = mlComSeis();
        const h = harnessSobre(ml, {
          getUserProductStock: leituraQueFalha(
            ml,
            new MercadoLivreHttpError('Too Many Requests', 429, null),
          ),
        });

        await expect(run(h, tarefa(5))).rejects.toMatchObject({ status: 429 });

        expect(ml.escritas).toHaveLength(1);
      });
    });

    it('a DECREASE reading back at the old value is still re-sent — no sale can raise stock', async () => {
      // The contrast that keeps the rule narrow: the existing revert tests all
      // write 2 over 5; this one pins that the increase rule did not swallow them.
      const ml = mlComSeis();
      const outro = await ml.getUserProductStock('MLBU-5');
      await ml.putUserProductSellerWarehouseStock('MLBU-5', outro.version!, [
        { store_id: 'S', network_node_id: 'N', quantity: 3 },
      ]);
      const h = harnessSobre(ml);
      vi.spyOn(console, 'warn').mockImplementation(() => {});

      await expect(run(h, tarefa(3))).resolves.toEqual({ outcome: 'sent', reason: null });

      expect(ml.escritas.filter((e) => e.up === 'MLBU-4')).toHaveLength(2);
      expect(ml.quantidadeFinal('MLBU-4')).toBe(1);
    });
  });

  it('a read-back with no quantity is inconclusive — never a re-send decided on no evidence', async () => {
    let lidas = 0;
    const h = makeHarness({
      getUserProductStock: async (id) => ({
        stock: {
          id,
          locations: [
            {
              type: 'seller_warehouse',
              store_id: 'S',
              network_node_id: 'N',
              quantity: ++lidas === 1 ? 5 : null,
            },
          ],
        } as MlUserProductStock,
        version: '7',
      }),
    });
    h.db.seed(LINK_PATH, 'link1', { id: 'MLB111', estado: 'p', errors: [] });

    await expect(run(h, tarefa(0))).resolves.toEqual({ outcome: 'sent', reason: null });

    expect(h.putUserProductSellerWarehouseStock).toHaveBeenCalledTimes(1);
  });

  it('ML already holding the quantity costs no write and no wait — and still counts as delivered', async () => {
    const h = makeHarness(); // ML reports 3
    h.db.seed(LINK_PATH, 'link1', { id: 'MLB111', estado: 'p', errors: ['anterior'] });

    await expect(
      run(h, payload({ kind: 'userProductStock', userProductId: 'MLBU-1', quantidade: 3 })),
    ).resolves.toEqual({ outcome: 'sent', reason: STOCK_SENT_JA_SINCRONIZADO });

    expect(h.getUserProductStock).toHaveBeenCalledTimes(1);
    expect(h.putUserProductSellerWarehouseStock).not.toHaveBeenCalled();
    expect(h.sleep).not.toHaveBeenCalled();
    // ML matches the ERP — exactly what a successful send records.
    expect(h.db.docs(LINK_PATH).get('link1')).toMatchObject({
      errors: [],
      ultimaModificacao: NOW_MS,
    });
  });

  it('the wait follows the write and precedes the read-back, and its length is a runtime knob', async () => {
    vi.stubEnv('MERCADO_LIVRE_STOCK_VERIFY_DELAY_MS', '5000');
    const h = makeHarness();
    h.db.seed(LINK_PATH, 'link1', { id: 'MLB111', estado: 'p' });

    await run(h, payload({ kind: 'userProductStock', userProductId: 'MLBU-1', quantidade: 9 }));

    expect(h.sleep).toHaveBeenCalledExactlyOnceWith(5_000);
    const put = h.putUserProductSellerWarehouseStock.mock.invocationCallOrder[0]!;
    const espera = h.sleep.mock.invocationCallOrder[0]!;
    const releitura = h.getUserProductStock.mock.invocationCallOrder[1]!;
    expect(put).toBeLessThan(espera);
    expect(espera).toBeLessThan(releitura);
  });
});
