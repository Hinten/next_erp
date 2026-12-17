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
 * `get_escrow_detail` (never the batch, which lacks these fields):
 *
 * - `reverse_shipping_fee` NET of `rsf_seller_protection_fee_claim_amount` — the
 *   return shipping the seller-protection programme did not cover;
 * - `final_return_to_seller_shipping_fee` — a failed delivery's way back;
 * - every RETURN-RELATED `order_adjustment` row ({@link ajusteEhDaDevolucao}):
 *   a negative amount is a charge (`itens`), a positive one a credit back to the
 *   seller (`estornadas`). "Return Handling Fee deduction" exists since
 *   2026-12-03; "Return Refund deduction" too.
 *
 * Signs are UNVERIFIED on a BR wire, so the escrow fee fields are read by their
 * MAGNITUDE; an adjustment's sign is the page's documented one.
 *
 * The verdict:
 *
 * - the escrow is not FINAL — the order is not `COMPLETED` / `CANCELLED`
 *   (`escrow_amount` "will change before order is completed", and
 *   `get_escrow_detail` carries no release clock) — or any return's
 *   `shipping_fee_responsibility` is `Pending` (or a token this build does not
 *   know), or any return is still OPEN (its `status` is not in
 *   `STATUS_DEVOLUCAO_TERMINAIS` — fail closed: only `CLOSED` / `CANCELLED`
 *   are settled, an unknown token is open), or NO return detail was read at
 *   all (no `return_sn` known yet) ⇒ `pendente`, with what was found so far.
 *   ⚠️ A COMPLETED order is not a settled return: the escrow is released first
 *   and the return's own charges ("Return Handling Fee deduction", the reverse
 *   shipping) post as adjustments AFTER it, so a return still moving can be
 *   charged on the next check — `nenhuma` / `cobradas` would stop that check;
 * - final and something found ⇒ `cobradas`;
 * - final, nothing found, and Shopee POSITIVELY sent the return fields
 *   (`reverse_shipping_fee` present) with every adjustment classifiable ⇒
 *   `nenhuma`;
 * - otherwise ⇒ `desconhecido` (no motivo: nothing failed, Shopee just did not
 *   say).
 *
 * ⚠️ `Seller` responsibility is decided BEFORE Easy Return coverage, so it never
 * decides anything alone: the escrow amounts are the evidence, and a `Seller`
 * return whose reverse fee the claim fully covered is `nenhuma`.
 *
 * ⚠️ Refunded SALE fees (commission given back on a return) are NOT computed
 * here: Shopee documents no field for them, and the diff against the stored
 * `pagamento.marketplace.taxas` the plan mentions is a follow-up. `estornadas`
 * only carries positive return-related adjustments.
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
 * only and has no order filter, so "not listed" means "not listed (yet)":
 *
 * - while the return is recent (its `create_time` within
 *   {@link JANELA_METRICA_RECENTE_DIAS}, or no return clock at all) ⇒ `pendente`
 *   — the next check may find it;
 * - after that ⇒ `desconhecido` (no motivo) — the period that could have counted
 *   it has rolled over, and Shopee keeps no history we can read.
 *
 * A failed metric read ⇒ `desconhecido` + `sem-permissao-metricas` (permission)
 * or `erro-do-canal`; a metric whose paging was truncated by our page cap ⇒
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
  MOTIVO_AUDITORIA_INDISPONIVEL,
  VEREDITO_REPUTACAO_DEVOLUCAO,
  VEREDITO_TARIFAS_DEVOLUCAO,
  type DetalheReputacaoDevolucao,
  type ReputacaoAuditoriaDevolucao,
  type ResultadoConferenciaAuditoria,
  type TarifasAuditoriaDevolucao,
  type ValorAuditoriaDevolucao,
} from '@delfrance/schemas';

import { microsDeSegundosShopee, segundosShopeeUtilizaveis } from '../pedidos/orderMapping';
import { SHOPEE_ORDER_STATUS } from '../pedidos/orderStatusMaps';
import { STATUS_DEVOLUCAO_TERMINAIS } from './devolucaoMapping';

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
  /** `false` when our page cap stopped the walk before `total_count`. */
  readonly completa: boolean;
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

/** The two NFR metrics, where only `non_fulfillment_type` 3 is a return. */
const METRICAS_NAO_CUMPRIMENTO: ReadonlySet<number> = new Set([
  SHOPEE_METRICA_CONTA.naoCumprimento,
  SHOPEE_METRICA_CONTA.naoCumprimentoNdd,
]);

