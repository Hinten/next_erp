import { describe, expect, it } from 'vitest';
import { ZodError } from 'zod';
import { PARENTESCO_DEFINICAO_AMAZON, TTL_POLICIES, idDefinicaoAmazon } from '@delfrance/schemas';
import { definicaoAmazonCollection, precoAmazonCollection } from './index';

/* Every value here is invented. */
const GUARDADA = {
  contaId: 'conta-amz-1',
  productType: 'TIPO_TESTE',
  parentesco: PARENTESCO_DEFINICAO_AMAZON.filho,
  parametros: 'MERCADO|LATEST|LISTING|ENFORCED|pt_BR',
  checksum: 'AbC+/teste==',
  versao: null,
  displayName: null,
  conteudo: new Uint8Array([31, 139, 8]),
  bytesRecebidos: 10,
  bytesGuardados: 3,
  buscadoEmMs: 1,
  verificadoEmMs: 1,
};

describe('the Amazon product type schema handle (step 10)', () => {
  it('resolves to the documented top-level path, by the documented id', () => {
    const id = idDefinicaoAmazon(PARENTESCO_DEFINICAO_AMAZON.filho, 'TIPO_TESTE', 'conta-amz-1');
    expect(definicaoAmazonCollection.docPath({}, id)).toBe(
      'definicoesAmazon/CHILD.TIPO_TESTE.conta-amz-1',
    );
  });

  it('parses ONLY its own shape, and keeps the bytes as bytes', () => {
    const lida = definicaoAmazonCollection.parse(GUARDADA);
    expect(lida).toEqual(GUARDADA);
    expect(lida.conteudo).toBeInstanceOf(Uint8Array);
    expect(() => precoAmazonCollection.parse(GUARDADA)).toThrow(ZodError);
    expect(() => definicaoAmazonCollection.parse({ ...GUARDADA, conteudo: [31] })).toThrow(
      ZodError,
    );
  });

  it('⚠️ validates a PATCH: the confirmation stamp alone passes, an unknown key is refused', () => {
    const patch = { verificadoEmMs: 2, versao: 'v2', displayName: null };
    expect(definicaoAmazonCollection.parseMerge(patch)).toEqual(patch);
    expect(() => definicaoAmazonCollection.parseMerge({ verificadoEm: 2 })).toThrow(ZodError);
  });

  it('is no TTL policy’s group: a copy is replaced, never piled up', () => {
    expect(TTL_POLICIES.map((p) => p.collectionGroup)).not.toContain('definicoesAmazon');
  });
});
