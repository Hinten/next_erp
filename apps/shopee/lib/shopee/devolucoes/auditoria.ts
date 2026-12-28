/**
 * "Auditar devolução no marketplace" — the Shopee VERDICT BUILDER: given what
 * one check read from Shopee, answer the two questions about the ORIGIN sale —
 * were return fees charged, and did the return count against the shop's
 * metrics — as a {@link ResultadoConferenciaAuditoria}, which the shared server
 * core (`@delfrance/data/admin/auditoria-devolucao`) folds and stores.
 *
 * PURE and total: no clock (the caller hands `agoraUs` in), no network, no
 * Firestore. The I/O half — which reads, in which order, the per-run metric
 * cache — is `leitorAuditoria.ts`; it hands this module every read as a
 * {@link Leitura}, so a failed read reaches the verdict as DATA and never as a
 * throw.
 *
 * ## Three-valued honesty (the contract of `auditoriaDevolucao.ts`)
 *
 * A failure to READ never becomes a negative verdict. Permission ⇒
 * `desconhecido` + `sem-permissao-faturamento` (fees) / `sem-permissao-metricas`
 * (reputation); a transient or unclassified channel failure ⇒ `desconhecido` +
 * `erro-do-canal`, which the fold re-checks; a dead conta ⇒ the whole audit is
 * `indisponivel` (`conta-desconectada`). And ABSENCE of evidence is `pendente`
 * or `desconhecido`, never `nenhuma` / `naoAfetada`, unless Shopee positively
 * says so.
 *
 * ## Fees (`tarifas`) — from the SINGLE-order escrow
 *
 * The question `tarifas` answers is the operator's: "what did Shopee charge me
 * on this returned sale, and what did it give back?". So `itens` holds TWO
 * kinds of money, told apart by `fonte` ({@link FONTE_TARIFA_SHOPEE}):
 *
 * **(a) charges the RETURN caused** — `fonte: 'escrow'`, from
 * `get_escrow_detail` (never the batch, which lacks these fields):
 *
 * - `reverse_shipping_fee` NET of `rsf_seller_protection_fee_claim_amount` — the
 *   return shipping the seller-protection programme did not cover;
 * - `final_return_to_seller_shipping_fee` — a failed delivery's way back;
 * - `return_handling_fee` and `overseas_return_service_fee` — top-level fields;
 * - every RETURN-RELATED `order_adjustment` row ({@link ajusteEhDaDevolucao}):
 *   a negative amount is a charge (`itens`), a positive one a credit back to the
 *   seller (`estornadas`). "Return Handling Fee deduction" exists since
 *   2026-12-03; "Return Refund deduction" too — but those are the BUYER'S refund,
 *   not a charge: their NET is read like `seller_return_refund`, and only a net
 *   credit is listed ({@link TarifasDoEscrow.reembolsoPorAjusteCentavos}).
 *
 * **(b) sale fees Shopee did NOT give back** — `fonte: 'venda-nao-estornada'`:
 * every SELLER-side fee field of `order_income` ({@link TAXAS_DA_VENDA_SHOPEE})
 * still non-zero once a FULL return's money is final. Evaluated ONLY when all
 * of these hold, else (b) is simply absent:
 *
 * - the money is final (the ladder below reaches `cobradas` / `nenhuma`);
 * - the refund already hit the escrow (`seller_return_refund` non-zero, or debited
 *   as a "Return Refund deduction" adjustment) — an
 *   `ACCEPTED` return that promises a refund while the escrow does not carry
 *   one yet keeps the whole half `pendente` (see the ladder), so (b) is never
 *   skipped for a refund that is merely late;
 * - every return read says `is_partial_quantity_return: false` — on a PARTIAL
 *   return the fees of the kept units are legitimately the sale's, and nothing
 *   on the wire attributes the remaining fees between the two, so (b) is never
 *   guessed; when the flag is ABSENT the half can no longer claim `nenhuma`;
 * - no return says `is_refund_amount_adjusted: true` — after a REDUCED refund the
 *   seller kept part of the sale, and its fees with it. Nothing says how much, so
 *   there `nenhuma` is not claimed either.
 *
 * Plus a cross-check, run on EVERY final reading (full, partial, unreadable
 * flag, no refund): a NEGATIVE escrow is money the seller still owes on this
 * sale, and it must be explained by the itemised charges; a shortfall is listed
 * as its own item, `CODIGO_TARIFA_SHOPEE.escrowNegativoNaoExplicado`, rather
 * than hidden — on a partial return that residual is the only trace of the
 * un-attributable sale fees, and it is labelled as unexplained, never as (b).
 * Against `escrow_amount_after_adjustment` the explanation is Σ itens −
 * Σ estornadas − the (signed) adjustments that are not the return's; when only
 * `escrow_amount` came (it EXCLUDES every adjustment) the adjustment rows are
 * left out of both sides.
 *
 * ⚠️ What the REAL BR responses showed (2026-12, read-only captures of three
 * returned orders — two settled, one in progress):
 *
 * - on a settled full return `commission_fee`, `service_fee` and
 *   `seller_transaction_fee` read `0` (Shopee GAVE them back), the return fields
 *   (`reverse_shipping_fee`, `final_return_to_seller_shipping_fee`,
 *   `return_handling_fee`, `total_adjustment_amount`) all read `0`, there is NO
 *   `order_adjustment` key at all, `seller_return_refund` is minus the price,
 *   and `escrow_amount` is NEGATIVE — exactly
 *   `ads_escrow_top_up_fee_or_technical_support_fee` +
 *   `shipping_seller_protection_fee_amount`, the two fees Shopee KEPT. Before
 *   this change those orders stayed `pendente` for ever (the upper-case
 *   `SHOPEE` responsibility read as pending, and `ACCEPTED` read as open), and
 *   even once concluded they would have listed nothing, because only
 *   return-caused charges were itemised — the money the operator lost was
 *   invisible;
 * - on the in-progress return the sale fees are all still there and
 *   `escrow_amount` is positive — which is why (b) waits for final money;
 * - ⚠️ GROSS, never `net_*`: `escrow_amount` equals the price minus the GROSS
 *   `commission_fee` / `service_fee` (and the BR extras) to the centavo, while
 *   `net_commission_fee` / `net_service_fee` are those minus
 *   `seller_product_rebate`'s offsets — a different quantity. Summing both
 *   would double-count, so (b) reads the gross fields only.
 *   `credit_card_transaction_fee` (a rollup) and `buyer_transaction_fee`
 *   (BUYER-side) are never read.
 *
 * Fee fields are read by their MAGNITUDE (the BR wire sends them positive); an
 * adjustment's sign is the page's documented one.
 *
 * The verdict:
 *
 * - the escrow is not FINAL — the order is not `COMPLETED` / `CANCELLED`
 *   (`escrow_amount` "will change before order is completed", and
 *   `get_escrow_detail` carries no release clock) — or any return's
 *   `shipping_fee_responsibility` is `Pending` (or a token this build does not
 *   know; compared case-insensitively, see {@link RESPONSABILIDADE_FRETE_DEVOLUCAO}),
 *   or any return's money is still moving (its `status` is not in
 *   {@link STATUS_DEVOLUCAO_DINHEIRO_FINAL} — fail closed: an unknown token is
 *   open), or an `ACCEPTED` return is still inside its settling window
 *   ({@link JANELA_ASSENTAMENTO_DEVOLUCAO_DIAS} after its `update_time`), or an
 *   `ACCEPTED` return promises a refund (`refund_amount` > 0, or absent) that
 *   the escrow does not carry yet ({@link reembolsoNoEscrow}), or NO
 *   return detail was read at all (no `return_sn` known yet) ⇒ `pendente`,
 *   with the (a) items found so far.
 *   ⚠️ A COMPLETED order is not a settled return: the escrow is released first
 *   and the return's own charges ("Return Handling Fee deduction", the reverse
 *   shipping) post as adjustments AFTER it, so a return still moving can be
 *   charged on the next check — `nenhuma` / `cobradas` would stop that check.
 *   That is why `ACCEPTED`, although money-final on the evidence, concludes
 *   only once its settling window has passed: the two settled captures showed
 *   no late adjustment weeks after their last update, but two orders cannot
 *   rule one out, and a still-`pendente` audit costs only a re-check (the
 *   shared core expires it after its own 60-day window);
 * - final and something found ((a) or (b)) ⇒ `cobradas`;
 * - final, nothing found, and Shopee POSITIVELY sent the return fields
 *   (`reverse_shipping_fee` present) with every adjustment classifiable (and,
 *   when the refund hit the escrow, the partial flag readable and the refund not
 *   reduced) ⇒ `nenhuma`;
 * - otherwise ⇒ `desconhecido` (no motivo: nothing failed, Shopee just did not
 *   say).
 *
 * ⚠️ `Seller` responsibility is decided BEFORE Easy Return coverage, so it never
 * decides anything alone: the escrow amounts are the evidence, and a `Seller`
 * return whose reverse fee the claim fully covered is `nenhuma`.
 *
 * ⚠️ `estornadas` carries only positive return-related adjustments. The sale
 * fees Shopee gave back cannot be itemised from the escrow: once refunded they
 * read `0`, and the pre-return amounts are not in the response (the diff against
 * the stored `pagamento.marketplace.taxas` is a follow-up).
 *
 * ## Reputation (`reputacao`) — membership in the seller metrics
 *
 * `get_metric_source_detail` lists the ORDERS a metric counted this period:
 * 43/92 (return-refund rate), 3/88 (non-fulfilment — only rows typed 3, return
 * refunds; an unreadable type counts, because a read failure must not downgrade
 * a listing) and 42/91 (cancellation). Listed in any ⇒ `afetada`, even when
 * another metric failed to read.
 *
 * ⚠️ **NOT listed is never `naoAfetada`.** The metric covers the CURRENT period
 * only and has no order filter, so "not listed" means "not listed (yet)". The
 * real BR shop (2026-12 captures) answered `total_count: 0` with no list key
 * for ALL six metrics on all three returned orders — so an empty metric is the
 * common case, and it still proves nothing about the order:
 *
 * - while the return is recent (its `create_time` within
 *   {@link JANELA_METRICA_RECENTE_DIAS} — or, when no return exists at all, as a
 *   failed delivery's, the ORDER's `update_time`; no clock at all) ⇒ `pendente`
 *   — the next check may find it;
 * - after that ⇒ `desconhecido` (no motivo) — the period that could have counted
 *   it has rolled over, and Shopee keeps no history we can read.
 *
 * ## `previa` — what is already visible while a half is `pendente`
 *
 * A `pendente` half also says what Shopee shows SO FAR ({@link previaTarifas},
 * {@link previaReputacao}). It is never a verdict, and it fails toward
 * `desconhecido`: "no charge posted" and "not listed" are claimed only when
 * everything that could contradict them was read. Sale fees Shopee still keeps go to
 * `previa.retidoCentavos`, NEVER to `itens` — `itens` feeds the stored total and the
 * aviso, and those wait for final money. A final or `desconhecido` half has none.
 *
 * A failed metric read ⇒ `desconhecido` + `sem-permissao-metricas` (permission)
 * or `erro-do-canal`; a metric whose paging was truncated by our page cap (or
 * whose last page fell short of a readable `total_count`) ⇒
 * `desconhecido` with a `metrica-truncada` detail (no motivo: a re-check pages
 * the same cap).
 */
