import type { Integracao } from '@delfrance/schemas';
import type { ActionConfig } from '@delfrance/ui';

/** An action of the list, or `null` when the channel lacks it or the user may not run it. */
type AcaoOuNada = ActionConfig<Integracao> | null;

export interface AcoesDoCanal {
  /** The account-wide import of listings (or, on Loja Integrada, products). */
  readonly importarAnuncios?: AcaoOuNada;
  readonly importarPedido?: AcaoOuNada;
  /** Recalculates the ERP's own price table; sends nothing to the channel. */
  readonly recalcularPrecos: AcaoOuNada;
  /** Sends the ERP's prices to the channel. */
  readonly atualizarPrecos?: AcaoOuNada;
  readonly excluir: AcaoOuNada;
}

/**
 * The action buttons of a `/canais/<integração>` list, in the ONE order every
 * channel shows them: the imports, then the prices (recalculate in the ERP
 * before sending to the channel), then the delete.
 *
 * Each page used to write its own array and the order had drifted between them.
 * Slots are named so a page says WHAT it offers and never where it goes.
 */
export function acoesDoCanal(acoes: AcoesDoCanal): ActionConfig<Integracao>[] {
  return [
    acoes.importarAnuncios,
    acoes.importarPedido,
    acoes.recalcularPrecos,
    acoes.atualizarPrecos,
    acoes.excluir,
  ].filter((acao) => acao != null);
}
