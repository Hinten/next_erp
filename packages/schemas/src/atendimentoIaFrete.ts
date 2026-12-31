import type { IntFrete } from './intFrete';
import { INTEGRACAO_FRETE, type IntegracaoFrete } from './shared/frete';

/** The freight integrations the attendant can quote: the price of the others is typed by hand. */
export const TIPOS_DE_FRETE_DA_IA: readonly IntegracaoFrete[] = [
  INTEGRACAO_FRETE.melhorEnvios,
  INTEGRACAO_FRETE.motoboy,
  INTEGRACAO_FRETE.retiradaNaLoja,
];

/** What keeps an integration chosen for the attendant from being quoted, or null. */
export function faltaParaCotarFrete(
  conta: Pick<IntFrete, 'tipo' | 'ativo' | 'faixaCep'> & {
    enderecoDeOrigem?: { cep?: string | null } | null;
  },
): string | null {
  if (!TIPOS_DE_FRETE_DA_IA.includes(conta.tipo)) return 'tipo não aceito';
  if (!conta.ativo) return 'inativa';
  if (conta.tipo === INTEGRACAO_FRETE.melhorEnvios && !conta.enderecoDeOrigem?.cep)
    return 'sem endereço de origem';
  if (conta.tipo === INTEGRACAO_FRETE.motoboy && !conta.faixaCep?.length)
    return 'sem faixas de CEP';
  return null;
}