/**
 * `shipping_fee_responsibility` — the page's three tokens. Exact,
 * case-sensitive. `Pending` and any token NOT in this table read as pending
 * (fail closed: an unknown value keeps the audit re-checking instead of
 * concluding); an ABSENT value (`null`, a non-BR return) decides nothing.
 */
export const RESPONSABILIDADE_FRETE_DEVOLUCAO = {
  pendente: 'Pending',
  vendedor: 'Seller',
  shopee: 'Shopee',
} as const;

const RESPONSABILIDADES_DEFINIDAS: ReadonlySet<string> = new Set([
  RESPONSABILIDADE_FRETE_DEVOLUCAO.vendedor,
  RESPONSABILIDADE_FRETE_DEVOLUCAO.shopee,
]);

/** The order statuses after which the escrow no longer moves. */
const STATUS_ESCROW_FINAL: ReadonlySet<string> = new Set([
  SHOPEE_ORDER_STATUS.completed,
  SHOPEE_ORDER_STATUS.cancelled,
]);

/** `codigo` / `fonte` tokens this builder writes — Shopee's own field names where there is one. */
export const CODIGO_TARIFA_SHOPEE = {
  freteReverso: 'reverse_shipping_fee',
  freteRetornoAoVendedor: 'final_return_to_seller_shipping_fee',
  ajuste: 'order_adjustment',
} as const;
export const FONTE_ESCROW = 'escrow';

/** The reputation detail codes this builder writes. */
export const CODIGO_REPUTACAO_SHOPEE = {
  naoListado: 'nao-listado-no-periodo',
  metricaTruncada: 'metrica-truncada',
} as const;

/** The schema's caps (`auditoriaDevolucao.ts`). */
const MAX_ITENS = 50;
const MAX_REFERENCIAS = 20;
const MAX_DESCRICAO = 500;

/* -------------------------------------------------------------------------- */
/*                        Which adjustments are the return's                  */
/* -------------------------------------------------------------------------- */

/** The labels on record, folded (see {@link ajusteEhDaDevolucao}). */
const MOTIVOS_AJUSTE_DEVOLUCAO: ReadonlySet<string> = new Set([
  'return handling fee deduction',
  'return refund deduction',
]);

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
  const dobrado = motivo.trim().replace(/\s+/g, ' ').toLowerCase();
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
): ValorAuditoriaDevolucao {
  return {
    codigo,
    descricao: descricao === null ? null : descricao.slice(0, MAX_DESCRICAO),
    valorCentavos: centavos,
    fonte: FONTE_ESCROW,
  };
}

/** What the escrow says about the return's money. */
export interface TarifasDoEscrow {
  readonly itens: readonly ValorAuditoriaDevolucao[];
  readonly estornadas: readonly ValorAuditoriaDevolucao[];
  /** Shopee SENT the return-shipping field (even as 0) — the positive "none" evidence. */
  readonly camposDeDevolucaoPresentes: boolean;
  /** An adjustment we could not read or classify — "none" can no longer be claimed. */
  readonly ajustesIlegiveis: boolean;
}

/** The fee half of the escrow, read. Pure. */
export function tarifasDoEscrow(income: ShopeeOrderIncome): TarifasDoEscrow {
  const itens: ValorAuditoriaDevolucao[] = [];
  const estornadas: ValorAuditoriaDevolucao[] = [];

  const reverso = magnitudeCentavos(income.reverse_shipping_fee);
  const coberto = magnitudeCentavos(income.rsf_seller_protection_fee_claim_amount) ?? 0;
  const liquido = (reverso ?? 0) - coberto;
  if (liquido > 0) itens.push(valor(CODIGO_TARIFA_SHOPEE.freteReverso, null, liquido));

  const retorno = magnitudeCentavos(income.final_return_to_seller_shipping_fee) ?? 0;
  if (retorno > 0) itens.push(valor(CODIGO_TARIFA_SHOPEE.freteRetornoAoVendedor, null, retorno));

  let ajustesIlegiveis = false;
  const ajustes = income.order_adjustment;
  if (ajustes === null) {
    // No readable list: a non-zero total is an adjustment we cannot classify.
    const total = income.total_adjustment_amount;
    if (total !== null && centavosDeReais(total) !== 0) ajustesIlegiveis = true;
  } else {
    for (const ajuste of ajustes) {
      if (ajuste === null) {
        ajustesIlegiveis = true;
        continue;
      }
      const centavos = ajuste.amount === null ? 0 : centavosDeReais(ajuste.amount);
      if (centavos === 0) continue;
      const motivo = ajuste.adjustment_reason;
      if (motivo === null) {
        ajustesIlegiveis = true;
        continue;
      }
      if (!ajusteEhDaDevolucao(motivo)) continue;
      // `descricao` keeps Shopee's raw label, untrimmed.
      const linha = valor(CODIGO_TARIFA_SHOPEE.ajuste, motivo, Math.abs(centavos));
      if (centavos < 0) itens.push(linha);
      else estornadas.push(linha);
    }
  }

  return {
    itens: itens.slice(0, MAX_ITENS),
    estornadas: estornadas.slice(0, MAX_ITENS),
    camposDeDevolucaoPresentes: reverso !== null,
    ajustesIlegiveis,
  };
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
    itens: achadas === null ? [] : [...achadas.itens],
    estornadas: achadas === null ? [] : [...achadas.estornadas],
    motivo,
  };
}

