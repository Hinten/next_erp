import type { Produto } from '../collection/produto';
import { CAMPOS_DIMENSOES_KIT, type CampoDimensoesKit } from './dimensoesKit';

/**
 * What a new produto starts with, matching the Flutter constructor
 * (`models.dart:1320-1333`). The one copy shared by the ERP's "Novo produto"
 * screen (which pre-fills the form with it) and the catalog MCP's
 * `propor_produto` (which uses the weight and box through
 * {@link medidasPadraoOmitidas}).
 *
 * The dimensions/weight seed sensible shipping values (and `crossdocking` 0) so
 * freight quoting works out of the box on a fresh produto. The boolean flags —
 * including `publicado` — fall to `false` via ObjectView's `buildEmptyDefaults`,
 * so a new produto starts as a DRAFT, matching Flutter (`this.publicado=false`).
 * `propagatePriceToChildren` defaults to `true` to match the schema default and
 * legacy Flutter behavior where parent price changes cascade to variations.
 */
export const PRODUTO_CREATE_DEFAULTS = {
  pesoLiquidoKg: 0.9,
  pesoBrutoKg: 1,
  alturaCm: 5,
  larguraCm: 10,
  profundidadeCm: 10,
  crossdocking: 0,
  propagatePriceToChildren: true,
} as const satisfies Partial<Produto>;

/**
 * The default weight and box for the fields a new produto's input OMITS. An
 * explicit `null` is an answer ("leave it empty") and gets no default. A
 * defaulted net weight never exceeds a given gross one, nor the reverse: a 300 g
 * product must not come out with 0.9 kg net inside 0.3 kg gross.
 *
 * Never call it for a kit: its weight and box come from its components (#2358).
 */
export function medidasPadraoOmitidas(
  informado: Partial<Record<CampoDimensoesKit, number | null>>,
): Partial<Record<CampoDimensoesKit, number>> {
  const padrao: Partial<Record<CampoDimensoesKit, number>> = {};
  for (const campo of CAMPOS_DIMENSOES_KIT)
    if (informado[campo] === undefined) padrao[campo] = PRODUTO_CREATE_DEFAULTS[campo];
  const { pesoBrutoKg: bruto, pesoLiquidoKg: liquido } = informado;
  if (padrao.pesoLiquidoKg !== undefined && bruto != null)
    padrao.pesoLiquidoKg = Math.min(padrao.pesoLiquidoKg, bruto);
  if (padrao.pesoBrutoKg !== undefined && liquido != null)
    padrao.pesoBrutoKg = Math.max(padrao.pesoBrutoKg, liquido);
  return padrao;
}
