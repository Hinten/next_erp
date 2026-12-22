/**
 * Shopee **stock discovery** (step 12, #1520) — the Firestore **Pipelines** reads
 * the stock sync is built on, and nothing else. No scheduling, no task enqueue,
 * no Shopee call, no write: this module DISCOVERS the produto families that may
 * need a new `update_stock` (`buscarFamiliasShopee` — THE read), answers the same
 * question for an explicit id list (`buscarFamiliasShopeePorIds` — the manual
 * push's force-send) and sums the stock ledger once per tick
 * (`buscarMovimentosDaJanela` — the uncorrelated movement pre-pass).
 *
 * ---- ⚠️ WINDOW FIRST, then the projection — and never one pipeline for both.
 * THE read used to be a single pipeline: every S1 anchor, two correlated MAX
 * aggregates per anchor (`maxOwn`, and `maxChildren` over every child's
 * estoques), THEN the window filter, THEN the projection. On production that
 * never finished: the aggregates cost 1.14 s per 20 anchors, so the 1,701 Shopee
 * anchors needed ~97 s, and Firestore kills a pipeline at its 60 s execution
 * deadline (`14 UNAVAILABLE: The operation exceeded the deadline during
 * execution`) — the very first enabled tick, 2026-12-16 14:25Z, died that way
 * with nothing sent. The window question does not need the anchors at all, so it
 * is now asked of the `estoques` collection group directly — ONE indexed range,
 * 49 rows and 6 read units for a 15-minute window — and the expensive projection
 * runs only for the families that moved, in small batches
 * ({@link FAMILIAS_POR_PROJECAO}), because the projection alone costs ~65 ms per
 * variation child and a 250-family page in one pipeline is ~2 minutes.
 *
 * The shapes it returns are `planoEstoque.ts`'s (`LinhaDeFamiliaShopee`,
 * `FilhoDaFamilia`, `LinkShopeeCru`, `VarLinkShopeeCru`, `PaginaDeFamiliasShopee`)
 * and the promoted core's (`MembroDaFamilia`, `RawEstoqueRow`,
 * `MovimentosDaJanela`). Nothing is re-declared here — a second declaration of a
 * row shape is exactly how the planner and the query drift while both compile.
 *
 * ---- Template and provenance. Every stage below mirrors Mercado Livre's
 * `apps/mercado-livre/lib/marketplace/estoque/bulkEstoquePlan.ts` — the join
 * thunks (`stockJoinBuilders`), the S6 projection inside `fetchStockFamilies`,
 * `fetchStockFamilies` itself, `fetchStockFamiliesByIds` and
 * `fetchMovimentosDaJanela`. The ARITHMETIC those two channels
 * share was promoted to `@delfrance/data/admin/estoque` (#1520 R9); the
 * PIPELINES were not and could not be — `packages/data` declares no dependency
 * on the admin SDK's Pipelines package, and an import there would fail nothing
 * in that package's own gates and break at resolution time in whichever app
 * imported it next. So each channel keeps its own query beside its own sender
 * and injects it. That is also what makes this module testable: pipelines do
 * not run in vitest and cannot run in the Firestore emulator at all.
 *
 * ---- ⚠️ Read **ADR 0014** before changing what the window asks. Two things
 * here look like omissions and are decisions:
 *  - a family is in the window when an estoque of its ANCHOR or of one of its
 *    CHILDREN (`paiId == anchor`) at the depósito moved — the old `maxOwn` /
 *    `maxChildren` pair, now asked of the estoques themselves — and deliberately
 *    **not** when a COMPONENT's did. ~2000 kits share one blank shirt and one
 *    print, so a component arm makes every one of them a candidate on every
 *    sale. A kit sale instead stamps the kit's OWN estoque document at the
 *    pedido line, so the window sees it: a component's estoque resolves to the
 *    component's own family, never to the kits that contain it;
 *  - the window therefore UNDER-sends by design. A kit whose component moved but
 *    which did not itself sell waits for the monthly reconciliação pass, which
 *    force-sends (`changedSinceMs = -1`).
 *
 * ---- Discovery scope (#1087 / #804; the "Discovery scope" section of
 * `bulkEstoquePlan.ts`'s module docblock). The S1 anchor
 * terms are `paiId == null` plus `integracoesComProduto array-contains <conta>`
 * — and deliberately **NOT** `publicado == true`. That array is the produto-side
 * denorm of the CHANNEL's publication status, maintained by the link triggers,
 * so it already asks the question that matters: does this produto hold a live
 * listing on this conta? `publicado` is an ERP CATALOGUE flag and answers a
 * different one; the legacy sweep gated on it and this repo removed that gate
 * because it dropped every unpublished produto WITH a live listing — server
 * side, with no skip row and no log line, leaving the anúncio advertising a
 * stale quantity for ever, which oversells. `publicado` still rides the S6
 * projection for SHAPE PARITY and observability only (an absent field coerces to
 * `false`, so dropping it would make every row claim the produto is oculto).
 *
 * ---- Index ledger (ruling C-p: this step declares **ZERO** new entries;
 * Enterprise auto-creates none and an unindexed predicate silently full-scans,
 * billed by data scanned). Every entry below was READY on production on
 * 2026-12-16, and the plans quoted were read there:
 *  - the WINDOW read rides the COLLECTION_GROUP
 *    `estoques(depositoOuterRef ASC, ultimaModificacao ASC, __name__ ASC)` as
 *    TWO exact ranges, one per depósito encoding — rows scanned equal rows
 *    returned. ⚠️ That needs `depositoOuterRef IN [...]`: the same two
 *    encodings spelled as an `or(==, ==)` made the planner pick
 *    `estoques(parentId, depositoOuterRef, ultimaModificacao)` and scan all
 *    37,258 estoque rows with the predicate as a residual filter;
 *  - the S1 anchor page (force-all tier only) rides
 *    `produtos(paiId ASC, integracoesComProduto ASC, ultimaModificacao DESC)`,
 *    range-bounding `paiId == null` with the conta term a residual filter and
 *    the `__name__` keyset sorted in memory (4,442 rows scanned for 1,701
 *    anchors, 200 read units, 37 ms on the server per page) — the shape tracked
 *    for both channels as #1638; the window tier evaluates the same two terms
 *    over a `documents()` key read instead;
 *  - the header reads and the projection's SOURCE are `documents()` key reads:
 *    no index to ride and none to miss;
 *  - the projection's `estoques` joins ride the existing COLLECTION_GROUP
 *    `estoques(parentId ASC, depositoOuterRef ASC, ultimaModificacao ASC)` and
 *    the COLLECTION-scope `estoques(depositoOuterRef ASC, ultimaModificacao ASC)`;
 *  - the children's `paiId` equality rides `produtos(paiId, …)` as a prefix;
 *  - the ledger aggregate rides the COLLECTION_GROUP
 *    `historicoEstoque(timestamp ASC, parentId ASC, depositoOuterRef ASC)`. It
 *    must COVER the aggregate, not merely serve the `where`: an uncovered
 *    `aggregate` buffers every group in the 128 MiB budget and can
 *    `RESOURCE_EXHAUSTED`;
 *  - the two link probes get **no** entry, because they carry **no `where`** —
 *    see {@link construtoresDeJuncao}.
 *
 * ⚠️ The 128 MiB materialization ceiling spans the WHOLE query including every
 * joined document, which is why every subquery selects a minimal field set —
 * and the 60 s execution deadline spans it too, which is why no pipeline here
 * may grow with the size of the catalogue.
 */
