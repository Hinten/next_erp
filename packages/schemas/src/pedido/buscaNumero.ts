import { PEDIDO_AMAZON_REGEX } from '../notificacaoAmazon';
import { INTEGRACAO_FRETE } from '../shared/frete';
import type { QueryPredicate } from '../shared/inicio';
import { ehNumeroPedidoTikTok } from '../tiktokCsv';
import { PEDIDO_NUMERO_WIDTH, formatPedidoNumero } from './numeroErp';

/**
 * What the /pedidos "Inteligente" number search asks Firestore for.
 *
 * - `eq` — a full number in a known format: one index lookup.
 * - `between` — anything else, as a PREFIX range (`value` ≤ numero ≤ `valueTo`).
 *
 * ⚠️ It never answers `contains`, and that is the point (#2479 follow-up). A
 * `contains` is a `regexContains` over every pedido of the list's `ehSaida`
 * slice: on 2026-12-14 each such search scanned ~163k documents (~173k read
 * units, ~16 s) to return a handful, and they were 11.3M of the day's 20.8M
 * production read units. A prefix range rides `pedidos(ehSaida ASC, numero
 * DESC)`: TableView forces a `between` field to lead the sort, so the index
 * seek stops at the page limit. The substring search is still there, but only
 * as the explicitly chosen "Contém" mode, labelled slow on /pedidos.
 */
export type BuscaNumeroPedido =
  | { op: 'eq'; value: string }
  | { op: 'between'; value: string; valueTo: string };

// A numeric prefix followed by a dash could be an incomplete Amazon ID, so it
// doesn't qualify as an ERP ID.
const ERP = /^(?![0-9]+-)[\p{L}0-9]{1,3}-[0-9]{6,}$/u;
// `VEN-42` — the sequence typed without its zero padding. A leading zero means
// the operator is typing the padded form (`VEN-0004`), which stays a prefix.
const ERP_CURTO = /^(?![0-9]+-)([\p{L}0-9]{1,3})-([1-9][0-9]*)$/u;
const LOJA_INTEGRADA = /^[25][0-9]{4}$/;
const MERCADO_LIVRE = /^2000[0-9]{12}$/;
const SHOPEE = /^[0-9]{6}[A-Za-z0-9]{8}$/;
// The start of an ERP or Shopee number — the two formats stored UPPERCASE, so
// a prefix of either is uppercased. Anything else keeps the case it was typed
// in: a range is case-sensitive, and guessing would hide a number stored in
// another case (the substring "Contém" mode is the case-insensitive one).
const PARCIAL_MAIUSCULO = /^(?:(?![0-9]+-)[\p{L}0-9]{1,3}(?:-[0-9]*)?|[0-9]{6}[A-Za-z0-9]{0,8})$/u;

/**
 * U+F8FF, a very high private-use code point: `prefix + FIM_DO_PREFIXO` is an
 * upper bound above every string that starts with `prefix` (the same sentinel
 * the /produtos nome search uses).
 */
const FIM_DO_PREFIXO = '\uf8ff';

/**
 * ⚠️ Idempotent on its own output — `buscaNumeroPedido(r.value)` returns `r`
 * again. The URL keeps a smart filter as `smart:<value>` and re-runs this on
 * reload, so a value that re-classified differently would change the search
 * behind a link.
 */
export function buscaNumeroPedido(input: string): BuscaNumeroPedido {
  const value = input.trim();
  if (ERP.test(value) || SHOPEE.test(value)) return { op: 'eq', value: value.toUpperCase() };
  if (
    LOJA_INTEGRADA.test(value) ||
    PEDIDO_AMAZON_REGEX.test(value) ||
    MERCADO_LIVRE.test(value) ||
    ehNumeroPedidoTikTok(value)
  ) {
    return { op: 'eq', value };
  }
  const curto = ERP_CURTO.exec(value);
  if (curto && curto[2]!.length < PEDIDO_NUMERO_WIDTH) {
    return { op: 'eq', value: formatPedidoNumero(curto[1]!.toUpperCase(), Number(curto[2])) };
  }
  const prefixo = PARCIAL_MAIUSCULO.test(value) ? value.toUpperCase() : value;
  return { op: 'between', value: prefixo, valueTo: prefixo + FIM_DO_PREFIXO };
}

// Only accelerate the observed 4xxxxxxxxxx shipment family and Correios BR
// codes. Other carriers and shipment formats still participate in the OR.
const ENVIO_ML = /^4[0-9]{10}$/;
const CORREIOS = /^[a-z]{2}[0-9]{9}BR$/i;

export function rastreioCorreios(value: string): string | null {
  return CORREIOS.test(value) ? value.toUpperCase() : null;
}

function envioML(value: string): QueryPredicate {
  return {
    and: [
      { field: 'freteInicial.externalId', op: 'eq', value },
      {
        field: 'freteInicial.externalOptionIntegracao',
        op: 'eq',
        value: INTEGRACAO_FRETE.mercadoLivre,
      },
    ],
  };
}

function rastreio(value: string): QueryPredicate {
  return { field: 'freteInicial.codRastreio', op: 'eq', value };
}

function combinada(value: string, prefixo: string) {
  const valueTo = prefixo + FIM_DO_PREFIXO;
  const predicate: QueryPredicate = {
    or: [
      {
        and: [
          { field: 'numero', op: 'gte', value: prefixo },
          { field: 'numero', op: 'lte', value: valueTo },
        ],
      },
      envioML(value),
      rastreio(value),
    ],
  };
  // Keep the original case for carrier identifiers and URL round trips.
  return {
    op: 'between' as const,
    value,
    valueTo,
    predicate,
    smartLabel: 'Número, envio ML ou rastreio',
  };
}

export function buscaInteligentePedido(input: string) {
  const numero = buscaNumeroPedido(input);
  if (numero.op === 'eq') return numero;
  const value = input.trim();
  if (ENVIO_ML.test(value)) {
    return { op: 'eq' as const, value, predicate: envioML(value), smartLabel: 'Envio ML' };
  }
  const codigo = rastreioCorreios(value);
  if (codigo) {
    return {
      op: 'eq' as const,
      value: codigo,
      predicate: rastreio(codigo),
      smartLabel: 'Rastreio',
    };
  }
  return combinada(value, numero.value);
}

export function alternativasBuscaPedido(value: string) {
  return ENVIO_ML.test(value) || CORREIOS.test(value) ? [combinada(value, value)] : [];
}
