/**
 * The per-listing price SENDER — gates (1)-(8) of the ladder `precoSync.ts`
 * documents, lifted out of `processPriceSyncJob`'s drain loop so a second
 * caller can share it verbatim.
 *
 * Why it is its own module: the manual produto-scoped push (#804 S6) has to
 * send the same way the bulk job does, and a second implementation would be a
 * second place for the sent price to drift — exactly the reasoning
 * `estoqueManual.ts` gives for driving `processStockSendTask` verbatim rather
 * than writing an inline PUT. Everything that judges or mutates ONE listing
 * lives here; everything about a JOB (the checkpoint doc, the fila cursor, the
 * capped skip/failure lists, the re-enqueue) stays in `precoSync.ts`.
 *
 * ⚠️ This module must never import from `precoSync.ts` — that would close an
 * import cycle. `PriceSyncApi` therefore lives here and `precoSync.ts`
 * re-exports it under its original name.
 *
 * The gates, in order, with what each one decides. This list is the canonical
 * one — `precoSync.ts` documents the JOB and points here for the ladder, so do
 * not re-add a back-reference to it: the rationale lives with the code.
 *
 *  (0) the price valve (`precoValvula.ts`), BEFORE any ML call: `off` skips
 *      `PRECO_DESLIGADO` (a backstop — both routes and the job refuse earlier),
 *      and `on` skips every draft its canary list does not admit
 *      `FORA_DO_CANARIO`. `dry-run` passes through to gate (4b);
 *  (1) fresh `GET /items/{id}` — a 429 asks the caller to pause, another 4xx
 *      records a `GET_PRODUTO_ERROR` failure, a dead credential stops the whole
 *      run, and 5xx/network RETHROW so the caller's own retry mechanism sees
 *      them (the Cloud Tasks queue for the job; nothing for a synchronous
 *      request, which is why the manual push reports them itself);
 *  (2) skip-if-equal (`PRECO_ANTIGO_IGUAL`) — also what makes a replayed send
 *      idempotent after a crash between the PUT and the checkpoint;
 *  (3) fresh status gate (`podeEnviarPreco`: `CLOSED` / `FORBIDDEN` /
 *      `STATUS_<x>`) plus the mid-migration tag skip (`AGUARDANDO_MIGRACAO`);
 *  (3b) promotion gate: a listing with a LIVE discount (`EM_PROMOCAO`, see
 *      `emPromocaoAtiva`) or ML's free-shipping price discount tag
 *      (`DESCONTO_NO_FRETE`) is never written — ML ends either one on a price
 *      change, silently, behind a 200;
 *  (4) decrease guard (`PRECO_ANTIGO_MAIOR`) unless the caller allows it: no
 *      price the write would replace — the item's, or any fresh legacy
 *      variation's — may go down;
 *  (4b) max-decrease guard: a DROP larger than the valve's `variacaoMaxPct` on
 *      ANY current price the write would replace is refused `VARIACAO_SUSPEITA`
 *      (a rise has no limit), and a listing with no readable current price
 *      `PRECO_ATUAL_DESCONHECIDO` — without one a rise cannot be told from a drop;
 *      then, in `dry-run`, the decision ends here as `SIMULADO` (would send);
 *  (5) build the PRICE-ONLY body (per-variation for legacy `variations[]`);
 *  (6) `PUT /items/{id}` — `PRECO_NAO_MODIFICAVEL` is a terminal skip with NO
 *      link stamp, another deterministic 4xx is an `UPDATE_PRECO_ERROR` failure
 *      WITH the link stamped `estado 'E'`, and the pause / stop / rethrow arms
 *      are the same classes as (1);
 *  (7) verify the echoed price (`PRECO_NAO_ATUALIZADO` on mismatch, and
 *      deliberately no link stamp — the PUT was accepted, the listing is fine);
 *  (8) success writeback onto the link doc — everything except
 *      `ultimaModificacao` is for `item` drafts ONLY: the fresh status pair,
 *      `precoPublicado`, and the gated `moderacoes` clear. A `variationItem`
 *      draft writes `ultimaModificacao` alone. Two different reasons — sibling
 *      drafts share the parent link doc so `precoPublicado` would flip-flop, and
 *      `resp` describes a MEMBER while `linkDocId` names the FAMILY, so its
 *      status is not the family's to publish (#1252).
 *
 * Gate (9), the per-item checkpoint, belongs to the caller: the manual push has
 * no job document to checkpoint into.
 *
 * Every outcome — every rung above, both surfaces — writes ONE structured log
 * line, `[mercado-livre] preco: decisao`, carrying the target and current
 * prices and the move in percent. That line is how a dry run is read back, and
 * how a live run is audited without opening each job's report.
 */