import type { Firestore } from 'firebase-admin/firestore';

import * as pipelines from '@google-cloud/firestore/pipelines';

import { produtoCollection } from '@delfrance/data/admin/collections';
import {
  type FetchMovimentosDaJanela,
  type MembroDaFamilia,
  type MovimentoDaJanela,
  type RawEstoqueRow,
  chaveMovimento,
} from '@delfrance/data/admin/estoque';

import { executarEmPool } from '../core/pool';
import {
  CHAVES_POR_LEITURA_DE_CABECALHO,
  FAMILIAS_POR_PROJECAO,
  PROJECOES_EM_PARALELO,
  anchorPageLimit,
} from './constantesEstoque';
import type {
  FilhoDaFamilia,
  LinhaDeFamiliaShopee,
  LinkShopeeCru,
  PaginaDeFamiliasShopee,
  VarLinkShopeeCru,
} from './planoEstoque';

/* -------------------------------------------------------------------------- */
/*                                 THE SEAMS                                  */
/* -------------------------------------------------------------------------- */

/** Arguments of THE query — one conta, one depósito, one window, one page. */
export interface ArgsBuscarFamiliasShopee {
  /** Conta being swept — the S1 `arrayContains` term. */
  readonly integracaoId: string;
  /** Depósito doc id — both accepted `depositoOuterRef` encodings are derived. */
  readonly depositoId: string;
  /**
   * Exclusive window start, MILLISECONDS. `-1` is force-all and is a LEGAL
   * stored value (the reconciliação tier), never a malformed one — and so is
   * ANY negative value: the reader branches on `< 0`, which is the set the old
   * `coalesce(max, 0) > changedSinceMs` filter let through whole.
   */
  readonly changedSinceMs: number;
  /**
   * Page size override — defaults to `anchorPageLimit()`, read lazily. It bounds
   * the ANCHORS of one page; the projection batches them regardless.
   */
  readonly pageLimit?: number;
  /** Keyset resume point; page 1 of a fresh sweep omits it. */
  readonly afterAnchorId?: string | null;
}

/** The seam the sweep consumes — injectable so tests stub it. */
export type BuscarFamiliasShopee = (
  db: Firestore,
  args: ArgsBuscarFamiliasShopee,
) => Promise<PaginaDeFamiliasShopee>;

/** Arguments of the by-ids read — the manual push's force-send. */
export interface ArgsBuscarFamiliasShopeePorIds {
  /**
   * Conta being pushed. ⚠️ Deliberately **not** a query term on this path: the
   * by-ids read carries no anchor predicate at all, which is what lets the
   * planner's `conta-fora-do-produto` rung actually fire and produce an
   * operator-visible line instead of a silent server-side drop. It is declared
   * so the caller threads ONE argument object into both readers.
   */
  readonly integracaoId: string;
  /** Depósito doc id — both accepted `depositoOuterRef` encodings are derived. */
  readonly depositoId: string;
  /**
   * The ids to read, used VERBATIM as the `documents()` source: each one is read
   * as its OWN family anchor, and callers must pass anchors.
   *
   * The ONE caller is `planejarEnvioEstoqueShopee` (`planejarEnvioEstoque.ts`),
   * which resolves each requested id to its anchor first (`core/anchors.ts`) and
   * hands over the DEDUPED anchors of the request — so a variation child is read
   * through its anchor's row. BOTH modes of the manual push go through it: the
   * route and `enviar:estoque --live` (via `enviarEstoqueManualShopee`) AND the
   * `enviar:estoque` dry run, so the rehearsal reads exactly the families the
   * live run sends from (review of PR #1948 — the dry run used to pass the ids
   * as typed here, and planned a child as its own listing-less anchor while
   * `--live` pushed the whole family).
   *
   * ⚠️ Why the resolution must stay upstream: this reader applies no anchor
   * predicate, so a child id handed over directly comes back as a row whose
   * `anchorId` IS the child — the child's own `integracoesComProduto`, its own
   * `prodshopee` links and, as `children`, the produtos whose `paiId` is the
   * child — and the planner normally answers `conta-fora-do-produto` (or
   * `sem-link`), since the listing link lives on the anchor. An id with no
   * document yields no row at all (`documents()` omits it).
   */
  readonly produtoIds: readonly string[];
}

