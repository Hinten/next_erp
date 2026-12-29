/**
 * `update_stock`'s documented partial refusal: the error whose body still says
 * what happened to each model. Shared by the stock send and by the publish that
 * re-creates variations (`anuncios/recriarVariacoes.ts`).
 */
import {
  type ShopeeApiPartialError,
  shopeeCodeSemPrefixoDeModulo,
} from '@delfrance/integrations-shopee';

/**
 * The ONE code the page documents as carrying a `failure_list` beside a
 * non-empty `error` — the whole reason `payloadNoErro` exists on this operation.
 */
const CODIGO_PARCIAL_DECLARADO = 'error_busi_update_stock_failed';

/**
 * Whether a {@link ShopeeApiPartialError} is the partial the seam declares, or
 * merely an ordinary refusal whose body happened to re-parse.
 *
 * ⚠️ The transport's flag is CODE-BLIND by design, so the class is evidence
 * that the payload survived — never evidence of what the refusal MEANS. Only
 * the declared code may be read per model; everything else is a refusal of the
 * whole call.
 */
export function ehParcialDeclarado(err: ShopeeApiPartialError): boolean {
  const nu = shopeeCodeSemPrefixoDeModulo(err.code) ?? err.code;
  return nu === CODIGO_PARCIAL_DECLARADO;
}
