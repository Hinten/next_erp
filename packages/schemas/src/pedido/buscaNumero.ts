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

export function envioMercadoLivreConhecido(value: string): boolean {
  return ENVIO_ML.test(value);
}

export function rastreioCorreios(value: string): string | null {
  return CORREIOS.test(value) ? value.toUpperCase() : null;
}

const SHOPEE_XPRESS = /^BR[0-9]{12}[A-Z]$/i;

/** A complete Correios or Shopee Xpress code, uppercased. `null` for any other shape. */
export function rastreioConhecido(value: string): string | null {
  return rastreioCorreios(value) ?? (SHOPEE_XPRESS.test(value) ? value.toUpperCase() : null);
}

/**
 * A typed, pasted or scanned tracking code, as it is stored.
 *
 * Invisible format characters come along when a code is copied from a
 * marketplace page, and an exact lookup misses with them. Only the known
 * shapes are uppercased: the lookup is case-sensitive, and another carrier's
 * code may be stored in lower case.
 */
export function normalizarRastreio(input: string): string {
  const value = input.replace(/\p{Cf}/gu, '').trim();
  return rastreioConhecido(value) ?? value;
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

/**
 * The numero PREFIX range alone — never ORed with the shipping branches.
 *
 * ⚠️ An `or` of (numero range, envio ML, rastreio) is NOT index-seekable, even
 * though every branch has its own composite index (`buscaNumero.indexes.test.ts`).
 * The planner walks `pedidos(ehSaida, numero DESC)` and filters each row against
 * the whole OR, so a term matching nothing read the entire `ehSaida` slice: in
 * production, week of 2026-12-14, 163,244 documents per search for 0 results.
 * The shipping branches therefore run as separate exact stages in
 * `alternativasBuscaPedido`, only when this range returns no rows.
 *
 * The range travels as a `predicate` so `value` keeps the input as typed: the
 * fallbacks receive it, and a carrier code must not be uppercased. A predicate
 * also keeps TableView's `numero desc` default for this search.
 */
function prefixoNumero(value: string, prefixo: string) {
  const valueTo = prefixo + FIM_DO_PREFIXO;
  const predicate: QueryPredicate = {
    and: [
      { field: 'numero', op: 'gte', value: prefixo },
      { field: 'numero', op: 'lte', value: valueTo },
    ],
  };
  return {
    op: 'between' as const,
    value,
    valueTo,
    predicate,
    smartLabel: 'Número começa com',
  };
}

function estagioEnvioML(value: string) {
  return { op: 'eq' as const, value, predicate: envioML(value), smartLabel: 'Envio ML' };
}

function estagioRastreio(value: string) {
  return { op: 'eq' as const, value, predicate: rastreio(value), smartLabel: 'Rastreio' };
}

export function buscaInteligentePedido(input: string) {
  const numero = buscaNumeroPedido(input);
  if (numero.op === 'eq') return numero;
  const value = input.trim();
  if (envioMercadoLivreConhecido(value)) return estagioEnvioML(value);
  const codigo = rastreioCorreios(value);
  if (codigo) return estagioRastreio(codigo);
  return prefixoNumero(value, numero.value);
}

/**
 * The stages TableView tries, in order, only while the previous one returned no
 * rows. Each is ONE index seek (see `prefixoNumero` for why they are never ORed).
 *
 * A fallback, not a union: when the term is a numero prefix AND another pedido's
 * shipping code, only the numero matches show. A full ERP/marketplace number has
 * no fallback at all.
 */
export function alternativasBuscaPedido(input: string) {
  const value = input.trim();
  if (envioMercadoLivreConhecido(value))
    return [prefixoNumero(value, value), estagioRastreio(value)];
  if (CORREIOS.test(value)) return [prefixoNumero(value, value)];
  if (buscaNumeroPedido(value).op === 'eq') return [];
  return [estagioEnvioML(value), estagioRastreio(value)];
}