/** The seam the manual push consumes — injectable so tests stub it. */
export type BuscarFamiliasShopeePorIds = (
  db: Firestore,
  args: ArgsBuscarFamiliasShopeePorIds,
) => Promise<readonly LinhaDeFamiliaShopee[]>;

/* -------------------------------------------------------------------------- */
/*                        THE JOINS AND THE PROJECTION                        */
/* -------------------------------------------------------------------------- */

/**
 * The pipeline SOURCE stage over `produtos`, in ONE place.
 *
 * ⚠️ Two call sites need it (the force-all anchor page and the children
 * subquery) and a Pipeline expression may not be reused across stages, so this
 * is a THUNK: every call mints a fresh chain.
 *
 * ⚠️ This is the app's `no-restricted-syntax` guard against RAW admin refs
 * firing on a Pipelines STAGE NAME that happens to share the method name. A
 * `defineAdminCollection` handle has no pipeline surface — there is nothing to
 * route this through — and the stage takes a collection PATH, not a reference,
 * so nothing here bypasses a schema-validated handle: every DOCUMENT this module
 * addresses by id still goes through `produtoCollection.docRef`. Centralised so
 * the exemption is granted once and reviewed once.
 */
function fonteDeProdutos(db: Firestore) {
  // eslint-disable-next-line no-restricted-syntax -- pipeline SOURCE stage, not a raw ref; see the docblock above
  return db.pipeline().collection('produtos');
}

/**
 * The depósito predicate, in ONE place — both accepted `*OuterRef` encodings
 * (the `outerRef.ts` invariant: readers tolerate the bare form).
 *
 * ⚠️ It is a THUNK for the usual reason (a Pipeline expression object may not be
 * reused across stages — see `stockJoinBuilders` in `bulkEstoquePlan.ts`), and
 * it is declared HERE
 * rather than inside {@link construtoresDeJuncao} because the ledger pre-pass
 * needs the same disjunction and takes none of the other joins. The template
 * spells it twice and says in a comment that the two agree; two encodings that
 * agree by comment are free to drift, and the failure is silent in the worst
 * direction — a bare-form document stops matching one of the two readers, so the
 * window sees no movement and the send policy SKIPS a real change.
 */
function depMatchDe(depositoId: string) {
  const [completa, curta] = codificacoesDoDeposito(depositoId);
  return () =>
    pipelines.or(
      pipelines.equal(pipelines.field('depositoOuterRef'), completa),
      pipelines.equal(pipelines.field('depositoOuterRef'), curta),
    );
}

/**
 * The two accepted `depositoOuterRef` encodings of one depósito, in ONE place —
 * the `or` above and the window read's `IN` both spell them from here, so a
 * third encoding (or a typo in one) cannot reach one reader and miss the other.
 */
function codificacoesDoDeposito(depositoId: string): readonly [string, string] {
  return [`documents/depositos/${depositoId}`, `depositos/${depositoId}`];
}

/**
 * Every join THE query is made of, bound to one depósito.
 *
 * Extracted so the paged reader ({@link buscarFamiliasShopee}) and the by-ids
 * reader ({@link buscarFamiliasShopeePorIds}) cannot drift: both destructure
 * from here, so there is exactly ONE definition of each join and — via
 * {@link projecaoDaFamiliaShopee} — of the S6 projection. The number an operator
 * pushes by hand must be derived exactly like the one the sweep sends minutes
 * later.
 *
 * Every builder is a THUNK: a Pipeline expression object may not be reused
 * across stages (see `stockJoinBuilders` in `bulkEstoquePlan.ts`), so each call
 * mints a fresh one.
 *
 * ⚠️ Unlike Mercado Livre's `linkJoin`, **neither Shopee link probe carries a
 * `where`** and neither is filtered by conta — the conta is compared IN MEMORY
 * by the planner (ruling C-p). The reason is a measurement, not a preference:
 * a `subcollection()` probe carrying a WHERE with no COLLECTION-scope index
 * compiles to a collection-GROUP index scan with the parent as a RESIDUAL
 * filter — every family's link documents scanned per row. ⚠️ A probe with no
 * `where` is NOT automatically bounded either, and that half of the original
 * ruling did not survive the COLLECTION_GROUP `(__name__)` key indexes #1895
 * declared: on production (2026-12-17) both where-less probes below, projecting
 * fields, scanned their WHOLE group key index with the parent as a residual
 * filter — `prodshopee` 1,686 rows / 151 read units per anchor, `variashopee`
 * 15,647 rows / 1,113 read units per CHILD. Each now asks for `__name__` order,
 * which makes the planner take the COLLECTION-scope `(__name__)` twin,
 * partition-bounded (1 and 3 read units; same rows). Declaring the index is not
 * deploying it, and deploying belongs to a human window. ⚠️ Written-down
 * reversal condition: if the MEDIAN number of `prodshopee` documents per produto
 * on staging exceeds **2**, declare the COLLECTION-scope entries, deploy them in
 * a window, and only then add the `where`.
 */