/** Is any return's shipping responsibility still undecided? See {@link RESPONSABILIDADE_FRETE_DEVOLUCAO}. */
function responsabilidadePendente(detalhe: ShopeeReturnDetail): boolean {
  const r = detalhe.shipping_fee_responsibility;
  return r !== null && !RESPONSABILIDADES_DEFINIDAS.has(r);
}

/** The fee verdict. Pure. See the module header for the ladder. */
export function montarTarifas(e: EntradaAuditoriaShopee): TarifasAuditoriaDevolucao {
  if (!e.escrow.ok) return tarifasDesconhecidas(motivoDaFalhaDeTarifas(e.escrow.falha));
  const income = e.escrow.valor.order_income;
  // A body with no `order_income` has no money to read — retried, never "none".
  if (income === null) return tarifasDesconhecidas(MOTIVO_AUDITORIA_INDISPONIVEL.erroDoCanal);
  const achadas = tarifasDoEscrow(income);

  for (const devolucao of e.devolucoes) {
    if (!devolucao.detalhe.ok) {
      return tarifasDesconhecidas(motivoDaFalhaDeTarifas(devolucao.detalhe.falha), achadas);
    }
  }
  if (!e.statusPedido.ok) {
    return tarifasDesconhecidas(motivoDaFalhaDeTarifas(e.statusPedido.falha), achadas);
  }

  const escrowFinal =
    e.statusPedido.valor !== null && STATUS_ESCROW_FINAL.has(e.statusPedido.valor);
  const pendenteResponsabilidade = e.devolucoes.some(
    (d) => d.detalhe.ok && responsabilidadePendente(d.detalhe.valor),
  );
  // Every detail is read by now (a failed one returned above). An open return
  // can still be charged after the escrow release; no return read at all is no
  // evidence the return is over — both keep the half re-checking.
  const devolucaoAberta = e.devolucoes.some(
    (d) => d.detalhe.ok && !STATUS_DEVOLUCAO_TERMINAIS.has(d.detalhe.valor.status),
  );
  const semDevolucaoLida = e.devolucoes.length === 0;
  const base = {
    totalCentavos: 0,
    itens: [...achadas.itens],
    estornadas: [...achadas.estornadas],
    motivo: null,
  };

  if (!escrowFinal || pendenteResponsabilidade || devolucaoAberta || semDevolucaoLida) {
    return { ...base, veredito: VEREDITO_TARIFAS_DEVOLUCAO.pendente };
  }
  if (achadas.itens.length > 0) return { ...base, veredito: VEREDITO_TARIFAS_DEVOLUCAO.cobradas };
  if (achadas.camposDeDevolucaoPresentes && !achadas.ajustesIlegiveis) {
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

/** The newest return `create_time` in µs, or `null` when no return carries one. */
function relogioDaDevolucao(e: EntradaAuditoriaShopee): number | null {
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
  return {
    ...base,
    veredito: recente
      ? VEREDITO_REPUTACAO_DEVOLUCAO.pendente
      : VEREDITO_REPUTACAO_DEVOLUCAO.desconhecido,
    detalhes: naoListado,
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
 * One check's verdict. A dead conta on ANY read ⇒ the whole audit is
 * `indisponivel` (`conta-desconectada`) — the halves would only repeat it.
 */
export function montarResultadoAuditoriaShopee(
  e: EntradaAuditoriaShopee,
): ResultadoConferenciaAuditoria {
  if (leituras(e).some((l) => !l.ok && l.falha === FALHA_LEITURA_AUDITORIA.desconectada)) {
    return resultadoIndisponivel(MOTIVO_AUDITORIA_INDISPONIVEL.contaDesconectada);
  }
  return {
    tarifas: montarTarifas(e),
    reputacao: montarReputacao(e),
    referencias: {
      claimIds: [],
      returnSns: e.devolucoes.map((d) => d.returnSn).slice(0, MAX_REFERENCIAS),
      orderIds: [e.orderSn],
    },
    motivoIndisponivel: null,
  };
}
