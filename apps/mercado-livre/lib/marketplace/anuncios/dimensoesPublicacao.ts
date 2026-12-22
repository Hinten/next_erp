/**
 * Which weight and box a Mercado Livre publish sends, and where (#2358).
 *
 * The planner itself is PURE and lives in `@delfrance/schemas`
 * (`planejarDimensoesPublicacaoMl`, `dimensoesPublicacaoMl.ts`) so the web ML
 * tab shows exactly what this publish sends; it is re-exported here under its
 * historical names. This file keeps the fiscal half
 * ({@link alvoFiscalComPesosEfetivos}).
 */
import {
  issueRecusaDimensoesMl,
  planejarDimensoesPublicacaoMl,
  type DimensoesEfetivas,
  type FormaDimensoesMl,
  type PlanoDimensoesMl,
  type ProdutoDoPlanoDimensoesMl,
} from '@delfrance/schemas';

import type { AlvoFiscal, ProdutoFiscal } from './dadosFiscais';

export type FormaDoAnuncio = FormaDimensoesMl;
export type ProdutoDoPlano = ProdutoDoPlanoDimensoesMl;
export type PlanoDimensoes = PlanoDimensoesMl;
export const issueRecusaDimensoes = issueRecusaDimensoesMl;
export const planejarDimensoesPublicacao = planejarDimensoesPublicacaoMl;

function pesosDe(e: DimensoesEfetivas): Pick<ProdutoFiscal, 'pesoBrutoKg' | 'pesoLiquidoKg'> {
  if (e.origem === 'recusado') return { pesoBrutoKg: null, pesoLiquidoKg: null };
  return { pesoBrutoKg: e.dimensoes.pesoBrutoKg, pesoLiquidoKg: e.dimensoes.pesoLiquidoKg };
}

/**
 * A fiscal SKU with its EFFECTIVE weights (#2358): the fiscal record's
 * `net_weight`/`gross_weight` must come from a kit's components, never from its
 * stored copy. `efetivaPai` is the parent's, or `null` to leave `alvo.pai` as is.
 *
 * - a computed kit: its own computed weights (the `?? pai` fallback in
 *   `enviarDadosFiscais` then never fires);
 * - a non-kit: its own stored weights, falling back to the parent's EFFECTIVE
 *   ones — a kit parent's computed weight, never its stored copy;
 * - a refused kit: NO weight at all, and none from the parent either — a
 *   parent's number standing in for a kit we could not compute is a guess. The
 *   fiscal record simply omits the weights, as it does for any produto without
 *   them.
 */
export function alvoFiscalComPesosEfetivos(
  alvo: AlvoFiscal,
  efetiva: DimensoesEfetivas,
  efetivaPai: DimensoesEfetivas | null,
): AlvoFiscal {
  if (efetiva.origem === 'recusado') {
    return {
      ...alvo,
      produto: { ...alvo.produto, pesoBrutoKg: null, pesoLiquidoKg: null },
      pai: alvo.pai ? { ...alvo.pai, pesoBrutoKg: null, pesoLiquidoKg: null } : null,
    };
  }
  return {
    ...alvo,
    produto: { ...alvo.produto, ...pesosDe(efetiva) },
    pai: alvo.pai && efetivaPai ? { ...alvo.pai, ...pesosDe(efetivaPai) } : alvo.pai,
  };
}