function construtoresDeJuncao(db: Firestore, depositoId: string) {
  // The ONE depósito disjunction, shared with the ledger pre-pass.
  const depMatch = depMatchDe(depositoId);

  // The current row's own estoque at the depósito. `subcollection()` binds to
  // the row being processed, so this serves the anchor AND each child alike.
  const ownEstoque = () =>
    pipelines
      .subcollection('estoques')
      .where(depMatch())
      .limit(1)
      .select(
        pipelines.documentId(pipelines.field('__name__')).as('estoqueDocId'),
        'quantidade',
        'quantidadeReservada',
        'ultimaModificacao',
      )
      .toScalarExpression();

  // The UNNEST-join: component estoques of the row's kit keys, riding the
  // estoque `parentId` produto-id denorm. Empty-IN semantics for `equalAny` are
  // undocumented, so a `conditional` short-circuits the empty-key-list path (a
  // non-kit — the dominant case) instead of relying on them.
  const compEstoques = (keysVar: string) =>
    pipelines.conditional(
      pipelines.variable(keysVar).length().greaterThan(0),
      // eslint-disable-next-line no-restricted-syntax -- correlated-subquery SOURCE stage, not a raw ref
      db
        .pipeline()
        .collectionGroup('estoques')
        .where(
          pipelines.and(
            pipelines.field('parentId').equalAny(pipelines.variable(keysVar)),
            depMatch(),
          ),
        )
        .select(
          pipelines.documentId(pipelines.field('__name__')).as('estoqueDocId'),
          'parentId',
          'quantidade',
          'quantidadeReservada',
          'ultimaModificacao',
        )
        .toArrayExpression(),
      pipelines.array([]),
    );

  // ⚠️ `coalesce`, never `ifNull`: an ABSENT field passes straight through
  // `ifNull`, so a produto that never had `componentesKitKeys` would bind the
  // variable to nothing and the `length()` guard above would throw rather than
  // short-circuit (the `conditional` in `stockJoinBuilders`' `compEstoques`,
  // `bulkEstoquePlan.ts`).
  const kitKeysDefine = (name: string) =>
    pipelines.coalesce(pipelines.field('componentesKitKeys'), pipelines.array([])).as(name);

  // ALL of the produto's listing links, every conta included — see the ⚠️ in
  // this function's docblock for why there is no `where` here. The planner
  // compares `contaProdutoShopeeOuterRef` in memory and answers `sem-link` for a
  // produto that holds no listing on the conta being swept.
  const linksShopee = () =>
    pipelines
      .subcollection('prodshopee')
      // ⚠️ LOAD-BEARING: keeps the probe inside this produto (docblock above).
      .sort(pipelines.ascending(pipelines.field('__name__')))
      .select(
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
        pipelines.documentId(pipelines.field('__name__')).as('linkDocId'),
      )
      .toArrayExpression();

  // Variation children with their own estoques and their own model links. Each
  // nested row is a CHILD, so `subcollection()` joins on the child's `__name__`.
  const filhosShopee = () =>
    fonteDeProdutos(db)
      .where(pipelines.equal(pipelines.field('paiId'), pipelines.variable('anchorId')))
      .define(kitKeysDefine('childKitKeys'))
      .select(
        pipelines.documentId(pipelines.field('__name__')).as('childId'),
        'ehKit',
        'ehKitVirtual',
        'publicado',
        'componentesKit',
        'timestamp',
        ownEstoque().as('estoque'),
        compEstoques('childKitKeys').as('componentEstoques'),
        pipelines
          .subcollection('variashopee')
          // ⚠️ LOAD-BEARING: keeps the probe inside this child (docblock above).
          .sort(pipelines.ascending(pipelines.field('__name__')))
          .select(
            'contaVariacaoShopeeOuterRef',
            // ⚠️ LOAD-BEARING. Two `prodshopee` documents under ONE produto are
            // legal, so a model link is bound to its parent LINK, never to the
            // produto. Drop this and a family holding two listings hands each
            // one the other's models — a structure error at Shopee at best, and
            // the wrong quantity on the wrong anúncio at worst.
            'produtoShopeeOuterRef',
            'model_id',
            'tier_index',
            'model_status',
            'modeloAusenteEm',
            pipelines.documentId(pipelines.field('__name__')).as('varLinkDocId'),
          )
          .toArrayExpression()
          .as('varLinks'),
      )
      .toArrayExpression();

  return {
    depMatch,
    ownEstoque,
    compEstoques,
    kitKeysDefine,
    linksShopee,
    filhosShopee,
  };
}

/**
 * The S6 projection — the ONE definition both readers select with.
 *
 * A TUPLE (`as const`), not an array: `select(...)` takes a rest parameter and
 * TypeScript only spreads a tuple into one.
 */
function projecaoDaFamiliaShopee(b: ReturnType<typeof construtoresDeJuncao>) {
  return [
    // A variable is omitted from the output unless re-selected, and `anchorId`
    // is both the row identity and the keyset cursor.
    pipelines.variable('anchorId').as('anchorId'),
    'ehKit',
    'ehKitVirtual',
    // ⚠️ Not a gate and not a query term (#1087): it rides here for SHAPE PARITY
    // and observability. `coagirMembro` reads an absent field as `false`, so
    // dropping it would make every row silently claim the produto is oculto.
    'publicado',
    'componentesKit',
    'integracoesComProduto',
    'timestamp',
    b.ownEstoque().as('estoque'),
    b.compEstoques('anchorKitKeys').as('componentEstoques'),
    b.linksShopee().as('links'),
    b.filhosShopee().as('children'),
  ] as const;
}

/* -------------------------------------------------------------------------- */
/*                                  THE READ                                  */
/* -------------------------------------------------------------------------- */

