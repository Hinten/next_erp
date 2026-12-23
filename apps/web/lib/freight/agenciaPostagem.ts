import type { AgenciaPadrao } from '@delfrance/schemas';
import type { Agency } from '@delfrance/integrations-freight-br/http-client';

/**
 * Where the suggested agency came from — what the screen tells the operator:
 *  - `padrao` — the integration's default for the label's carrier;
 *  - `pedido` — the agency an earlier purchase stored on the pedido;
 *  - `unica` — the only one Melhor Envio lists, so there was nothing to choose;
 *  - `primeira` — an ARBITRARY one, the first of several. Melhor Envio documents
 *    no order for the list, so this is never "the nearest".
 */
export type OrigemAgencia = 'padrao' | 'pedido' | 'unica' | 'primeira';

export interface EscolhaAgencia {
  /** `null` → send no agency (the carrier has none, or the list could not be read). */
  readonly id: number | null;
  readonly origem: OrigemAgencia | null;
  /** The carrier has a default, and Melhor Envio no longer lists it. */
  readonly padraoAusente: boolean;
}

export interface EscolherAgenciaInput {
  /** The agencies of the sender's city, in Melhor Envio's order. */
  readonly doRemetente: readonly Agency[];
  /** The agencies of the default's own city, when it is another one. */
  readonly daCidadeDoPadrao: readonly Agency[];
  /** The default of THIS label's carrier, or `null` (none, or a reverse shipment). */
  readonly padrao: AgenciaPadrao | null;
  /** The list that should contain the default could not be read. */
  readonly listaDoPadraoFalhou: boolean;
  /** `freteInicial.externalOptionData.agency`, unparsed. */
  readonly persistida: unknown;
}

/**
 * The agency a label is bought for unless the operator picks another. ONE copy
 * for every purchase screen (the buy modal and the incident's new shipment).
 *
 * The integration's default beats the pedido's stored agency on purpose: the
 * stored one is what the FIRST purchase used, which is exactly the wrong one when
 * a label is bought again because the agency refused it.
 *
 * A default Melhor Envio no longer lists is never sent — a closed agency would
 * fail the cart insert with an opaque 500. When the list could not be READ,
 * nothing says it is gone, and the store's own choice is still the best answer.
 */
export function escolherAgencia(input: EscolherAgenciaInput): EscolhaAgencia {
  const { doRemetente, daCidadeDoPadrao, padrao, listaDoPadraoFalhou, persistida } = input;
  const listada = (id: number) =>
    doRemetente.some((a) => a.id === id) || daCidadeDoPadrao.some((a) => a.id === id);

  if (padrao !== null && (listada(padrao.agenciaId) || listaDoPadraoFalhou)) {
    return { id: padrao.agenciaId, origem: 'padrao', padraoAusente: false };
  }
  const padraoAusente = padrao !== null;
  if (typeof persistida === 'number' && listada(persistida)) {
    return { id: persistida, origem: 'pedido', padraoAusente };
  }
  const primeira = doRemetente[0];
  if (primeira === undefined) return { id: null, origem: null, padraoAusente };
  return {
    id: primeira.id,
    origem: doRemetente.length === 1 ? 'unica' : 'primeira',
    padraoAusente,
  };
}

/**
 * The default of one carrier. `companyId === null` means the carrier could not be
 * resolved; then only a default that Melhor Envio lists for this very label
 * counts, because `doRemetente` holds agencies of that carrier alone.
 */
export function padraoDaTransportadora(
  padroes: readonly AgenciaPadrao[],
  companyId: number | null,
  doRemetente: readonly Agency[],
): AgenciaPadrao | null {
  const achado =
    companyId !== null
      ? padroes.find((p) => p.companyId === companyId)
      : padroes.find((p) => doRemetente.some((a) => a.id === p.agenciaId));
  return achado ?? null;
}