import type { Firestore } from 'firebase-admin/firestore';
// The SUBPATH, never the package root — the root pulls the Functions runtime
// into the App Hosting bundle (see the webhook route's `logDelivery`).
import { logger } from 'firebase-functions/logger';
import { roundReais } from '@delfrance/core/money';
import {
  ESTADO_PUBLICACAO_ML,
  type EnvioPrecoFilaItem,
  precisaConsultarModeracao,
} from '@delfrance/schemas';
import {
  type MlItem,
  MercadoLivreHttpError,
  MercadoLivreReauthRequiredError,
  estadoFromMlStatus,
  UPTIN_PENDING_TAG,
} from '@delfrance/integrations-mercado-livre';
import { produtoMercadoLivreLinkCollection } from '@delfrance/data/admin/collections';

import { podeEnviarPreco } from './precoPlan';
import {
  MODO_PRECO,
  type ValvulaPreco,
  avaliarVariacao,
  canarioAdmite,
  variacaoPct,
} from './precoValvula';
import { falhaPatch } from '../core/publishFalhas';
import { updateListingUnlessMigrating } from '../anuncios/updateListingDuringUptin';

/** The minimal ML API surface a price send needs (injectable for tests). */
export interface PriceSyncApi {
  getItem(id: string): Promise<MlItem>;
  updateItem(id: string, payload: Record<string, unknown>): Promise<MlItem>;
}

export interface PrecoDraftSendOpts {
  /** ONE clock read per dispatch/request — every persisted stamp reuses it. */
  nowMs: number;
  /** The run's explicit opt-in to price DECREASES (gate 4). */
  baixarPreco: boolean;
  /**
   * The valve as the CALLER read it — once per dispatch or request, so one run
   * never mixes two modes mid-batch. Required on purpose: a caller that forgot
   * it must not compile, because the safe default is not this module's to pick.
   */
  valvula: ValvulaPreco;
  /** Which surface is sending — the decision log's correlation fields. */
  origem: { superficie: 'job' | 'manual'; jobId: string | null };
}

/**
 * What one draft did. Deterministic and exhaustive — the caller decides how to
 * record it (job counters, or an operator-facing report row).
 *
 * `precoAtual` rides along on every terminal branch that read the listing: the
 * manual push renders "de R$ 40,00 para R$ 50,00", which the bulk job's capped
 * skip list has no room for. The job ignores it.
 */
export type PrecoDraftOutcome =
  | { kind: 'enviado'; preco: number; precoAtual: number | null; variacoes: number | null }
  /**
   * `preco` rides only the skips whose point IS the price that was not sent —
   * `SIMULADO` (the dry run's "would send") and the max-decrease guard's two
   * codes — so a report row can say "de X para Y" for them.
   */
  | { kind: 'pulado'; code: string; precoAtual: number | null; preco?: number }
  | { kind: 'falha'; code: string; error: string; precoAtual: number | null }
  /** ML rate-limited the conta. The draft is NOT consumed — the caller retries it. */
  | { kind: 'pausa'; err: MercadoLivreHttpError }
  /** Every remaining draft would fail identically (a dead credential). */
  | { kind: 'fatal'; erro: string };

