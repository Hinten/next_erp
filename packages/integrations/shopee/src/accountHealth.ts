/**
 * Account health — the path, request shape, guard, metric ids and page reader of
 * `v2.account_health.get_metric_source_detail`, the ONE call that says which
 * ORDERS a seller metric counted. The return audit
 * (`apps/shopee/lib/shopee/devolucoes/auditoria.ts`) reads it to answer "did this
 * return count against the shop?".
 *
 * The operation itself is `api.ts`'s ({@link ShopeeClient.getMetricSourceDetail})
 * and the response schema is `types.ts`'s section "Account health". This module
 * holds what they share — the `devolucoes.ts` split, for the same reason.
 *
 * ⚠️ **This module never imports `api.ts`** — the edge runs the other way.
 *
 * ⚠️ **Every guard runs BEFORE the access token is asked for**, and every branch
 * is a `ShopeeConfigError` — a caller bug, never a provider failure.
 *
 * ⚠️ **UNVERIFIED on any wire.** The metric ids, the `page_no` base (1), the page
 * bound and the list names come from the page and the BR seller-centre metric
 * list; nobody has captured a body. In particular:
 *
 * - **The metric covers the CURRENT PERIOD only and has no order filter**, so a
 *   reader must page the whole metric to find one order, and an order that is
 *   NOT listed is "not listed (yet)" — never "not affected".
 * - **Access is a separate app permission** (`account_health`); an app without
 *   it is refused, and the audit reports `sem-permissao-metricas` rather than a
 *   clean verdict.
 */
import { ShopeeConfigError } from './errors';
import type { ShopeeMetricSourceDetail } from './types';

/** `GET` — ONE page of the orders one metric counted this period. */
export const SHOPEE_GET_METRIC_SOURCE_DETAIL_PATH =
  '/api/v2/account_health/get_metric_source_detail';

/**
 * `page_size` upper bound. ⚠️ UNVERIFIED: the page documents a default of 10 and
 * no maximum the audit could rely on; 100 is the house bound of every other
 * Shopee list read here, and Shopee's own refusal stays the arbiter.
 */
export const SHOPEE_METRIC_SOURCE_DETAIL_MAX_PAGE_SIZE = 100;

/**
 * The metric ids the return audit reads — each "All Channels" metric beside its
 * "NDD" twin (next-day-delivery channels). ⚠️ Ids are Shopee's, verbatim.
 */
export const SHOPEE_METRICA_CONTA = {
  /** Non-Fulfilment Rate (All Channels) — rows typed by `non_fulfillment_type`. */
  naoCumprimento: 3,
  /** Cancellation Rate (All Channels). */
  cancelamento: 42,
  /** Return-refund Rate (All Channels). */
  devolucaoReembolso: 43,
  /** Non-Fulfilment Rate (NDD). */
  naoCumprimentoNdd: 88,
  /** Cancellation Rate (NDD). */
  cancelamentoNdd: 91,
  /** Return-refund Rate (NDD). */
  devolucaoReembolsoNdd: 92,
} as const satisfies Record<string, number>;
export type ShopeeMetricaConta = (typeof SHOPEE_METRICA_CONTA)[keyof typeof SHOPEE_METRICA_CONTA];

/** `non_fulfillment_type` 3 — "Return Refunds", the only NFR type a return causes. */
export const SHOPEE_TIPO_NAO_CUMPRIMENTO_DEVOLUCAO = 3;

/** `get_metric_source_detail` — ONE page. */
export interface GetMetricSourceDetailParams {
  /** A positive safe integer — see {@link SHOPEE_METRICA_CONTA}. */
  readonly metricId: number;
  /** 1-BASED (the page's default is 1). A safe integer `>= 1`, sent verbatim. */
  readonly pageNo: number;
  /** 1…{@link SHOPEE_METRIC_SOURCE_DETAIL_MAX_PAGE_SIZE}. */
  readonly pageSize: number;
}

/** Every `get_metric_source_detail` bound, checked BEFORE the access token is asked for. */
export function assertMetricSourceDetailParams(p: GetMetricSourceDetailParams): void {
  const metrica: unknown = p.metricId;
  if (typeof metrica !== 'number' || !Number.isSafeInteger(metrica) || metrica <= 0) {
    throw new ShopeeConfigError(
      `metric_id deve ser um inteiro positivo (recebido: ${typeof metrica}).`,
    );
  }
  const pagina: unknown = p.pageNo;
  if (typeof pagina !== 'number' || !Number.isSafeInteger(pagina) || pagina < 1) {
    throw new ShopeeConfigError(`page_no deve ser um inteiro >= 1 (recebido: ${typeof pagina}).`);
  }
  const tamanho: unknown = p.pageSize;
  if (
    typeof tamanho !== 'number' ||
    !Number.isSafeInteger(tamanho) ||
    tamanho < 1 ||
    tamanho > SHOPEE_METRIC_SOURCE_DETAIL_MAX_PAGE_SIZE
  ) {
    throw new ShopeeConfigError(
      `page_size deve ser um inteiro de 1 a ${String(SHOPEE_METRIC_SOURCE_DETAIL_MAX_PAGE_SIZE)} (recebido: ${typeof tamanho}).`,
    );
  }
}

/** Which list of the page a row came from. */
export type ListaDeFonteDeMetrica = 'naoCumprimento' | 'cancelamento' | 'devolucaoReembolso';

/** One order a metric page listed, with the type code its list carries (or `null`). */
export interface PedidoDeMetrica {
  readonly orderSn: string;
  readonly lista: ListaDeFonteDeMetrica;
  /** `non_fulfillment_type` / `cancellation_type`, verbatim; `null` when absent or unreadable. */
  readonly tipo: number | null;
}

/** One page, read: the rows, the unreadable-row count and the terminator's inputs. */
export interface PaginaDeMetrica {
  readonly pedidos: readonly PedidoDeMetrica[];
  /** Rows the schema nulled — above zero reads as drift, never as "nothing listed". */
  readonly linhasIlegiveis: number;
  /** Rows on THIS page, readable or not — what the pager counts against `totalCount`. */
  readonly linhasNaPagina: number;
  /** `total_count`, or `null` when unreadable. */
  readonly totalCount: number | null;
}

/**
 * The ONE reader of a metric page — every list flattened, each row tagged with
 * its list and its type code. A `null` LIST contributes nothing and is not an
 * error here: the pager's terminator (`linhasNaPagina`, `totalCount`) is what
 * notices a page that said less than it promised.
 */
export function lerPaginaDeMetrica(pagina: ShopeeMetricSourceDetail): PaginaDeMetrica {
  const pedidos: PedidoDeMetrica[] = [];
  let linhasIlegiveis = 0;
  let linhasNaPagina = 0;
  const listas: readonly [ListaDeFonteDeMetrica, ShopeeMetricSourceDetail['nfr_order_list']][] = [
    ['naoCumprimento', pagina.nfr_order_list],
    ['cancelamento', pagina.cancellation_order_list],
    ['devolucaoReembolso', pagina.return_refund_order_list],
  ];
  for (const [lista, linhas] of listas) {
    for (const linha of linhas ?? []) {
      linhasNaPagina += 1;
      if (linha === null) {
        linhasIlegiveis += 1;
        continue;
      }
      const tipo =
        lista === 'naoCumprimento'
          ? linha.non_fulfillment_type
          : lista === 'cancelamento'
            ? linha.cancellation_type
            : null;
      pedidos.push({ orderSn: linha.order_sn, lista, tipo });
    }
  }
  return { pedidos, linhasIlegiveis, linhasNaPagina, totalCount: pagina.total_count };
}