import {
  SHOPEE_METRICA_CONTA,
  SHOPEE_TIPO_NAO_CUMPRIMENTO_DEVOLUCAO,
  type PedidoDeMetrica,
  type ShopeeEscrowDetail,
  type ShopeeOrderIncome,
  type ShopeeReturnDetail,
} from '@delfrance/integrations-shopee';
import { centavosDeReais } from '@delfrance/core/money';
import { resultadoIndisponivel } from '@delfrance/data/admin/auditoria-devolucao';
import {
  ESCOPO_AUDITORIA_DEVOLUCAO,
  MOTIVO_AUDITORIA_INDISPONIVEL,
  PAGADOR_FRETE_DEVOLUCAO,
  SITUACAO_PREVIA_REPUTACAO,
  SITUACAO_PREVIA_TARIFAS,
  VEREDITO_REPUTACAO_DEVOLUCAO,
  VEREDITO_TARIFAS_DEVOLUCAO,
  somaCentavosAuditoria,
  type DetalheReputacaoDevolucao,
  type PagadorFreteDevolucao,
  type PreviaReputacaoAuditoria,
  type PreviaTarifasAuditoria,
  type ReputacaoAuditoriaDevolucao,
  type ResultadoConferenciaAuditoria,
  type SituacaoPreviaTarifas,
  type TarifasAuditoriaDevolucao,
  type ValorAuditoriaDevolucao,
} from '@delfrance/schemas';

import { microsDeSegundosShopee, segundosShopeeUtilizaveis } from '../pedidos/orderMapping';
import { SHOPEE_ORDER_STATUS } from '../pedidos/orderStatusMaps';
import { STATUS_DEVOLUCAO_SHOPEE } from './devolucaoMapping';

/* -------------------------------------------------------------------------- */
/*                         A read, as data — never a throw                     */
/* -------------------------------------------------------------------------- */

/** Why a read failed, as the verdict needs to know it. */
export const FALHA_LEITURA_AUDITORIA = {
  /** The app lacks the permission (`account_health`, a 401/403 …) — a retry cannot fix it. */
  permissao: 'permissao',
  /** A transient or unclassified channel failure — the fold re-checks it. */
  canal: 'canal',
  /** The conta's authorization is gone — the whole audit cannot run. */
  desconectada: 'desconectada',
} as const;
export type FalhaLeituraAuditoria =
  (typeof FALHA_LEITURA_AUDITORIA)[keyof typeof FALHA_LEITURA_AUDITORIA];

export type Leitura<T> =
  | { readonly ok: true; readonly valor: T }
  | { readonly ok: false; readonly falha: FalhaLeituraAuditoria };

/** One metric, paged to its end (or to our cap). */
export interface MetricaLida {
  readonly pedidos: readonly PedidoDeMetrica[];
  /**
   * `false` when our page cap stopped the walk before `total_count`, or when
   * the last page fell short of a readable `total_count` (rows promised that
   * no list this build reads carried).
   */
  readonly completa: boolean;
  /** Rows the wire schema could not read — any of them may be this order. */
  readonly linhasIlegiveis: number;
  /** Every page carried a readable `total_count`. */
  readonly totalConhecido: boolean;
}

/** Everything one check read — what {@link montarResultadoAuditoriaShopee} decides on. */
export interface EntradaAuditoriaShopee {
  /** The origin's `order_sn` (the pedido's `numero`, verbatim). */
  readonly orderSn: string;
  /** Now, µs — the recency clock of the reputation half. */
  readonly agoraUs: number;
  readonly escrow: Leitura<ShopeeEscrowDetail>;
  /** `get_order_detail.order_status` (`null` when the order was not returned). */
  readonly statusPedido: Leitura<string | null>;
  /**
   * The order's own `update_time`, µs (`null` when unread or zero-filled) — the
   * reputation half's recency clock when NO return exists (a failed delivery
   * coming back opens none).
   */
  readonly atualizacaoPedidoUs: number | null;
  /** One per known `return_sn` (incidentes ∪ escrow `return_order_sn_list`). */
  readonly devolucoes: readonly {
    readonly returnSn: string;
    readonly detalhe: Leitura<ShopeeReturnDetail>;
  }[];
  /** One per metric id the audit reads. */
  readonly metricas: readonly {
    readonly metricId: number;
    readonly leitura: Leitura<MetricaLida>;
  }[];
}

