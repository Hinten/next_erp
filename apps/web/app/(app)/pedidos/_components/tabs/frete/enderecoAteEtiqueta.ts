import { ESTADO_FRETE, ESTADOS_FRETE_NAO_POSTADO, type EstadoFrete } from '@delfrance/schemas';

/** The three frete fields that say whether a shipping label already exists. */
export interface FreteEtiquetaSinais {
  readonly estado: EstadoFrete | null;
  readonly printLabelId: string | null;
  readonly codRastreio: string | null;
}

/**
 * True while the pedido's shipping label has NOT been bought yet — the window in
 * which the delivery address may still be changed after the estado lock
 * (`travarInclusaoProduto`) has frozen the rest of the Frete tab.
 *
 * Three signals, any one of which closes the window:
 *  - `printLabelId` — Melhor Envio's `comprar` anchors it BEFORE checkout, so a
 *    label in flight or paid is already tied to the stored address;
 *  - `codRastreio` — a label exists somewhere, whichever channel made it;
 *  - the frete `estado` is outside `ESTADOS_FRETE_NAO_POSTADO`: from
 *    `aguardandoPostagem` on, a label was emitted.
 *
 * ⚠️ Membership in the set, NOT `!isFreteJaPostado(...)`: that predicate answers
 * the reprint question and carves out `checkFinalizado` (goods already out of the
 * warehouse), which must stay locked here.
 *
 * A cart-insert refusal (e.g. "to.postal_code inválido") happens before the
 * anchor, so a pedido stuck on a bad CEP still reads as pending here.
 */
export function etiquetaPendente(frete: FreteEtiquetaSinais | null | undefined): boolean {
  if (frete == null) return false;
  if (frete.printLabelId != null || frete.codRastreio != null) return false;
  return ESTADOS_FRETE_NAO_POSTADO.has(frete.estado ?? ESTADO_FRETE.iniciado);
}
