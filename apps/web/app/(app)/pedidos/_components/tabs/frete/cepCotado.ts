import {
  INTEGRACAO_FRETE,
  selectableFaixas,
  type FaixaDeCep,
  type IntegracaoFrete,
} from '@delfrance/schemas';
import { parseFaixaOptionString } from './faixaCep';

/** The chosen freight option, identified so that choosing again changes it. */
export interface OpcaoDeFrete {
  /** `freteInicial.externalOptionId`. */
  id: string | null | undefined;
  /** `freteInicial.externalOptionSelectionDate` — a motoboy option has none. */
  escolhidaEm: number | null | undefined;
}

/** The destination CEP a freight option was chosen for. */
export interface CepCotado {
  cep: string;
  opcao: { id: string; escolhidaEm: number | null };
}

function mesmaOpcao(cotado: CepCotado, opcao: OpcaoDeFrete): boolean {
  return cotado.opcao.id === opcao.id && cotado.opcao.escolhidaEm === (opcao.escolhidaEm ?? null);
}

/**
 * What to remember when the delivery address is about to change: the CEP in use
 * until now, tied to the option chosen for it. A second change keeps the FIRST
 * CEP, the quoted one. `null` when there is no option, or its CEP is unknown.
 */
export function lembrarCepCotado(
  anterior: CepCotado | null | undefined,
  cepAtual: string | null | undefined,
  opcao: OpcaoDeFrete,
): CepCotado | null {
  if (!opcao.id) return null;
  if (anterior && mesmaOpcao(anterior, opcao)) return anterior;
  if (!cepAtual) return null;
  return { cep: cepAtual, opcao: { id: opcao.id, escolhidaEm: opcao.escolhidaEm ?? null } };
}

/** The tipos whose price depends on the destination CEP. */
const TIPOS_COTADOS_POR_CEP: ReadonlySet<IntegracaoFrete> = new Set<IntegracaoFrete>([
  INTEGRACAO_FRETE.melhorEnvios,
  INTEGRACAO_FRETE.motoboy,
]);

/**
 * The quoted CEP when the chosen option no longer matches the delivery address,
 * else `null`. A motoboy faixa that also covers the new CEP is still right.
 */
export function cepCotadoDivergente(
  cotado: CepCotado | null | undefined,
  cepAtual: string | null | undefined,
  opcao: OpcaoDeFrete,
  tipo: IntegracaoFrete | null | undefined,
): string | null {
  if (!cotado || !cepAtual || cotado.cep === cepAtual) return null;
  if (!mesmaOpcao(cotado, opcao)) return null;
  if (!tipo || !TIPOS_COTADOS_POR_CEP.has(tipo)) return null;
  if (tipo === INTEGRACAO_FRETE.motoboy) {
    const faixa: FaixaDeCep | null = parseFaixaOptionString(cotado.opcao.id);
    if (faixa && selectableFaixas([faixa], cepAtual).length > 0) return null;
  }
  return cotado.cep;
}