/* -------------------------------------------------------------------------- */
/*                                  constants                                 */
/* -------------------------------------------------------------------------- */

/**
 * How long after the return's `create_time` an order NOT listed in the metrics
 * still reads `pendente` (the metric may yet count it). ⚠️ An ASSUMPTION: the BR
 * seller centre states the return-refund rate over a rolling ~30 days and the
 * NFR / cancellation rates over shorter windows; 30 covers the longest of them.
 * Unverified on a live shop.
 */
export const JANELA_METRICA_RECENTE_DIAS = 30;
const DIA_US = 24 * 60 * 60 * 1_000_000;

/** The metric ids the audit reads, in a stable order. */
export const METRICAS_AUDITADAS: readonly number[] = [
  SHOPEE_METRICA_CONTA.devolucaoReembolso,
  SHOPEE_METRICA_CONTA.devolucaoReembolsoNdd,
  SHOPEE_METRICA_CONTA.naoCumprimento,
  SHOPEE_METRICA_CONTA.naoCumprimentoNdd,
  SHOPEE_METRICA_CONTA.cancelamento,
  SHOPEE_METRICA_CONTA.cancelamentoNdd,
];

/** The two return-refund metrics: a row in them IS a return. */
const METRICAS_DEVOLUCAO: ReadonlySet<number> = new Set([
  SHOPEE_METRICA_CONTA.devolucaoReembolso,
  SHOPEE_METRICA_CONTA.devolucaoReembolsoNdd,
]);

/** The two NFR metrics, where only `non_fulfillment_type` 3 is a return. */
const METRICAS_NAO_CUMPRIMENTO: ReadonlySet<number> = new Set([
  SHOPEE_METRICA_CONTA.naoCumprimento,
  SHOPEE_METRICA_CONTA.naoCumprimentoNdd,
]);

/**
 * `shipping_fee_responsibility` — the three tokens, in the BR WIRE's spelling.
 *
 * ⚠️ The page spells them `Pending` / `Seller` / `Shopee`; the real BR responses
 * (2026-12 captures) send `'SHOPEE'`. The old exact, case-sensitive match read
 * that as an UNKNOWN token — i.e. pending — so every audit stayed `pendente`
 * for ever. So the comparison folds CASE only ({@link responsabilidadeDefinida}):
 * `SHOPEE` ≡ `Shopee` ≡ `shopee`, `SELLER` ≡ `Seller`. Nothing else is folded —
 * `' SHOPEE'`, `'SHOPEE_X'`, `'Buyer'` stay unknown. `Pending` (any case) and
 * any unknown token read as pending (fail closed: an unknown value keeps the
 * audit re-checking instead of concluding); an ABSENT value (`null`, a non-BR
 * return) decides nothing.
 */
export const RESPONSABILIDADE_FRETE_DEVOLUCAO = {
  pendente: 'PENDING',
  vendedor: 'SELLER',
  shopee: 'SHOPEE',
} as const;

const RESPONSABILIDADES_DEFINIDAS: ReadonlySet<string> = new Set([
  RESPONSABILIDADE_FRETE_DEVOLUCAO.vendedor,
  RESPONSABILIDADE_FRETE_DEVOLUCAO.shopee,
]);

/**
 * Is this `shipping_fee_responsibility` a DECIDED one (Seller / Shopee)? A FOLD
 * whose scope is case only — see {@link RESPONSABILIDADE_FRETE_DEVOLUCAO};
 * `auditoria.test.ts` pins the equal pairs and the near-misses.
 */
export function responsabilidadeDefinida(responsabilidade: string): boolean {
  return RESPONSABILIDADES_DEFINIDAS.has(responsabilidade.toUpperCase());
}

/**
 * The return statuses after which the return's MONEY no longer moves — the
 * AUDIT's own set: `ACCEPTED`, `CLOSED`, `CANCELLED`.
 *
 * ⚠️ Deliberately NOT `STATUS_DEVOLUCAO_TERMINAIS` (`devolucaoMapping.ts`),
 * which answers a different question — "does the return still BLOCK the
 * pedido?" — and keeps `ACCEPTED` open. The real BR responses (2026-12
 * captures) showed both SETTLED returns still reading `ACCEPTED` days after
 * the refund was paid and the order `COMPLETED` (escrow final, refund already
 * debited), while the in-progress one read `PROCESSING`. With the importer's
 * set, `ACCEPTED` kept the fee half `pendente` for ever. An unknown token
 * stays OPEN (fail closed); exact, case-sensitive membership like the
 * importer's. ⚠️ `ACCEPTED` concludes only after
 * {@link JANELA_ASSENTAMENTO_DEVOLUCAO_DIAS} (see there).
 */
export const STATUS_DEVOLUCAO_DINHEIRO_FINAL: ReadonlySet<string> = new Set<string>([
  STATUS_DEVOLUCAO_SHOPEE.accepted,
  STATUS_DEVOLUCAO_SHOPEE.closed,
  STATUS_DEVOLUCAO_SHOPEE.cancelled,
]);

/**
 * How long after an `ACCEPTED` return's `update_time` the fee half still reads
 * `pendente` — the settling window in which a late "Return Handling Fee
 * deduction" or reverse-shipping adjustment can still post after the escrow
 * release. ⚠️ An ASSUMPTION sized from thin evidence: the two settled real
 * captures (2026-12) carried no adjustment several weeks after their last
 * update, and nothing documents when Shopee stops posting them. 14 days keeps
 * both captures concluding while still catching a charge in the first two
 * weeks; it is well inside the shared core's 60-day re-check window. With no
 * usable clock (`update_time` and `create_time` both zero-filled) the return
 * stays inside the window — fail closed, bounded by that core window.
 * `CLOSED` / `CANCELLED` keep concluding at once, as before.
 */
export const JANELA_ASSENTAMENTO_DEVOLUCAO_DIAS = 14;

/** The order statuses after which the escrow no longer moves. */
const STATUS_ESCROW_FINAL: ReadonlySet<string> = new Set([
  SHOPEE_ORDER_STATUS.completed,
  SHOPEE_ORDER_STATUS.cancelled,
]);

/** `codigo` tokens this builder writes for (a) — Shopee's own field names where there is one. */
export const CODIGO_TARIFA_SHOPEE = {
  freteReverso: 'reverse_shipping_fee',
  freteRetornoAoVendedor: 'final_return_to_seller_shipping_fee',
  manuseioDevolucao: 'return_handling_fee',
  servicoDevolucaoInternacional: 'overseas_return_service_fee',
  ajuste: 'order_adjustment',
  /** The cross-check's residual: a negative escrow the listed items do not explain. */
  escrowNegativoNaoExplicado: 'escrow-negativo-nao-explicado',
} as const;

/**
 * `ValorAuditoriaDevolucao.fonte` — which kind of money an item is:
 *
 * - `escrow` — (a), a charge (or credit) the RETURN caused;
 * - `venda-nao-estornada` — (b), a fee of the SALE that Shopee kept after a
 *   full return (see the module header).
 */
export const FONTE_TARIFA_SHOPEE = {
  escrow: 'escrow',
  vendaNaoEstornada: 'venda-nao-estornada',
} as const;
export const FONTE_ESCROW = FONTE_TARIFA_SHOPEE.escrow;

/** The `order_income` fields (b) reads — SELLER-side sale fees, GROSS (never `net_*`). */
type CampoTaxaDaVenda =
  | 'commission_fee'
  | 'service_fee'
  | 'seller_transaction_fee'
  | 'ads_escrow_top_up_fee_or_technical_support_fee'
  | 'shipping_seller_protection_fee_amount'
  | 'delivery_seller_protection_fee_premium_amount'
  | 'lff_seller_protection_fee_amount'
  | 'seller_order_processing_fee'
  | 'campaign_fee'
  | 'order_ams_commission_fee'
  | 'fbs_fee'
  | 'sspl_fee';