/**
 * THE read: ONE page of families. The reader is page-aware and never drains
 * internally — the sweep loops pages (feeding `nextAfterAnchorId` back as
 * `afterAnchorId`), bounds pages per tick and advances its durable cursor
 * between ticks.
 *
 * Two steps, and the second one is the same for every tier:
 *
 *  1. **Which anchors**, in keyset order:
 *     - a WINDOW (`changedSinceMs >= 0`, the incremental and diário tiers):
 *       {@link ancorasDaJanela} — the estoques that moved, resolved to their
 *       family anchors and kept only where the two S1 terms admit them. The
 *       candidate list is small, so it is recomputed per page and cut after
 *       `afterAnchorId`; a frozen continuation re-asks the same window, and an
 *       `ultimaModificacao` only grows, so a family that was in it stays in it;
 *     - FORCE-ALL (`changedSinceMs < 0`, the reconciliação tier): the S1 anchor
 *       page itself — `paiId == null` plus `integracoesComProduto arrayContains
 *       <conta>`, deliberately NOT `publicado == true` (the module docblock),
 *       `__name__ > <afterAnchorId ref>` on a resumed page, `sort(__name__)` +
 *       `limit` — projecting the ids ONLY. A negative window used to keep every
 *       anchor through `coalesce(max, 0) > changedSinceMs`, a family with no
 *       estoque at all included, and this keeps exactly that set.
 *  2. **The projection** of those anchors — {@link projetarFamilias}, the same
 *     batches the manual push reads with.
 *
 * Returns `rows` (in anchor order) plus `nextAfterAnchorId` — the LAST ANCHOR
 * ASKED FOR when more remain, null when the backlog is drained. The cursor is the
 * asked anchor, never the last row: a family deleted between the two steps comes
 * back with no row, and a cursor taken from the rows would end the page early.
 *
 * NOT emulator-runnable (pipelines never are) — tested through the seam.
 */
export const buscarFamiliasShopee: BuscarFamiliasShopee = async (db, args) => {
  const pageLimit = args.pageLimit ?? anchorPageLimit();
  const afterAnchorId = args.afterAnchorId ?? null;
  const pagina =
    args.changedSinceMs < 0
      ? await paginaDeAncorasForcaTotal(db, args.integracaoId, afterAnchorId, pageLimit)
      : await paginaDeAncorasDaJanela(db, args, afterAnchorId, pageLimit);
  if (pagina.ancoras.length === 0) return { rows: [], nextAfterAnchorId: null };
  const rows = await projetarFamilias(db, args.depositoId, pagina.ancoras);
  return { rows, nextAfterAnchorId: pagina.proxima };
};

/** One page of anchor ids, in keyset order, plus the cursor after it. */
interface PaginaDeAncoras {
  readonly ancoras: readonly string[];
  readonly proxima: string | null;
}

/**
 * The two S1 anchor terms — EXACTLY two, and no `publicado` (the module
 * docblock). A THUNK for the usual reason: an expression is single-use, and both
 * anchor reads (the force-all page and the window's admission read) need them.
 */
function termosDeAncora(integracaoId: string) {
  return [
    pipelines.equal(pipelines.field('paiId'), null),
    pipelines.field('integracoesComProduto').arrayContains(integracaoId),
  ] as const;
}

/** The reconciliação tier's anchor page: the S1 scan itself, ids only. */
async function paginaDeAncorasForcaTotal(
  db: Firestore,
  integracaoId: string,
  afterAnchorId: string | null,
  pageLimit: number,
): Promise<PaginaDeAncoras> {
  const predicado =
    afterAnchorId === null
      ? pipelines.and(...termosDeAncora(integracaoId))
      : pipelines.and(
          ...termosDeAncora(integracaoId),
          // `constant()` accepts a DocumentReference — the keyset cursor, rebuilt
          // through `produtoCollection.docRef` because `select` drops references.
          pipelines.greaterThan(
            pipelines.field('__name__'),
            pipelines.constant(produtoCollection.docRef(db, {}, afterAnchorId)),
          ),
        );

  const snap = await fonteDeProdutos(db)
    .where(predicado)
    .sort(pipelines.ascending(pipelines.field('__name__')))
    .limit(pageLimit)
    .select(pipelines.documentId(pipelines.field('__name__')).as('anchorId'))
    .execute();

  const ancoras = textosDoCampo(snap, 'anchorId');
  // FULL is judged on what the server returned, not on what survived coercion.
  const cheia = snap.results.length === pageLimit;
  return { ancoras, proxima: cheia ? (ancoras[ancoras.length - 1] ?? null) : null };
}

/** The window tiers' anchor page: the window's whole anchor list, cut by keyset. */
async function paginaDeAncorasDaJanela(
  db: Firestore,
  args: ArgsBuscarFamiliasShopee,
  afterAnchorId: string | null,
  pageLimit: number,
): Promise<PaginaDeAncoras> {
  const todas = await ancorasDaJanela(db, args);
  const restantes = afterAnchorId === null ? todas : todas.filter((id) => id > afterAnchorId);
  const ancoras = restantes.slice(0, pageLimit);
  return {
    ancoras,
    proxima: restantes.length > pageLimit ? (ancoras[ancoras.length - 1] ?? null) : null,
  };
}

/**
 * The window question, asked of the ESTOQUES: every family anchor on this conta
 * with an estoque of its own or of a child, at this depósito, stamped after
 * `changedSinceMs`. Sorted by id — the window tier's keyset order.
 *
 * Three reads, none of which grows with the catalogue:
 *  1. the moved estoques — ONE collection-group range on `depositoOuterRef IN
 *     [both encodings]` + `ultimaModificacao > changedSinceMs` (the index ledger
 *     says why `IN` and never `or`). The produto is the estoque's PARENT
 *     DOCUMENT, read off the path — the very thing the old per-anchor
 *     `subcollection('estoques')` join meant — never the `parentId` denorm;
 *  2. those produtos' `paiId`, by key: a child resolves to its parent, a produto
 *     with none to itself ({@link ancoraDe});
 *  3. those candidates, by key, kept only where the two S1 terms admit them —
 *     the SAME terms the force-all page filters with, evaluated server-side, so
 *     an absent or `''` `paiId` and a produto off this conta drop exactly as the
 *     anchor scan drops them.
 *
 * The comparison is the old one, on the same field: `ultimaModificacao >
 * changedSinceMs`, ms against ms.
 */
