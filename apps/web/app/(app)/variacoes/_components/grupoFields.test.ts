import { describe, expect, it } from 'vitest';
import { grupoDeVariacoesSchema } from '@delfrance/schemas';

import {
  GRUPO_EXCLUDED_FIELDS,
  GRUPO_EXCLUDED_FIELDS_EDICAO,
  copiarGrupoSemVinculos,
} from './grupoFields';

/**
 * The grupo screens' two hand-kept lists: the fields their form hides, and the channel
 * bindings a copy drops. A new channel field of `grupoDeVariacoesSchema` reds the roster test
 * below until the copy learns it.
 */

/** Every field of the grupo schema that holds a channel's binding (`links…` or `vinculos…`). */
const CAMPOS_DE_CANAL = Object.keys(grupoDeVariacoesSchema.shape).filter((campo) =>
  /^(links|vinculos)Variacoes/.test(campo),
);

/** A grupo with every channel field filled. All values invented. */
function grupoComVinculos(): Record<string, unknown> {
  return {
    nome: 'Cores',
    codigo: 'COR',
    ordem: 2,
    tipo: 1,
    permiteFotos: false,
    variacoesIds: ['v1', 'v2'],
    variacoes: [
      { id: 'v1', nome: 'Azul' },
      { id: 'v2', nome: 'Verde' },
    ],
    ...Object.fromEntries(
      CAMPOS_DE_CANAL.map((campo) => [campo, [{ chaveInventada: `valor de ${campo}` }]]),
    ),
  };
}

describe('the fields the grupo form hides', () => {
  it('★ the Amazon pre-fill is hidden on both pages; NEAR-MISS: nome is shown on both', () => {
    expect(GRUPO_EXCLUDED_FIELDS).toContain('vinculosVariacoesAmazon');
    expect(GRUPO_EXCLUDED_FIELDS_EDICAO).toContain('vinculosVariacoesAmazon');
    expect(GRUPO_EXCLUDED_FIELDS).toContain('linksVariacoesAmazon');
    expect(GRUPO_EXCLUDED_FIELDS_EDICAO).toContain('linksVariacoesAmazon');
    expect(GRUPO_EXCLUDED_FIELDS).not.toContain('nome');
    expect(GRUPO_EXCLUDED_FIELDS_EDICAO).not.toContain('nome');
  });
});

describe('copiarGrupoSemVinculos', () => {
  it('the roster reads the schema: both Amazon fields, Shopee and Loja Integrada are channel fields', () => {
    expect(CAMPOS_DE_CANAL).toEqual(
      expect.arrayContaining([
        'linksVariacoesShopee',
        'linksVariacoesli',
        'linksVariacoesAmazon',
        'vinculosVariacoesAmazon',
      ]),
    );
    // NEAR-MISS: the variants themselves are not a channel field.
    expect(CAMPOS_DE_CANAL).not.toContain('variacoes');
    expect(CAMPOS_DE_CANAL).not.toContain('variacoesIds');
  });

  it('★ every channel field of the schema is null on the copy; NEAR-MISS: the variants and their ids are copied as they are', () => {
    const origem = grupoComVinculos();
    const copia = copiarGrupoSemVinculos(origem);
    for (const campo of CAMPOS_DE_CANAL) {
      expect(copia[campo], campo).toBeNull();
    }
    expect(copia.variacoes).toEqual(origem.variacoes);
    expect(copia.variacoesIds).toEqual(origem.variacoesIds);
    expect(copia.nome).toBe('Cores');
  });

  it('★ a channel field absent from the source is still null on the copy (never left absent)', () => {
    const copia = copiarGrupoSemVinculos({ nome: 'Cores' });
    for (const campo of CAMPOS_DE_CANAL) {
      expect(Object.hasOwn(copia, campo), campo).toBe(true);
      expect(copia[campo], campo).toBeNull();
    }
  });

  it('the source is left untouched; NEAR-MISS: the copy is a new object', () => {
    const origem = grupoComVinculos();
    const antes = structuredClone(origem);
    const copia = copiarGrupoSemVinculos(origem);
    expect(origem).toStrictEqual(antes);
    expect(copia).not.toBe(origem);
    expect(copia.vinculosVariacoesAmazon).toBeNull();
    expect(origem.vinculosVariacoesAmazon).not.toBeNull();
  });
});
