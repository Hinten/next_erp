import { EFEITO_PROBLEMA_ANUNCIO } from '@delfrance/schemas';

/**
 * What the page opens on AND what the menu counts: everything that is losing
 * sales and can be fixed. One list, so the number matches the rows behind it.
 */
export const EFEITOS_PRINCIPAIS = [
  EFEITO_PROBLEMA_ANUNCIO.parado,
  EFEITO_PROBLEMA_ANUNCIO.penalizado,
] as const;