/** The listing's CURRENT normal price — `base_price` (promo-independent) first,
 * the same `base_price ?? price` read the import uses; non-positive/absent → null. */
export function currentListingPrice(item: MlItem): number | null {
  const raw = item.base_price ?? item.price;
  return typeof raw === 'number' && Number.isFinite(raw) && raw > 0 ? roundReais(raw) : null;
}

/** One raw price field carries the sent preco (numeric + `roundReais`-equal). */
function priceFieldMatches(raw: unknown, preco: number): boolean {
  return typeof raw === 'number' && Number.isFinite(raw) && roundReais(raw) === preco;
}

/** One fresh/echoed variation entry already carries the sent preco — the ONE
 * predicate shared by gate 2's variations-aware skip and gate 7's
 * variations-body verifier. */
function variationAtPreco(v: { price?: number | null }, preco: number): boolean {
  return priceFieldMatches(v.price, preco);
}

/** Gate 7, single-price body: read the SAME promo-independent field order gate
 * 2 uses (`base_price ?? price`), then accept a match on EITHER field — an
 * active ML promotion legitimately makes the echoed `price` differ from the
 * standard price, so only both fields missing the sent preco is a failure. */
function verifyItemPrice(resp: MlItem, preco: number): boolean {
  return priceFieldMatches(resp.base_price, preco) || priceFieldMatches(resp.price, preco);
}

/** Gate 7, variations body: EVERY echoed variation must carry the new price;
 * ML sometimes omits `variations` on the PUT echo — fall back to item-level. */
function verifyVariationsPrice(resp: MlItem, preco: number): boolean {
  const vars = resp.variations ?? [];
  if (vars.length === 0) return verifyItemPrice(resp, preco);
  return vars.every((v) => variationAtPreco(v, preco));
}

/** ML's price-automation rejection — a 400 whose body is
 * `{ "error": "item.price.not_modifiable", ... }`. `MercadoLivreHttpError.body`
 * is the parsed JSON when the response was JSON and the raw text otherwise, so
 * narrow defensively before reading `error`. */
function isPriceNotModifiable(body: unknown): boolean {
  return (
    body != null &&
    typeof body === 'object' &&
    !Array.isArray(body) &&
    (body as Record<string, unknown>).error === 'item.price.not_modifiable'
  );
}

/** The codes the valve, the promotion gate and the max-decrease guard add. */
export const CODIGO_PRECO_VALVULA = {
  desligado: 'PRECO_DESLIGADO',
  foraDoCanario: 'FORA_DO_CANARIO',
  simulado: 'SIMULADO',
  variacaoSuspeita: 'VARIACAO_SUSPEITA',
  precoAtualDesconhecido: 'PRECO_ATUAL_DESCONHECIDO',
  emPromocao: 'EM_PROMOCAO',
  descontoNoFrete: 'DESCONTO_NO_FRETE',
} as const;

/** ML's tag for its free-shipping price discount — a price change forfeits it. */
export const TAG_DESCONTO_NO_FRETE = 'shipping_discount_item';

/**
 * Is a discount LIVE on this listing right now? ML's item carries the
 * undiscounted price in `original_price` only while a discount runs (and
 * `null` otherwise — measured on production listings 2026-12-18), and an older
 * shape put the regular price in `base_price` above a promotional `price`.
 * Either one above `price` means a promotion would be touched.
 *
 * ⚠️ A floor, not a census: ML has announced it will retire `price`,
 * `base_price` and `original_price` from `/items` (no date). Once
 * `original_price` stops arriving this returns false for every listing, and the
 * gate goes quiet rather than loud — `GET /items/{id}/prices` (`type:
 * promotion`) is the replacement read, at one extra call per listing.
 */
