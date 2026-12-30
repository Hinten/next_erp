import { describe, expect, it } from 'vitest';
import { CANAL_PROBLEMA_ANUNCIO, EFEITO_PROBLEMA_ANUNCIO } from '@delfrance/schemas';
import {
  descreverFiltro,
  escreverFiltro,
  lerFiltro,
  produtosComProblema,
  type LinhaProblema,
} from './filtroProdutos';
import { FILTRO_EFEITO_PRINCIPAL, FILTRO_EFEITO_TODOS } from './visao';

const { mercadoLivre, shopee } = CANAL_PROBLEMA_ANUNCIO;
const { parado, erro, removido } = EFEITO_PROBLEMA_ANUNCIO;

describe('the filter in the URL', () => {
  it('reads back what it wrote, with and without a channel', () => {
    for (const filtro of [
      { efeito: FILTRO_EFEITO_PRINCIPAL, canal: null },
      { efeito: FILTRO_EFEITO_TODOS, canal: shopee },
      { efeito: erro, canal: mercadoLivre },
    ] as const) {
      expect(lerFiltro(escreverFiltro(filtro))).toEqual(filtro);
    }
  });

  it('refuses anything else instead of falling back to a filter nobody chose', () => {
    for (const valor of ['', 'antigo', 'erro:magalu', 'erro:', 'erro:shopee:x']) {
      expect(lerFiltro(valor), valor).toBeNull();
    }
    expect(descreverFiltro('antigo')).toBe('Filtro inválido');
    expect(descreverFiltro('erro:shopee')).toBe('Com erro · Shopee');
  });
});

describe('produtosComProblema', () => {
  const linha = (
    produtoId: string,
    canal: LinhaProblema['canal'],
    efeito: LinhaProblema['efeito'],
  ) => ({ produtoId, canal, efeito });
  const linhas = [
    linha('b', shopee, erro),
    linha('a', mercadoLivre, removido),
    linha('b', shopee, erro),
    linha('b', mercadoLivre, parado),
  ];

  it('lists each product once, by its newest problem, with the worst effect first', () => {
    const produtos = produtosComProblema(linhas, null);
    expect([...produtos.keys()]).toEqual(['b', 'a']);
    expect(produtos.get('b')).toEqual([
      { canal: mercadoLivre, efeito: parado },
      { canal: shopee, efeito: erro },
    ]);
  });

  it('keeps one channel only', () => {
    const produtos = produtosComProblema(linhas, mercadoLivre);
    expect([...produtos.keys()]).toEqual(['a', 'b']);
    expect(produtos.get('b')).toEqual([{ canal: mercadoLivre, efeito: parado }]);
  });
});
