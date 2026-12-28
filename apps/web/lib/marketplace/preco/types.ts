import type { IntegracaoTipo } from '@delfrance/schemas';

import type { PushDeps, PushIntegracao, PushOutcome, PushRowBase } from '../push/types';

/**
 * The marketplace price-push contract (#804) — the port of the legacy
 * per-channel `switch` inside `EnviarPrecoDialog`
 * (`.old/lib/produtos/pages/produtoTableView.dart:531-1000`), which dispatched
 * one produto's price to Mercado Livre / Shopee / Loja Integrada / Amazon /
 * Magalu in turn.
 *
 * Deliberately channel-NEUTRAL. Every channel backend answers
 * `POST /api/marketplace/<canal>/enviar-precos` with the same envelope, so this
 * layer never learns which marketplace replied. See `README.md` for what adding
 * a second channel costs.
 */

/** How one listing ended up. Mirrors the backend's `PushPrecoOutcome`. */
export type PricePushOutcome = PushOutcome;

/**
 * One listing's outcome, as the dialog renders it.
 *
 * ⚠️ The unit is the LISTING, not the produto — same reason as the stock side
 * (#781): a produto can carry several live anúncios on ONE conta, and a
 * produto-scoped row would hide all but the first.
 */
export interface PricePushRow extends PushRowBase {
  /** The price actually sent; null when nothing was sent. */
  preco: number | null;
  /** What the listing carried before, when the run got far enough to read it. */
  precoAnterior: number | null;
  /**
   * DISPLAY ONLY — which variation a per-MODEL row is about (its SKU, else its
   * name). Shopee prices one row per model, all naming the same anchor and
   * anúncio, so without it five models of one listing read identically. Mercado
   * Livre never sets it; `detalheLinhaPreco` prints it only when non-empty.
   */
  variacao?: string | null;
  /**
   * On a QUEUED row whose send's result can be asked for later: where it will be.
   * Loja Integrada's alone today (`lib/loja-integrada/resultadoPreco.ts`).
   */
  chaveResultado?: string | null;
}

/** What one channel's push returned, already flattened into display rows. */
export interface PricePushChannelResult {
  rows: PricePushRow[];
  /** ISO-8601 when the channel rate-limited us; the rest was not attempted. */
  pausadoAte: string | null;
}

/** The account a push targets, resolved by the orchestrator before dispatch. */
export type PricePushIntegracao = PushIntegracao;

/** Clients a provider may reach for. Shared with the stock push. */
export type PricePushDeps = PushDeps;

export interface PricePushInput {
  integracao: PricePushIntegracao;
  /**
   * Family anchors or variation children. Every registered channel's backend
   * resolves a child one `paiId` hop to its anchor, and its rows name the ANCHOR
   * — except Loja Integrada's, where a child is its own listing: a selected child
   * is its own target, and the rows name the CHILD.
   */
  produtoIds: readonly string[];
  /** Names for the report, so a skip row can still say which produto it was. */
  nomePorProdutoId: ReadonlyMap<string, string>;
  /**
   * Allow the send to LOWER a listing's price. The produtos table's dialog
   * starts it OFF, like the account-wide jobs: one tick governs every channel of
   * the run, so lowering a price is always asked for.
   */
  baixarPreco: boolean;
  /**
   * Send even when the produto is `publicado: false` (oculto) in the ERP.
   *
   * ⚠️ Defaults ON in the dialog, and the backend treats an ABSENT value as
   * true — the inverse of `baixarPreco`. `publicado` is an ERP catalogue flag,
   * not a statement about the anúncio, and refusing on it left ML advertising a
   * stale price on a live listing. Unticked, those produtos come back as
   * `NAO_PUBLICADO` skip rows.
   *
   * A Mercado Livre rung: Shopee's, Amazon's and Loja Integrada's providers
   * ignore it.
   */
  incluirNaoPublicados: boolean;
  deps: PricePushDeps;
  /** Aborted when the operator cancels; providers forward it to `fetch`. */
  signal?: AbortSignal;
}

/**
 * One channel's price-push implementation. Registered by the `tipos` it claims;
 * a tipo may be claimed by exactly one provider (the registry throws at module
 * load otherwise).
 */
export interface PricePushProvider {
  readonly tipos: readonly IntegracaoTipo[];
  enviarPreco(input: PricePushInput): Promise<PricePushChannelResult>;
}