export function emPromocaoAtiva(item: MlItem): boolean {
  const preco = item.price;
  if (typeof preco !== 'number' || !Number.isFinite(preco) || preco <= 0) return false;
  const original = (item as { original_price?: unknown }).original_price;
  const acima = (v: unknown): boolean =>
    typeof v === 'number' && Number.isFinite(v) && roundReais(v) > roundReais(preco);
  return acima(original) || acima(item.base_price);
}

/**
 * Run one draft through the ladder. Never throws for a per-listing outcome —
 * only 5xx/network/unclassified errors propagate, so the caller's own retry
 * mechanism (the Cloud Tasks queue, or the manual push's bounded ladder) sees
 * them. Every outcome it does return is logged once (module doc).
 */
export async function enviarPrecoDraft(
  db: Firestore,
  draft: EnvioPrecoFilaItem,
  api: PriceSyncApi,
  opts: PrecoDraftSendOpts,
): Promise<PrecoDraftOutcome> {
  const outcome = await decidirEEnviar(db, draft, api, opts);
  registrarDecisao(draft, outcome, opts);
  return outcome;
}

/**
 * The decision log line. One per outcome, structured (`jsonPayload`), so a run
 * reads back with one Cloud Logging filter: `jsonPayload.message="[mercado-livre]
 * preco: decisao"`. WARNING for what needs a human — a refusal by the
 * max-decrease guard, a failure, a pause, a dead credential; INFO otherwise.
 */
function registrarDecisao(
  draft: EnvioPrecoFilaItem,
  outcome: PrecoDraftOutcome,
  opts: PrecoDraftSendOpts,
): void {
  const precoAtual = 'precoAtual' in outcome ? outcome.precoAtual : null;
  const codigo =
    outcome.kind === 'pulado' || outcome.kind === 'falha'
      ? outcome.code
      : outcome.kind === 'pausa'
        ? 'CONTA_PAUSADA'
        : outcome.kind === 'fatal'
          ? 'REAUTH'
          : null;
  const campos = {
    superficie: opts.origem.superficie,
    jobId: opts.origem.jobId,
    modo: opts.valvula.modo,
    resultado: outcome.kind,
    codigo,
    itemId: draft.itemId,
    kind: draft.kind,
    produtoId: draft.produtoId,
    variacaoProdutoId: draft.variacaoProdutoId,
    preco: draft.preco,
    precoAtual,
    variacaoPct: precoAtual != null && precoAtual > 0 ? variacaoPct(precoAtual, draft.preco) : null,
    baixarPreco: opts.baixarPreco,
    variacaoMaxPct: opts.valvula.variacaoMaxPct,
  };
  const precisaDeHumano =
    outcome.kind === 'falha' ||
    outcome.kind === 'pausa' ||
    outcome.kind === 'fatal' ||
    codigo === CODIGO_PRECO_VALVULA.variacaoSuspeita ||
    codigo === CODIGO_PRECO_VALVULA.precoAtualDesconhecido;
  if (precisaDeHumano) logger.warn('[mercado-livre] preco: decisao', campos);
  else logger.info('[mercado-livre] preco: decisao', campos);
}