/**
 * (b)'s fields, in a stable order, each with the Portuguese label the operator
 * reads. `codigo` = the field name. ⚠️ Excluded on purpose: `net_commission_fee`
 * / `net_service_fee` (the gross minus `seller_product_rebate`'s offsets — summing
 * them beside the gross double-counts), `credit_card_transaction_fee` (a rollup of
 * the buyer's and the seller's), `buyer_transaction_fee` (the BUYER's), and every
 * `*_claim_amount` (a credit, not a fee).
 */
export const TAXAS_DA_VENDA_SHOPEE: readonly {
  readonly codigo: CampoTaxaDaVenda;
  readonly descricao: string;
}[] = [
  { codigo: 'commission_fee', descricao: 'Comissão da venda' },
  { codigo: 'service_fee', descricao: 'Taxa de serviço' },
  { codigo: 'seller_transaction_fee', descricao: 'Taxa de transação do vendedor' },
  {
    codigo: 'ads_escrow_top_up_fee_or_technical_support_fee',
    descricao: 'Taxa de suporte técnico / recarga de anúncios',
  },
  { codigo: 'shipping_seller_protection_fee_amount', descricao: 'Taxa de proteção do frete' },
  {
    codigo: 'delivery_seller_protection_fee_premium_amount',
    descricao: 'Taxa premium de proteção da entrega',
  },
  { codigo: 'lff_seller_protection_fee_amount', descricao: 'Taxa de proteção do vendedor (LFF)' },
  { codigo: 'seller_order_processing_fee', descricao: 'Taxa de processamento do pedido' },
  { codigo: 'campaign_fee', descricao: 'Taxa de campanha' },
  { codigo: 'order_ams_commission_fee', descricao: 'Comissão de afiliados (AMS)' },
  { codigo: 'fbs_fee', descricao: 'Taxa de fulfillment da Shopee (FBS)' },
  { codigo: 'sspl_fee', descricao: 'Taxa SSPL' },
];

const DESCRICAO_TARIFA_SHOPEE = {
  freteReverso: 'Frete reverso da devolução (líquido da cobertura da proteção do vendedor)',
  freteRetornoAoVendedor: 'Frete de retorno ao vendedor (entrega não concluída)',
  manuseioDevolucao: 'Taxa de manuseio da devolução',
  servicoDevolucaoInternacional: 'Taxa de serviço de devolução internacional',
  escrowNegativoNaoExplicado: 'Saldo negativo do repasse que as tarifas listadas não explicam',
} as const;

/** The reputation detail codes this builder writes. */
export const CODIGO_REPUTACAO_SHOPEE = {
  naoListado: 'nao-listado-no-periodo',
  metricaTruncada: 'metrica-truncada',
} as const;

/** The schema's caps (`auditoriaDevolucao.ts`). */
const MAX_ITENS = 50;
const MAX_REFERENCIAS = 20;
const MAX_DESCRICAO = 500;
const MAX_STATUS_DEVOLUCAO = 100;

/* -------------------------------------------------------------------------- */
/*                        Which adjustments are the return's                  */
/* -------------------------------------------------------------------------- */

const AJUSTE_DE_REEMBOLSO = 'return refund deduction';

/** The labels on record, folded (see {@link ajusteEhDaDevolucao}). */
const MOTIVOS_AJUSTE_DEVOLUCAO: ReadonlySet<string> = new Set([
  'return handling fee deduction',
  AJUSTE_DE_REEMBOLSO,
]);

function dobrarMotivoDeAjuste(motivo: string): string {
  return motivo.trim().replace(/\s+/g, ' ').toLowerCase();
}

/**
 * Is this row the BUYER'S refund, posted as an adjustment after the escrow release —
 * money going back, not a fee? The same fold as {@link ajusteEhDaDevolucao}, matched
 * against the ONE label on record: `'Return Handling Fee deduction'` is not one.
 */
function ehReembolsoPorAjuste(motivo: string): boolean {
  return dobrarMotivoDeAjuste(motivo) === AJUSTE_DE_REEMBOLSO;
}

/**
 * Is this `order_adjustment.adjustment_reason` caused by a RETURN?
 *
 * ⚠️ A FOLD whose scope is the contract (root `CLAUDE.md`, #1372): the label is
 * trimmed, inner whitespace collapsed and lower-cased, then matched against the
 * labels on record OR the whole word `return` / `returns` / `returned` — so a
 * future return label Shopee adds is still counted rather than read as "no
 * fee". EQUAL: `'Return Handling Fee deduction'` ≡ `'  return  handling fee
 * DEDUCTION '`; `'Return Refund deduction'`; `'Returned parcel fee'`.
 * DISTINCT (→ `false`): `'Shipping Fee Adjustment'`, `'Seller Campaign Fee
 * deduction'`, `'Returnable packaging credit'` (`return` is not a whole word
 * there), `''`. `auditoria.test.ts` pins both halves.
 */
export function ajusteEhDaDevolucao(motivo: string): boolean {
  const dobrado = dobrarMotivoDeAjuste(motivo);
  if (dobrado === '') return false;
  return MOTIVOS_AJUSTE_DEVOLUCAO.has(dobrado) || /\breturn(s|ed)?\b/.test(dobrado);
}

/* -------------------------------------------------------------------------- */
/*                                   Fees                                     */
/* -------------------------------------------------------------------------- */

/** A wire amount's magnitude in centavos, or `null` when it was not sent. */
function magnitudeCentavos(reais: number | null): number | null {
  return reais === null ? null : centavosDeReais(Math.abs(reais));
}

function valor(
  codigo: string,
  descricao: string | null,
  centavos: number,
  fonte: string = FONTE_TARIFA_SHOPEE.escrow,
): ValorAuditoriaDevolucao {
  return {
    codigo,
    descricao: descricao === null ? null : descricao.slice(0, MAX_DESCRICAO),
    valorCentavos: centavos,
    fonte,
  };
}

/** What the escrow says about the RETURN's own money — (a). */
export interface TarifasDoEscrow {
  readonly itens: readonly ValorAuditoriaDevolucao[];
  readonly estornadas: readonly ValorAuditoriaDevolucao[];
  /** Shopee SENT the return-shipping field (even as 0) — the positive "none" evidence. */
  readonly camposDeDevolucaoPresentes: boolean;
  /** An adjustment we could not read or classify — "none" can no longer be claimed. */
  readonly ajustesIlegiveis: boolean;
  /**
   * The SIGNED Σ, in centavos, of the readable adjustments that are NOT the
   * return's — what the negative-escrow cross-check must not blame on the return.
   */
  readonly ajustesAlheiosCentavos: number;
  /**
   * The SIGNED Σ, in centavos, of the refund adjustments — negative when the buyer's
   * refund was debited that way. A net debit is in neither list: like
   * `seller_return_refund`, it cancels the sale's price and is not a cost. Netted, so a
   * corrected (−50, +10) or reversed (−40, +40) refund reads as what it ended up being.
   */
  readonly reembolsoPorAjusteCentavos: number;
}

