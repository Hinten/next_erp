/**
 * Mercado Livre **stock-sync compute core** (Step 10 PR A, produtos-first
 * rework) — the building blocks behind the 15-minute + 2AM stock sweeps
 * (PR C) and the `sendMercadoLivreStock` task handler (PR B). No scheduling,
 * no task enqueue and no ML API call lives here: this module DISCOVERS the
 * produto FAMILIES with stock movement (`fetchStockFamilies` — THE query),
 * sums the stock ledger once per tick (`fetchMovimentosDaJanela` — the
 * uncorrelated movement pre-pass), computes every family member's send quantity
 * at sweep time (`quantidadesDaFamilia`) and at the WINDOW START
 * (`quantidadesAnteriores`), applies the send policy (`deveEnviarFamilia`) and
 * turns one family row into ready-to-enqueue drafts (`buildSendTasks`).
 *
 * ---- ⚠️ READ **ADR 0014** (`apps/docs`, "Kit stock propagation and the
 * tiered stock sweep") BEFORE changing what this query joins or which families
 * it emits. Three things here look like bugs and are not:
 *  - the window filter does NOT propagate a component movement to the kits
 *    containing it, because ~2000 kits share one blank shirt + one print, so any
 *    per-component fan-out is thousands of writes per sale (built and measured);
 *  - the sweep therefore UNDER-sends by design — a kit whose component moved but
 *    which did not itself sell waits for the monthly full pass;
 *  - the high-stock skip compares `min(anterior, atual)`, never `atual` alone:
 *    gating on the current value would skip 110 → 95, the movement that walks a
 *    listing into the danger zone.
 *
 * ---- Produtos-first joined discovery (the owner-approved redesign of the
 * first #678 cut, which ran two pipeline executions and re-read everything at
 * send time). The sweep template is the legacy BigQuery SQL
 * `.old/packages/canal_de_vendas/big_query/changed_estoque_big_query.sql`
 * (live copy inlined in `estoques.dart:394-529`): drive FROM the family
 * anchors (`paiId == null`), join estoques + ALL of the conta's
 * `produtoMercadoLivre` links (a produto can hold SEVERAL live listings on
 * ONE conta — the legacy sender loops every one, functions.dart:275-282, and
 * `buildSendTasks` emits tasks per listing) + the variation children
 * server-side, with a minimal `select`, and hand the sender a
 * quantity-bearing payload. (It was ONE pipeline execution per sweep page
 * until 2026-12-16; that shape could never finish inside Firestore's 60 s
 * deadline on the production catalogue — see {@link fetchStockFamilies}.) Attempt
 * zero never re-reads produtos/estoques; delayed retries refresh from the exact
 * estoque document ids captured by the sweep (including legacy auto-ids).
 *
 * ---- ⚠️ THE ARITHMETIC NOW LIVES IN `@delfrance/data/admin/estoque` (step 12,
 * #1520). The quantity fold, the floor/clamp pair, the window-start
 * reconstruction and the send policy were promoted there VERBATIM, because
 * Shopee's stock sync needs the same answers for `update_stock` and for
 * `init_tier_variation`'s `seller_stock`, and `apps/shopee` has no dependency
 * edge to this app (none is possible) — so a rule two surfaces need either moves
 * or gets written twice, and a second copy of a decision this expensive drifts
 * toward plausible while reading correct (root `CLAUDE.md`, #1369). ONE
 * function, two bindings: the ONLY change the move made was turning each
 * tunable the arithmetic used to read from the ambient environment into a
 * required parameter. This file keeps every exported name and every signature,
 * and supplies Mercado Livre's own values through `opcoesML()`; Shopee supplies
 * its own through `opcoesShopee()`, beside its own sender. The env readers below
 * (`estoqueMax()`, `limiarEstoqueAlto()`, `kitIncluiEstoqueProprio()`,
 * `pularKitVirtual()`) stayed here and now only FEED the core.
 * ⚠️ What did NOT move, and why it cannot: the two discovery pipelines and the
 * ledger aggregate (`packages/data` declares no dependency on the admin
 * Firestore SDK's Pipelines package, and its bundle-safety test scans for
 * `firebase-admin` only, so an import there would fail nothing and break at
 * resolution time in whichever app imported it next), `resolverModoEstoque` and
 * the multiorigem symbols, `podeEnviarEstoque` (six ML listing statuses),
 * `buildSendTasks` / `SendUnitKind` / `SendSkipReason` (the task shape and the
 * skip vocabulary are per channel), and the two queue constants.
 * ⚠️ **This file keeps its PATH**, whatever a later tidy-up suggests:
 * `tools/deploy-env/preflight.mjs:114` reads it BY PATH for the
 * `MERCADO_LIVRE_STOCK_{CONCURRENT_DISPATCHES,DISPATCHES_PER_SECOND}` literals
 * (pinned by `preflight.test.js:230`), and `apps/mercado-livre/CLAUDE.md` names
 * it. Its four suites (`bulkEstoquePlan`, `estoqueSweep`, `estoqueSend`,
 * `estoqueManual`) are byte-unedited across the promotion, and that is the only
 * proof the promotion changed no behaviour — an edit to one of them to make this
 * compile would destroy the evidence.
 *
 * Owner decisions locked 2026-07-27:
 *  1. Standalone produtos (no children): the legacy query EXCLUDED the
 *     anchor's own estoque as a change trigger — deliberately FIXED here: the
 *     anchor's own estoque is a first-class trigger (the window read takes
 *     every moved estoque, the anchor's own included — `windowAnchorIds`).
 *     Expect a one-time correction burst on the first post-deploy sweep.
 *  2. Retry freshness (#693): quantities are computed once at sweep time and
 *     attempt zero sends them verbatim. A real Cloud Tasks retry or pause
 *     re-enqueue refreshes them from deterministic produto point reads plus the
 *     exact estoque document ids captured by the sweep;
 *     the manual sender remains verbatim. `ageMs` always measures the original
 *     payload age and `stockRefresh` logs the read cost/source.
 *
 * Timestamp units: produto/estoque timestamps AND `historicoEstoque.timestamp`
 * are MS since epoch — the movement pre-pass windows on ms, so nothing here
 * touches µs any more (the retired sales pass was the only µs consumer).
 * Residual risk: component quantities depend on the `estoques.parentId` denorm
 * (legal null at rest per the schema) — all known writers set it (legacy Flutter
 * models.dart:4301 + aplicarEstoque / sincronizarEstoquePedido / usecases), but
 * a null-parentId estoque yields no join row and that component scores 0 (#238).
 * ⚠️ That denorm is load-bearing for the **component join only**. The movement
 * reconstruction keys a member's OWN row by `member.produtoId` instead (#932):
 * the subcollection probe is already bound to that produto, so the projection
 * carries no `parentId` and never needed to. Do not "restore" a `row.parentId`
 * read there — it is absent by construction, and an unkeyable row reads as
 * *unchanged*, which is a silent skip rather than a fail-open send.
 *
 * ---- Discovery scope (#1087, mirroring #1072 on the price side): the anchor
 * terms are `paiId == null` plus `integracoesComProduto array-contains <conta>`
 * — and deliberately NOT `publicado == true`. That array IS the produto-side
 * denorm of the MERCADO LIVRE publication status: `onProdutoMercadoLivreLinkChanged`
 * derives it from `linkHasLiveListing` (an item id, and `estado !== 'c'`), and
 * `itemsStatusSync` — driven by the `items` webhook — is what moves `estado`. So
 * the `array-contains` term already asks the question that matters, in real
 * time: *does this produto have a live anúncio on this conta?* `publicado` is an
 * ERP CATALOGUE flag and answers a different one; gating on it dropped every
 * unpublished produto with a live listing, server-side and with no skip row
 * (#804's class 1), leaving the anúncio advertising a stale quantity for ever —
 * which oversells. The per-listing whitelist below (`podeEnviarEstoque`) is what
 * actually decides.
 * ⚠️ The failure was not merely silent, it was UNOBSERVABLE: the produto never
 * reached `buildSendTasks`, so there was no skip row and no log line, and the
 * sweep persists only `skips.length` anyway.
 * ⚠️ The two remaining terms have the same blind spot, smaller, and it is
 * covered OUTSIDE this query rather than by widening it (#1200). A produto with
 * a live anúncio is never enumerated here when its `integracoesComProduto` lost
 * the conta (#804 class 2 — a lost trigger event; the cutover import fires no
 * triggers at all) or when the link sits on a variation CHILD (class 3), and
 * neither leaves a skip row. The monthly link audit
 * (`estoque/auditoriaNaoEnumerados.ts`, 02:30 on the 1st — it finishes before
 * the 03:00 full pass) walks the conta's LINKS instead, through the same walk
 * the price job's reconciliation runs (`anuncios/linksNaoEnumerados.ts`). It
 * HEALS class 2 by re-adding the conta, so the full pass that follows
 * enumerates the family again (and re-sends whatever moved while it was
 * invisible — `deveEnviarFamiliaCore` still gates on the last reconciliação
 * baseline), and reports everything it cannot heal as avisos in the bell.
 * S1 is UNCHANGED by it: the two-term shape is the economical one (#431/#890),
 * and the audit spends one walk a month against S1's ~96 ticks a day. The
 * audit's classifier IS this predicate re-derived, and `bulkEstoquePlan.test.ts`
 * evaluates the S1 `where` actually recorded against it over a 24-document
 * matrix — a term added here reds that binding until the classifier moves too.
 *
 * ---- Index ledger (PR C declares the entries; Enterprise auto-creates NONE
 * — an unindexed predicate silently full-scans, billed by data scanned):
 *  - anchors (S1): `produtos(paiId ASC, integracoesComProduto ASC,
 *    __name__ ASC)` — the #1072 entry, which the price sweep already rides.
 *    ⚠️ NOT the four-field `produtos(paiId, publicado, integracoesComProduto,
 *    __name__)` composite this query used to ride: a Firestore prefix must be
 *    CONTIGUOUS, so dropping the MIDDLE field breaks it. That four-field entry
 *    is DELETED — with the price side off it since #1072 and this one off it
 *    now, no production query filters `publicado` at all, and an index nothing
 *    reads is pure write amplification on every produto write. (The deployed
 *    index still has to be deleted by hand — declaring is not deploying.)
 *    The staging gate (spike (b), #705) proved `arrayContains` rides an ASC
 *    field; a CONTAINS twin was declared alongside it only so the gate could
 *    adjudicate which form the planner seeks; ASC won, CONTAINS was dropped.
 *    ⚠️ The twin is DECLARED AGAIN since 2026-12-30, for the price jobs' anchors
 *    page — a CLASSIC query, which the planner does serve from it, bounded on
 *    the conta (`preco/precoPlan.ts`). Which form THIS pipeline rides with both
 *    READY was not measured again: `scripts/check-stock-indexes.mjs` prints it.
 *    ⚠️ The `integracoesComProduto` TERM is PERMANENT — do not let a future
 *    index audit read it as legacy-migration debt. The A/B spike (#890, staging
 *    2026-08-07) measured the alternative: dropping the array and gating the
 *    conta with a link post-filter reads ×7.5 the data (48.27 KiB vs 6.41), and
 *    on Enterprise a post-filter cannot reduce data scanned at all. Shape A
 *    stays, so `integracoesComProduto` is no longer a deprecated array — it is
 *    an app-owned denorm whose sole writers are the #920 link triggers;
 *  - the WINDOW read (`windowAnchorIds`): the COLLECTION_GROUP
 *    `estoques(depositoOuterRef ASC, ultimaModificacao ASC, __name__ ASC)`, as
 *    TWO exact ranges — `depositoOuterRef equalAny [both encodings]`, never
 *    `or(==, ==)` (the `or` scanned all 37,258 production estoques, #2499). Its
 *    two header reads are `documents()` key reads: no index to ride or miss;
 *  - estoque joins: `estoques(parentId ASC, depositoOuterRef ASC,
 *    ultimaModificacao ASC)` COLLECTION_GROUP — `parentId` carries the
 *    `equalAny` seek;
 *  - subcollection() probes: two COLLECTION-scope entries —
 *    `estoques(depositoOuterRef ASC, ultimaModificacao ASC)` and
 *    `produtoMercadoLivre(contaOuterRef)`. The estoques entry widened past
 *    the bare `depositoOuterRef` PR C shipped (still fine for `ownEstoque`'s
 *    `select`) once the #779 audit found the per-anchor MAX aggregate (retired
 *    2026-12-16 with the window move) needed it too.
 *    Staging explain evidence (gate run 2, 2026-07-28): with no
 *    COLLECTION-scope index a `subcollection()` probe carrying a WHERE
 *    compiles to a COLLECTION-GROUP index scan with the PARENT as a RESIDUAL
 *    filter (every family's subcollection docs scanned per row); with these
 *    entries the access is partition-bounded;
 *  - the `variacaoMercadoLivre` probe has no `where` and rides the
 *    COLLECTION-scope `variacaoMercadoLivre(__name__ ASC)` twin (b15d391bd)
 *    through its `sort(__name__)`. ⚠️ Run 2's "already a partition-bounded
 *    `TableScan`" verdict did NOT survive the COLLECTION_GROUP
 *    `(__name__)` key index #1895 declared: on production (2026-12-17) the
 *    unsorted probe scanned that group index end to end per child, the
 *    parent a residual filter — ~2,445 read units per child instead of 3.
 *    The sort is what makes the planner pick the partition-bounded twin;
 *  - children: the `paiId` equality is an IndexSeek on production (35 index
 *    rows for a 35-child family, 2026-12-17);
 *  - movement pass (`fetchMovimentosDaJanela` — NOT part of THE query): needs
 *    `historicoEstoque(timestamp ASC, parentId ASC, depositoOuterRef ASC)`,
 *    scope COLLECTION_GROUP. It must COVER the aggregate, not merely serve the
 *    `where`: an uncovered `aggregate` buffers every group in the 128 MiB budget
 *    and can `RESOURCE_EXHAUSTED`. The retired `pedidos(ehSaida, estado,
 *    timestamp DESC)` entry existed only for the sales pass and is dropped with
 *    it (the deployed index still has to be deleted by hand — declaring is not
 *    deleting). Its history is worth keeping in mind for the new entry: in gate
 *    run 2 the planner picked a different `pedidos` index and left `timestamp`
 *    as a RESIDUAL filter, i.e. unbounded over ALL time. Verify the same way.
 * ⚠️ Explain-dialect note (the staging gate's plans, 2026-07-28): a node
 * named `SequentialScan` that carries an `index: /<name>@[id=…]` identifier
 * AND bounded `ranges:`/`constraints:` IS an index range scan — healthy
 * (IndexSeek/SeekingScan are seeks). A `TableScan` carries no index
 * identifier at all and is healthy only when `partition:` is non-root. Only
 * unbounded/identifier-less scans over the root partition, or target
 * predicates served ONLY by residual `Filter` NODES (`• Filter` +
 * `expression:` — a node-local `filter:` line is a push-down INTO the access
 * node, which is the good case), indicate a missing index.
 * The 128 MiB materialization ceiling spans the WHOLE query including every
 * joined document — hence every subquery `select`s a minimal field set. ⚠️ So
 * does the 60 s EXECUTION deadline, which is why no pipeline here may grow with
 * the size of the catalogue: the projection runs a few families per pipeline
 * ({@link FAMILIES_PER_PROJECTION}) and the window is asked of the estoques.
 *
 * Spike (a) — "does a nested `define` inside a correlated subquery bind per
 * SUBQUERY row?" — is MOOT: the rollup site it was asked for (`maxChildren`)
 * is gone with the window move. The S6 `childrenJoin` remains the only
 * nested-`define` site, one level deep.
 * Spike (b) —
 * "does `arrayContains` on `integracoesComProduto` seek CONTAINS or
 * ASCENDING?" — is RETIRED: staging gate printed ASC; the CONTAINS twin was
 * dropped (#705) and declared again on 2026-12-30 for the price jobs (index
 * ledger above). Spike (c) — "does `define` accept a correlated-subquery
 * expression?" — is RETIRED: proven live on staging 2026-07-28 (a
 * subquery-valued `define` executes fine), then made moot the same day when
 * the per-anchor sales probe (the `childIds` variable's only consumer) moved
 * out of THE query into the uncorrelated `fetchSoldProdutoIds` pre-pass;
 * nothing defines a subquery anymore.
 *
 * ---- Legacy parity anchors (`.old/packages/canais_de_venda`, verified
 * 2026-07-24):
 *  - Kit quantity = **component-min only** (`GetEstoquesResponse.disponivel`,
 *    estoques.dart:94-131): min over components with `limitarEstoque` of
 *    `disponivel / quantidade`, skip `limitarEstoque == false`, clamp >= 0,
 *    floor. This module WRAPS `kitEstoqueDisponivel` (#238 semantics: a
 *    component with no resolvable estoque counts as 0, never silently skipped;
 *    null = no component constrains → own stock stands alone) — it never
 *    reimplements the min. Own-stock inclusion exists only as an opt-in hook
 *    (`MERCADO_LIVRE_STOCK_KIT_INCLUI_PROPRIO`, default OFF — Lucas's call).
 *  - The `available_quantity` clamp 0..99999 was centralized in the legacy API
 *    layer (api.dart:1182-1203) → `quantidadeParaEnvio` floors then clamps
 *    `ESTOQUE_MIN..MERCADO_LIVRE_STOCK_MAX`.
 *  - `ehKitVirtual` produtos used to NEVER get stock sent (functions.dart:286-289).
 *    **Reversed in #1087**: they now send by default, taking the ordinary kit
 *    branch (`ehKit || ehKitVirtual`), which is what `publish.ts` has always
 *    done. The legacy rule assumed ML derives a virtual kit's quantity from its
 *    components; ML does that only for its own Virtual Kits, a User-Products
 *    feature (`POST /items/kits`) this port never creates — so the precondition
 *    never held and the listing advertised its publish-time quantity for ever,
 *    which oversells. The refusal survives only behind
 *    `MERCADO_LIVRE_STOCK_KIT_VIRTUAL_SKIP_ENABLED` (default OFF), an escape
 *    hatch for reverting a misbehaving live sweep — see
 *    {@link STOCK_KIT_VIRTUAL_SKIP_FLAG_ENV}.
 *  - vendido30dias = a LEFT JOIN against a 30d order-items aggregate ON the
 *    SOLD produto id (kit sales attribute to the KIT). **Retired** (ADR 0014):
 *    the activity heuristic it fed existed only because change detection was
 *    imprecise. A kit sale now stamps the kit's OWN estoque doc at the pedido
 *    line, so the window filter carries the sales signal, and
 *    `deveEnviarFamilia` answers the sharper question — *did the published
 *    number change* — from the summed ledger.
 *    ⚠️ Historical note worth preserving: a `historicoEstoque` probe **on the
 *    produto's own history** never flagged kits (kit sales only move COMPONENT
 *    estoques) — the #678-review bug. `fetchMovimentosDaJanela` does not repeat
 *    it: it sums the COMPONENTS' rows and runs the result back through the kit
 *    math, rather than looking for movement on the kit itself.
 *
 * Listing-status whitelist (developers.mercadolivre.com.br, read 2026-07-24 —
 * replaces the dropped legacy `statusProdMarketplace.podeEnviarEstoque` gate):
 * documented statuses are active · paused(out_of_stock | paused_by_seller |
 * picture_downloading_pending) · under_review(warning | waiting_for_patch |
 * held | pending_documentation | forbidden) · closed(expired | deleted |
 * suspended | freezed) · inactive · payment_required. ML auto-pauses a listing
 * to `paused/out_of_stock` at qty=0 and auto-reactivates it when stock
 * returns, so stock is sent iff `status === 'active'` OR (`'paused'` AND
 * `sub_status` includes `'out_of_stock'`). Anything outside the documented set
 * is `desconhecido` — never sent, loudly logged (status tracking, per Lucas).
 *
 * ---- Legacy-authored links (#780): `status`/`sub_status` arrived with the
 * `items` status-sync (#440); the legacy app that authored the migrated links
 * never wrote them, so EVERY inherited link has `status == null`.
 * Gating those out would make the flag flip a total, silent stock outage — a
 * listing that never changes never fires `items`, so it never self-heals. They
 * are therefore sent OPTIMISTICALLY, on a `buildSendTasks` rung of their own
 * (NOT inside `podeEnviarEstoque`, whose null must stay non-sendable for its
 * live-ML callers). The send is its own backfill and both outcomes record the
 * real status: an accepted `PUT /items` returns the listing and `estoqueSend`
 * writes `status`/`sub_status` straight back, and a rejected one is verified
 * against ML on the last attempt (#781) and writes them back too. Each legacy
 * listing therefore resolves to real data at ZERO extra API cost on the happy
 * path — cheaper than any `GET`-based pre-flip pass, which would pay one call
 * per listing for exactly the majority that needed none, and would have to be
 * ordered against the flag flip.
 *
 * ---- Config: business tunables read `process.env` LAZILY (at call time,
 * never at module load — mirrors `orderBackfill`'s flag check) so functions
 * cold starts and the unit tests both see current values; pure mechanics stay
 * code constants.
 */
