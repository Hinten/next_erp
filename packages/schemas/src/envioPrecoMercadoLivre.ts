import { z } from 'zod';
import { millisSinceEpoch } from './shared/datetime';
import { ttlExpiry } from './shared/ttl';

/**
 * `enviosPrecoMercadoLivre` (TOP-LEVEL) — the checkpoint/progress doc for the
 * MANUAL "Atualizar preços" bulk price-push job (Step 11 PR-C). There is NO
 * automation: a user selects one or more contas on the channel list in the web
 * UI and clicks the action (PR-D; #816 moved it off the per-conta screen —
 * still ONE job doc per conta, several contas just start several jobs),
 * optionally opting in to price decreases (`baixarPreco`), and one job doc
 * here is the single source of truth for a Cloud Tasks-driven, server-side
 * loop — a clone of the mass-import pattern (`importacoesMercadoLivre`, #621),
 * NOT the Step-10 durable sweep: the job plans one produto-family page at a
 * time, drains the resulting drafts a bounded batch per dispatch
 * (GET-before-PUT on ML, price-only bodies), and re-enqueues itself until the
 * plan is exhausted and the queue (`fila`) drains. Per-item skips/failures are
 * contained (not aborting the job) and recorded up to a cap; the web UI polls
 * this doc for progress.
 *
 * Fields split into three groups:
 *  - job identity/state: `integracaoId`, `status`, `baixarPreco` (the request
 *    toggle the route sanitizes from the body), `startedBy`;
 *  - the resumable cursors: `afterAnchorId` over anchor produtos and
 *    `reconciliacaoForma` + `afterLinkPath` over the conta's links (each with its own
 *    `*Concluido` flag for the null disambiguation), plus `fila` (the drafts
 *    still to send, at most one plan page's worth, persisted at once after
 *    every SENT or failed item and at the latest at the end of a dispatch after
 *    skips, so a retry never repeats more than one landed send);
 *  - progress counters (`planejados`/`enviados`/`pulados`/`falhas`/`pausas`
 *    plus the capped `skips`/`failures` samples) surfaced to the UI as-is,
 *    and the terminal `finishedAt`/`erro`.
 *
 * Admin-only / default-deny: NOT registered in `ALL_DOMAINS` (mirrors
 * `importacaoMercadoLivre` — same rationale: only the authed routes
 * (`startPriceSyncJob`, the status poll) and the nested Cloud Function
 * (`processMercadoLivrePriceSync`) ever touch this collection, so there is no
 * client access and the rules generator emits no match block for it).
 */

/**
 * One price-sync job's lifecycle: `running` → `completed` | `failed` |
 * `cancelled`.
 *
 * `cancelled` is operator-initiated (the "Cancelar envio" action behind the job
 * card's close button) and is written by the `atualizar-precos/cancelar` route,
 * NOT by the task handler. `processPriceSyncJob` re-reads the job at the top of
 * every dispatch and returns `noop` the moment the status is not `running`, so
 * the loop stops at the next dispatch boundary and schedules nothing further.
 *
 * ⚠️ What it buys is DIFFERENT from the mass import's `cancelled`, and the
 * difference is worth knowing before copying reasoning across. `startMassImportJob`
 * blocks on a `running` job with no staleness bound, so there the cancel is the
 * only way to unbrick the button. `startPriceSyncJob` already has one
 * (`PRICE_SYNC_STALE_RUNNING_MS`, 6h), so here the cancel is about STOPPING work
 * now and not making the operator wait out that bound — not about a job that
 * would otherwise block forever.
 *
 * ⚠️ The route and the dispatch loop are therefore two writers of one field —
 * five before this one, counting the stale-orphan reclaim, `failJob`, the
 * `completed` flip, the final-attempt stamp and the start route's enqueue-failure
 * fallback. Every terminal stamp goes through `finalizePriceSyncJob`, which
 * re-derives "still running" from the `tx.get` snapshot; a plain `merge()` would
 * let a dispatch finishing right after a cancel overwrite it with
 * `completed`/`failed` (root `CLAUDE.md` rule 7).
 */
export const envioPrecoMercadoLivreStatusSchema = z.enum([
  'running',
  'completed',
  'failed',
  'cancelled',
]);
export type EnvioPrecoMercadoLivreStatus = z.infer<typeof envioPrecoMercadoLivreStatusSchema>;