/** The (a) half of the escrow, read — the charges the RETURN caused. Pure. */
export function tarifasDoEscrow(income: ShopeeOrderIncome): TarifasDoEscrow {
  const itens: ValorAuditoriaDevolucao[] = [];
  const estornadas: ValorAuditoriaDevolucao[] = [];

  const reverso = magnitudeCentavos(income.reverse_shipping_fee);
  const coberto = magnitudeCentavos(income.rsf_seller_protection_fee_claim_amount) ?? 0;
  const liquido = (reverso ?? 0) - coberto;
  if (liquido > 0) {
    itens.push(
      valor(CODIGO_TARIFA_SHOPEE.freteReverso, DESCRICAO_TARIFA_SHOPEE.freteReverso, liquido),
    );
  }

  const camposDaDevolucao = [
    ['freteRetornoAoVendedor', income.final_return_to_seller_shipping_fee],
    ['manuseioDevolucao', income.return_handling_fee],
    ['servicoDevolucaoInternacional', income.overseas_return_service_fee],
  ] as const;
  for (const [chave, reais] of camposDaDevolucao) {
    const centavos = magnitudeCentavos(reais) ?? 0;
    if (centavos > 0) {
      itens.push(valor(CODIGO_TARIFA_SHOPEE[chave], DESCRICAO_TARIFA_SHOPEE[chave], centavos));
    }
  }

  let ajustesIlegiveis = false;
  let ajustesAlheiosCentavos = 0;
  let reembolsoPorAjusteCentavos = 0;
  // ⚠️ On the BR wire a settled return carried NO `order_adjustment` key at all
  // (with `total_adjustment_amount: 0`), which reads `null` here — and a zero
  // total makes that "no adjustment", not "unreadable".
  const ajustes = income.order_adjustment;
  if (ajustes === null) {
    // No readable list: a non-zero total is an adjustment we cannot classify.
    const total = income.total_adjustment_amount;
    if (total !== null && centavosDeReais(total) !== 0) ajustesIlegiveis = true;
  } else {
    let somaDasLinhas = 0;
    let rotuloDoReembolso: string | null = null;
    for (const ajuste of ajustes) {
      if (ajuste === null || ajuste.amount === null) {
        // An amount that did not come is not a zero.
        ajustesIlegiveis = true;
        continue;
      }
      const centavos = centavosDeReais(ajuste.amount);
      somaDasLinhas += centavos;
      if (centavos === 0) continue;
      const motivo = ajuste.adjustment_reason;
      if (motivo === null) {
        ajustesIlegiveis = true;
        continue;
      }
      if (!ajusteEhDaDevolucao(motivo)) {
        ajustesAlheiosCentavos += centavos;
        continue;
      }
      if (ehReembolsoPorAjuste(motivo)) {
        reembolsoPorAjusteCentavos += centavos;
        rotuloDoReembolso ??= motivo;
        continue;
      }
      // `descricao` keeps Shopee's raw label, untrimmed.
      const linha = valor(CODIGO_TARIFA_SHOPEE.ajuste, motivo, Math.abs(centavos));
      if (centavos < 0) itens.push(linha);
      else estornadas.push(linha);
    }
    if (reembolsoPorAjusteCentavos > 0) {
      estornadas.push(
        valor(CODIGO_TARIFA_SHOPEE.ajuste, rotuloDoReembolso, reembolsoPorAjusteCentavos),
      );
    }
    // A total the rows do not add up to is an adjustment missing from the list. A
    // zero total beside real rows is Shopee's zero-fill, and proves nothing.
    const total = centavosDeReais(income.total_adjustment_amount ?? 0);
    if (total !== 0 && total !== somaDasLinhas) ajustesIlegiveis = true;
  }

  return {
    itens,
    estornadas,
    camposDeDevolucaoPresentes: reverso !== null,
    ajustesIlegiveis,
    ajustesAlheiosCentavos,
    reembolsoPorAjusteCentavos,
  };
}

/**
 * Is the buyer's refund debited from this sale — as `seller_return_refund`, as an
 * adjustment, or both? One that was given back in full since is not.
 */
function reembolsoNoEscrow(income: ShopeeOrderIncome, achadas: TarifasDoEscrow): boolean {
  const debitado = magnitudeCentavos(income.seller_return_refund) ?? 0;
  return achadas.reembolsoPorAjusteCentavos < debitado;
}

/**
 * (b) — the SALE fees still non-zero in `order_income`, i.e. the ones Shopee
 * did NOT give back. Pure. Meaningful ONLY on a settled FULL return whose
 * refund already hit the escrow; {@link montarTarifas} decides when to call it.
 */
export function taxasDaVendaNaoEstornadas(income: ShopeeOrderIncome): ValorAuditoriaDevolucao[] {
  const itens: ValorAuditoriaDevolucao[] = [];
  for (const { codigo, descricao } of TAXAS_DA_VENDA_SHOPEE) {
    const centavos = magnitudeCentavos(income[codigo]) ?? 0;
    if (centavos > 0) {
      itens.push(valor(codigo, descricao, centavos, FONTE_TARIFA_SHOPEE.vendaNaoEstornada));
    }
  }
  return itens;
}

/**
 * The negative-escrow cross-check, in centavos: how much of a NEGATIVE escrow
 * the listed items do not explain, or `0`. On a settled full return the sale
 * nets to zero (`seller_return_refund`, or the refund adjustment, = minus the
 * price), so what the seller still OWES is explained by Σ itens − Σ estornadas; the
 * refund itself explains nothing. A shortfall is real money
 * the audit cannot name — listed, never hidden. A surplus (the items exceed the
 * debt) is not a finding: the escrow also carries credits this builder does not
 * itemise.
 *
 * ⚠️ Two baselines, never mixed:
 *
 * - `escrow_amount_after_adjustment` INCLUDES every adjustment, so the
 *   explanation is the full Σ itens − Σ estornadas minus the (signed)
 *   adjustments that are NOT the return's — an unrelated charge explains part
 *   of the debt, an unrelated credit reduces it;
 * - `escrow_amount` (the fallback when the former is absent) EXCLUDES every
 *   adjustment, so the adjustment rows are left out of BOTH sides — the
 *   return's own `order_adjustment` items and the unrelated ones alike. Except a
 *   refund debited as one: it is in no list, so it is taken off the balance here, or
 *   a refund larger than the sale would go unseen.
 *   Subtracting them there would understate (an unrelated charge) or overstate
 *   (an unrelated credit) the residual.
 */
export function escrowNegativoNaoExplicadoCentavos(
  income: ShopeeOrderIncome,
  itens: readonly ValorAuditoriaDevolucao[],
  { estornadas, ajustesAlheiosCentavos, reembolsoPorAjusteCentavos }: TarifasDoEscrow,
): number {
  const aposAjustes = income.escrow_amount_after_adjustment;
  if (aposAjustes !== null) {
    const devido = -centavosDeReais(aposAjustes);
    if (devido <= 0) return 0;
    const explicado =
      somaCentavosAuditoria(itens) - somaCentavosAuditoria(estornadas) - ajustesAlheiosCentavos;
    return Math.max(0, devido - explicado);
  }
  if (income.escrow_amount === null) return 0;
  const devido = -centavosDeReais(income.escrow_amount) - Math.min(0, reembolsoPorAjusteCentavos);
  if (devido <= 0) return 0;
  const naoAjuste = (v: ValorAuditoriaDevolucao) => v.codigo !== CODIGO_TARIFA_SHOPEE.ajuste;
  const explicado =
    somaCentavosAuditoria(itens.filter(naoAjuste)) -
    somaCentavosAuditoria(estornadas.filter(naoAjuste));
  return Math.max(0, devido - explicado);
}

function motivoDaFalhaDeTarifas(falha: FalhaLeituraAuditoria): string {
  return falha === FALHA_LEITURA_AUDITORIA.permissao
    ? MOTIVO_AUDITORIA_INDISPONIVEL.semPermissaoFaturamento
    : MOTIVO_AUDITORIA_INDISPONIVEL.erroDoCanal;
}

function tarifasDesconhecidas(
  motivo: string | null,
  achadas: TarifasDoEscrow | null = null,
): TarifasAuditoriaDevolucao {
  return {
    veredito: VEREDITO_TARIFAS_DEVOLUCAO.desconhecido,
    totalCentavos: 0,
    itens: achadas === null ? [] : achadas.itens.slice(0, MAX_ITENS),
    estornadas: achadas === null ? [] : achadas.estornadas.slice(0, MAX_ITENS),
    motivo,
  };
}