async function decidirEEnviar(
  db: Firestore,
  draft: EnvioPrecoFilaItem,
  api: PriceSyncApi,
  opts: PrecoDraftSendOpts,
): Promise<PrecoDraftOutcome> {
  const { nowMs, baixarPreco, valvula } = opts;

  // ---- (0) The valve, before any ML call. `off` is a backstop (both routes
  // and the job refuse earlier); a canary miss costs nothing but this line.
  if (valvula.modo === MODO_PRECO.off) {
    return { kind: 'pulado', code: CODIGO_PRECO_VALVULA.desligado, precoAtual: null };
  }
  if (valvula.modo === MODO_PRECO.on && !canarioAdmite(valvula.canario, draft)) {
    return { kind: 'pulado', code: CODIGO_PRECO_VALVULA.foraDoCanario, precoAtual: null };
  }

  // ---- (1) Fresh GET — the skip/decrease/status gates below must judge the
  // listing as it is NOW, not as it was at plan time.
  let item: MlItem;
  try {
    item = await api.getItem(draft.itemId);
  } catch (err) {
    if (err instanceof MercadoLivreReauthRequiredError) {
      // A dead credential fails every remaining item identically —
      // reconnecting the conta is a human action, so stop the whole run.
      return { kind: 'fatal', erro: 'credencial do Mercado Livre expirada — reconecte a conta' };
    }
    if (err instanceof MercadoLivreHttpError) {
      if (err.status === 429) return { kind: 'pausa', err };
      if (err.status >= 400 && err.status < 500) {
        // Deterministic (404 gone, 403…) — record and move on.
        return { kind: 'falha', code: 'GET_PRODUTO_ERROR', error: err.message, precoAtual: null };
      }
      throw err; // 5xx — transient, the caller retries
    }
    throw err; // network / validation / anything unclassified — the caller retries
  }

  // The FRESH variation ids an `item` draft would PUT through (gate 5's legacy
  // variations body) — also gate 2's equality source: on a legacy variations
  // listing the item-level price is not authoritative, so the skip must judge
  // every variation. `variationItem` drafts PUT on their own MLB item and never
  // carry a variations body.
  const freshVariations =
    draft.kind === 'item' ? (item.variations ?? []).filter((v) => v.id != null) : [];

  // ---- (2) Skip-if-equal: the listing already carries this price. With
  // variations, EVERY one must already sit at the target price — one drifted
  // variation must still be corrected by the PUT.
  const current = currentListingPrice(item);
  const alreadyEqual =
    freshVariations.length > 0
      ? freshVariations.every((v) => variationAtPreco(v, draft.preco))
      : current != null && current === draft.preco;
  if (alreadyEqual) {
    return { kind: 'pulado', code: 'PRECO_ANTIGO_IGUAL', precoAtual: current };
  }

  // ---- (3) Fresh status gate + the pending migration tag.
  const gate = podeEnviarPreco(item.status, item.sub_status);
  if (!gate.ok) {
    return { kind: 'pulado', code: gate.code, precoAtual: current };
  }
  if (item.tags?.includes(UPTIN_PENDING_TAG)) {
    return { kind: 'pulado', code: 'AGUARDANDO_MIGRACAO', precoAtual: current };
  }
  if (freshVariations.length > 0) {
    const link = await produtoMercadoLivreLinkCollection
      .docRef(db, { produtoId: draft.produtoId }, draft.linkDocId)
      .get();
    if (link.data()?.estado === ESTADO_PUBLICACAO_ML.aguardandoMigracao) {
      return { kind: 'pulado', code: 'AGUARDANDO_MIGRACAO', precoAtual: current };
    }
  }

  // ---- (3b) Promotion gate. ML's docs (read 2026-12-18): a price INCREASE
  // removes the item from a PRICE_DISCOUNT, a co-funded MARKETPLACE_CAMPAIGN, a
  // VOLUME or a PIX campaign — for the campaigns with no way back in — and a
  // decrease below the offer price deletes the promotion; changing the price at
  // all forfeits ML's free-shipping price discount (`shipping_discount_item`).
  // None of that is an error: the PUT answers 200 and the promotion is gone. So a
  // listing that is visibly in one is left alone and reported, and the operator
  // decides on ML's side. Read from the GET we already hold — no extra call.
  if (emPromocaoAtiva(item)) {
    return { kind: 'pulado', code: CODIGO_PRECO_VALVULA.emPromocao, precoAtual: current };
  }
  if (item.tags?.includes(TAG_DESCONTO_NO_FRETE)) {
    return { kind: 'pulado', code: CODIGO_PRECO_VALVULA.descontoNoFrete, precoAtual: current };
  }

  // EVERY price this write would replace: the item's own, plus each fresh legacy
  // variation's — a uniform `variations[]` body moves them all. Gates (4) and
  // (4b) both judge this list, never the item-level price alone: that one can sit
  // at or below the target while a variation above it is about to be lowered.
  const referencias = [
    ...(current != null ? [current] : []),
    ...freshVariations
      .map((v) => v.price)
      .filter((p): p is number => typeof p === 'number' && Number.isFinite(p) && p > 0)
      .map((p) => roundReais(p)),
  ];

  // ---- (4) Decrease guard: never lower ANY of those prices unless the run
  // explicitly allowed it.
  if (!baixarPreco && referencias.some((atual) => draft.preco < atual)) {
    return { kind: 'pulado', code: 'PRECO_ANTIGO_MAIOR', precoAtual: current };
  }

  // ---- (4b) Max-decrease guard: even with the opt-in, no price may fall by more
  // than the bound. A rise of any size passes.
  const variacao = avaliarVariacao(referencias, draft.preco, valvula.variacaoMaxPct);
  if (!variacao.ok) {
    return { kind: 'pulado', code: variacao.code, precoAtual: current, preco: draft.preco };
  }

  // The dry run ends here: everything above decided this listing WOULD be
  // written. Nothing below — no PUT, no link writeback — runs.
  if (valvula.modo === MODO_PRECO.dryRun) {
    return {
      kind: 'pulado',
      code: CODIGO_PRECO_VALVULA.simulado,
      precoAtual: current,
      preco: draft.preco,
    };
  }

  // ---- (5) The price-only body — NEVER any other field (the 2026-03-18 hazard
  // in precoSync.ts's module doc: a price bundled with other fields is silently
  // ignored on automation-active items; price-only keeps the failure a loud 400
  // that gate 6 maps to PRECO_NAO_MODIFICAVEL).
  let body: Record<string, unknown>;
  let sentVariations = false;
  if (freshVariations.length > 0) {
    // Legacy model: a listing with variations only accepts its (uniform) price
    // through the variations array — one entry per FRESH variation id (stored
    // ids could miss a variation added since the last import).
    sentVariations = true;
    body = { variations: freshVariations.map((v) => ({ id: v.id, price: draft.preco })) };
  } else {
    // UP model (`variationItem`: the variation IS its own MLB item) and
    // variation-less listings — plain item-level price.
    body = { price: draft.preco };
  }

  // ---- (6) The ONE PUT this draft exists for.
  let resp: MlItem;
  try {
    resp = await api.updateItem(draft.itemId, body);
  } catch (err) {
    if (err instanceof MercadoLivreReauthRequiredError) {
      return { kind: 'fatal', erro: 'credencial do Mercado Livre expirada — reconecte a conta' };
    }
    if (err instanceof MercadoLivreHttpError) {
      if (err.status === 429) return { kind: 'pausa', err };
      if (err.status === 400 && isPriceNotModifiable(err.body)) {
        // The seller opted this item into ML's OWN price automation — our price
        // is rejected by design and the listing is healthy. Terminal SKIP, and
        // deliberately NO link stamp: `estado 'E'` would misreport a live
        // listing as broken.
        return { kind: 'pulado', code: 'PRECO_NAO_MODIFICAVEL', precoAtual: current };
      }
      if (err.status >= 400 && err.status < 500) {
        // Deterministic rejection — stamp the link exactly like
        // estoqueSend/publish do, record the failure, move on. `mergeIfExists`:
        // the draft's target was planned earlier in the run, so the link may
        // already be gone — never upsert a ghost.
        await updateListingUnlessMigrating(
          db,
          {
            produtoId: draft.produtoId,
            linkDocId: draft.linkDocId,
            ...(draft.kind === 'item' ? { itemId: draft.itemId } : {}),
          },
          { estado: 'E', ...falhaPatch(err, err.message, 'item'), ultimaModificacao: nowMs },
        );
        return {
          kind: 'falha',
          code: 'UPDATE_PRECO_ERROR',
          error: err.message,
          precoAtual: current,
        };
      }
      throw err; // 5xx — transient, the caller retries
    }
    throw err; // network / anything unclassified — the caller retries
  }

  // ---- (7) Verify the echo actually carries the new price (the silent-ignore
  // hazard's cousin: a 200 whose price did not stick). NO link stamp: the PUT
  // was accepted and the listing is healthy — `estado 'E'` would misreport it;
  // the failure row carries the diagnosis.
  const verified = sentVariations
    ? verifyVariationsPrice(resp, draft.preco)
    : verifyItemPrice(resp, draft.preco);
  if (!verified) {
    return {
      kind: 'falha',
      code: 'PRECO_NAO_ATUALIZADO',
      error: `resposta do Mercado Livre não confirmou o preço ${draft.preco}`,
      precoAtual: current,
    };
  }

  // ---- (8) Success writeback (estoqueSend's status-writeback shape).
  //
  // ⚠️ A `variationItem` draft writes NEITHER status NOR `precoPublicado`, and
  // the two omissions have different reasons.
  //
  // `precoPublicado` because sibling `variationItem` drafts all share the PARENT
  // link doc, and with `propagatePriceToChildren: false` a per-child stamp would
  // flip-flop to whichever child was sent last.
  //
  // The status pair because `resp` describes ONE MEMBER (`draft.itemId` is
  // `varLink.itemId`) while `draft.linkDocId` names the FAMILY's parent link —
  // so stamping it publishes one member's lifecycle as the family's. This is the
  // same one-member-speaks-for-the-family over-reach `estoqueSend` guards with
  // `ehMembro`, and until #1252 this path did it unguarded: a member coming back
  // `paused` or `under_review` on an otherwise accepted PUT wrote that to the
  // parent, where `estado` feeds `linkHasLiveListing` → `integracoesComProduto`,
  // the anchor pre-filter BOTH sweeps open with. One member could silently drop
  // a produto whose siblings were still selling.
  //
  // ⚠️ The two senders now agree ON THIS GATE. Do not "restore" the status write
  // here without also changing `estoqueSend.ts` — a family's status has exactly
  // one writer per path, and the `items` webhook's fold is the one that spans
  // members.
  //
  // ⚠️ They still diverge on the FAILURE direction, and that is not fixed here:
  // gate (6) above stamps `estado: 'E'` on the parent for a deterministic 4xx on
  // a member's PUT, where `estoqueSend`'s terminal branch routes a member through
  // `applyMemberStatusAndFold`. Both latch the family at `'E'`, which
  // `apps/mercado-livre/CLAUDE.md` records as a deliberate, loud, self-clearing
  // residual — so it is consistent enough to leave, but it is a real asymmetry
  // and "the senders agree" must not be read as covering it.
  const ehMembro = draft.kind === 'variationItem';
  const writeback: Record<string, unknown> = { ultimaModificacao: nowMs };
  if (!ehMembro) {
    writeback.estado = estadoFromMlStatus(resp.status, resp.sub_status ?? null);
    writeback.status = resp.status ?? null;
    writeback.sub_status = resp.sub_status ?? [];
    writeback.precoPublicado = draft.preco;
    // #1252, free: the gate is pure, so ML's own answer on the response we
    // already hold settles it with no `/moderations` call. Omitted on the other
    // arm — `mergeIfExists` is `update()`-backed, so an absent key leaves the
    // stored reason standing rather than recording a verdict we never asked for.
    if (!precisaConsultarModeracao(resp.status, resp.sub_status)) writeback.moderacoes = [];
  }
  // `mergeIfExists` — same reason as the failure stamp above.
  await updateListingUnlessMigrating(
    db,
    {
      produtoId: draft.produtoId,
      linkDocId: draft.linkDocId,
      ...(ehMembro ? {} : { itemId: draft.itemId }),
    },
    writeback,
  );

  return {
    kind: 'enviado',
    preco: draft.preco,
    precoAtual: current,
    variacoes: sentVariations ? freshVariations.length : null,
  };
}