/** Named members of {@link envioPrecoMercadoLivreStatusSchema}. */
export const ENVIO_PRECO_MERCADO_LIVRE_STATUS = {
  running: 'running',
  completed: 'completed',
  failed: 'failed',
  cancelled: 'cancelled',
} as const satisfies Record<string, EnvioPrecoMercadoLivreStatus>;

/**
 * One planned price send, queued in `fila` at PLAN time and consumed by the
 * send step. `.passthrough()`: the fila round-trips through a schema parse on
 * every persisted checkpoint, so unknown keys a newer planner adds must
 * survive an older consumer's rewrite.
 */
export const envioPrecoFilaItemSchema = z
  .object({
    /**
     * `item`: PUT the price on the item itself (standalone listings, and
     * legacy/anchor sends where ML only accepts one uniform family price).
     * `variationItem`: PUT on a user-product variation item, priced from the
     * CHILD produto when `propagatePriceToChildren` is off.
     */
    kind: z.enum(['item', 'variationItem']),
    /** The ML item id the price is PUT on. */
    itemId: z.string().min(1),
    /** The family ANCHOR produto — the link writeback path segment. */
    produtoId: z.string().min(1),
    /** The child produto a `variationItem` draft was priced from; `null` for `item` drafts. */
    variacaoProdutoId: z.string().min(1).nullable().default(null),
    /** The link doc under the anchor to stamp after a successful send. */
    linkDocId: z.string().min(1),
    /** Reais, `roundReais`'d at PLAN time, sent verbatim by the send step. */
    preco: z.number(),
  })
  .passthrough();
export type EnvioPrecoFilaItem = z.infer<typeof envioPrecoFilaItemSchema>;

/** One contained per-item skip (`itemId` is `null` for plan-time skips with no listing). */
export const envioPrecoSkipSchema = z
  .object({
    itemId: z.string().nullable().default(null),
    produtoId: z.string().min(1),
    code: z.string().min(1),
    /**
     * Which link produced the skip. ⚠️ Without it a produto that skips `SEM_LINK`
     * under parent link A and under parent link B collapses to ONE row: the
     * plan-time skips are pushed from inside `for (const link of row.links)`,
     * so the pair `(produtoId, code)` is not unique. It is also part of the
     * report's row key, where the same collision would silently merge two rows.
     */
    linkDocId: z.string().nullable().default(null),
    /**
     * The listing's price BEFORE, when a gate got far enough to read it — null
     * for every plan-time skip, which never calls ML. Carried so the existing
     * "Ver detalhes" sample can show "de X para Y" like the manual push does.
     */
    precoAnterior: z.number().nullable().default(null),
  })
  .passthrough();
export type EnvioPrecoSkip = z.infer<typeof envioPrecoSkipSchema>;

/** One contained per-item failure — a skip plus the error that caused it. */
export const envioPrecoFailureSchema = envioPrecoSkipSchema.extend({
  error: z.string(),
});
export type EnvioPrecoFailure = z.infer<typeof envioPrecoFailureSchema>;

