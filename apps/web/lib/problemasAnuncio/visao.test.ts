import { describe, expect, it } from 'vitest';
import {
  CANAL_PROBLEMA_ANUNCIO,
  EFEITO_PROBLEMA_ANUNCIO,
  RESULTADO_ACAO_PROBLEMA_ANUNCIO,
} from '@delfrance/schemas';
import { resumoDoComando } from './client';
import {
  FILTRO_EFEITO_PRINCIPAL,
  FILTRO_EFEITO_TODOS,
  lerFiltroEfeito,
  predicadoDoEfeito,
  urlDoProblema,
} from './visao';

describe('the effect filter', () => {
  it('opens on what can be fixed, one indexed scan per effect', () => {
    expect(lerFiltroEfeito('')).toBe(FILTRO_EFEITO_PRINCIPAL);
    expect(lerFiltroEfeito('valor-antigo')).toBe(FILTRO_EFEITO_PRINCIPAL);
    expect(predicadoDoEfeito(FILTRO_EFEITO_PRINCIPAL)).toEqual({
      field: 'efeito',
      op: 'in',
      value: ['parado', 'penalizado'],
      fanOut: true,
    });
  });

  it('narrows to one effect, or to none', () => {
    expect(predicadoDoEfeito(lerFiltroEfeito('removido'))).toEqual({
      field: 'efeito',
      op: 'eq',
      value: EFEITO_PROBLEMA_ANUNCIO.removido,
    });
    expect(predicadoDoEfeito(FILTRO_EFEITO_TODOS)).toBeUndefined();
  });
});

describe('urlDoProblema', () => {
  it('links the listing where the row is enough to find it, and nowhere else', () => {
    const { mercadoLivre, shopee, amazon } = CANAL_PROBLEMA_ANUNCIO;
    expect(urlDoProblema({ canal: mercadoLivre, anuncioId: 'MLB123' }, undefined)).toBe(
      'https://produto.mercadolivre.com.br/MLB-123',
    );
    expect(urlDoProblema({ canal: shopee, anuncioId: '77' }, 5)).toMatch(/\/5\/77$/);
    expect(urlDoProblema({ canal: shopee, anuncioId: '77' }, null)).toBeNull();
    expect(urlDoProblema({ canal: shopee, anuncioId: 'x77' }, 5)).toBeNull();
    expect(urlDoProblema({ canal: amazon, anuncioId: '123' }, 5)).toBeNull();
  });
});

describe('resumoDoComando', () => {
  it('counts a row already in place as done, and says why the others stayed', () => {
    expect(
      resumoDoComando('ignorar', {
        resultados: [
          { id: 'a', resultado: RESULTADO_ACAO_PROBLEMA_ANUNCIO.aplicado },
          { id: 'b', resultado: RESULTADO_ACAO_PROBLEMA_ANUNCIO.semMudanca },
        ],
      }),
    ).toEqual({ completo: true, mensagem: '2 problema(s) ignorado(s).' });
    const parcial = resumoDoComando('reabrir', {
      resultados: [
        { id: 'a', resultado: RESULTADO_ACAO_PROBLEMA_ANUNCIO.aplicado },
        { id: 'b', resultado: RESULTADO_ACAO_PROBLEMA_ANUNCIO.mudou },
        { id: 'c', resultado: RESULTADO_ACAO_PROBLEMA_ANUNCIO.resolvido },
      ],
    });
    expect(parcial.completo).toBe(false);
    expect(parcial.mensagem).toBe(
      '1 problema(s) reaberto(s). 1 não alterado(s): o problema mudou desde que a lista foi carregada. 1 não alterado(s): já resolvido.',
    );
  });
});