async function ancorasDaJanela(db: Firestore, args: ArgsBuscarFamiliasShopee): Promise<string[]> {
  // eslint-disable-next-line no-restricted-syntax -- pipeline SOURCE stage, not a raw ref
  const snap = await db
    .pipeline()
    .collectionGroup('estoques')
    .where(
      pipelines.and(
        pipelines.field('depositoOuterRef').equalAny([...codificacoesDoDeposito(args.depositoId)]),
        pipelines.greaterThan(pipelines.field('ultimaModificacao'), args.changedSinceMs),
      ),
    )
    .select(pipelines.field('__name__').as('ref'))
    .execute();

  const alterados = new Set<string>();
  for (const resultado of snap.results) {
    const produtoId = produtoDoEstoque(objetoOuNulo(resultado.data())?.ref);
    if (produtoId !== null) alterados.add(produtoId);
  }
  if (alterados.size === 0) return [];

  const candidatos = new Set<string>();
  for (const lote of emLotes([...alterados].sort(), CHAVES_POR_LEITURA_DE_CABECALHO)) {
    const cabecalhos = await db
      .pipeline()
      .documents(lote.map((id) => produtoCollection.docRef(db, {}, id)))
      .select(pipelines.documentId(pipelines.field('__name__')).as('produtoId'), 'paiId')
      .execute();
    for (const resultado of cabecalhos.results) {
      const linha = objetoOuNulo(resultado.data());
      const produtoId = textoNaoVazio(linha?.produtoId);
      if (linha === null || produtoId === null) continue;
      const ancora = ancoraDe(produtoId, linha.paiId);
      if (ancora !== null) candidatos.add(ancora);
    }
  }
  if (candidatos.size === 0) return [];

  const ancoras: string[] = [];
  for (const lote of emLotes([...candidatos].sort(), CHAVES_POR_LEITURA_DE_CABECALHO)) {
    const admitidas = await db
      .pipeline()
      .documents(lote.map((id) => produtoCollection.docRef(db, {}, id)))
      .where(pipelines.and(...termosDeAncora(args.integracaoId)))
      .select(pipelines.documentId(pipelines.field('__name__')).as('anchorId'))
      .execute();
    ancoras.push(...textosDoCampo(admitidas, 'anchorId'));
  }
  return ancoras.sort();
}

/**
 * The produto an estoque belongs to — its parent DOCUMENT, from the reference's
 * relative path `produtos/<id>/estoques/<id>`. Anything else (an `estoques`
 * subcollection under some other collection, a value that is not a reference)
 * is no produto at all.
 */
function produtoDoEstoque(ref: unknown): string | null {
  const caminho = objetoOuNulo(ref)?.path;
  if (typeof caminho !== 'string') return null;
  const partes = caminho.split('/');
  return partes.length === 4 &&
    partes[0] === 'produtos' &&
    partes[2] === 'estoques' &&
    idDeDocumentoUtilizavel(partes[1])
    ? partes[1]
    : null;
}

/**
 * A produto's family anchor, from its own `paiId`: a child's is the `paiId`, a
 * produto with no parent is its own. A `paiId` that cannot be a document id — a
 * path, a number, `''` — resolves to NOTHING, which is what the old join did
 * with it: `paiId == <anchor id>` can only ever match a bare id. A self-parent
 * resolves to itself and is then refused by the S1 terms, as before.
 */
function ancoraDe(produtoId: string, paiId: unknown): string | null {
  if (paiId === null || paiId === undefined) return produtoId;
  return idDeDocumentoUtilizavel(paiId) ? paiId : null;
}

/** A string `documents()` can address as ONE document id. */
function idDeDocumentoUtilizavel(valor: unknown): valor is string {
  return (
    typeof valor === 'string' &&
    valor !== '' &&
    valor !== '.' &&
    valor !== '..' &&
    !valor.includes('/') &&
    !/^__.*__$/.test(valor)
  );
}

/** `itens` cut into consecutive batches of at most `tamanho`. */
function emLotes<T>(itens: readonly T[], tamanho: number): T[][] {
  const lotes: T[][] = [];
  for (let i = 0; i < itens.length; i += tamanho) lotes.push(itens.slice(i, i + tamanho));
  return lotes;
}

/** Every usable string under `campo` in a pipeline result, in result order. */
function textosDoCampo(snap: ResultadoDePipeline, campo: string): string[] {
  const textos: string[] = [];
  for (const resultado of snap.results) {
    const texto = textoNaoVazio(objetoOuNulo(resultado.data())?.[campo]);
    if (texto !== null) textos.push(texto);
  }
  return textos;
}

/**
 * The projection of a list of anchors — THE joins and THE S6 projection over a
 * `documents()` key read, in batches of {@link FAMILIAS_POR_PROJECAO} with at
 * most {@link PROJECOES_EM_PARALELO} in flight (the measurement behind both
 * numbers is on the constants: one pipeline per page cannot finish inside
 * Firestore's 60 s deadline). Both readers project through here, so the number
 * an operator pushes by hand is derived exactly like the one the sweep sends.
 *
 * `ancoras` must be duplicate-free (`documents()` requires it). Rows come back in
 * the order of `ancoras`; an anchor whose document is gone has no row
 * (`documents()` silently omits it).
 */