import type { Firestore } from 'firebase-admin/firestore';
// Pipeline expression builders live in the `/pipelines` subpath (admin
// `@google-cloud/firestore` v8). Namespace import — the module is `export =`d.
// ⚠️ This import is why `next.config.ts` must keep `@google-cloud/firestore` in
// `serverExternalPackages`: `firebase-admin` (which supplies `db`) is external by
// default and this package is not, so bundling it gives the two a SEPARATE module
// instance each — and every pipeline stage overloads on `instanceof`, so the
// mismatch surfaces only at runtime, as `TypeError: selectables is not iterable`.
// Guarded by `packages/config-eslint/rules/next-firestore-external.test.js`.
import * as pipelines from '@google-cloud/firestore/pipelines';
import { runPool } from '../core/pool';
import {
  type ComponentesKit,
  componentesKitEntries,
  ESTADO_PUBLICACAO_ML,
  toOuterRef,
} from '@delfrance/schemas';
import {
  produtoCollection,
  produtoMercadoLivreLinkCollection,
} from '@delfrance/data/admin/collections';
// The promoted stock compute core (step 12, #1520) — see the ⚠️ paragraph in the
// module docblock. A NARROW subpath on purpose: the `@delfrance/data/admin`
// barrel re-exports none of it, so importing the quantity fold drags neither the
// notifications nor the pipelines modules in behind it.
import {
  chaveMovimento,
  componentesNaoResolvidos,
  deveEnviarFamiliaCore,
  envFlag,
  envInt,
  kitNaoVerificavel,
  quantidadeDoMembroCore,
  quantidadeParaEnvioCore,
  quantidadesAnterioresCore,
  quantidadesDaFamiliaCore,
  STOCK_TASK_ENCODED_BODY_BUDGET_BYTES,
  STOCK_TASK_ENCODED_BODY_WARN_BYTES,
  stockTaskEncodedBodyBytes,
} from '@delfrance/data/admin/estoque';
// `FetchMovimentosArgs` is deliberately absent from this list: it is re-exported
// below for the consumers that name it, but nothing in this file annotates with
// it, and an unused local type is an ERROR in both gates here.
import type {
  FetchMovimentosDaJanela,
  MovimentoDaJanela,
  MovimentosDaJanela,
  OpcoesDeQuantidade,
  QuantidadeParaEnvioArgs as QuantidadeParaEnvioArgsCore,
  RawEstoqueRow,
} from '@delfrance/data/admin/estoque';

/* ------------------- the promoted core, re-exported here ------------------- */

/**
 * Re-exported so every consumer of this module keeps importing the name it
 * always imported (`estoqueSweep`, `estoqueManual`, `estoqueSend`, the nested
 * functions codebase and the four suites). The bodies live in
 * `@delfrance/data/admin/estoque`; nothing about them changed.
 *
 * ⚠️ `ESTOQUE_MIN` is the LOWER clamp and is NOT a tunable — the upper one is,
 * and it is `estoqueMax()` below, fed into the core as a required parameter.
 */
export {
  chaveMovimento,
  disponivelByProdutoIdFrom,
  ESTOQUE_MIN,
  envFlag,
  envInt,
  STOCK_TASK_ENCODED_BODY_BUDGET_BYTES,
  STOCK_TASK_ENCODED_BODY_WARN_BYTES,
  stockTaskEncodedBodyBytes,
} from '@delfrance/data/admin/estoque';
export type {
  FetchMovimentosArgs,
  FetchMovimentosDaJanela,
  MovimentoDaJanela,
  MovimentosDaJanela,
  RawEstoqueRow,
} from '@delfrance/data/admin/estoque';

/* ------------------------------ configuration ----------------------------- */

/** The env flag gating the whole stock sync — ON only when it is exactly `'1'`. */
export const STOCK_SYNC_FLAG_ENV = 'MERCADO_LIVRE_STOCK_SYNC_ENABLED';

/**
 * The MONTHLY full pass's OWN flag, on top of {@link STOCK_SYNC_FLAG_ENV}. Read
 * by its scheduled function and by the incremental tick that catches up a missed
 * one (`reconciliacaoMensalPendente`), so turning it off stops both.
 */
export const STOCK_RECONCILIACAO_FLAG_ENV = 'MERCADO_LIVRE_STOCK_RECONCILIACAO_ENABLED';

/**
 * The env flag gating the **multiorigem** send path (#706) — the one that writes
 * through `PUT /user-products/{id}/stock/type/seller_warehouse` instead of
 * `PUT /items`.
 *
 * Separate from {@link STOCK_SYNC_FLAG_ENV} deliberately. That one governs the
 * unattended blast radius of the sweeps and flips in the cutover window; this
 * one governs a brand-new WRITE PROTOCOL against a class of account this ERP has
 * never successfully pushed stock to. Holding it back independently is what lets
 * the main sync go live on its own schedule while the read-before-write path is
 * proven against a real `warehouse_management` account — for which ML has no
 * sandbox, only test users activated on request.
 *
 * OFF ⇒ `resolverModoEstoque` returns the same loud refusal that shipped with
 * #696, byte-for-byte.
 */
export const STOCK_MULTIORIGEM_FLAG_ENV = 'MERCADO_LIVRE_STOCK_MULTIORIGEM_ENABLED';

/**
 * ESCAPE HATCH (#1087) restoring the legacy `ehKitVirtual` refusal — the sweep
 * and the manual push send virtual kits by DEFAULT now, so this ships OFF and
 * only the literal `'1'` turns the old skip back on.
 *
 * ⚠️ It is **not** a rollout gate, and the naming carries that: the default is
 * the CORRECTED behaviour, and the flag exists only so a live sweep misbehaving
 * can be reverted with one env var and no deploy of code. That is also why it is
 * named for the SKIP rather than the send — `envFlag`'s "OFF unless `'1'`"
 * convention would otherwise make OFF mean the legacy behaviour, backwards.
 *
 * What it reverts, and why it was wrong (see {@link quantidadeParaEnvio}): the
 * refusal came from `functions.dart:286-289` and assumed ML keeps a virtual
 * kit's quantity current from its components. ML only does that for its own
 * Virtual Kits — a User-Products feature (`POST /items/kits`) this port never
 * creates — so the listing simply advertised its publish-time quantity for ever,
 * which oversells. `publish.ts` had already reasoned this through and diverged.
 */
export const STOCK_KIT_VIRTUAL_SKIP_FLAG_ENV = 'MERCADO_LIVRE_STOCK_KIT_VIRTUAL_SKIP_ENABLED';

/** Cloud Tasks queue name for the stock send tasks (PR B's `onTaskDispatched`). */
export const MERCADO_LIVRE_STOCK_SEND_QUEUE = 'sendMercadoLivreStock';

/**
 * In-task retry cap — the Cloud Tasks `retryConfig.maxAttempts` (kept in sync;
 * `sendStock.ts` reads THIS constant, and `estoqueSend.stockSendMaxAttempts.test.ts`
 * pins the two together). Mirrors `MASS_IMPORT_MAX_ATTEMPTS` /
 * `PRICE_SYNC_MAX_ATTEMPTS`: the 4xx branch only writes its terminal state on
 * the LAST attempt, so the handler must know the cap the queue was deployed with.
 */
export const STOCK_SEND_MAX_ATTEMPTS = 3;

/** Max jitter (seconds) added when a paused conta's task re-enqueues itself (PR B). */
export const PAUSE_REENQUEUE_JITTER_MAX_S = 30;

/** Master flag — the sweeps and the send handler are no-ops while OFF. */
export function isStockSyncEnabled(): boolean {
  return envFlag(STOCK_SYNC_FLAG_ENV);
}

/** Is the monthly full pass enabled? Ships OFF. */
export function isStockReconciliacaoEnabled(): boolean {
  return envFlag(STOCK_RECONCILIACAO_FLAG_ENV);
}

/** #706 — is the `seller_warehouse` send path enabled? Ships OFF. */
export function isMultiorigemEnabled(): boolean {
  return envFlag(STOCK_MULTIORIGEM_FLAG_ENV);
}

/* ------------------------- multiorigem mode (#706) ------------------------ */

/** ML account tag marking the multiorigin experience — stock lives per depósito. */
export const TAG_WAREHOUSE_MANAGEMENT = 'warehouse_management';
/** ML account tag marking a seller that may create MORE THAN ONE depósito. */
export const TAG_MULTIWAREHOUSE = 'multiwarehouse';

/**
 * How this conta's stock reaches ML.
 *
 * - `'items'` — `PUT /items` `available_quantity`, the path every non-multiorigin
 *   account uses and the only one that existed before #706.
 * - `'userProduct'` — `PUT /user-products/{id}/stock/type/seller_warehouse`, the
 *   only writable path on a `warehouse_management` account (MLB has no
 *   `selling_address`).
 */
export type ModoEstoque = 'items' | 'userProduct';

/** Why a conta cannot receive stock at all, or null when it can. */
export type ModoEstoqueRecusa = 'multi-deposito' | 'multiorigem-desabilitado';

export type ModoEstoqueResolution =
  | { modo: ModoEstoque; recusa: null }
  | { modo: null; recusa: ModoEstoqueRecusa };

/**
 * Decide from the account's OWN tags — the `GET /users/me` both sweeps and the
 * manual push already pay once per conta, so this routing costs nothing.
 *
 * ⚠️ The two tags are a HIERARCHY, not a set: ML's reference says a seller with
 * only `warehouse_management` manages exactly ONE depósito, and one carrying
 * `multiwarehouse` as well may create several. #706 supports the first tier only,
 * because this ERP binds ONE `depositoOuterRef` per conta — so the target
 * location is unambiguous and needs no operator mapping. The second tier keeps
 * the loud refusal; #1177 tracks it, and it is not a small follow-up (it widens
 * the discovery query across N depósitos and turns one quantity per family into
 * one per family × depósito).
 *
 * ⚠️ A conta with NO tags array is not multiorigin. ML omits the field rather
 * than sending an empty one on some responses, and reading that as "unknown, be
 * careful" would refuse every ordinary account.
 */
export function resolverModoEstoque(
  tags: readonly string[] | null | undefined,
): ModoEstoqueResolution {
  const t = tags ?? [];
  if (!t.includes(TAG_WAREHOUSE_MANAGEMENT)) return { modo: 'items', recusa: null };
  if (t.includes(TAG_MULTIWAREHOUSE)) return { modo: null, recusa: 'multi-deposito' };
  if (!isMultiorigemEnabled()) return { modo: null, recusa: 'multiorigem-desabilitado' };
  return { modo: 'userProduct', recusa: null };
}

/** Incremental sweep fallback window (minutes) when a conta has no cursor yet. */
export function incrementalWindowMin(): number {
  return envInt('MERCADO_LIVRE_STOCK_INCREMENTAL_WINDOW_MIN', 15);
}

/** Slack (seconds) re-covered behind every window start (legacy `interval+20s`). */
export function windowOverlapSec(): number {
  return envInt('MERCADO_LIVRE_STOCK_WINDOW_OVERLAP_SEC', 20);
}

