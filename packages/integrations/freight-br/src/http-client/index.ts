/**
 * Browser-safe entry — the typed client for the `apps/melhor-envio`
 * Melhor Envio freight routes. Imported by `apps/web`. No server deps.
 */
export * from '../melhor-envio/incidente';
export {
  createFreightHttpClient,
  FREIGHT_NIVEL_POR_OPERACAO,
  FREIGHT_PRAZO_MS,
  type FreightAgenciasResult,
  type FreightComprarResult,
  type FreightContaResult,
  type FreightHttpClient,
  type FreightHttpClientConfig,
  type FreightImprimirResult,
  type FreightOAuthStartResult,
  type FreightRastrearResult,
  type FreightServicosResult,
  type FreightSituacaoEtiquetaResult,
} from './client';

export {
  FREIGHT_CODIGO_COMPRA_EM_ANDAMENTO,
  FREIGHT_CODIGO_ETIQUETA_DESVINCULADA,
  FREIGHT_CODIGO_ME_TIMEOUT,
  FREIGHT_CODIGO_SUBSTITUICAO_RECUSADA,
  FreightAuthError,
  FreightBadRequestError,
  FreightCompraEmAndamentoError,
  FreightEtiquetaDesvinculadaError,
  FreightHttpError,
  FreightLabelTerminalError,
  FreightNetworkError,
  FreightNotFoundError,
  FreightPrecoCarrinhoError,
  FreightReauthRequiredError,
  FreightSchemaError,
  FreightServerError,
  FreightSubstituicaoRecusadaError,
  FreightTimeoutError,
  FreightValidationError,
} from './errors';

// Re-export the ME wire types apps/web needs to build calculate requests
// and render quote responses (type-only — erased from the bundle).
export type {
  Agency,
  Balance,
  CalculateOption,
  CalculateRequest,
  CalculateResponse,
  Company,
  DimensionsWeight,
  Me,
  ShipmentService,
} from '../melhor-envio/types';
// What Melhor Envio says about a label, and which of those may be bought over —
// pure, shared with the server so the window and the buy cannot disagree.
export {
  SITUACOES_RETOMAVEIS,
  SITUACOES_SUBSTITUIVEIS,
  type SituacaoEtiqueta,
} from '../melhor-envio/situacaoEtiqueta';
export { isErroredOption, meOptionPrice, parseMePrice } from '../melhor-envio/types';

// Pure request builder (package-vs-volumes) — apps/web composes the
// calculate request with it before calling `client.calculate`.
export {
  buildCalculatePayload,
  toVolumeInput,
  type BuildCalculateParams,
  type FreteVolumeLike,
  type VolumeInput,
} from '../melhor-envio/calculate';

// Pure cart-item builder + its primitive inputs — apps/web resolves the
// pedido/filial/endereço/cliente into these and composes the `comprar`
// request before calling `client.comprar`. Domain-neutral, no server deps.
export {
  buildCartItem,
  withCartAgency,
  type BuildCartItemParams,
  type CartAddressInput,
  type CartOptionsInput,
  type CartProductInput,
} from '../melhor-envio/cart';
export type { CartInsertRequest } from '../melhor-envio/types';