async function projetarFamilias(
  db: Firestore,
  depositoId: string,
  ancoras: readonly string[],
): Promise<LinhaDeFamiliaShopee[]> {
  const construtores = construtoresDeJuncao(db, depositoId);
  const porAncora = new Map<string, LinhaDeFamiliaShopee>();

  await executarEmPool(
    emLotes(ancoras, FAMILIAS_POR_PROJECAO),
    PROJECOES_EM_PARALELO,
    async (lote) => {
      // No eslint exemption needed here, unlike the sources above: the
      // references come from `produtoCollection.docRef`, so nothing raw is
      // addressed.
      const snap = await db
        .pipeline()
        .documents(lote.map((id) => produtoCollection.docRef(db, {}, id)))
        .define(
          pipelines.documentId(pipelines.field('__name__')).as('anchorId'),
          construtores.kitKeysDefine('anchorKitKeys'),
        )
        .sort(pipelines.ascending(pipelines.field('__name__')))
        .select(...projecaoDaFamiliaShopee(construtores))
        .execute();
      for (const linha of linhasDoResultado(snap)) porAncora.set(linha.anchorId, linha);
    },
  );

  const rows: LinhaDeFamiliaShopee[] = [];
  for (const id of ancoras) {
    const linha = porAncora.get(id);
    if (linha !== undefined) rows.push(linha);
  }
  return rows;
}

/**
 * THE projection scoped to an explicit set of anchors — the manual "enviar
 * estoque agora" push. Same joins, same projection, same batches
 * ({@link projetarFamilias}), so the number an operator sends by hand is derived
 * exactly like the one the sweep sends minutes later.
 *
 * Two deliberate differences from {@link buscarFamiliasShopee}:
 *
 *  1. **No window.** A manual push is force-send by definition — the operator is
 *     asserting the published number is wrong — so it asks no "did it change"
 *     question at all. Consequently the caller runs NO ledger pre-pass on this
 *     path either.
 *  2. **No anchor terms at all.** They exist to bound the SWEEP's read and buy
 *     nothing against at most fifty key reads. Dropping them is what makes the
 *     planner's `conta-fora-do-produto` and `sem-link` rungs fire, turning a
 *     silent server-side drop into an operator-visible line.
 *
 * ⚠️ `documents()` requires a NON-EMPTY, DUPLICATE-FREE list and **silently
 * omits a missing document**. This function therefore dedupes, and REFUSES an
 * empty list rather than letting a collection source full-scan; the caller
 * short-circuits before calling and reports a requested anchor that comes back
 * with no row.
 *
 * NOT emulator-runnable (pipelines never are) — tested through the seam.
 */
export const buscarFamiliasShopeePorIds: BuscarFamiliasShopeePorIds = async (db, args) => {
  const produtoIds = [...new Set(args.produtoIds)].sort();
  if (produtoIds.length === 0) {
    throw new Error(
      'buscarFamiliasShopeePorIds: produtoIds vazio — o chamador deve curto-circuitar.',
    );
  }
  return projetarFamilias(db, args.depositoId, produtoIds);
};

/* -------------------------------------------------------------------------- */
/*                            ROW COERCION (tolerant)                         */
/* -------------------------------------------------------------------------- */

/** The shape both readers get back from `execute()`. */
interface ResultadoDePipeline {
  readonly results: ReadonlyArray<{ data: () => unknown }>;
}

/** Every projected row that carries a usable `anchorId`, coerced. */
function linhasDoResultado(snap: ResultadoDePipeline): LinhaDeFamiliaShopee[] {
  const rows: LinhaDeFamiliaShopee[] = [];
  for (const resultado of snap.results) {
    const data = objetoOuNulo(resultado.data());
    if (data === null) continue;
    const anchorId = textoNaoVazio(data.anchorId);
    // Projected server-side, so this is purely defensive.
    if (anchorId === null) continue;
    rows.push(mapearLinhaDaFamilia(anchorId, data));
  }
  return rows;
}

/** A finite number, or null — the one numeric tolerance this module needs. */
function numeroFinito(valor: unknown): number | null {
  return typeof valor === 'number' && Number.isFinite(valor) ? valor : null;
}

/** A non-empty string, or null. */
function textoNaoVazio(valor: unknown): string | null {
  return typeof valor === 'string' && valor !== '' ? valor : null;
}

/** A plain object (never an array, never null), or null. */
function objetoOuNulo(valor: unknown): Record<string, unknown> | null {
  return valor != null && typeof valor === 'object' && !Array.isArray(valor)
    ? (valor as Record<string, unknown>)
    : null;
}

/** Every plain object in an array-valued projection; anything else reads `[]`. */
function objetosDaLista(valor: unknown): Record<string, unknown>[] {
  if (!Array.isArray(valor)) return [];
  const saida: Record<string, unknown>[] = [];
  for (const item of valor) {
    const obj = objetoOuNulo(item);
    if (obj !== null) saida.push(obj);
  }
  return saida;
}

/**
 * One projected row into the family shape — junk-tolerant throughout.
 *
 * Tolerance is not politeness here: the projection reads documents the Flutter
 * app wrote and documents the step-9 import wrote, and a row that throws takes
 * the whole page — and therefore every OTHER conta's listings on that page —
 * down with it.
 */
function mapearLinhaDaFamilia(
  anchorId: string,
  data: Record<string, unknown>,
): LinhaDeFamiliaShopee {
  const children: FilhoDaFamilia[] = [];
  for (const child of objetosDaLista(data.children)) {
    const childId = textoNaoVazio(child.childId);
    if (childId === null) continue;
    children.push({
      ...coagirMembro(childId, child),
      varLinks: objetosDaLista(child.varLinks) as VarLinkShopeeCru[],
    });
  }
  // The children subquery has no sort, so the order is unstable — sorted by id
  // purely for output determinism.
  children.sort((a, b) => (a.produtoId < b.produtoId ? -1 : a.produtoId > b.produtoId ? 1 : 0));

  return {
    anchorId,
    anchor: coagirMembro(anchorId, data),
    integracoesComProduto: Array.isArray(data.integracoesComProduto)
      ? data.integracoesComProduto.filter((x): x is string => typeof x === 'string')
      : [],
    links: objetosDaLista(data.links) as LinkShopeeCru[],
    children,
  };
}