/** Is any return's shipping responsibility still undecided? See {@link RESPONSABILIDADE_FRETE_DEVOLUCAO}. */
function responsabilidadePendente(detalhe: ShopeeReturnDetail): boolean {
  const r = detalhe.shipping_fee_responsibility;
  return r !== null && !responsabilidadeDefinida(r);
}

/**
 * Can this return's money still move? Its `status` is not money-final
 * ({@link STATUS_DEVOLUCAO_DINHEIRO_FINAL}), or it is `ACCEPTED` and still
 * inside {@link JANELA_ASSENTAMENTO_DEVOLUCAO_DIAS} of its `update_time`
 * (`create_time` when that is zero-filled; no clock at all ⇒ inside).
 */
function devolucaoAindaMove(detalhe: ShopeeReturnDetail, agoraUs: number): boolean {
  if (!STATUS_DEVOLUCAO_DINHEIRO_FINAL.has(detalhe.status)) return true;
  if (detalhe.status !== STATUS_DEVOLUCAO_SHOPEE.accepted) return false;
  const segundos =
    segundosShopeeUtilizaveis(detalhe.update_time) ??
    segundosShopeeUtilizaveis(detalhe.create_time);
  if (segundos === null) return true;
  return agoraUs - microsDeSegundosShopee(segundos) < JANELA_ASSENTAMENTO_DEVOLUCAO_DIAS * DIA_US;
}

/**
 * Does this return promise the buyer a refund the seller's escrow must carry?
 * `ACCEPTED` with `refund_amount` > 0 — or absent, which proves nothing either
 * way. `CLOSED` / `CANCELLED` promise nothing here: a closed or cancelled
 * return with no refund in the escrow is a sale that stands.
 */
function reembolsoPrometido(detalhe: ShopeeReturnDetail): boolean {
  if (detalhe.status !== STATUS_DEVOLUCAO_SHOPEE.accepted) return false;
  return detalhe.refund_amount === null || centavosDeReais(detalhe.refund_amount) > 0;
}

/** The one value every return agrees on; `null` when there is none, or they disagree. */
function unanime<T>(valores: readonly (T | null)[]): T | null {
  const primeiro = valores[0] ?? null;
  return valores.every((v) => v === primeiro) ? primeiro : null;
}

/** Who pays this return's shipping; `null` for an absent or unknown token. */
function pagadorDoFrete(detalhe: ShopeeReturnDetail): PagadorFreteDevolucao | null {
  // The same case-only fold as `responsabilidadeDefinida`.
  const r = detalhe.shipping_fee_responsibility?.toUpperCase();
  if (r === RESPONSABILIDADE_FRETE_DEVOLUCAO.vendedor) return PAGADOR_FRETE_DEVOLUCAO.vendedor;
  if (r === RESPONSABILIDADE_FRETE_DEVOLUCAO.shopee) return PAGADOR_FRETE_DEVOLUCAO.marketplace;
  if (r === RESPONSABILIDADE_FRETE_DEVOLUCAO.pendente) return PAGADOR_FRETE_DEVOLUCAO.aDecidir;
  return null;
}

/**
 * Was the buyer's refund debited? `null` when Shopee did not say — or when several
 * returns share the escrow: it carries ONE figure, and a refund of the first would
 * read as "all debited" while another is still to come.
 */
function reembolsoDebitado(
  income: ShopeeOrderIncome,
  noEscrow: boolean,
  devolucoesVivas: number,
): boolean | null {
  if (noEscrow) return devolucoesVivas > 1 ? null : true;
  return income.seller_return_refund === null ? null : false;
}

/**
 * What Shopee shows so far about the fees of a `pendente` half. Pure.
 *
 * ⚠️ Every branch but the first two needs POSITIVE evidence, because "nothing was
 * charged so far" is a sentence the operator will rely on: a return read, the
 * return-shipping field sent, every adjustment classifiable. On top of that,
 * `semCobranca` needs the shipping decided on Shopee for EVERY return, a repasse that
 * was sent and is not negative, and — once the refund was debited — no sale fee kept.
 */
export function previaTarifas(
  e: Pick<EntradaAuditoriaShopee, 'agoraUs'>,
  income: ShopeeOrderIncome,
  achadas: TarifasDoEscrow,
  detalhes: readonly ShopeeReturnDetail[],
): PreviaTarifasAuditoria {
  // A cancelled return charges and refunds nothing: it must not speak for a live one.
  const vivas = detalhes.filter((d) => d.status !== STATUS_DEVOLUCAO_SHOPEE.cancelled);
  const reembolsado = reembolsoNoEscrow(income, achadas);
  const repasse = income.escrow_amount_after_adjustment ?? income.escrow_amount;
  const repasseCentavos = repasse === null ? null : centavosDeReais(repasse);
  const pagadores = vivas.map(pagadorDoFrete);

  // The sale fees are the return's cost only once the ONE return, in full, was
  // refunded; before that (or on what stands of a partial or reduced refund) they are
  // simply the sale's.
  const taxasMantidas = reembolsado ? taxasDaVendaNaoEstornadas(income) : [];
  const [unica, ...outras] = vivas;
  const devolucaoTotal =
    unica !== undefined &&
    outras.length === 0 &&
    unica.is_partial_quantity_return === false &&
    unica.is_refund_amount_adjusted !== true;
  const retidas = devolucaoTotal ? taxasMantidas : [];
  const retidoCentavos =
    somaCentavosAuditoria(retidas) +
    escrowNegativoNaoExplicadoCentavos(income, [...achadas.itens, ...retidas], achadas);
  const cobradoCentavos = somaCentavosAuditoria(achadas.itens);

  const legivel =
    detalhes.length > 0 && achadas.camposDeDevolucaoPresentes && !achadas.ajustesIlegiveis;
  let situacao: SituacaoPreviaTarifas = SITUACAO_PREVIA_TARIFAS.desconhecido;
  if (cobradoCentavos > 0) {
    situacao = SITUACAO_PREVIA_TARIFAS.cobrando;
  } else if (retidoCentavos > 0) {
    situacao = SITUACAO_PREVIA_TARIFAS.retendo;
  } else if (legivel && pagadores.includes(PAGADOR_FRETE_DEVOLUCAO.vendedor)) {
    // A reverse fee the seller protection covered WAS posted: it nets to nothing,
    // but "not posted yet" would be false.
    if ((magnitudeCentavos(income.reverse_shipping_fee) ?? 0) === 0) {
      situacao = SITUACAO_PREVIA_TARIFAS.aguardandoCobranca;
    }
  } else if (
    legivel &&
    pagadores.every((p) => p === PAGADOR_FRETE_DEVOLUCAO.marketplace) &&
    repasseCentavos !== null &&
    repasseCentavos >= 0 &&
    income.seller_return_refund !== null &&
    taxasMantidas.length === 0
  ) {
    situacao = SITUACAO_PREVIA_TARIFAS.semCobranca;
  }

  return {
    situacao,
    lidaEmUs: e.agoraUs,
    cobradoCentavos,
    retidoCentavos,
    statusDevolucao:
      unanime((vivas.length > 0 ? vivas : detalhes).map((d) => d.status))?.slice(
        0,
        MAX_STATUS_DEVOLUCAO,
      ) ?? null,
    pagadorFrete: unanime(pagadores),
    reembolsoDebitado: reembolsoDebitado(income, reembolsado, vivas.length),
    repasseCentavos,
  };
}