/** Cap (hours) on how far back a stale cursor may pull the incremental window. */
export function cursorMaxLookbackHours(): number {
  return envInt('MERCADO_LIVRE_STOCK_CURSOR_MAX_LOOKBACK_H', 24);
}

/** The 2AM daily sweep's full window (hours). */
export function dailyWindowHours(): number {
  return envInt('MERCADO_LIVRE_STOCK_DAILY_WINDOW_H', 24);
}

/**
 * High-stock threshold: on the INCREMENTAL sweep only, a change is not worth a
 * 15-minute send while the quantity stays comfortably above this on **both**
 * sides of the movement. 100 → 99 cannot cause an oversell inside one window —
 * nobody drains 99 units that fast — so it waits for the daily pass.
 *
 * ⚠️ The rule compares `min(anterior, atual)`, never `atual` alone. Gating on
 * the current value would skip `110 → 95`, which is exactly the movement that
 * walks a listing into the danger zone. See {@link deveEnviarFamilia} and ADR
 * 0014; this is the single most likely line here to be "simplified" into a real
 * oversell.
 *
 * Subsumes the old `limiarEstoqueBaixo` (default 5): low stock now always sends,
 * because `min(...) <= LIMIAR_ALTO` holds for it.
 */
export function limiarEstoqueAlto(): number {
  return envInt('MERCADO_LIVRE_STOCK_LIMIAR_ALTO', 100);
}

/** Upper clamp of every quantity sent to ML (`available_quantity` ceiling). */
export function estoqueMax(): number {
  return envInt('MERCADO_LIVRE_STOCK_MAX', 99999);
}

/** Kit own-stock inclusion hook — default OFF (component-min only, per Lucas). */
export function kitIncluiEstoqueProprio(): boolean {
  return envFlag('MERCADO_LIVRE_STOCK_KIT_INCLUI_PROPRIO');
}

/**
 * #1087 escape hatch — should a virtual kit be REFUSED, as it was before this
 * flag existed? Default OFF, i.e. virtual kits are sent like any other kit.
 * See {@link STOCK_KIT_VIRTUAL_SKIP_FLAG_ENV} for what turning it on restores.
 */
export function pularKitVirtual(): boolean {
  return envFlag(STOCK_KIT_VIRTUAL_SKIP_FLAG_ENV);
}

/**
 * **Mercado Livre's binding of the promoted quantity core** (#1520) — the three
 * tunables the arithmetic used to read from the ambient environment mid-fold,
 * resolved here and passed in.
 *
 * ⚠️ ONE reader per sweep, exactly as before. Every wrapper below calls this
 * once and threads the RESULT down; resolving the options separately per call
 * site is how `quantidadesDaFamilia` and {@link buildSendTasks} would end up
 * disagreeing about the same tick, which is the thing the single lazy reader
 * existed to prevent.
 *
 * ⚠️ All three defaults are load-bearing and none may be dropped: `estoqueMax()`
 * was read UNCONDITIONALLY inside the old body (it is the `available_quantity`
 * ceiling, api.dart:1182-1203), while the other two were optional per-call
 * overrides — `publish.ts` pins `pularKitVirtual: false`, where skipping is not
 * an option ML offers. The argument's value wins whenever it is supplied, and
 * `??` (never `||`) is what keeps a legitimate `false`/`0` from falling through
 * to the environment.
 */
function opcoesML(a?: Partial<OpcoesDeQuantidade>): OpcoesDeQuantidade {
  return {
    incluirEstoqueProprioDoKit: a?.incluirEstoqueProprioDoKit ?? kitIncluiEstoqueProprio(),
    pularKitVirtual: a?.pularKitVirtual ?? pularKitVirtual(),
    estoqueMax: a?.estoqueMax ?? estoqueMax(),
  };
}

/** Anchor-page size of THE query — family rows are heavy, keep pages small. */
export function anchorPageLimit(): number {
  return envInt('MERCADO_LIVRE_STOCK_ANCHOR_PAGE_LIMIT', 250);
}

/**
 * How many families ONE projection pipeline reads, and how many of those
 * pipelines run at once — the discovery's two latency bounds.
 *
 * ⚠️ Not configuration: a MEASUREMENT. Firestore kills a pipeline at its 60 s
 * execution deadline (`14 UNAVAILABLE: The operation exceeded the deadline
 * during execution`), and on this conta the family projection costs about
 * **113 ms per variation child** inside one pipeline — measured read-only on
 * production on 2026-12-16: 1 family (5 children) 0.75 s, 5 families (36) 4.6 s,
 * 20 families (198) 22.4 s. The same day's census: 3,062 families, 26,179
 * children, p50 5 / p90 24 / p99 35 children per family, and FOUR families of
 * 100. Two families per pipeline bound the worst batch at 200 children —
 * measured through this reader on the same day: the two 100-child families in
 * one pipeline took 18.4 s. Shopee's five (#2499, ~65 ms per child there) could
 * put the four largest ML families in one batch at ~54 s — inside the deadline
 * by a margin nothing here controls. A 250-family page in ONE pipeline (the
 * shape this replaced) is ~4 minutes and can never finish.
 *
 * Through the real reader with these two numbers (production, 2026-12-16): a
 * 15-minute window 6.3 s (2 families), the 24 h window 18.7 s (79 families,
 * 1,226 children), force-all pages of 250 families 26–27 s — so a
 * reconciliação tick (`MAX_PAGES_PER_SWEEP` = 10 pages, in `estoqueSweep.ts`)
 * stays inside the sweep function's 540 s timeout.
 *
 * ⚠️ Those timings were taken while the `varLinks` probe still scanned the whole
 * `variacaoMercadoLivre` group per child (fixed 2026-12-17, see `childrenJoin`):
 * one 35-child family went from 3.1 s to 1.2 s with the fix. Re-measure before
 * widening either number — the deadline margin is larger now, not proven.
 */
export const FAMILIES_PER_PROJECTION = 2;

/** See {@link FAMILIES_PER_PROJECTION}. */
export const PROJECTIONS_IN_FLIGHT = 10;

/**
 * How many produto keys ONE `documents()` read of the window discovery carries
 * — the header reads that resolve a changed produto to its family anchor. A key
 * read with a two-field projection (Shopee measured 286 keys in 0.7 s).
 */
export const KEYS_PER_HEADER_READ = 250;

/** Truncation guard: max send tasks one sweep may enqueue. */
export function maxTasksPerSweep(): number {
  return envInt('MERCADO_LIVRE_STOCK_MAX_TASKS_PER_SWEEP', 2000);
}

/** 429 pause duration (minutes) when ML sends no `Retry-After`. */
export function ratePauseMin(): number {
  return envInt('MERCADO_LIVRE_STOCK_RATE_PAUSE_MIN', 5);
}

/** Cap on how often a paused task re-enqueues itself before dropping (PR B). */
export function maxPauseReenqueues(): number {
  return envInt('MERCADO_LIVRE_STOCK_MAX_PAUSE_REENQUEUES', 10);
}

/** Queue rate limit (deploy-time only — feeds `onTaskDispatched.rateLimits`). */
export function dispatchesPerSecond(): number {
  return envInt('MERCADO_LIVRE_STOCK_DISPATCHES_PER_SECOND', 2);
}

/**
 * Queue concurrency (deploy-time only — feeds `onTaskDispatched.rateLimits`).
 *
 * ⚠️ **1, not 2, and the 1 is load-bearing on a multiorigin conta.** Mercado
 * Livre silently REVERTS a `seller_warehouse` write that lands while an earlier
 * write to a sibling variation of the SAME listing is still being processed on
 * its side: both PUTs answer 200 and echo the new quantity, and the second one is
 * later overwritten with the old value. Measured in production on 2026-12-16 — a
 * 25-variation legacy listing written serially, ~0.4 s apart, lost 13 of the 25
 * writes, every one of them reported as sent. ML's processing took ~1.2–2.1 s
 * per write (its `items` webhooks), and ML documents none of it.
 *
 * `buildSendTasks` emits one task per variation and the sweep enqueues siblings
 * back to back, so two parallel dispatches are two siblings in flight. With ONE,
 * every real write is followed by `stockVerifyDelayMs()` of waiting inside its
 * own task (`estoqueSend.ts` confirms the write before returning), which is what
 * spaces consecutive writes past ML's processing window. Raising this brings the
 * race back; the confirm-and-resend step is the backstop, not the prevention.
 *
 * ⚠️ The App Hosting backend reads the same name at RUNTIME to clamp the manual
 * push (`manualPushConcurrency`). That surface serializes each listing itself,
 * so a value above 1 there only parallelizes DIFFERENT listings.
 */
export function concurrentDispatches(): number {
  return envInt('MERCADO_LIVRE_STOCK_CONCURRENT_DISPATCHES', 1);
}

/**
 * How long a multiorigin task waits after a real `seller_warehouse` write before
 * reading the stock back to confirm ML kept it (runtime env). Must exceed ML's
 * own processing of a write — ~1.2–2.1 s measured — because a revert only becomes
 * visible once the processing that causes it has settled. See
 * {@link concurrentDispatches} for the race.
 */
export function stockVerifyDelayMs(): number {
  return envInt('MERCADO_LIVRE_STOCK_VERIFY_DELAY_MS', 3_000);
}

/* -------------------- THE query: joined stock families --------------------- */

/**
 * One raw `produtoMercadoLivre` link row — ONE of the conta's listings on the
 * family (the join returns every listing) — read defensively.
 */
export interface RawStockLinkRow {
  id?: unknown;
  estado?: unknown;
  status?: unknown;
  sub_status?: unknown;
  isUserProductModel?: unknown;
  userProductId?: unknown;
  linkDocId?: unknown;
  [key: string]: unknown;
}

/** Raw variação link row joined per child — read defensively. */
export interface RawVarLinkRow {
  estado?: unknown;
  itemId?: unknown;
  id?: unknown;
  userProductId?: unknown;
  varLinkDocId?: unknown;
  produtoMercadoLivreOuterRef?: unknown;
  /**
   * The MEMBER's own raw ML status pair (#1142). Projected because the UP branch
   * of {@link buildSendTasks} gates each member on it: under User Products a
   * member is its own ML item, and the family fold on the parent link ranks
   * `closed` LAST on purpose, so the parent can read `active` while one member is
   * gone. Null means never observed (every Flutter-authored row) and sends
   * OPTIMISTICALLY — see the rung itself for why.
   */
  status?: unknown;
  sub_status?: unknown;
  [key: string]: unknown;
}

/**
 * One family member (the anchor, or a variation child) with everything the
 * sweep-time quantity computation needs. Booleans are coerced (`=== true`);
 * `componentesKit` stays raw (the kit-min helper tolerates junk).
 */
export interface FamilyMember {
  produtoId: string;
  ehKit: boolean;
  ehKitVirtual: boolean;
  publicado: boolean;
  componentesKit: ComponentesKit | null;
  /** Produto `timestamp` (ms since epoch) — the created-recently activity arm. */
  timestampMs: number | null;
  /** The member's own estoque at the swept depósito; null when absent. */
  estoque: RawEstoqueRow | null;
  /** Component estoques at the same depósito, keyed by their `parentId` denorm. */
  componentEstoques: RawEstoqueRow[];
}

/** A variation child: a member plus its `variacaoMercadoLivre` link rows. */
export interface FamilyChild extends FamilyMember {
  varLinks: RawVarLinkRow[];
}

/** One THE-query row: a family anchor with every server-side join attached. */
export interface StockFamilyRow {
  anchorId: string;
  anchor: FamilyMember;
  /** The anchor's `integracoesComProduto` (conta gate), strings only. */
  integracoesComProduto: string[];
  /**
   * ALL of this conta's `produtoMercadoLivre` links on the family — one row
   * per listing (anúncio), empty when the conta has none. A produto can hold
   * several live listings on ONE conta and the legacy sender loops every one
   * (functions.dart:275-282), so `buildSendTasks` emits per listing.
   */
  links: RawStockLinkRow[];
  /** Variation children, sorted by produtoId (output determinism only). */
  children: FamilyChild[];
}

export interface FetchStockFamiliesArgs {
  /** Conta being swept — drives the link join + the anchor conta filter. */
  integracaoId: string;
  /** Depósito doc id — both accepted `depositoOuterRef` forms are derived. */
  depositoId: string;
  /** Exclusive window start (ms since epoch); `-1` = force-all (daily sweep). */
  changedSinceMs: number;
  /** Page size override — defaults to `anchorPageLimit()`. */
  pageLimit?: number;
  /** Resume after this anchor id (keyset) — page 1 of a fresh sweep omits it. */
  afterAnchorId?: string | null;
}

/** One page of THE query. */
export interface StockFamilyPage {
  rows: StockFamilyRow[];
  /**
   * Keyset cursor: the last anchor ASKED for when the page came back FULL, null
   * when the backlog is drained — not the last row, since `documents()` omits a
   * family deleted between the anchor read and the projection. The PR-C
   * sweep loops pages (feeding this back as `afterAnchorId`), enqueues per
   * page, bounds pages per tick and advances its durable cursor between
   * ticks — the `orderBackfill` pattern.
   */
  nextAfterAnchorId: string | null;
}

/** The single seam the sweeps consume — injectable so tests stub it. */
export type FetchStockFamilies = (
  db: Firestore,
  args: FetchStockFamiliesArgs,
) => Promise<StockFamilyPage>;

/* ------------------- shared join + projection builders --------------------- */

/**
 * The two accepted `depositoOuterRef` encodings of one depósito, in ONE place —
 * the joins' `or` and the window read's `equalAny` both spell them from here, so
 * a third encoding (or a typo in one) cannot reach one reader and miss the
 * other. Two encodings that agree by comment drift in the worst direction: a
 * bare-form estoque stops matching the window, and its movement is never sent.
 */
function depositoEncodings(depositoId: string): readonly [string, string] {
  return [`documents/depositos/${depositoId}`, `depositos/${depositoId}`];
}

/**
 * Every join THE query is made of, bound to one conta + depósito.
 *
 * Extracted so the paged sweep fetcher ({@link fetchStockFamilies}) and the
 * by-ids manual fetcher ({@link fetchStockFamiliesByIds}) cannot drift: both
 * destructure from here, so there is exactly ONE definition of each join and —
 * via {@link stockFamilyProjection} — of the S6 projection. A second derivation
 * of the sent quantity is precisely what ADR 0014 and the `applyItemStatusToLink`
 * extraction exist to prevent.
 *
 * Every builder is a THUNK: a Pipeline expression object may not be reused
 * across stages, so each call has to mint a fresh one.
 */