/** One family member — the anchor or a child. Booleans coerce with `=== true`. */
function coagirMembro(produtoId: string, raw: Record<string, unknown>): MembroDaFamilia {
  return {
    produtoId,
    ehKit: raw.ehKit === true,
    ehKitVirtual: raw.ehKitVirtual === true,
    // ⚠️ An ABSENT `publicado` reads FALSE. That is why the field rides the
    // projection at all — see {@link projecaoDaFamiliaShopee}.
    publicado: raw.publicado === true,
    // Stays RAW: the kit-min helper in the promoted core tolerates junk.
    componentesKit: (raw.componentesKit ?? null) as MembroDaFamilia['componentesKit'],
    timestampMs: numeroFinito(raw.timestamp),
    estoque: objetoOuNulo(raw.estoque) as RawEstoqueRow | null,
    componentEstoques: objetosDaLista(raw.componentEstoques) as RawEstoqueRow[],
  };
}

/* -------------------------------------------------------------------------- */
/*                          THE LEDGER PRE-PASS                               */
/* -------------------------------------------------------------------------- */

/**
 * The UNCORRELATED ledger pre-pass: **ONE** pipeline execution per tick,
 * returning the net stock movement of every `(produto, depósito)` pair that
 * moved inside the window. `anterior = atual − Σmovimento` then falls out
 * locally, for every family, at no per-family cost.
 *
 * It is the same grouped aggregate Mercado Livre runs (`fetchMovimentosDaJanela`
 * in `bulkEstoquePlan.ts`), typed
 * against the PROMOTED `FetchMovimentosDaJanela`. Only the types moved: the
 * implementation is a Pipelines execution and pipelines do not move.
 *
 * ⚠️ Requires `historicoEstoque` v2, where `movimento` is a signed delta on
 * **every** row including a balanço. v1 stored a balanço's absolute counted
 * value in the same field, which would make this sum silently wrong rather than
 * visibly absent.
 *
 * Fails OPEN **explicitly**, never by omission. A row whose `movimento` key is
 * absent — a legacy v1 row, and the migrated corpus is full of them — is skipped
 * by `sum`, which on its own would make the window look like it moved nothing
 * and let the send policy SKIP a real movement. So the aggregate also COUNTS
 * those rows per group and reports `desconhecido`; the reconstruction then drops
 * the pair and the policy sends. A pair simply ABSENT from the result did not
 * move at all — that one is genuinely unchanged, and skipping it is the point.
 *
 * ⚠️ The aggregate groups by the RAW `depositoOuterRef` while the filter accepts
 * BOTH encodings, so ONE pair can come back as TWO groups. The scope is a single
 * depósito either way, so the reducer keys on the ARGUMENT and **ACCUMULATES** —
 * a `set` here would drop whichever group arrived first and reconstruct a
 * confidently wrong `anterior`.
 *
 * ⚠️ Still blind to a quantity written with NO ledger row whatsoever (the step-9
 * import's unaudited merge): there is nothing in the window to count. The
 * planner's `estoqueDesauditado` arm is what closes that gap from the other
 * side, by comparing the member's own stamp against the window.
 *
 * ⚠️ Memoisation is the SWEEP's, not this module's: a tick must hold the
 * in-flight PROMISE (not the resolved value) so two contas on one depósito share
 * ONE execution, and an idle tick must never call this at all.
 *
 * NOT emulator-runnable (pipelines never are) — tested through the seam.
 */
export const buscarMovimentosDaJanela: FetchMovimentosDaJanela = async (db, args) => {
  // The SAME disjunction THE query joins on — the one declaration, not a copy
  // that a comment promises agrees with it ({@link depMatchDe}).
  const depMatch = depMatchDe(args.depositoId);

  // eslint-disable-next-line no-restricted-syntax -- pipeline SOURCE stage, not a raw ref
  const snap = await db
    .pipeline()
    .collectionGroup('historicoEstoque')
    .where(pipelines.and(pipelines.field('timestamp').greaterThanOrEqual(args.desdeMs), depMatch()))
    .aggregate({
      accumulators: [
        pipelines.sum('movimento').as('dq'),
        // ⚠️ `movimentoReservada` is `quantidadeReservada`'s LEDGER sibling: the
        // signed change in the held reservation over the window. It is summed
        // and deliberately NOT floored — flooring one leg of a movement destroys
        // units — and the floor lives downstream, in the promoted quantity core.
        pipelines.sum('movimentoReservada').as('dr'),
        // The fail-open counter: rows `sum` silently ignored because they carry
        // no `movimento` at all. Same scan, no extra query.
        pipelines.countIf(pipelines.not(pipelines.exists('movimento'))).as('nDesconhecido'),
      ],
      groups: ['parentId', 'depositoOuterRef'],
    })
    .execute();

  const movimentos = new Map<string, MovimentoDaJanela>();
  for (const resultado of snap.results) {
    const row = objetoOuNulo(resultado.data());
    if (row === null) continue;
    const parentId = textoNaoVazio(row.parentId);
    if (parentId === null) continue;
    const chave = chaveMovimento(parentId, args.depositoId);
    const anterior = movimentos.get(chave);
    movimentos.set(chave, {
      dq: (anterior?.dq ?? 0) + (numeroFinito(row.dq) ?? 0),
      dr: (anterior?.dr ?? 0) + (numeroFinito(row.dr) ?? 0),
      desconhecido: (anterior?.desconhecido ?? false) || (numeroFinito(row.nDesconhecido) ?? 0) > 0,
    });
  }
  return movimentos;
};