export const envioPrecoMercadoLivreSchema = z.object({
  /** The connected conta whose linked listings this job pushes prices to. */
  integracaoId: z.string().min(1),
  status: envioPrecoMercadoLivreStatusSchema,
  /**
   * The operator's explicit opt-in to price DECREASES — default OFF, in which
   * case a lower new price skips as `PRECO_ANTIGO_MAIOR`.
   */
  baixarPreco: z.boolean().default(false),
  /** The plan's keyset cursor over anchor produtos — `null` before the first page. */
  afterAnchorId: z.string().nullable().default(null),
  /**
   * Disambiguates the `null` cursor: `null` + `false` = planning not started,
   * `null` + `true` = every page planned. Closes the re-plan window a crash
   * between the final plan checkpoint and the `completed` flip would open.
   */
  planejamentoConcluido: z.boolean().default(false),
  /**
   * The plan's page boundaries still ahead of `afterAnchorId`: the id of the
   * last anchor of each page, in key order, read ONCE when the job plans its
   * first page (`precoPlan.lerMarcosDoPlano`). A plan page is then the CLOSED
   * id range `(afterAnchorId, marcosDoPlano[0]]`, and the job drops the first
   * boundary when that range is drained — so the list only shrinks.
   *
   * Why it exists: the anchors query has no plan that stops at its limit. A
   * page bounded only by its cursor fetches the DOCUMENT of every produto after
   * the cursor and sorts them (measured on staging, 2026-12-30), so a job of N
   * anchors fetched about N² / (2 × page) documents. A closed range fetches the
   * range.
   *
   * `null` = not read: a job that has not planned yet, or one checkpointed
   * before this field existed — that one keeps paging by its cursor alone.
   * `[]` = no boundary left: what remains after the cursor is the tail.
   *
   * ⚠️ Like `reconciliacaoForma` below, it must stay in this schema AND in the
   * job's checkpoint patch: the schema is a bare `z.object`, so an undeclared
   * key is stripped on every parse and the list would be read again on every
   * dispatch.
   */
  marcosDoPlano: z.array(z.string()).nullable().default(null),
  /**
   * The RECONCILIATION phase's keyset cursor (#1072) — the FULL document path
   * of the last link read in the form `reconciliacaoForma` names, `null` before
   * that form's first page.
   *
   * ⚠️ A path, not a doc id, and that is not a style choice: the phase pages a
   * COLLECTION GROUP, where `__name__` is the full path, so `startAfter` needs
   * a `DocumentReference` rebuilt from this value. The bare-id form
   * `afterAnchorId` uses is a root-collection affordance and does not transfer.
   */
  afterLinkPath: z.string().nullable().default(null),
  /**
   * Which stored `contaOuterRef` form the reconciliation is walking — an index
   * into `contaRefForms` (#1862). `afterLinkPath` is a cursor INSIDE this form:
   * the phase reads one form at a time with `==`, because an `in` over both
   * sorted the conta's whole remainder on every page.
   *
   * ⚠️ It must stay in this schema AND in the job's checkpoint patch: the schema
   * is a bare `z.object`, so a key it does not declare is stripped on every
   * parse, the index reads back as 0 after every handover, and the phase
   * re-walks form 0 until `PRECO_RECON_MAX_PAGES` cuts it — form 1 never read.
   *
   * A job checkpointed by the old `in` walk carries no index and resumes form 0
   * after that walk's merged cursor: every form-0 link up to that path was
   * already read, and form 1 restarts from its beginning — so the worst case is
   * a re-reported row, never a missed one.
   */
  reconciliacaoForma: z.number().int().nonnegative().default(0),
  /**
   * The reconciliation twin of `planejamentoConcluido` — its own flag rather
   * than a widened meaning for that one, so each stays single-purpose and an
   * in-flight job from before the deploy simply gains the phase.
   *
   * The phase runs only once the anchor plan is drained AND the fila is empty,
   * so prices move first on a job a human just clicked; the report lands at the
   * end. Consequence, and it is the accepted trade: a job that fails mid-drain
   * never produces one. The acceptance criterion is about what `completed`
   * means, and `completed` is exactly when it is guaranteed.
   */
  reconciliacaoConcluida: z.boolean().default(false),
  /**
   * At most one plan page's drafts — refilled only when empty, bounding the
   * doc size; drained per dispatch by the send step.
   */
  fila: z.array(envioPrecoFilaItemSchema).default([]),
  /** Total drafts produced by the plan step (informational). */
  planejados: z.number().int().default(0),
  /** Prices successfully PUT on ML (skip-if-equal sends do not count). */
  enviados: z.number().int().default(0),
  /** Total per-item skips (may exceed `skips.length` past the cap). */
  pulados: z.number().int().default(0),
  /**
   * Anúncios the plan could not have enumerated, found by the reconciliation
   * phase (#1072) — EXACT and uncapped, unlike the `skips` sample.
   *
   * ⚠️ A SUBSET of `pulados`, not a sibling: every finding goes through the
   * same `registerSkip` that increments `pulados`, deliberately, so the rows
   * ride the shared `skips` sample and the operator can read them. The counters
   * therefore OVERLAP — do not present them as a partition.
   *
   * What this one adds is exactness: the 200-row `skips` sample can be
   * exhausted by the plan phase alone, so on a drifted catalogue it is the only
   * number that still tells the truth about how much the job never looked at.
   */
  naoEnumerados: z.number().int().default(0),
  /** Live links the reconciliation phase inspected (observability). */
  linksReconciliados: z.number().int().default(0),
  /** Reconciliation pages walked — bounded by `PRECO_RECON_MAX_PAGES`. */
  reconciliacaoPaginas: z.number().int().default(0),
  /** Total per-item failures (may exceed `failures.length` past the cap). */
  falhas: z.number().int().default(0),
  /** 429 rate pauses taken so far (the consumer aborts past `PRICE_SYNC_MAX_PAUSES`). */
  pausas: z.number().int().default(0),
  /**
   * The first `PRICE_SYNC_SKIPS_CAP` skips, for the UI — CAPPED by the
   * consumer; the counters stay exact, these lists are samples.
   */
  skips: z.array(envioPrecoSkipSchema).default([]),
  /** The first `PRICE_SYNC_FAILURES_CAP` failures, for the UI (same cap rule). */
  failures: z.array(envioPrecoFailureSchema).default([]),
  /**
   * Rows written to the `relatorios` subcollection so far. Doubles as the shard
   * CURSOR: `floor(relatorioLinhas / RELATORIO_ENVIO_PRECO_SHARD_SIZE)` is the
   * shard a new row lands in, so it is a pure function of a value that only ever
   * advances on a committed checkpoint — which is what makes a retry recompute
   * the SAME shard index rather than drifting.
   *
   * ⚠️ An upper bound on distinct rows, not an exact count: a replay overwrites
   * an existing key while still incrementing this, so shards end up slightly
   * under {@link RELATORIO_ENVIO_PRECO_SHARD_SIZE}. Harmless — the exact count is
   * `Σ Object.keys(linhas).length`, computed at download.
   */
  relatorioLinhas: z.number().int().default(0),
  /** How many shard documents exist — what the download pages over. */
  relatorioShards: z.number().int().default(0),
  /**
   * The report covers the WHOLE run. Written true only on the `completed` flip,
   * i.e. fila drained AND `planejamentoConcluido` AND `reconciliacaoConcluida`.
   *
   * ⚠️ This is the CSV's completeness marker, and it is why a partial report
   * cannot read as a clean one — the same discipline as the NF-e report's totals
   * trailer and as `RECONCILIACAO_INCOMPLETA`. It also distinguishes "no report"
   * (a job written before this shipped: 0 shards, flag false) from "nothing was
   * planned" (0 shards, flag TRUE) — conflating those hands the operator a blank
   * file and the conclusion that the catalogue is clean.
   */
  relatorioCompleto: z.boolean().default(false),
  /**
   * Drafts still queued when the job stopped short. Written by every terminal
   * stamp that abandons a queue — the failure stamps and the operator's cancel —
   * so the CSV can say how much was never attempted, without flushing up to
   * `PLAN_PAGE_DRAFTS_CAP` `nao-tentado` rows to say it. It rides with exactly
   * one synthetic report row naming the cause (`JOB_INTERROMPIDO` /
   * `JOB_CANCELADO`): the count without the row reads as an unexplained
   * shortfall, and the row without the count cannot say how big it was.
   */
  filaRestante: z.number().int().default(0),
  /** The authed uid that clicked "Atualizar preços" (`null` when unknown). */
  startedBy: z.string().nullable().default(null),
  startedAt: millisSinceEpoch(),
  /**
   * Rewritten on every persisted checkpoint (plan page, drain, terminal).
   * A dispatch reuses one clock read across its checkpoints, so the value is
   * fresh, not strictly increasing per write — the staleness escape in
   * `startPriceSyncJob` only needs "recent enough", never monotonicity.
   */
  updatedAt: millisSinceEpoch(),
  finishedAt: millisSinceEpoch().nullable().default(null),
  /** Set only on `status: 'failed'` — the error that exhausted the retries. */
  erro: z.string().nullable().default(null),
  /**
   * TTL expiry (`./shared/ttl`): stamped once, at creation, 180 days after the
   * run starts; its report shards a week later. The TTL deletes the two in no
   * guaranteed order, so it is the history route — hiding a run once this has
   * passed — that keeps a truncated CSV off the list, not the margin. Absent on
   * runs created before the policy: those are kept.
   */
  expiraEm: ttlExpiry().nullable().optional(),
});
export type EnvioPrecoMercadoLivre = z.infer<typeof envioPrecoMercadoLivreSchema>;