/** The fee verdict. Pure. See the module header for the ladder. */
export function montarTarifas(e: EntradaAuditoriaShopee): TarifasAuditoriaDevolucao {
  if (!e.escrow.ok) return tarifasDesconhecidas(motivoDaFalhaDeTarifas(e.escrow.falha));
  const income = e.escrow.valor.order_income;
  // A body with no `order_income` has no money to read — retried, never "none".
  if (income === null) return tarifasDesconhecidas(MOTIVO_AUDITORIA_INDISPONIVEL.erroDoCanal);
  const achadas = tarifasDoEscrow(income);

  const detalhes: ShopeeReturnDetail[] = [];
  for (const devolucao of e.devolucoes) {
    if (!devolucao.detalhe.ok) {
      return tarifasDesconhecidas(motivoDaFalhaDeTarifas(devolucao.detalhe.falha), achadas);
    }
    detalhes.push(devolucao.detalhe.valor);
  }
  if (!e.statusPedido.ok) {
    return tarifasDesconhecidas(motivoDaFalhaDeTarifas(e.statusPedido.falha), achadas);
  }

  const escrowFinal =
    e.statusPedido.valor !== null && STATUS_ESCROW_FINAL.has(e.statusPedido.valor);
  const pendenteResponsabilidade = detalhes.some(responsabilidadePendente);
  // Every detail is read by now (a failed one returned above). A return whose
  // money still moves can be charged after the escrow release; no return read
  // at all is no evidence the return is over — both keep the half re-checking.
  const devolucaoAberta = detalhes.some((d) => devolucaoAindaMove(d, e.agoraUs));
  // ⚠️ EXCEPT on a CANCELLED order: a failed delivery coming back to the seller
  // opens NO return (no `return_sn` ever exists), and its cost is
  // `final_return_to_seller_shipping_fee` on a final escrow. Waiting for a
  // return there would keep the audit `pendente` until it expired. A COMPLETED
  // order with no return still waits: a return can be opened after completion.
  const semDevolucaoLida =
    detalhes.length === 0 && e.statusPedido.valor !== SHOPEE_ORDER_STATUS.cancelled;
  const reembolsado = reembolsoNoEscrow(income, achadas);
  // An accepted refund the escrow does not show yet: (b) cannot be evaluated
  // and `nenhuma` would be a claim on missing evidence — wait for it.
  const reembolsoAtrasado = !reembolsado && detalhes.some(reembolsoPrometido);

  if (
    !escrowFinal ||
    pendenteResponsabilidade ||
    devolucaoAberta ||
    semDevolucaoLida ||
    reembolsoAtrasado
  ) {
    // (b) waits for final money: while the return moves, the sale fees are
    // still there and are NOT the return's.
    return {
      veredito: VEREDITO_TARIFAS_DEVOLUCAO.pendente,
      totalCentavos: 0,
      itens: achadas.itens.slice(0, MAX_ITENS),
      estornadas: achadas.estornadas.slice(0, MAX_ITENS),
      motivo: null,
      previa: previaTarifas(e, income, achadas, detalhes),
    };
  }

  // The money is final. (b) only on a FULL return whose refund hit the escrow.
  const parcial = detalhes.some((d) => d.is_partial_quantity_return === true);
  const alcanceIlegivel = detalhes.some((d) => d.is_partial_quantity_return === null);
  // A reduced refund leaves part of the sale standing, like a partial return does.
  // A cancelled one refunds nothing: it must not speak for a live one.
  const reduzido = detalhes.some(
    (d) => d.status !== STATUS_DEVOLUCAO_SHOPEE.cancelled && d.is_refund_amount_adjusted === true,
  );
  const devolucaoTotal = reembolsado && !parcial && !alcanceIlegivel && !reduzido;

  const itens = [...achadas.itens];
  if (devolucaoTotal) itens.push(...taxasDaVendaNaoEstornadas(income));
  // The cross-check runs on EVERY final reading — partial, unreadable flag or
  // no refund too: a negative escrow is money owed whatever (b) could say.
  const residual = escrowNegativoNaoExplicadoCentavos(income, itens, achadas);
  if (residual > 0) {
    itens.push(
      valor(
        CODIGO_TARIFA_SHOPEE.escrowNegativoNaoExplicado,
        DESCRICAO_TARIFA_SHOPEE.escrowNegativoNaoExplicado,
        residual,
      ),
    );
  }
  const base = {
    totalCentavos: 0,
    itens: itens.slice(0, MAX_ITENS),
    estornadas: achadas.estornadas.slice(0, MAX_ITENS),
    motivo: null,
  };

  if (itens.length > 0) return { ...base, veredito: VEREDITO_TARIFAS_DEVOLUCAO.cobradas };
  // A refunded return whose partial flag is unreadable, or whose refund was reduced:
  // (b) could not be evaluated, so "none" cannot be claimed.
  const vendaAvaliavel = !(reembolsado && !parcial && (alcanceIlegivel || reduzido));
  if (achadas.camposDeDevolucaoPresentes && !achadas.ajustesIlegiveis && vendaAvaliavel) {
    return { ...base, veredito: VEREDITO_TARIFAS_DEVOLUCAO.nenhuma };
  }
  return { ...base, veredito: VEREDITO_TARIFAS_DEVOLUCAO.desconhecido };
}

/* -------------------------------------------------------------------------- */
/*                                Reputation                                  */
/* -------------------------------------------------------------------------- */

/** Does this metric row count THIS order as a return-caused hit? */
function linhaConta(metricId: number, linha: PedidoDeMetrica, orderSn: string): boolean {
  if (linha.orderSn !== orderSn) return false;
  if (!METRICAS_NAO_CUMPRIMENTO.has(metricId)) return true;
  // NFR: type 3 is a return refund; an unreadable type counts (a read failure
  // must never downgrade a listing), types 1/2 are cancellations — not this.
  return linha.tipo === null || linha.tipo === SHOPEE_TIPO_NAO_CUMPRIMENTO_DEVOLUCAO;
}

/**
 * The newest return `create_time` in µs; with no return read at all, the
 * order's own `update_time` (a failed delivery opens no return); `null` when
 * neither clock exists — read as recent, so the half keeps waiting, bounded by
 * the core's expiry window.
 */
function relogioDaDevolucao(e: EntradaAuditoriaShopee): number | null {
  if (e.devolucoes.length === 0) return e.atualizacaoPedidoUs;
  let maior: number | null = null;
  for (const devolucao of e.devolucoes) {
    if (!devolucao.detalhe.ok) continue;
    const segundos = segundosShopeeUtilizaveis(devolucao.detalhe.valor.create_time);
    if (segundos === null) continue;
    const us = microsDeSegundosShopee(segundos);
    if (maior === null || us > maior) maior = us;
  }
  return maior;
}

/**
 * Was this metric read whole? No failure, no truncation, no unreadable row (it could be
 * this order) and a known total — only then does "not listed" mean anything.
 */
function metricaLidaPorInteiro(e: EntradaAuditoriaShopee, metricId: number): MetricaLida | null {
  const leitura = e.metricas.find((m) => m.metricId === metricId)?.leitura;
  if (leitura?.ok !== true) return null;
  const { completa, totalConhecido, linhasIlegiveis } = leitura.valor;
  return completa && totalConhecido && linhasIlegiveis === 0 ? leitura.valor : null;
}

/**
 * What the metrics show so far, for a `pendente` half. Pure. `naoListada` needs every
 * audited metric read whole ({@link metricaLidaPorInteiro}). ⚠️ Matched by `order_sn` ALONE, not by {@link linhaConta}:
 * an order listed for another reason (an NFR type 1/2) does not move the verdict, but
 * "it is in no metric" would be false.
 */
export function previaReputacao(e: EntradaAuditoriaShopee): PreviaReputacaoAuditoria {
  const naoListada = METRICAS_AUDITADAS.every((id) => {
    const lida = metricaLidaPorInteiro(e, id);
    return lida !== null && !lida.pedidos.some((p) => p.orderSn === e.orderSn);
  });
  return {
    situacao: naoListada
      ? SITUACAO_PREVIA_REPUTACAO.naoListada
      : SITUACAO_PREVIA_REPUTACAO.desconhecido,
    lidaEmUs: e.agoraUs,
  };
}

