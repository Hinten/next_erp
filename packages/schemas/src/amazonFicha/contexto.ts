/**
 * The three selectors the ERP fills in by itself. A person sees one only when its schema does not take
 * our value (`seletorAutomatico` in `projecao.ts`). The editor and the server must write the same
 * values, and `apps/web` cannot import the SP-API package: they are here, and
 * `contextoFichaAcordo.test.ts` in `apps/amazon` compares them with that package's.
 *
 * Any other selector of a schema is an ordinary field.
 */
export interface ContextoFichaAmazon {
  readonly marketplace_id: string;
  readonly language_tag: string;
  readonly currency: string;
}
export type SeletorAutomaticoAmazon = keyof ContextoFichaAmazon;

/** Amazon's store in Brazil: its public marketplace id, one language, one currency. */
export const CONTEXTO_FICHA_AMAZON_BR: ContextoFichaAmazon = {
  marketplace_id: 'A2Q3Y263D00KWC',
  language_tag: 'pt_BR',
  currency: 'BRL',
};
