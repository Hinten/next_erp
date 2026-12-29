import { describe, expect, it } from 'vitest';
import { buildFotoRefsFromArquivoId } from '../../storage/foto';
import {
  FOTOS_REFERENCIA_POR_PAGINA,
  fotoReferenciaMeta,
  fotoReferenciaSchema,
} from './fotoReferencia';

describe('fotoReferencia', () => {
  it('keeps the gallery refs and the variation of the archived photo', () => {
    const foto = { ...buildFotoRefsFromArquivoId('p1_abc'), variantePath: 'g/v' };
    expect(
      fotoReferenciaSchema.parse({ ...foto, arquivadaEm: 1_766_000_000_000_000, origem: 'mcp' }),
    ).toMatchObject({ ...foto, origem: 'mcp', propostaId: null });
  });
  it('refuses a reference without its date or with an unknown origin', () => {
    const foto = buildFotoRefsFromArquivoId('p1_abc');
    expect(fotoReferenciaSchema.safeParse({ ...foto, origem: 'mcp' }).success).toBe(false);
    expect(
      fotoReferenciaSchema.safeParse({ ...foto, arquivadaEm: 1, origem: 'outro' }).success,
    ).toBe(false);
  });
  it('declares the page size its readers use', () => {
    expect(fotoReferenciaMeta.defaultQuery?.limit).toBe(FOTOS_REFERENCIA_POR_PAGINA);
  });
});