/** The reputation verdict. Pure. See the module header for the ladder. */
export function montarReputacao(e: EntradaAuditoriaShopee): ReputacaoAuditoriaDevolucao {
  const detalhes: DetalheReputacaoDevolucao[] = [];
  let falha: FalhaLeituraAuditoria | null = null;
  let truncada = false;

  for (const { metricId, leitura } of e.metricas) {
    if (!leitura.ok) {
      // Permission outranks a transient: a retry cannot fix the first.
      if (falha !== FALHA_LEITURA_AUDITORIA.permissao) falha = leitura.falha;
      continue;
    }
    const linha = leitura.valor.pedidos.find((p) => linhaConta(metricId, p, e.orderSn));
    if (linha !== undefined) {
      detalhes.push({
        codigo: `metrica-${String(metricId)}`,
        valorBruto: linha.tipo === null ? null : String(linha.tipo),
      });
    } else if (!leitura.valor.completa) {
      truncada = true;
    }
  }

  const base = { prazoUs: null, detalhes: detalhes.slice(0, MAX_ITENS), motivo: null };
  if (detalhes.length > 0) return { ...base, veredito: VEREDITO_REPUTACAO_DEVOLUCAO.afetada };
  if (falha !== null) {
    return {
      ...base,
      veredito: VEREDITO_REPUTACAO_DEVOLUCAO.desconhecido,
      motivo:
        falha === FALHA_LEITURA_AUDITORIA.permissao
          ? MOTIVO_AUDITORIA_INDISPONIVEL.semPermissaoMetricas
          : MOTIVO_AUDITORIA_INDISPONIVEL.erroDoCanal,
    };
  }
  if (truncada) {
    return {
      ...base,
      veredito: VEREDITO_REPUTACAO_DEVOLUCAO.desconhecido,
      detalhes: [{ codigo: CODIGO_REPUTACAO_SHOPEE.metricaTruncada, valorBruto: null }],
    };
  }

  const naoListado = [{ codigo: CODIGO_REPUTACAO_SHOPEE.naoListado, valorBruto: null }];
  const relogio = relogioDaDevolucao(e);
  const recente = relogio === null || e.agoraUs - relogio <= JANELA_METRICA_RECENTE_DIAS * DIA_US;
  if (!recente) {
    return { ...base, veredito: VEREDITO_REPUTACAO_DEVOLUCAO.desconhecido, detalhes: naoListado };
  }
  return {
    ...base,
    veredito: VEREDITO_REPUTACAO_DEVOLUCAO.pendente,
    detalhes: naoListado,
    previa: previaReputacao(e),
  };
}

/* -------------------------------------------------------------------------- */
/*                                The result                                  */
/* -------------------------------------------------------------------------- */

function leituras(e: EntradaAuditoriaShopee): Leitura<unknown>[] {
  return [
    e.escrow,
    e.statusPedido,
    ...e.devolucoes.map((d) => d.detalhe),
    ...e.metricas.map((m) => m.leitura),
  ];
}

/**
 * Does a metric list this order BECAUSE of a return? Narrower than {@link linhaConta},
 * which decides the reputation impact: a cancellation row, or a non-fulfilment row of an
 * unreadable type, hurts the seller too and proves no return.
 */
function metricaProvaDevolucao(e: EntradaAuditoriaShopee): boolean {
  return e.metricas.some(
    ({ metricId, leitura }) =>
      leitura.ok &&
      leitura.valor.pedidos.some((linha) => {
        if (linha.orderSn !== e.orderSn) return false;
        if (METRICAS_NAO_CUMPRIMENTO.has(metricId)) {
          return linha.tipo === SHOPEE_TIPO_NAO_CUMPRIMENTO_DEVOLUCAO;
        }
        return METRICAS_DEVOLUCAO.has(metricId);
      }),
  );
}

/**
 * Does Shopee show a return for this order? See `temDevolucao` in the shared
 * contract. A yes needs evidence specific to a return: a `return_sn`, a return charge, a
 * return metric, `TO_RETURN`, or the buyer's refund debited in the escrow (a waiting half
 * keeps that in its `previa`, never in `itens`).
 *
 * ⚠️ An impact with another possible cause — a cancellation metric, an unexplained
 * negative escrow — is `null`: shown to the operator, but neither a return nor a "no".
 *
 * `false` needs every source that could have said yes to have been read whole:
 * - the escrow: an absent `return_order_sn_list` (the only list of an order's returns) or
 *   `order_income` is silence, a listed return whose id the reader dropped is not "none",
 *   and an adjustment nobody could classify may be a return charge;
 * - every return metric. The cancellation ones prove no return, so they do not count here.
 *
 * ⚠️ A CANCELLED order answers `null`, never `false`: a failed delivery coming back
 * to the seller opens no `return_sn`, and it can still cost money.
 */
function temDevolucaoNaShopee(
  e: EntradaAuditoriaShopee,
  achados: Pick<ResultadoConferenciaAuditoria, 'tarifas' | 'reputacao'>,
): boolean | null {
  const cobrancaDaDevolucao = achados.tarifas.itens.some(
    (i) => i.codigo !== CODIGO_TARIFA_SHOPEE.escrowNegativoNaoExplicado,
  );
  if (e.devolucoes.length > 0 || cobrancaDaDevolucao || metricaProvaDevolucao(e)) return true;
  const status = e.statusPedido.ok ? e.statusPedido.valor : null;
  if (status === SHOPEE_ORDER_STATUS.toReturn) return true;
  if (!e.escrow.ok) return null;
  const { order_income: income, return_order_sn_list: lista } = e.escrow.valor;
  if (income === null) return null;
  const achadas = tarifasDoEscrow(income);
  if (reembolsoNoEscrow(income, achadas)) return true;
  if (lista === null || lista.length > 0 || achadas.ajustesIlegiveis) return null;
  const metricasDeDevolucao = [...METRICAS_DEVOLUCAO, ...METRICAS_NAO_CUMPRIMENTO];
  if (metricasDeDevolucao.some((id) => metricaLidaPorInteiro(e, id) === null)) return null;
  // An impact no return explains: shown to the operator, never dropped by a "no".
  if (
    achados.tarifas.itens.length > 0 ||
    (achados.tarifas.previa?.retidoCentavos ?? 0) > 0 ||
    achados.reputacao.veredito === VEREDITO_REPUTACAO_DEVOLUCAO.afetada
  ) {
    return null;
  }
  return status === null || status === SHOPEE_ORDER_STATUS.cancelled ? null : false;
}

/**
 * One check's verdict. A dead conta on ANY read ⇒ the whole audit is
 * `indisponivel` (`conta-desconectada`) — the halves would only repeat it.
 */
export function montarResultadoAuditoriaShopee(
  e: EntradaAuditoriaShopee,
): ResultadoConferenciaAuditoria {
  if (leituras(e).some((l) => !l.ok && l.falha === FALHA_LEITURA_AUDITORIA.desconectada)) {
    return resultadoIndisponivel(MOTIVO_AUDITORIA_INDISPONIVEL.contaDesconectada);
  }
  const tarifas = montarTarifas(e);
  const reputacao = montarReputacao(e);
  return {
    tarifas,
    reputacao,
    referencias: {
      claimIds: [],
      returnSns: e.devolucoes.map((d) => d.returnSn).slice(0, MAX_REFERENCIAS),
      orderIds: [e.orderSn],
    },
    // The escrow and the metrics answer per ORDER, never per returned item.
    escopo: ESCOPO_AUDITORIA_DEVOLUCAO.venda,
    motivoIndisponivel: null,
    temDevolucao: temDevolucaoNaShopee(e, { tarifas, reputacao }),
  };
}