function stockJoinBuilders(db: Firestore, integracaoId: string, depositoId: string) {
  // Both accepted *OuterRef forms (outerRef.ts invariant: readers tolerate
  // the bare form) — every builder call mints fresh expression objects. Spelled
  // from `depositoEncodings`, which the window read's `equalAny` shares.
  const [depFull, depBare] = depositoEncodings(depositoId);
  const depMatch = () =>
    pipelines.or(
      pipelines.equal(pipelines.field('depositoOuterRef'), depFull),
      pipelines.equal(pipelines.field('depositoOuterRef'), depBare),
    );

  // The current row's own estoque at the depósito — subcollection() binds to
  // the row being processed, so this works for the anchor AND inside the
  // children subquery alike.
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

  // The SQL UNNEST-join: component estoques of the row's kit keys, riding the
  // estoque `parentId` produto-id denorm. Empty-IN semantics for `equalAny`
  // are undocumented, so the `conditional` short-circuits non-kits (the
  // dominant path: empty key list) entirely instead of relying on them.
  const compEstoques = (keysVar: string) =>
    pipelines.conditional(
      pipelines.variable(keysVar).length().greaterThan(0),
      // eslint-disable-next-line no-restricted-syntax -- correlated-subquery SOURCE stage, not a raw ref; defineAdminCollection handles have no pipeline surface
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

  const kitKeysDefine = (name: string) =>
    pipelines.coalesce(pipelines.field('componentesKitKeys'), pipelines.array([])).as(name);

  // ALL of this conta's links — the legacy sender loops EVERY listing the
  // conta holds on the produto (functions.dart:275-282:
  // `allMarketplaceTarget(contaId)` → one per-listing status gate + stock
  // send each), so no limit(1): a produto can carry several live anúncios on
  // ONE conta and each must receive stock. The per-conta filter still scopes
  // the array to THIS conta's listings. Both accepted contaOuterRef forms,
  // mirroring refMatchesIntegracao (linkRefs.ts).
  const linkJoin = () =>
    pipelines
      .subcollection('produtoMercadoLivre')
      .where(
        pipelines.or(
          pipelines.equal(pipelines.field('contaOuterRef'), `documents/integracao/${integracaoId}`),
          pipelines.equal(pipelines.field('contaOuterRef'), `integracao/${integracaoId}`),
        ),
      )
      .select(
        'id',
        'estado',
        'status',
        'sub_status',
        'isUserProductModel',
        // #706 multiorigem: the UP that backs this listing's stock. A PROJECTED
        // field on documents this subquery already reads — no new join, no
        // predicate, so no index (the ledger above lists only predicates).
        'userProductId',
        pipelines.documentId(pipelines.field('__name__')).as('linkDocId'),
      )
      .toArrayExpression();

  // Variation children with their own estoques + variação links (each nested
  // row is a CHILD, so subcollection() joins on the child's __name__).
  const childrenJoin = () =>
    // eslint-disable-next-line no-restricted-syntax -- correlated-subquery SOURCE stage (see chain-start note above)
    db
      .pipeline()
      .collection('produtos')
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
          .subcollection('variacaoMercadoLivre')
          // ⚠️ LOAD-BEARING, and not for the order: it is what keeps this probe
          // INSIDE the child. With no `where` and no `sort`, production's planner
          // served this field-projecting probe from the COLLECTION_GROUP
          // `variacaoMercadoLivre(__name__)` key index (the #1895 key walks') with
          // an unbounded range and `parent(__key__) == child` as a residual
          // filter, scanning EVERY variation link of the catalogue (~27k
          // entries, ~2,445 read units) per CHILD. That was ~45k read units per
          // two-family batch and R$ 67 for one night of reconciliação ticks
          // (2026-12-17). Asking for key order makes it take the COLLECTION-scope
          // `variacaoMercadoLivre(__name__)` twin, partition-bounded: 3 read units
          // per child, the same rows (b15d391bd measured the same planner rule on
          // classic reads). `subcollectionProbesStayInsideTheirParent` in the
          // test file keeps every where-less probe this way.
          .sort(pipelines.ascending(pipelines.field('__name__')))
          // `status`/`sub_status` ride along for the UP branch's per-MEMBER gate;
          // `userProductId` (#706) for the multiorigem send unit. Both are the
          // same deal as on the parent join — projected, never filtered, so
          // neither adds a query or an index.
          //
          // `varLinkDocId` is there for the same reason the parent join projects
          // `linkDocId`: the send handler stamps a lazily resolved User Product
          // back onto THIS member's link, and without the doc id it would have to
          // write it onto the family's parent link instead — a member speaking
          // for the family, and a stamp the planner could never read back (so the
          // resolve would repeat every tick).
          .select(
            'itemId',
            'estado',
            'id',
            'produtoMercadoLivreOuterRef',
            'status',
            'sub_status',
            'userProductId',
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
    linkJoin,
    childrenJoin,
  };
}

/**
 * The S6 projection — the ONE definition both fetchers select with (minimal
 * fields; the 128 MiB ceiling spans joins). Pinned equal across the two by
 * `bulkEstoquePlan.test.ts`, which is the whole anti-drift guarantee: the manual
 * push must consume byte-identical family rows to the sweep, or the quantity an
 * operator sends by hand could differ from the one the sweep sends minutes later.
 */
function stockFamilyProjection(b: ReturnType<typeof stockJoinBuilders>) {
  return [
    // Variables are omitted from output unless re-selected — anchorId is
    // both the row identity and the keyset cursor.
    pipelines.variable('anchorId').as('anchorId'),
    'ehKit',
    'ehKitVirtual',
    // ⚠️ `publicado` is no longer a QUERY term (#1087) and no longer gates
    // anything — it rides here for SHAPE PARITY and observability only. Both
    // fetchers share this projection, and `coerceMember` reads an ABSENT field
    // as `false`, so dropping it would make every row silently claim the
    // produto is oculto — which is exactly what `estoqueManual` annotates its
    // sent rows with. Carried, never consulted as a gate. (The price side keeps
    // it for the same reason: `precoPlan.ts:254-258`.)
    'publicado',
    'componentesKit',
    'integracoesComProduto',
    'timestamp',
    b.ownEstoque().as('estoque'),
    b.compEstoques('anchorKitKeys').as('componentEstoques'),
    b.linkJoin().as('links'),
    b.childrenJoin().as('children'),
    // A TUPLE (`as const`), not an array: `select(...)` takes a rest parameter,
    // and TypeScript only lets you spread a tuple into one.
  ] as const;
}

/**
 * THE query (module doc): ONE page of family rows per CALL — the fetcher is
 * page-aware and never drains internally. The sweep loops pages (feeding
 * `nextAfterAnchorId` back as `afterAnchorId`), enqueues per page, bounds pages
 * per tick and advances its durable cursor per the `orderBackfill` pattern.
 *
 * ⚠️ It is no longer ONE pipeline, and must not become one again. Until
 * 2026-12-16 it was: every S1 anchor → two correlated MAX aggregates per anchor
 * (`maxOwn`, `maxChildren`) → the window filter → sort + limit → the S6
 * projection. Firestore kills a pipeline at **60 s**, and on the production
 * conta (3,062 families) the aggregates alone measured ~96–128 s and a
 * 250-family projection ~4 minutes — so every tick would have died with
 * `14 UNAVAILABLE: The operation exceeded the deadline during execution`, the
 * failure Shopee's twin hit on its first production tick (#2499). Now:
 *
 *  - **Force-all** (`changedSinceMs < 0`, the reconciliação): the S1 anchor
 *    page itself, ids only — `paiId == null` AND `integracoesComProduto`
 *    arrayContains the conta (and deliberately NOT `publicado == true`, #1087;
 *    the module docblock's "Discovery scope"), `sort(__name__)` + `limit`, a
 *    resumed page adding `__name__ > <afterAnchorId ref>`. 3,062 ids read in
 *    ~1.3 s on production.
 *  - **Window** (incremental, diário): asked of the ESTOQUES instead of the
 *    anchors — {@link windowAnchorIds}. No read in it grows with the catalogue.
 *  - **Projection**: THE joins and THE S6 projection over a `documents()` key
 *    read, {@link FAMILIES_PER_PROJECTION} families per pipeline,
 *    {@link PROJECTIONS_IN_FLIGHT} in flight ({@link projectFamilies}, shared
 *    with the manual push).
 *
 * The window is the old one, on the same field and the same comparison: a
 * family is a candidate when its anchor's own estoque OR a child's (`paiId ==
 * anchor`) at this depósito has `ultimaModificacao > changedSinceMs`, ms against
 * ms. ⚠️ It still does NOT reach through a kit's components, and that is the
 * central cost decision (ADR 0014): ~2000 kits share one blank shirt and one
 * print, so a component arm made every one of them a candidate on every sale,
 * 96× a day. A kit sale instead stamps the kit's OWN estoque doc at the pedido
 * line, so the window sees it. A kit whose component moved but which did not
 * itself sell is NOT a candidate — the monthly force-all pass is its corrector.
 *
 * Returns ONE page: `rows` plus `nextAfterAnchorId` — the last anchor ASKED for
 * when the page was full, else null (backlog drained). The last anchor asked
 * for, not the last row returned: `documents()` silently omits a family deleted
 * between the two reads, and keying the cursor on the rows would end a full
 * page early and skip the rest of the backlog.
 *
 * Tested through the seam offline; the projection also runs for real on the
 * Enterprise emulator lane (`memberStockDiscovery.firestore.test.ts`).
 */
export const fetchStockFamilies: FetchStockFamilies = async (db, args) => {
  const pageLimit = args.pageLimit ?? anchorPageLimit();
  const afterAnchorId = args.afterAnchorId ?? null;
  const page =
    args.changedSinceMs < 0
      ? await forceAllAnchorPage(db, args.integracaoId, afterAnchorId, pageLimit)
      : await windowAnchorPage(db, args, afterAnchorId, pageLimit);
  if (page.anchorIds.length === 0) return { rows: [], nextAfterAnchorId: null };
  const rows = await projectFamilies(db, args.integracaoId, args.depositoId, page.anchorIds);
  return { rows, nextAfterAnchorId: page.next };
};

/** One page of anchor ids, in keyset order, plus the cursor after it. */
interface AnchorPage {
  readonly anchorIds: readonly string[];
  readonly next: string | null;
}

/**
 * The two S1 anchor terms — EXACTLY two, and no `publicado` (the module
 * docblock). A THUNK for the usual reason: an expression is single-use, and both
 * anchor reads (the force-all page and the window's admission read) need them.
 * ⚠️ `bulkEstoquePlan.test.ts` binds these terms to the #1200 link audit's
 * classifier; a term added here reds that binding until the classifier moves.
 */
function anchorTerms(integracaoId: string) {
  return [
    pipelines.equal(pipelines.field('paiId'), null),
    pipelines.field('integracoesComProduto').arrayContains(integracaoId),
  ] as const;
}

/** The reconciliação tier's anchor page: the S1 scan itself, ids only. */
async function forceAllAnchorPage(
  db: Firestore,
  integracaoId: string,
  afterAnchorId: string | null,
  pageLimit: number,
): Promise<AnchorPage> {
  const predicate =
    afterAnchorId == null
      ? pipelines.and(...anchorTerms(integracaoId))
      : pipelines.and(
          ...anchorTerms(integracaoId),
          // constant() accepts a DocumentReference — the keyset cursor, rebuilt
          // through `produtoCollection.docRef` because `select` drops refs.
          pipelines.greaterThan(
            pipelines.field('__name__'),
            pipelines.constant(produtoCollection.docRef(db, {}, afterAnchorId)),
          ),
        );

  // eslint-disable-next-line no-restricted-syntax -- pipeline SOURCE stage, not a raw ref; defineAdminCollection handles have no pipeline surface
  const snap = await db
    .pipeline()
    .collection('produtos')
    .where(predicate)
    .sort(pipelines.ascending(pipelines.field('__name__')))
    .limit(pageLimit)
    .select(pipelines.documentId(pipelines.field('__name__')).as('anchorId'))
    .execute();

  const anchorIds = stringsOfField(snap, 'anchorId');
  // FULL is judged on what the server returned, not on what survived coercion.
  const full = snap.results.length === pageLimit;
  return { anchorIds, next: full ? (anchorIds[anchorIds.length - 1] ?? null) : null };
}

/** The window tiers' anchor page: the window's whole anchor list, cut by keyset. */
async function windowAnchorPage(
  db: Firestore,
  args: FetchStockFamiliesArgs,
  afterAnchorId: string | null,
  pageLimit: number,
): Promise<AnchorPage> {
  const all = await windowAnchorIds(db, args);
  const remaining = afterAnchorId == null ? all : all.filter((id) => id > afterAnchorId);
  const anchorIds = remaining.slice(0, pageLimit);
  return {
    anchorIds,
    next: remaining.length > pageLimit ? (anchorIds[anchorIds.length - 1] ?? null) : null,
  };
}

/**
 * The window question, asked of the ESTOQUES: every family anchor on this conta
 * with an estoque of its own or of a child, at this depósito, stamped after
 * `changedSinceMs`. Sorted by id — the window tier's keyset order.
 *
 * Three reads, none of which grows with the catalogue:
 *  1. the moved estoques — ONE collection-group range on `depositoOuterRef IN
 *     [both encodings]` + `ultimaModificacao > changedSinceMs`, riding the
 *     COLLECTION_GROUP `estoques(depositoOuterRef, ultimaModificacao, __name__)`
 *     as two exact ranges. ⚠️ `equalAny`, never `or(==, ==)`: on production the
 *     `or` made the planner pick `estoques(parentId, depositoOuterRef,
 *     ultimaModificacao)` and scan all 37,258 estoques with the predicate as a
 *     residual filter (#2499). The produto is the estoque's PARENT DOCUMENT,
 *     read off the path — exactly what the old per-anchor
 *     `subcollection('estoques')` join meant — never the `parentId` denorm;
 *  2. those produtos' `paiId`, by key: a child resolves to its parent, a produto
 *     with none to itself ({@link anchorOf});
 *  3. those candidates, by key, kept only where the two S1 terms admit them —
 *     the SAME terms the force-all page filters with, evaluated server-side, so
 *     an absent or `''` `paiId` and a produto off this conta drop exactly as the
 *     anchor scan drops them.
 */
async function windowAnchorIds(db: Firestore, args: FetchStockFamiliesArgs): Promise<string[]> {
  // eslint-disable-next-line no-restricted-syntax -- collection-group SOURCE stage, not a raw ref; defineAdminCollection handles have no pipeline surface
  const snap = await db
    .pipeline()
    .collectionGroup('estoques')
    .where(
      pipelines.and(
        pipelines.field('depositoOuterRef').equalAny([...depositoEncodings(args.depositoId)]),
        pipelines.greaterThan(pipelines.field('ultimaModificacao'), args.changedSinceMs),
      ),
    )
    .select(pipelines.field('__name__').as('ref'))
    .execute();

  const changed = new Set<string>();
  for (const result of snap.results) {
    const produtoId = produtoOfEstoque(asRecord(result.data())?.ref);
    if (produtoId != null) changed.add(produtoId);
  }
  if (changed.size === 0) return [];

  const candidates = new Set<string>();
  for (const batch of inBatches([...changed].sort(), KEYS_PER_HEADER_READ)) {
    const headers = await db
      .pipeline()
      .documents(batch.map((id) => produtoCollection.docRef(db, {}, id)))
      .select(pipelines.documentId(pipelines.field('__name__')).as('produtoId'), 'paiId')
      .execute();
    for (const result of headers.results) {
      const row = asRecord(result.data());
      const produtoId = nonEmptyString(row?.produtoId);
      if (row == null || produtoId == null) continue;
      const anchor = anchorOf(produtoId, row.paiId);
      if (anchor != null) candidates.add(anchor);
    }
  }
  if (candidates.size === 0) return [];

  const anchors: string[] = [];
  for (const batch of inBatches([...candidates].sort(), KEYS_PER_HEADER_READ)) {
    const admitted = await db
      .pipeline()
      .documents(batch.map((id) => produtoCollection.docRef(db, {}, id)))
      .where(pipelines.and(...anchorTerms(args.integracaoId)))
      .select(pipelines.documentId(pipelines.field('__name__')).as('anchorId'))
      .execute();
    anchors.push(...stringsOfField(admitted, 'anchorId'));
  }
  return anchors.sort();
}

/**
 * The produto an estoque belongs to — its parent DOCUMENT, from the reference's
 * relative path `produtos/<id>/estoques/<id>`. Anything else (an `estoques`
 * subcollection under some other collection, a value that is not a reference)
 * is no produto at all.
 */
function produtoOfEstoque(ref: unknown): string | null {
  const refPath = asRecord(ref)?.path;
  if (typeof refPath !== 'string') return null;
  const parts = refPath.split('/');
  return parts.length === 4 &&
    parts[0] === 'produtos' &&
    parts[2] === 'estoques' &&
    isUsableDocId(parts[1])
    ? parts[1]
    : null;
}

/**
 * A produto's family anchor, from its own `paiId`: a child's is the `paiId`, a
 * produto with no parent is its own. A `paiId` that cannot be a document id — a
 * path, a number, `''` — resolves to NOTHING, which is what the old join did
 * with it: `paiId == <anchor id>` can only ever match a bare id. A self-parent
 * resolves to itself and is then refused by the S1 terms, as before.
 */
function anchorOf(produtoId: string, paiId: unknown): string | null {
  if (paiId === null || paiId === undefined) return produtoId;
  return isUsableDocId(paiId) ? paiId : null;
}

/** A string `documents()` can address as ONE document id. */
function isUsableDocId(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value !== '' &&
    value !== '.' &&
    value !== '..' &&
    !value.includes('/') &&
    !/^__.*__$/.test(value)
  );
}

