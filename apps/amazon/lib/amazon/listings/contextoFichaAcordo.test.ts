import { describe, expect, it } from 'vitest';
import {
  LOCALIDADE_DEFINICOES,
  MARKETPLACE_ID_BR,
  MOEDA_OFERTA_BR,
} from '@delfrance/integrations-amazon-sp-api';
import { CONTEXTO_FICHA_AMAZON_BR } from '@delfrance/schemas/amazon-ficha';

/** The browser cannot import the SP-API package, so the values are written twice. */
describe('the selector values the listing editor fills in', () => {
  it("are the SP-API package's own", () => {
    expect(CONTEXTO_FICHA_AMAZON_BR).toEqual({
      marketplace_id: MARKETPLACE_ID_BR,
      language_tag: LOCALIDADE_DEFINICOES,
      currency: MOEDA_OFERTA_BR,
    });
  });
});