/** `items` cut into consecutive batches of at most `size`. */
function inBatches<T>(items: readonly T[], size: number): T[][] {
  const batches: T[][] = [];
  for (let i = 0; i < items.length; i += size) batches.push(items.slice(i, i + size));
  return batches;
}

/** The shape every discovery read gets back from `execute()`. */
interface PipelineRows {
  readonly results: ReadonlyArray<{ data: () => unknown }>;
}

/** Every usable string under `field` in a pipeline result, in result order. */
function stringsOfField(snap: PipelineRows, field: string): string[] {
  const out: string[] = [];
  for (const result of snap.results) {
    const value = nonEmptyString(asRecord(result.data())?.[field]);
    if (value != null) out.push(value);
  }
  return out;
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function nonEmptyString(value: unknown): string | null {
  return typeof value === 'string' && value !== '' ? value : null;
}

/**
 * The projection of a list of anchors — THE joins and THE S6 projection over a
 * `documents()` key read, {@link FAMILIES_PER_PROJECTION} families per pipeline
 * with at most {@link PROJECTIONS_IN_FLIGHT} in flight (the measurement behind
 * both numbers is on the constants: one pipeline per page cannot finish inside
 * Firestore's 60 s deadline). Both fetchers project through here, so the number
 * an operator pushes by hand is derived exactly like the one the sweep sends.
 *
 * `anchorIds` must be duplicate-free (`documents()` requires it). Rows come back
 * in the order of `anchorIds`; an anchor whose document is gone has no row
 * (`documents()` silently omits it).
 */
async function projectFamilies(
  db: Firestore,
  integracaoId: string,
  depositoId: string,
  anchorIds: readonly string[],
): Promise<StockFamilyRow[]> {
  const builders = stockJoinBuilders(db, integracaoId, depositoId);
  const byAnchor = new Map<string, StockFamilyRow>();

  await runPool(
    inBatches(anchorIds, FAMILIES_PER_PROJECTION),
    PROJECTIONS_IN_FLIGHT,
    async (batch) => {
      // No eslint exemption needed here, unlike the sources above: the refs come
      // from `produtoCollection.docRef`, so nothing raw is addressed.
      const snap = await db
        .pipeline()
        .documents(batch.map((id) => produtoCollection.docRef(db, {}, id)))
        .define(
          pipelines.documentId(pipelines.field('__name__')).as('anchorId'),
          builders.kitKeysDefine('anchorKitKeys'),
        )
        .sort(pipelines.ascending(pipelines.field('__name__')))
        .select(...stockFamilyProjection(builders))
        .execute();
      for (const result of snap.results) {
        const data = result.data() as Record<string, unknown>;
        const anchorId = nonEmptyString(data.anchorId);
        if (anchorId == null) continue; // projected server-side; purely defensive
        byAnchor.set(anchorId, mapFamilyRow(anchorId, data));
      }
    },
  );

  const rows: StockFamilyRow[] = [];
  for (const id of anchorIds) {
    const row = byAnchor.get(id);
    if (row !== undefined) rows.push(row);
  }
  return rows;
}

/* ---------------------- by-ids discovery (manual push) --------------------- */

export interface FetchStockFamiliesByIdsArgs {
  /** Conta being pushed — drives the link join. */
  integracaoId: string;
  /** Depósito doc id — both accepted `depositoOuterRef` forms are derived. */
  depositoId: string;
  /** Family ANCHOR ids, already resolved from any selected variation child. */
  anchorIds: readonly string[];
}

/** The seam the manual push consumes — injectable so tests stub it. */
export type FetchStockFamiliesByIds = (
  db: Firestore,
  args: FetchStockFamiliesByIdsArgs,
) => Promise<StockFamilyRow[]>;

/**
 * THE query, scoped to an explicit set of anchors — the manual "enviar estoque
 * agora" push (#819). Same joins, same projection ({@link stockFamilyProjection}),
 * same batches ({@link projectFamilies}),
 * so the number an operator sends by hand is derived exactly like the one the
 * sweep sends minutes later.
 *
 * Three deliberate differences from {@link fetchStockFamilies}:
 *
 *  1. **`documents([...])` is the SOURCE stage**, not `collection(...)`. That is
 *     a batch KEY read: there is no index to ride and none to miss, so the
 *     Enterprise "unindexed predicate silently full-scans and bills data
 *     scanned" trap (root CLAUDE.md rule 1) is structurally unaskable here. The
 *     `__name__ equalAny` alternative would have to be explain-proven — the
 *     staging gate already found that a *variable* candidate list binds only as
 *     a residual `Filter`, which would scan the conta's whole published
 *     catalogue on every operator click.
 *  2. **No window.** A manual push is force-send by definition — the operator
 *     is asserting the published number is wrong — so it asks no "did it
 *     change" question at all. Consequently the caller runs NO ledger pre-pass either: no
 *     `fetchMovimentosDaJanela`, no `quantidadesAnteriores`, no
 *     `deveEnviarFamilia`. That is the answer to "why doesn't this call
 *     deveEnviarFamilia".
 *  3. **No `paiId` / `integracoesComProduto` anchor terms.** Those exist to
 *     bound the SWEEP's scan and buy nothing against ≤50 point reads. Dropping
 *     them makes this the ONLY path on which `buildSendTasks`'
 *     `'conta-fora-do-produto'` rung can fire — the sweep's S1 filters the same
 *     field server-side, in the same execution that projects it, so every row
 *     the sweep hands over already carries the conta. Here it turns #804's "the
 *     classes silently drop out, none produces a skip row" into an explicit,
 *     operator-visible row, for three states: trigger LAG right after a publish
 *     (the #920 link trigger has not added the conta yet), every one of the
 *     conta's links CLOSED or never published (the trigger rightly removed it),
 *     and denorm DRIFT (#804 class 2 — which the monthly
 *     `estoque/auditoriaNaoEnumerados.ts` heals; `estoqueManual`'s message says
 *     so).
 *     ⚠️ `publicado` is no longer one of them on EITHER path (#1087): the sweep
 *     stopped filtering on it, so there is nothing left here to un-filter, and
 *     the matching `'nao-publicado'` rung is gone. An oculto produto with a
 *     live anúncio is now SENT and the row says so — see `estoqueManual`.
 *
 * ⚠️ `documents()` requires a NON-EMPTY, DUPLICATE-FREE list and **silently
 * omits a missing document**. The caller therefore dedupes and short-circuits
 * empty before calling (never let the throw be control flow — the `idIn: []`
 * rule), and reports a requested anchor that comes back with no row itself.
 *
 * NOT emulator-runnable (pipelines never are) — tested through the seam.
 */
export const fetchStockFamiliesByIds: FetchStockFamiliesByIds = async (db, args) => {
  const anchorIds = [...new Set(args.anchorIds)];
  if (anchorIds.length === 0) {
    // Mirrors buildPipeline's `idIn: []` guard: an empty candidate list means
    // "no rows", and falling through to a collection source would full-scan.
    throw new Error('fetchStockFamiliesByIds: anchorIds vazio — o chamador deve curto-circuitar.');
  }

  return projectFamilies(db, args.integracaoId, args.depositoId, anchorIds);
};

/** Coerce one projected row into the family shape — junk-tolerant. */
function mapFamilyRow(anchorId: string, data: Record<string, unknown>): StockFamilyRow {
  const children: FamilyChild[] = [];
  for (const rawChild of Array.isArray(data.children) ? data.children : []) {
    if (rawChild == null || typeof rawChild !== 'object') continue;
    const child = rawChild as Record<string, unknown>;
    if (typeof child.childId !== 'string' || child.childId === '') continue;
    children.push({
      ...coerceMember(child.childId, child),
      varLinks: Array.isArray(child.varLinks)
        ? child.varLinks.filter(
            (v): v is RawVarLinkRow => v != null && typeof v === 'object' && !Array.isArray(v),
          )
        : [],
    });
  }
  // The children array subquery has no sort (unstable order) — sort by id
  // purely for output determinism.
  children.sort((a, b) => (a.produtoId < b.produtoId ? -1 : a.produtoId > b.produtoId ? 1 : 0));

  return {
    anchorId,
    anchor: coerceMember(anchorId, data),
    integracoesComProduto: Array.isArray(data.integracoesComProduto)
      ? data.integracoesComProduto.filter((x): x is string => typeof x === 'string')
      : [],
    links: Array.isArray(data.links)
      ? data.links.filter((l): l is RawStockLinkRow => l != null && typeof l === 'object')
      : [],
    children,
  };
}

function coerceMember(produtoId: string, raw: Record<string, unknown>): FamilyMember {
  return {
    produtoId,
    ehKit: raw.ehKit === true,
    ehKitVirtual: raw.ehKitVirtual === true,
    publicado: raw.publicado === true,
    componentesKit: (raw.componentesKit ?? null) as ComponentesKit | null,
    timestampMs: finiteNumber(raw.timestamp),
    estoque:
      raw.estoque != null && typeof raw.estoque === 'object' && !Array.isArray(raw.estoque)
        ? (raw.estoque as RawEstoqueRow)
        : null,
    componentEstoques: Array.isArray(raw.componentEstoques)
      ? raw.componentEstoques.filter(
          (e): e is RawEstoqueRow => e != null && typeof e === 'object' && !Array.isArray(e),
        )
      : [],
  };
}

/* ------------------------- ledger movement pre-pass ------------------------ */

// The ledger CONTRACT — `MovimentoDaJanela`, `MovimentosDaJanela`,
// `chaveMovimento`, `FetchMovimentosArgs`, `FetchMovimentosDaJanela` — now lives
// in `@delfrance/data/admin/estoque/ledger`, re-exported at the top of this
// file. Only the TYPES moved: the aggregate below is a Firestore **Pipelines**
// execution, and `packages/data` declares no dependency on that package at all.
// Each channel keeps its own implementation beside its own query and injects it,
// which is also what makes the pre-pass testable — pipelines never run in the
// emulator.

/**
 * The UNCORRELATED ledger pre-pass: **ONE** pipeline execution per tick,
 * returning the net stock movement of every `(produto, depósito)` pair that
 * moved inside the window. `anterior = atual − Σmovimento` then falls out
 * locally, for every family, at no per-family cost.
 *
 * This REPLACES the `pedidos` sold-ids pass (ADR 0014). That pass existed only
 * because a kit sale left no trace on the kit, and it answered a weaker
 * question ("did something sell") with a silent 10 000-id cap (#806 S10). Asking
 * the stock ledger instead answers the question the sweep actually has — *did
 * the published number change* — and cannot truncate: the result is one row per
 * moved pair, not per movement.
 *
 * ⚠️ Requires `historicoEstoque` v2, where `movimento` is a signed delta on
 * **every** row including a balanço. v1 stored a balanço's absolute counted
 * value in the same field, which would make this sum silently wrong rather than
 * visibly absent — the reason the schema had to change first.
 *
 * ⚠️ **Index**: `historicoEstoque(timestamp, parentId, depositoOuterRef)`,
 * COLLECTION_GROUP. An aggregate without a covering index buffers every group in
 * the 128 MiB budget and can `RESOURCE_EXHAUSTED` — this one is not optional.
 *
 * Fails OPEN **explicitly**, not by omission. A row whose `movimento` key is
 * absent (a legacy-era v1 row — the migrated corpus is full of them) is skipped
 * by `sum`, which on its own would make the window look
 * like it moved nothing and let {@link deveEnviarFamilia} SKIP a real movement.
 * So the aggregate also counts those rows per group and reports
 * {@link MovimentoDaJanela.desconhecido}; the reconstruction then drops the pair
 * and the policy sends. A pair simply **absent** from the result did not move at
 * all — that one is genuinely unchanged, and skipping it is the point.
 *
 * ⚠️ Still blind to a quantity written with **no ledger row whatsoever** (the ML
 * import's unaudited `merge`, `import.ts` / `importVariations.ts`): there is
 * nothing in the window to count. That gap is closed at the source, by making
 * that writer append a row — tracked separately.
 *
 * NOT emulator-runnable (pipelines never are) — tested through the seam.
 */
export const fetchMovimentosDaJanela: FetchMovimentosDaJanela = async (db, args) => {
  // Both accepted *OuterRef forms (outerRef.ts invariant: readers tolerate the
  // bare form) — the same disjunction THE query uses.
  const depMatch = pipelines.or(
    pipelines.equal(pipelines.field('depositoOuterRef'), `documents/depositos/${args.depositoId}`),
    pipelines.equal(pipelines.field('depositoOuterRef'), `depositos/${args.depositoId}`),
  );

  // eslint-disable-next-line no-restricted-syntax -- pipeline SOURCE stage, not a raw ref; defineAdminCollection handles have no pipeline surface
  const snap = await db
    .pipeline()
    .collectionGroup('historicoEstoque')
    .where(pipelines.and(pipelines.field('timestamp').greaterThanOrEqual(args.desdeMs), depMatch))
    .aggregate({
      accumulators: [
        pipelines.sum('movimento').as('dq'),
        pipelines.sum('movimentoReservada').as('dr'),
        // The fail-open counter: rows `sum` silently ignored because they carry
        // no `movimento` at all. Same scan, no extra query.
        pipelines.countIf(pipelines.not(pipelines.exists('movimento'))).as('nDesconhecido'),
      ],
      groups: ['parentId', 'depositoOuterRef'],
    })
    .execute();

  const movimentos = new Map<string, MovimentoDaJanela>();
  for (const result of snap.results) {
    const row = result.data() as Record<string, unknown>;
    const parentId = row.parentId;
    if (typeof parentId !== 'string' || parentId === '') continue;
    // The aggregate groups by the RAW `depositoOuterRef`, and the filter above
    // accepts both accepted encodings (`documents/depositos/x` and
    // `depositos/x` — the outerRef.ts invariant), so ONE pair can come back as
    // TWO groups. The scope is a single depósito either way, so key on the arg
    // and ACCUMULATE — a `set` here would drop whichever group arrived first.
    const chave = chaveMovimento(parentId, args.depositoId);
    const anterior = movimentos.get(chave);
    movimentos.set(chave, {
      dq: (anterior?.dq ?? 0) + (finiteNumber(row.dq) ?? 0),
      dr: (anterior?.dr ?? 0) + (finiteNumber(row.dr) ?? 0),
      desconhecido: (anterior?.desconhecido ?? false) || (finiteNumber(row.nDesconhecido) ?? 0) > 0,
    });
  }
  return movimentos;
};

/* ------------------------------- status gate ------------------------------- */

/** The documented ML listing statuses (developers.mercadolivre.com.br, 2026-07-24). */
const DOCUMENTED_ML_STATUSES = new Set([
  'active',
  'paused',
  'under_review',
  'closed',
  'inactive',
  'payment_required',
]);

export interface StatusGate {
  /** May this listing receive an `available_quantity` update? */
  enviar: boolean;
  /** Status outside the documented set (null/undefined included) — caller logs. */
  desconhecido: boolean;
}

/**
 * The listing-status whitelist (module doc): send iff `status === 'active'` OR
 * (`'paused'` AND `sub_status` includes `'out_of_stock'` — ML auto-reactivates
 * on qty>0). A null/undefined/undocumented status is `desconhecido` and never
 * `enviar`.
 *
 * ⚠️ A null answers `enviar: false` for EVERY caller, deliberately. Three of the
 * four call sites pass a LIVE `GET /items` response (#781's send-time
 * verification, the `items` re-arm in `itemsStatusSync`, and the
 * `reverificar-anuncio` route), where a null status means ML reported none —
 * which must never read as sendable, or a latched listing re-arms itself. Only
 * `buildSendTasks` passes a stored link doc, where a null instead means "written
 * by the Flutter app before the field existed" (#780) — a different question,
 * answered by its own rung there rather than by widening this contract.
 */
export function podeEnviarEstoque(
  status: string | null | undefined,
  subStatus: string[] | null | undefined,
): StatusGate {
  const desconhecido = status == null || !DOCUMENTED_ML_STATUSES.has(status);
  const enviar =
    status === 'active' || (status === 'paused' && (subStatus ?? []).includes('out_of_stock'));
  return { enviar, desconhecido };
}

/* ----------------------------- quantity compute ---------------------------- */

/**
 * The promoted core's argument shape (`ehKit`, `ehKitVirtual`, `componentesKit`,
 * `ownDisponivel`, `disponivelByProdutoId`) plus Mercado Livre's TWO per-call
 * overrides — which is why this name stays an ML type rather than a re-export.
 *
 * Both overrides keep the exact meaning they had before the promotion: absent
 * means "read my environment" ({@link opcoesML}), supplied means "use this".
 * `publish.ts` pins `pularKitVirtual: false` — see `quantidadeParaPublicar`,
 * where skipping is not an option ML offers.
 *
 * ⚠️ There is deliberately NO `estoqueMax` override here. It was never one: the
 * old body read `estoqueMax()` unconditionally, so adding it as an optional
 * third would widen the public signature under cover of a refactor.
 */
export type QuantidadeParaEnvioArgs = QuantidadeParaEnvioArgsCore & {
  /** Override for the kit own-stock hook — defaults to `kitIncluiEstoqueProprio()`. */
  incluirEstoqueProprioDoKit?: boolean;
  /** Override for the #1087 escape hatch — defaults to `pularKitVirtual()`. */
  pularKitVirtual?: boolean;
};

/**
 * The quantity to publish for one produto at one depósito — Mercado Livre's
 * binding of the promoted core (`quantidadeParaEnvioCore`). The arithmetic is
 * unchanged and documented there: kits take the component-min
 * (estoques.dart:94-131 — unrounded, missing component = 0 per #238), a `null`
 * min falls back to the produto's own stock, the opt-in hook ADDS
 * `ownDisponivel` to a constrained min, and the result is floored then clamped
 * `ESTOQUE_MIN..estoqueMax()` (api.dart:1182-1203).
 *
 * ⚠️ **A VIRTUAL kit takes the ordinary kit branch (#1087)** — `ehKit ||
 * ehKitVirtual`, byte-for-byte what `publish.ts`'s `quantidadeParaPublicar`
 * asks for, because they are the same call. The old `if (args.ehKitVirtual)
 * return null` was legacy parity (`functions.dart:286-289`) resting on a
 * premise this repo had already refuted: it assumed ML derives the quantity
 * from the components, which ML does only for its own Virtual Kits — a
 * User-Products feature (`POST /items/kits`) this port never creates. So the
 * listing kept advertising its publish-time quantity for ever, and oversold.
 *
 * `null` survives only as the escape hatch's answer ({@link pularKitVirtual}),
 * meaning "do not push a stock update for this produto".
 *
 * ⚠️ The widened `args` is handed to the core UNCHANGED and the options are
 * built separately, so the two override keys are read in exactly one place
 * ({@link opcoesML}) and cannot be read twice with different answers.
 */
export function quantidadeParaEnvio(args: QuantidadeParaEnvioArgs): number | null {
  return quantidadeParaEnvioCore(args, opcoesML(args));
}

/* ------------------------- quantities at sweep time ------------------------ */

/**
 * One member's send quantity from its OWN joined rows — no I/O, computed at
 * sweep time (owner decision 3: the task carries this verbatim to the send
 * handler). Missing own estoque reads as 0; a missing component estoque
 * counts as 0 through the kit min (#238); a virtual kit takes the ordinary kit
 * branch and answers `null` only while the #1087 escape hatch is on.
 *
 * ⚠️ It deliberately supplies NO override, so the whole sweep resolves the
 * three tunables through one reader ({@link opcoesML}). Threading an override
 * down from here would let `quantidadesDaFamilia` and {@link buildSendTasks}
 * disagree about the same tick.
 */
export function quantidadeDoMembro(member: FamilyMember): number | null {
  return quantidadeDoMembroCore(member, opcoesML());
}

/**
 * Every family member's send quantity (anchor + children), keyed by produto
 * id. Members whose quantity is `null` are OMITTED — the task builder treats a
 * missing entry as "never send". Since #1087 the only producer of a `null` is a
 * virtual kit while the escape hatch is on, so by default nothing is omitted.
 */
export function quantidadesDaFamilia(row: StockFamilyRow): Map<string, number> {
  return quantidadesDaFamiliaCore(row, opcoesML());
}

// `componentesNaoResolvidos` and `kitNaoVerificavel` were private here and are
// now EXPORTED from `@delfrance/data/admin/estoque` — the unverifiable-kit alarm
// in `buildSendTasks` below imports them. So did the three ledger helpers
// (`movimentoDaLinha`, `desfazerMovimento`, `movimentoDesconhecido`), which had
// no caller outside the reconstruction that moved with them. Their reasoning —
// #932's two keying rules, and ⚠️ why the reconstruction OMITS a member it
// cannot rebuild rather than falling back to the current row — travelled with
// the code and is unchanged there.

/**
 * Every family member's send quantity **as it stood at the window start** —
 * `atual − Σmovimento`, run back through the SAME kit math so a kit's floor is
 * recomputed rather than approximated.
 *
 * This is what lets the sweep answer "did the published number actually change"
 * without any per-family query: {@link fetchMovimentosDaJanela} pays once per
 * tick, and this is pure arithmetic on top of it.
 *
 * ⚠️ A member is **omitted** — not approximated — when any estoque its quantity
 * depends on (its own, or a kit component's) moved by an unreadable amount.
 * {@link deveEnviarFamilia} reads a missing entry as *unknown* and sends. This
 * is the fail-open path, and it only works because the member is left out
 * entirely: a fallback to the current row would read as "unchanged" and skip.
 *
 * ⚠️ The two row classes are keyed DIFFERENTLY and must stay that way (#932): a
 * member's OWN row by `member.produtoId` (the subcollection probe is bound to
 * that produto, so the projection has no `parentId` to give), a component row by
 * its `parentId` denorm (its collection-group join matches on exactly that).
 */
export function quantidadesAnteriores(
  row: StockFamilyRow,
  depositoId: string,
  movimentos: MovimentosDaJanela,
): Map<string, number> {
  return quantidadesAnterioresCore(row, depositoId, movimentos, opcoesML());
}

/**
 * The send policy (ADR 0014), replacing the old sold/recent/low-stock activity
 * heuristic. Exact rather than approximate, because the ledger can now be summed:
 *
 * ```
 * send  ⟺  ∃ member: anterior ≠ atual  ∧  ¬( incremental ∧ min(anterior, atual) > LIMIAR_ALTO )
 * ```
 *
 * The first clause is the #695 ask — a component movement that does not change a
 * kit's floored quantity produces no task. The second is the freshness tier: a
 * listing sitting comfortably high on BOTH sides of the movement cannot oversell
 * inside a 15-minute window, so it waits for the daily pass.
 *
 * ⚠️ `min(anterior, atual)`, never `atual` alone — see {@link limiarEstoqueAlto}.
 * `110 → 95` must send; gating on the current value would skip it.
 *
 * Fails OPEN: a member with no reconstructed previous value is treated as
 * changed. That single rule is the inventory of every "this sends even though
 * nothing looks like it moved" case, so keep it complete:
 *  - the first sweep after deploy (no baseline at all);
 *  - a Flutter-era `historicoEstoque` row carrying no `movimento`, which `sum`
 *    silently ignores;
 *  - the ML import's unaudited `merge`, which moves a quantity while writing no
 *    ledger row;
 *  - a kit whose constraining components did not resolve, so its quantity
 *    cannot be verified at all ({@link kitNaoVerificavel}) — it sends 0.
 */
export function deveEnviarFamilia(
  quantidadesAtuais: ReadonlyMap<string, number>,
  anteriores: ReadonlyMap<string, number> | null,
  incremental: boolean,
): boolean {
  return deveEnviarFamiliaCore(quantidadesAtuais, anteriores, incremental, limiarEstoqueAlto());
}

/* -------------------------------- send tasks ------------------------------- */

export type SendUnitKind =
  | 'item'
  | 'variationItem'
  /**
   * #706 multiorigem: one `PUT /user-products/{id}/stock/type/seller_warehouse`.
   * The send unit is the USER PRODUCT, not the item — which is why a family on a
   * multiorigin conta fans out to N tasks even under the legacy model: ML
   * publishes no family-level bulk stock endpoint for User Products.
   */
  | 'userProductStock';

// The Cloud Tasks body budget (`STOCK_TASK_ENCODED_BODY_BUDGET_BYTES`, its 80%
// warning twin and `stockTaskEncodedBodyBytes`) moved to
// `@delfrance/data/admin/estoque/tarefas` and is re-exported at the top of this
// file: the number is an arithmetic fact about firebase-admin's enqueue and
// about Cloud Tasks' own limit, not a channel preference, and a per-channel copy
// would drift the moment one of them "rounded" it.

export type SendSkipReason =
  | 'sem-link'
  | 'sem-item-id'
  | 'aguardando-migracao'
  /**
   * #1226: Mercado Livre REMOVED the listing (`under_review` + `forbidden`), so
   * the stored item id is dead and no `PUT` can land. Distinct from
   * `'status-nao-enviavel'`, which is a listing that may become sendable again:
   * this one never will, and the remedy is an operator action on the produto's
   * ML tab ("Descartar anúncio removido", or excluir).
   */
  | 'anuncio-removido'
  | 'anuncio-em-erro'
  | 'membro-com-falha-estoque'
  | 'status-nao-enviavel'
  /**
   * ⚠️ **Only reachable while `MERCADO_LIVRE_STOCK_KIT_VIRTUAL_SKIP_ENABLED=1`**
   * (#1087). By default a virtual kit is SENT, so this reason does not fire —
   * it exists so the escape hatch reproduces the old skip exactly, reason
   * string included. Do not read its presence here as "virtual kits are
   * refused"; see {@link STOCK_KIT_VIRTUAL_SKIP_FLAG_ENV}.
   */
  | 'kit-virtual'
  /**
   * ⚠️ There is deliberately NO `'nao-publicado'` (#1087). The ERP `publicado`
   * flag is catalogue visibility and says nothing about the anúncio's
   * lifecycle, so neither the sweep nor the manual push refuses on it any more
   * — an oculto produto with a live listing is SENT, and `estoqueManual`
   * annotates the sent row instead. Do not re-add it: gating on it is #804's
   * class 1, and here it also aborted the whole family (see `buildSendTasks`).
   */
  | 'conta-fora-do-produto'
  | 'task-excede-limite';

export interface SendSkip {
  /** The produto the reason applies to — the family anchor, or the UP child. */
  produtoId: string;
  reason: SendSkipReason;
  /**
   * The ML item id, when the rung that fired knew one. Present so the manual
   * push (#819) can name WHICH anúncio it skipped instead of only the produto —
   * a family can hold several listings on one conta (the link join deliberately
   * has no `limit(1)`), so "produto X: anúncio em erro" is not actionable.
   * Absent on anchor-level rungs and on `'sem-item-id'` (there is no id yet).
   *
   * The sweep only reads `skips.length`, so this is purely additive. Do NOT
   * re-derive the link join outside `buildSendTasks` to get it — that second
   * derivation is exactly how the sent quantity drifts.
   */
  itemId?: string | null;
  /** The `produtoMercadoLivre` link doc, when the rung that fired knew one. */
  linkDocId?: string | null;
}

/** One `variations` entry of an old-model bulk `PUT items/{id}`. */
export interface StockVariationEntry {
  /** Numeric ML variation id (the variação link's `id` field). */
  id: number;
  /**
   * ERP produto that owns this variation's stock. Internal task metadata only:
   * the sender strips it before building the Mercado Livre `variations[]`
   * body. It is what lets a queue retry refresh by deterministic point reads
   * instead of resolving the family with a query (#693).
   */
  produtoId: string;
  available_quantity: number;
}

/** One exact estoque-row locator carried only inside the Cloud Task payload. */
export interface StockDocumentLocator {
  produtoId: string;
  /** Exact legacy/canonical doc id, or null when the sweep observed no row. */
  estoqueDocId: string | null;
}

/** Sweep-time read map used to point-read the same rows on a delayed retry. */
export interface StockTaskEstoqueSnapshot {
  depositoId: string;
  refs: StockDocumentLocator[];
}

/**
 * One ready-to-enqueue send task — the `mlStockSendTaskSchema` wire shape
 * (the zod schema lives on the stacked send-queue branch; this local type
 * mirrors it). Exactly ONE of `quantidade` / `variations` is non-null. The
 * payload is sent verbatim on attempt zero (legacy parity, zero hot-path stock
 * reads). Queue retries and pause re-enqueues may replace only its quantities
 * using deterministic point reads; `linkDocId` remains the status-writeback
 * target and is never re-resolved.
 */
export interface StockSendTaskDraft {
  integracaoId: string;
  /** The family ANCHOR produto — quantities were computed for this family. */
  produtoId: string;
  /** UP model: the variation child behind `itemId`; null on `kind: 'item'`. */
  variacaoProdutoId: string | null;
  kind: SendUnitKind;
  /** The ML item id the call targets (family MLB for `'item'`, per-variation for UP). */
  itemId: string;
  /**
   * #706 multiorigem: the User Product whose stock this task writes. Null when
   * the link doc has not been stamped yet — the handler then resolves it from
   * `itemId` with the `getItem` seam it already has, and folds the answer into
   * the writeback it was going to make anyway (so the resolve is paid ONCE per
   * listing, not per tick). Always null on the two `PUT /items` kinds.
   */
  userProductId: string | null;
  /**
   * #706 multiorigem: the MEMBER's own `variacaoMercadoLivre` doc id, when this
   * task targets one. Null for a childless listing, whose User Product belongs
   * on the parent link.
   *
   * ⚠️ Load-bearing for the lazy resolve. `produtoId`/`linkDocId` are always the
   * ANCHOR's, so without this the handler would stamp a member's `MLBU…` onto
   * the family's parent link — a member speaking for the family (#1142), and a
   * value `buildSendTasks` never reads back, so the `GET /items` would repeat
   * every tick instead of once.
   */
  varLinkDocId: string | null;
  /**
   * #706 multiorigem, a LEGACY `variations[]` member: ML's numeric variation id,
   * which the handler matches in the family item's `variations[]` to resolve an
   * unstamped `userProductId`. Null on every other task.
   */
  variationId: number | null;
  /** The conta's `produtoMercadoLivre` link doc id (writeback target). */
  linkDocId: string;
  quantidade: number | null;
  variations: StockVariationEntry[] | null;
  /** Internal only; never forwarded to a Mercado Livre endpoint. */
  estoqueSnapshot: StockTaskEstoqueSnapshot;
  sweepId: string;
  /** When the sweep computed the quantities (ms since epoch). */
  sweepComputedAtMs: number;
  reenqueues: number;
}

export interface BuildSendTasksResult {
  tasks: StockSendTaskDraft[];
  skips: SendSkip[];
}

export interface BuildSendTasksOpts {
  integracaoId: string;
  /** Depósito whose exact estoque row ids were joined into `row`. */
  depositoId: string;
  sweepId: string;
  sweepComputedAtMs: number;
  /**
   * How this conta's stock reaches ML (#706), from `resolverModoEstoque` on the
   * `GET /users/me` the caller already made. Defaults to `'items'` — the path
   * every non-multiorigin account uses and the only one that existed before.
   */
  modo?: ModoEstoque;
}

/** A projected `userProductId` that is actually usable, else null (#706). */
function asUserProductId(raw: unknown): string | null {
  return typeof raw === 'string' && raw !== '' ? raw : null;
}

/** Components whose stock participates in `quantidadeParaEnvio`'s kit minimum. */
function constrainingComponentIdsForMember(member: FamilyMember): string[] {
  if (!(member.ehKit || member.ehKitVirtual)) return [];
  return componentesKitEntries(member.componentesKit)
    .filter(([, component]) => component.limitarEstoque !== false)
    .filter(([, component]) => Number.isFinite(component.quantidade) && component.quantidade > 0)
    .map(([produtoId]) => produtoId);
}

/** Exact sweep-time estoque rows needed to recompute the supplied members. */
function estoqueSnapshotForMembers(
  members: readonly FamilyMember[],
  depositoId: string,
): StockTaskEstoqueSnapshot {
  const refs: StockDocumentLocator[] = [];
  const refIndexByProdutoId = new Map<string, number>();

  const add = (produtoId: string, row: RawEstoqueRow | null): void => {
    const estoqueDocId =
      row == null
        ? null
        : typeof row.estoqueDocId === 'string' && row.estoqueDocId !== ''
          ? row.estoqueDocId
          : undefined;
    // A present row without the projected id is indeterminate. Omitting it makes
    // the retry fall back atomically instead of pretending the row was absent.
    if (estoqueDocId === undefined) return;

    const previousIndex = refIndexByProdutoId.get(produtoId);
    if (previousIndex == null) {
      refIndexByProdutoId.set(produtoId, refs.length);
      refs.push({ produtoId, estoqueDocId });
      return;
    }
    // Shared components should resolve identically. Prefer a concrete locator
    // over an earlier null while preserving the first-seen order.
    if (refs[previousIndex]!.estoqueDocId == null && estoqueDocId != null) {
      refs[previousIndex] = { produtoId, estoqueDocId };
    }
  };

  for (const member of members) {
    // Always carry own stock: the own-stock kit flag may change before a retry.
    add(member.produtoId, member.estoque);
    for (const componentId of constrainingComponentIdsForMember(member)) {
      const componentRow = member.componentEstoques.find((row) => row.parentId === componentId);
      add(componentId, componentRow ?? null);
    }
  }

  return { depositoId, refs };
}

function skipOnly(produtoId: string, reason: SendSkipReason): BuildSendTasksResult {
  return { tasks: [], skips: [{ produtoId, reason }] };
}

/**
 * Does this variation link's OWN raw ML status allow a send?
 *
 * Both child loops consult it, and that is the point: the legacy branch is where
 * #707's prune writes `status: 'closed'`, and the User-Products branch is where a
 * member's own lifecycle diverges from its family's. A gate on only one of them
 * is a mark nothing reads (the prune) or a member sent to forever (UP).
 *
 * Two arms, the same shape the PARENT link's gate above takes:
 *
 *  - status ABSENT → send **optimistically** (#780). `status` on a variation link
 *    arrived with #1142, so every Flutter-authored row is null, and a listing that
 *    never changes never fires an `items` notification — gating on the whitelist
 *    would be a silent, permanent stock outage for the inherited catalogue.
 *  - status PRESENT → the documented whitelist decides, and an undocumented value
 *    stays loud (status tracking, per Lucas).
 *
 * ⚠️ Unlike the parent, a variation link is NOT backfilled by a successful send:
 * `estoqueSend`'s happy-path writeback is family-scoped and deliberately writes no
 * member status (writing one there is how a single member's `paused` used to stop
 * its whole family). So the optimistic arm converges only through an `items`
 * notification, the #707 prune, or the terminal-4xx fold. That is the safe
 * direction — it sends — and it is why the rungs that DO write a member status
 * matter. See the residual note in `apps/mercado-livre/CLAUDE.md`.
 */
function membroPodeEnviar(
  varLink: RawVarLinkRow,
  ctx: { integracaoId: string; produtoId: string; itemId: string },
): boolean {
  if (varLink.status == null) return true; // #780 — legacy-authored, never observed
  const gate = podeEnviarEstoque(
    typeof varLink.status === 'string' ? varLink.status : null,
    Array.isArray(varLink.sub_status)
      ? varLink.sub_status.filter((s): s is string => typeof s === 'string')
      : null,
  );
  if (gate.desconhecido) {
    console.warn('[mercado-livre] stock-sync: status de membro fora do conjunto documentado', {
      integracaoId: ctx.integracaoId,
      produtoId: ctx.produtoId,
      itemId: ctx.itemId,
      status: varLink.status,
    });
  }
  return gate.enviar;
}

/**
 * Pure assembly: resolve one family row + its sweep-time quantities into
 * send-task drafts, reproducing the legacy PER-LISTING loop
 * (functions.dart:275-282: `allMarketplaceTarget(contaId)` yields EVERY
 * listing this conta holds on the produto, and each gets its OWN status gate
 * and its OWN stock send — a skipped listing never blocks its siblings).
 *
 * Anchor-level rungs run ONCE, before the loop, in order: `'sem-link'` (the
 * conta has NO listings on this family), `'kit-virtual'`
 * (functions.dart:286-289, and since #1087 reached ONLY while the
 * `MERCADO_LIVRE_STOCK_KIT_VIRTUAL_SKIP_ENABLED` escape hatch is on), then the
 * by-ids-only `'conta-fora-do-produto'` — unreachable from the sweep, whose S1
 * already filtered the same field; it fires only for the manual push (see the
 * rung, and {@link fetchStockFamiliesByIds} point 3).
 * ⚠️ Each is a `return`, so it costs the WHOLE family — which is why the
 * `publicado` rung had to go (#1087) rather than merely stop being reached: an
 * ERP catalogue flag must not silence every listing and child of a family that
 * is live and selling on ML. The `'kit-virtual'` rung had exactly the same
 * shape and the same blast radius, and #1087 answered it the same way — by
 * removing the reason to reach it, so the DEFAULT path never runs it at all.
 * It keeps its `return` for the flagged-on path on purpose: an escape hatch has
 * to restore the old behaviour, not a milder new one.
 *
 * Per-listing rungs (legacy `continue` semantics — the skip is pushed and the
 * OTHER listings still send): `'sem-link'` (listing without a doc id,
 * defensive — server-projected), `'sem-item-id'` (never published),
 * `'aguardando-migracao'` (`estado 'am'`, mid-UP-migration — stamped by
 * `itemsStatusSync` from ML's own migration tags, which is the value's only
 * producer now that the Flutter app is switched off at the cutover, #1087),
 * `'anuncio-em-erro'` (`estado 'E'` — the send handler verified with ML that the
 * anúncio is healthy and it was our PAYLOAD that was refused, so re-sending it
 * unchanged only re-earns the rejection, #781), `'status-nao-enviavel'`
 * (whitelist gate PER listing; `desconhecido` statuses additionally warn with
 * that listing's itemId — status tracking per Lucas). A listing whose `status`
 * is ABSENT skips the whitelist entirely and sends optimistically (#780 — the
 * legacy arm, module doc), the sole exception being `estado 'c'`, which reuses
 * `'status-nao-enviavel'`.
 *
 * Per surviving listing — every task carries THAT listing's `linkDocId`
 * (writeback per listing): old model (`isUserProductModel !== true`) with
 * children → ONE `'item'` task carrying the whole family as bulk `variations`
 * (1 task = 1 ML call) — children matched by `produtoMercadoLivreOuterRef ===
 * toOuterRef(<THIS listing's docPath>)` (exact string match is safe: both
 * apps write the canonical `documents/...` form, see importVariations.ts),
 * each entry's `id` the NUMERIC variação-link id. Unmatched / id-less /
 * quantity-less children are skip-logged and excluded, which makes the array a
 * PARTIAL PATCH — ⚠️ **and a partial `variations[]` on the wire DELETES the
 * variations it omits** (#831; ML's docs call omission the removal mechanism).
 * That is why the array here is deliberately NOT the request body: `estoqueSend`
 * completes it against the live listing (`reconciliarVariations`) before the
 * PUT, and refuses to send at all when it cannot. So an exclusion below costs a
 * missed stock UPDATE for that child — never the child's existence — and adding
 * a fifth exclusion is safe in the same way. ALL children excluded
 * → NO task for that listing (skips only). Every completed task candidate is
 * measured after Base64 encoding; an oversized task builds nothing and records
 * `task-excede-limite`. Old model childless → one `'item'`
 * task with the anchor quantity. User Products: one `'variationItem'` task
 * per child (each variation is its own ML item); a childless UP listing
 * degenerates to a single `'item'` task with the anchor quantity.
 *
 * Cycle-wide dedup (the legacy `processedUpFamilies` /
 * `processedUpVariationItems` sets): ONE `emittedItemIds` set spans the whole
 * family loop — a task whose ML item id (`'item'` → the listing's MLB id,
 * `'variationItem'` → the variation item id) was already emitted is dropped
 * silently (legacy printed only a debug line — no warn spam).
 *
 * A member missing from `quantidades` means `quantidadeDoMembro` returned
 * null — only a virtual kit under the #1087 escape hatch does that, so the skip
 * reason is `'kit-virtual'`. With the hatch off (the default) no member is ever
 * missing, and a virtual CHILD rides the bulk `variations` array like any other.
 */
export function buildSendTasks(
  row: StockFamilyRow,
  quantidades: ReadonlyMap<string, number>,
  opts: BuildSendTasksOpts,
): BuildSendTasksResult {
  const { anchorId } = row;

  if (row.links.length === 0) return skipOnly(anchorId, 'sem-link');
  // #1087: OFF by default, so this rung is normally not reached at all and a
  // virtual kit sends like any other kit. ⚠️ When the escape hatch IS on it
  // stays a family-wide `return`, deliberately: the flag's whole job is to
  // reproduce pre-#1087 production byte-for-byte, and a revert that landed on a
  // third behaviour nobody has ever run is the worst thing to discover mid
  // incident. The blast radius is fixed by the DEFAULT, not by softening this.
  if (pularKitVirtual() && row.anchor.ehKitVirtual) return skipOnly(anchorId, 'kit-virtual');
  // ⚠️ NO `publicado` rung (#1087). It was the twin of the S1 term this query no
  // longer carries, and removing only the S1 term would have fetched the produto
  // and skipped it here anyway — while the manual push, which has no rung of its
  // own and delegates entirely to this function, would have kept refusing.
  // It was also the worst-shaped rung in the prologue: a `return`, so ONE
  // catalogue flag aborted the entire family — every listing this conta holds
  // and every variation child — behind a single bare skip row carrying no
  // itemId and no linkDocId. `podeEnviarEstoque` decides per LISTING now.
  // BY-IDS-ONLY rung — UNREACHABLE from the sweep. S1 filters this same field
  // server-side (keep the S1 term), in the same execution that projects it, so
  // every row `fetchStockFamilies` returns already carries the conta. It fires
  // only on the manual push, whose `fetchStockFamiliesByIds` carries no anchor
  // terms, and there it names one of three states: trigger LAG right after a
  // publish (the #920 trigger is eventually consistent and has not added the
  // conta yet), every one of the conta's links CLOSED or never published (the
  // trigger rightly removed it), or denorm DRIFT (#804 class 2 — invisible to
  // the sweep, healed by the monthly `estoque/auditoriaNaoEnumerados.ts`).
  // Keep both it and the S6 projection: dropping the projection alone silently
  // disables this check.
  if (!row.integracoesComProduto.includes(opts.integracaoId)) {
    return skipOnly(anchorId, 'conta-fora-do-produto');
  }

  // ⚠️ The alarm for an unverifiable kit — and it is ONLY an alarm. The member
  // still emits, carrying the 0 that `kitEstoqueDisponivel` computed, because
  // publishing 0 is the recoverable direction: ML auto-reactivates the listing
  // when a positive quantity next arrives, whereas leaving it advertising a
  // stale positive number sells stock the ERP cannot account for.
  //
  // Do NOT turn this into a `skips.push(...)` next to the `'kit-virtual'` rung
  // below. That is #806 S12's proposal and it was deliberately inverted (ADR
  // 0014); a skip here re-opens the oversell it was filed against.
  //
  // What the log is FOR: the zero itself is legitimate, but a kit reaching this
  // state usually means a stale `componentesKitKeys` denorm, which is a data
  // defect nothing else surfaces. Naming the components makes it findable.
  for (const member of [row.anchor, ...row.children]) {
    // ⚠️ The message below asserts "publicando 0", so it may only be emitted
    // about a member this call actually SENDS. A member absent from
    // `quantidades` is not being sent at all — today that is exactly a virtual
    // kit under the #1087 escape hatch, which the next stage skips as
    // `'kit-virtual'`. Logging it would make the line FALSE about that produto
    // (nothing is published for it, least of all 0) and would send whoever
    // reached for the hatch mid-incident hunting a `componentesKitKeys` denorm
    // that is not the problem in front of them.
    //
    // ⚠️ This case only became reachable when `componentesNaoResolvidos` widened
    // to `ehKit || ehKitVirtual` — before that it returned `[]` for a virtual
    // kit, so `kitNaoVerificavel` was permanently false and nothing was logged.
    // A virtual ANCHOR still returns at the rung above; the member that gets
    // here is a virtual CHILD under a NON-virtual anchor.
    if (!quantidades.has(member.produtoId)) continue;
    if (!kitNaoVerificavel(member)) continue;
    console.error(
      '[mercado-livre] stock-sync: kit sem componentes resolvíveis — publicando 0 ' +
        '(provável `componentesKitKeys` desatualizado)',
      {
        integracaoId: opts.integracaoId,
        produtoId: member.produtoId,
        anchorId,
        componentes: componentesNaoResolvidos(member).slice(0, 10),
      },
    );
  }

  const tasks: StockSendTaskDraft[] = [];
  const skips: SendSkip[] = [];
  const memberBlocked = (
    varLink: RawVarLinkRow,
    produtoId: string,
    itemId: string,
    linkDocId: string,
  ): boolean => {
    if (varLink.estado !== ESTADO_PUBLICACAO_ML.erro) return false;
    skips.push({ produtoId, itemId, linkDocId, reason: 'membro-com-falha-estoque' });
    console.warn('[mercado-livre] stock-sync: membro com falha de estoque — envio ignorado', {
      integracaoId: opts.integracaoId,
      anchorId,
      produtoId,
      itemId,
      linkDocId,
    });
    return true;
  };
  const memberById = new Map(
    [row.anchor, ...row.children].map((member) => [member.produtoId, member] as const),
  );

  const emitTask = (
    task: StockSendTaskDraft,
    skipTarget: { produtoId: string; itemId: string; linkDocId: string },
  ): boolean => {
    const encodedBodyBytes = stockTaskEncodedBodyBytes(task);
    const details = {
      integracaoId: opts.integracaoId,
      produtoId: skipTarget.produtoId,
      itemId: skipTarget.itemId,
      variations: task.variations?.length ?? 0,
      estoqueLocators: task.estoqueSnapshot.refs.length,
      encodedBodyBytes,
      budgetBytes: STOCK_TASK_ENCODED_BODY_BUDGET_BYTES,
    };
    if (encodedBodyBytes > STOCK_TASK_ENCODED_BODY_BUDGET_BYTES) {
      console.error('[mercado-livre] stock-sync: task excede o limite de payload', details);
      skips.push({ ...skipTarget, reason: 'task-excede-limite' });
      return false;
    }
    if (encodedBodyBytes >= STOCK_TASK_ENCODED_BODY_WARN_BYTES) {
      console.warn('[mercado-livre] stock-sync: task próxima do limite de payload', details);
    }
    tasks.push(task);
    return true;
  };
  // Cycle-wide dedup across ALL of the family's listings (legacy
  // processedUpFamilies / processedUpVariationItems): each ML item id is sent
  // at most once per cycle; a duplicate drops silently (legacy debug print).
  const emittedItemIds = new Set<string>();
  /**
   * #706 multiorigem's own dedup set, keyed by USER PRODUCT rather than item —
   * see the `emitUp` note below for why they cannot share one.
   */
  const emittedUpKeys = new Set<string>();

  // The legacy per-listing loop (functions.dart:275-282) — each of the
  // conta's listings gets its own gates and its own send; `continue` skips
  // ONE listing, never the family.
  for (const link of row.links) {
    const linkDocId =
      typeof link.linkDocId === 'string' && link.linkDocId !== '' ? link.linkDocId : null;
    if (linkDocId == null) {
      skips.push({ produtoId: anchorId, reason: 'sem-link' }); // defensive — server-projected
      continue;
    }

    const itemId = typeof link.id === 'string' && link.id !== '' ? link.id : null;
    if (itemId == null) {
      skips.push({ produtoId: anchorId, reason: 'sem-item-id', linkDocId });
      continue;
    }
    if (link.estado === 'am') {
      skips.push({ produtoId: anchorId, reason: 'aguardando-migracao', itemId, linkDocId });
      continue;
    }
    // #1226: ML removed the listing, so the item id is dead and no send can
    // land. The produto normally leaves `integracoesComProduto` the moment this
    // estado is stamped (`linkHasLiveListing`) and never reaches this loop — but
    // it DOES reach it while another listing on the same conta keeps the produto
    // in the anchor query, and that is exactly the case that would otherwise pay
    // a doomed PUT ladder per tick. Its own reason, not `status-nao-enviavel`:
    // the remedy is an operator action on the produto's ML tab, not waiting.
    if (link.estado === ESTADO_PUBLICACAO_ML.removidoPorModeracao) {
      skips.push({ produtoId: anchorId, reason: 'anuncio-removido', itemId, linkDocId });
      continue;
    }
    // #781: the send handler's terminal branch stamps `'E'` when ML confirmed the
    // anúncio is healthy and it was therefore OUR payload it refused — rebuilding
    // the identical payload next tick just re-earns the same rejection. Every
    // other terminal case records the listing's real ML status instead, and the
    // whitelist below skips those. Cleared by an `items` webhook or the produto
    // tab's "Reverificar anúncio" action.
    if (link.estado === ESTADO_PUBLICACAO_ML.erro) {
      skips.push({ produtoId: anchorId, reason: 'anuncio-em-erro', itemId, linkDocId });
      continue;
    }

    if (link.status == null) {
      // #780 — LEGACY-authored link. `status`/`sub_status` arrived with the
      // `items` status-sync (#440); the legacy app that authored the migrated
      // links never wrote them, so EVERY inherited link is null here. Running them through the whitelist would answer "não enviável"
      // for the whole catalogue, making the flag flip a total, silent stock
      // outage — and a listing that never changes never fires `items`, so it
      // would never self-heal either.
      //
      // They are therefore sent OPTIMISTICALLY, because the send is its own
      // backfill and both of its outcomes record the real status: an accepted
      // PUT returns the listing and `estoqueSend` writes `status`/`sub_status`
      // straight back, and a rejected one is verified against ML on the last
      // attempt (#781) and writes them back too. So the null resolves to real
      // ML data either way — at zero extra API cost on the happy path, which no
      // pre-flip `GET` pass can match, and with no ordering requirement against
      // the flag flip.
      //
      // The one trim: `estado 'c'` is the Flutter app already telling us the
      // listing is closed, so the send is a doomed 3 PUTs + 1 GET (#781's
      // ladder) that teaches nothing. `'E'` needs no rung here — the
      // `anuncio-em-erro` rung above already took it. `'pa'` is deliberately
      // NOT trimmed: `estado` cannot express sub-status, so a paused legacy
      // link may well be `paused/out_of_stock`, which the whitelist admits, and
      // trimming it would leave it unsent forever — the very outage this closes.
      //
      // This rung lives HERE rather than inside `podeEnviarEstoque` because the
      // question is specific to a STORED link doc. The gate's other callers
      // pass a live ML response, where a null status means something else
      // entirely — see its docblock.
      if (link.estado === ESTADO_PUBLICACAO_ML.cancelado) {
        skips.push({ produtoId: anchorId, reason: 'status-nao-enviavel', itemId, linkDocId });
        continue;
      }
    } else {
      const statusGate = podeEnviarEstoque(
        typeof link.status === 'string' ? link.status : null,
        Array.isArray(link.sub_status)
          ? link.sub_status.filter((s): s is string => typeof s === 'string')
          : null,
      );
      // Reached only for a status that is PRESENT, so `desconhecido` here is a
      // real ML-side surprise and stays loud (status tracking, per Lucas). The
      // legacy null above is the expected shape, not an anomaly, and is not
      // logged at all: at one line per listing per tick it would bury the tick
      // summary on the first sweeps after the flag flip.
      if (statusGate.desconhecido) {
        console.warn('[mercado-livre] stock-sync: status de anúncio fora do conjunto documentado', {
          integracaoId: opts.integracaoId,
          produtoId: anchorId,
          itemId,
          status: link.status,
        });
      }
      if (!statusGate.enviar) {
        skips.push({ produtoId: anchorId, reason: 'status-nao-enviavel', itemId, linkDocId });
        continue;
      }
    }

    const base = {
      integracaoId: opts.integracaoId,
      produtoId: anchorId,
      linkDocId, // THIS listing's link doc — status writeback per listing
      sweepId: opts.sweepId,
      sweepComputedAtMs: opts.sweepComputedAtMs,
      reenqueues: 0,
    };

    if (opts.modo === 'userProduct') {
      // ---- #706 multiorigem: the send unit is the USER PRODUCT ------------
      //
      // `PUT /items` `available_quantity` is IGNORED on a `warehouse_management`
      // account (frequently with a 200 OK), so neither of the two arms below
      // applies here — not even the old-model bulk one. ML publishes no
      // family-level bulk stock endpoint for User Products, so a family fans out
      // to one task per member whichever model it is on.
      //
      // Dedup keys on the UP when it is known, because ONE User Product can back
      // SEVERAL items (different sale conditions on the same variation). Two
      // listings resolving to the same UP would otherwise race each other's
      // `x-version` and trade 409s all tick. An unresolved LEGACY variation keys
      // on item + variation id: every variation of one listing shares the item
      // id, so `item:<id>` alone would send the first variation and silently
      // drop the rest.
      const emitUp = (
        member: FamilyMember,
        unitItemId: string,
        userProductId: string | null,
        variacaoProdutoId: string | null,
        varLinkDocId: string | null,
        variationId: number | null,
      ): void => {
        const produtoId = member.produtoId;
        const dedupKey =
          userProductId ??
          (variationId != null ? `item:${unitItemId}:var:${variationId}` : `item:${unitItemId}`);
        if (emittedUpKeys.has(dedupKey)) return; // cycle-wide dedup — silent
        const quantidade = quantidades.get(produtoId) ?? null;
        if (quantidade == null) {
          skips.push({ produtoId, reason: 'kit-virtual', itemId: unitItemId, linkDocId });
          return;
        }
        const task: StockSendTaskDraft = {
          ...base,
          kind: 'userProductStock',
          itemId: unitItemId,
          userProductId,
          varLinkDocId,
          variacaoProdutoId,
          variationId,
          quantidade,
          variations: null,
          estoqueSnapshot: estoqueSnapshotForMembers([member], opts.depositoId),
        };
        if (emitTask(task, { produtoId, itemId: unitItemId, linkDocId })) {
          emittedUpKeys.add(dedupKey);
        }
      };

      if (row.children.length === 0) {
        // Childless: the parent link IS the stock unit, so a lazily resolved UP
        // belongs on it — hence no `varLinkDocId`.
        emitUp(row.anchor, itemId, asUserProductId(link.userProductId), null, null, null);
        continue;
      }

      const parentRef = toOuterRef(
        produtoMercadoLivreLinkCollection.docPath({ produtoId: anchorId }, linkDocId),
      );
      for (const child of row.children) {
        const varLink = child.varLinks.find((v) => v.produtoMercadoLivreOuterRef === parentRef);
        if (varLink == null) {
          skips.push({ produtoId: child.produtoId, reason: 'sem-link', itemId, linkDocId });
          continue;
        }
        const varItemId =
          typeof varLink.itemId === 'string' && varLink.itemId !== '' ? varLink.itemId : null;
        const upId = asUserProductId(varLink.userProductId);
        // A legacy `variations[]` child is not its own ML item, but on a
        // multiorigin conta ML gives EVERY variation its own `user_product_id`
        // on `GET /items` (`variations[].user_product_id` — observed on a live
        // account; the item root carries none). So an unstamped one is resolved
        // by the handler from the FAMILY item, matched by this numeric variation
        // id, and stamped on the member's own link like any other lazy resolve.
        // ⚠️ Only when the member has no item of its own: a User-Products
        // member's `id` is not a `variations[]` entry of anything.
        const variationId =
          varItemId == null && typeof varLink.id === 'number' && Number.isFinite(varLink.id)
            ? varLink.id
            : null;
        if (varItemId == null && upId == null && variationId == null) {
          // Nothing identifies this member on ML at all — the same rung the
          // `PUT /items` legacy arm uses for a variation link with no id.
          skips.push({ produtoId: child.produtoId, reason: 'sem-item-id', itemId, linkDocId });
          continue;
        }
        if (memberBlocked(varLink, child.produtoId, varItemId ?? itemId, linkDocId)) continue;
        // `varItemId ?? itemId`: a legacy variation lives on the family's item,
        // and with a UP id in hand the item is only used for logging anyway.
        emitUp(
          child,
          varItemId ?? itemId,
          upId,
          child.produtoId,
          typeof varLink.varLinkDocId === 'string' && varLink.varLinkDocId !== ''
            ? varLink.varLinkDocId
            : null,
          variationId,
        );
      }
      continue;
    }

    if (row.children.length === 0) {
      if (emittedItemIds.has(itemId)) continue; // cycle-wide dedup — silent (set above)
      // Childless family (old model or UP alike) → one item task with the
      // anchor's own quantity. A missing entry is only possible for a virtual
      // kit under the #1087 escape hatch, and that state returns at the anchor
      // rung above before reaching here — so this is defensive, either way.
      const quantidade = quantidades.get(anchorId) ?? null;
      if (quantidade == null) {
        skips.push({ produtoId: anchorId, reason: 'kit-virtual' });
        continue;
      }
      const task: StockSendTaskDraft = {
        ...base,
        kind: 'item',
        itemId,
        userProductId: null, // `PUT /items` carries the quantity; no UP involved
        varLinkDocId: null,
        variacaoProdutoId: null,
        variationId: null,
        quantidade,
        variations: null,
        estoqueSnapshot: estoqueSnapshotForMembers([row.anchor], opts.depositoId),
      };
      if (emitTask(task, { produtoId: anchorId, itemId, linkDocId })) {
        emittedItemIds.add(itemId);
      }
      continue;
    }

    // Exact string match is safe here — this field is always the canonical
    // `documents/...` form, in migrated docs too (see importVariations.ts).
    const parentLinkOuterRef = toOuterRef(
      produtoMercadoLivreLinkCollection.docPath({ produtoId: anchorId }, linkDocId),
    );

    if (link.isUserProductModel !== true) {
      // Old model bulk: the whole family in ONE `PUT items/{id}` with a
      // `variations` array — still 1 task = 1 ML call per listing. Dedup
      // BEFORE the per-child work: a duplicate MLB id re-logs no child skips.
      if (emittedItemIds.has(itemId)) continue; // cycle-wide dedup — silent (set above)
      const variations: StockVariationEntry[] = [];
      for (const child of row.children) {
        const varLink = child.varLinks.find(
          (v) => v.produtoMercadoLivreOuterRef === parentLinkOuterRef,
        );
        if (varLink == null) {
          skips.push({ produtoId: child.produtoId, reason: 'sem-link', itemId, linkDocId });
          continue;
        }
        const varId =
          typeof varLink.id === 'number' && Number.isFinite(varLink.id) ? varLink.id : null;
        if (varId == null) {
          skips.push({ produtoId: child.produtoId, reason: 'sem-item-id', itemId, linkDocId });
          continue;
        }
        // ⚠️ THE rung #707 exists for. The prune marks a phantom variation
        // `status: 'closed'` on its OWN link, and this is what reads it — without
        // it the stale id goes straight back into `variations[]` on the next
        // sweep, ML answers the identical `item.variations.invalid`, and the
        // self-heal heals nothing while paying a second full retry ladder.
        if (
          !membroPodeEnviar(varLink, {
            integracaoId: opts.integracaoId,
            produtoId: child.produtoId,
            itemId,
          })
        ) {
          skips.push({
            produtoId: child.produtoId,
            reason: 'status-nao-enviavel',
            itemId,
            linkDocId,
          });
          continue;
        }
        const quantidade = quantidades.get(child.produtoId) ?? null;
        if (quantidade == null) {
          skips.push({ produtoId: child.produtoId, reason: 'kit-virtual', itemId, linkDocId });
          continue;
        }
        variations.push({ id: varId, produtoId: child.produtoId, available_quantity: quantidade });
      }
      if (variations.length === 0) continue; // nothing sendable on this listing
      const taskMembers = variations.flatMap((variation) => {
        const member = memberById.get(variation.produtoId);
        return member == null ? [] : [member];
      });
      const task: StockSendTaskDraft = {
        ...base,
        kind: 'item',
        itemId,
        userProductId: null, // `PUT /items` carries the quantities; no UP involved
        varLinkDocId: null,
        variacaoProdutoId: null,
        variationId: null,
        quantidade: null,
        variations,
        estoqueSnapshot: estoqueSnapshotForMembers(taskMembers, opts.depositoId),
      };
      if (emitTask(task, { produtoId: anchorId, itemId, linkDocId })) {
        emittedItemIds.add(itemId);
      }
      continue;
    }

    // User Products: one task per variation child — each variation is its own
    // ML item; the cycle-wide set keeps one task per ML item across listings.
    for (const child of row.children) {
      const varLink = child.varLinks.find(
        (v) => v.produtoMercadoLivreOuterRef === parentLinkOuterRef,
      );
      if (varLink == null) {
        skips.push({ produtoId: child.produtoId, reason: 'sem-link', linkDocId });
        continue;
      }
      const varItemId =
        typeof varLink.itemId === 'string' && varLink.itemId !== '' ? varLink.itemId : null;
      if (varItemId == null) {
        skips.push({ produtoId: child.produtoId, reason: 'sem-item-id', linkDocId });
        continue;
      }
      if (memberBlocked(varLink, child.produtoId, varItemId, linkDocId)) continue;
      if (emittedItemIds.has(varItemId)) continue; // cycle-wide dedup — silent (set above)
      // The MEMBER's own gate. Under User Products a member is its own ML item
      // with its own lifecycle, so the family's folded status cannot answer for
      // it — `foldFamilyStatus` ranks `closed` LAST precisely so one dead member
      // cannot cancel a live family, which means the parent can read `active`
      // while this member is gone. Without this rung that member is sent to on
      // every tick, earns a 4xx, and rides the whole #781 ladder, 96× a day.
      if (
        !membroPodeEnviar(varLink, {
          integracaoId: opts.integracaoId,
          produtoId: child.produtoId,
          itemId: varItemId,
        })
      ) {
        skips.push({
          produtoId: child.produtoId,
          reason: 'status-nao-enviavel',
          itemId: varItemId,
          linkDocId,
        });
        continue;
      }
      const quantidade = quantidades.get(child.produtoId) ?? null;
      if (quantidade == null) {
        skips.push({
          produtoId: child.produtoId,
          reason: 'kit-virtual',
          itemId: varItemId,
          linkDocId,
        });
        continue;
      }
      const task: StockSendTaskDraft = {
        ...base,
        kind: 'variationItem',
        itemId: varItemId,
        userProductId: null, // `PUT /items` on the member; no UP involved
        varLinkDocId: typeof varLink.varLinkDocId === 'string' ? varLink.varLinkDocId : null,
        variacaoProdutoId: child.produtoId,
        variationId: null,
        quantidade,
        variations: null,
        estoqueSnapshot: estoqueSnapshotForMembers([child], opts.depositoId),
      };
      if (emitTask(task, { produtoId: child.produtoId, itemId: varItemId, linkDocId })) {
        emittedItemIds.add(varItemId);
      }
    }
  }

  return { tasks, skips };
}

/* --------------------------------- helpers --------------------------------- */

/** Narrow a raw doc field to a finite number (tolerates legacy/missing data). */
function finiteNumber(v: unknown): number | null {
  return typeof v === 'number' && Number.isFinite(v) ? v : null;
}
