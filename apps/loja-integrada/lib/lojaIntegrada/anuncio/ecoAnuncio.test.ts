/**
 * The body that pauses or shows a main product, built from the store's own detail, and its fence.
 * Every value that refuses the body has a passing neighbour. Invented values only.
 */
import { liProdutoCompletoDetalheSchema } from '@delfrance/integrations-loja-integrada';
import { camposDiferentesLi } from '@delfrance/schemas';
import { describe, expect, it } from 'vitest';

import { valoresDoProdutoLi } from '../core/corpoAnuncioLi';
import type { DocData } from '../testing/fakeDb';
import { ID_PAI_ANUNCIO_LI, edicaoDoPaiLi, paiNaLojaLi } from '../testing/lojaAnuncioLi';
import { ecoDoPaiLi } from './ecoAnuncio';

/** A detail as the package hands it over. `semChaves` are missing from the answer. */
function lido(detalhe: DocData, semChaves: readonly string[] = []) {
  const chaves = Object.entries(detalhe).filter(([k]) => !semChaves.includes(k));
  return liProdutoCompletoDetalheSchema.parse(Object.fromEntries(chaves));
}

const eco = (over: DocData = {}, o: { ativo?: boolean; sem?: readonly string[] } = {}) =>
  ecoDoPaiLi(lido(paiNaLojaLi(over), o.sem), ID_PAI_ANUNCIO_LI, o.ativo ?? false);

/** The body's input, or the test fails with the refusal. */
function produto(over: DocData = {}, o: { ativo?: boolean; sem?: readonly string[] } = {}) {
  const r = eco(over, o);
  if (r.kind !== 'eco') throw new TypeError(`sem eco: ${r.campo}`);
  return r.produto;
}

describe('the echo of the store’s own detail', () => {
  it('a visible main product ⇒ the store’s values with `ativo` false, and only `ativo` differs', () => {
    const detalhe = lido(paiNaLojaLi());
    const r = ecoDoPaiLi(detalhe, ID_PAI_ANUNCIO_LI, false);
    expect(r.kind).toBe('eco');
    if (r.kind !== 'eco') return;
    expect(r.produto).toEqual(edicaoDoPaiLi({ ativo: false }));
    expect(camposDiferentesLi(r.valores, valoresDoProdutoLi(detalhe))).toEqual(['ativo']);
    expect(r.valores.ativo).toBe('false');
  });

  it('a hidden one ⇒ the same with `ativo` true', () => {
    expect(produto({ ativo: false }, { ativo: true })).toEqual(edicaoDoPaiLi({ ativo: true }));
  });

  it('⚠️ NEAR-MISS: a body that changes nothing (already in the asked state) ⇒ sem-copia', () => {
    expect(eco({}, { ativo: true })).toEqual({ kind: 'sem-copia', campo: 'ativo' });
  });

  it('an empty store description stays empty in the body, as read', () => {
    expect(produto({ descricao_completa: '' }).descricaoCompleta).toBe('');
    expect(produto({ descricao_completa: null }).descricaoCompleta).toBeNull();
  });
});

describe('each store value the body carries, and the one it cannot', () => {
  it.each([
    ['`apelido` absent', {}, ['apelido'], 'apelido'],
    ['`sku` not a text', { sku: 7 }, [], 'sku'],
    ['`nome` absent', {}, ['nome'], 'nome'],
    ['`mpn` an object', { mpn: {} }, [], 'mpn'],
    ['`gtin` an object', { gtin: {} }, [], 'gtin'],
    ['a video address that is a number', { url_video_youtube: 7 }, [], 'url_video_youtube'],
    ['`peso` not a number', { peso: 'abc' }, [], 'peso'],
    ['`altura` absent', {}, ['altura'], 'altura'],
    ['`marca` not a brand', { marca: 'x' }, [], 'marca'],
    ['`descricao_completa` absent', {}, ['descricao_completa'], 'descricao_completa'],
    ['`destaque` null', { destaque: null }, [], 'destaque'],
    ['`usado` absent', {}, ['usado'], 'usado'],
    ['`grades` unreadable', { grades: 'x' }, [], 'grades'],
    ['`grades` empty (one is needed)', { grades: [] }, [], 'grades'],
    ['`grades` null', { grades: null }, [], 'grades'],
    ['`categorias` unreadable', { categorias: ['/api/v1/marca/1'] }, [], 'categorias'],
  ])('%s ⇒ sem-copia', (_caso, over, sem, campo) => {
    expect(eco(over, { sem })).toEqual({ kind: 'sem-copia', campo });
  });

  it('`apelido` null ⇒ echoed as null', () => {
    expect(produto({ apelido: null }).apelido).toBeNull();
  });

  it('⚠️ NEAR-MISS: `apelido` absent beside `peso` unreadable ⇒ `apelido`, the first in the body’s order', () => {
    const r = eco({ peso: 'abc' }, { sem: ['apelido'] });
    expect(r).toEqual({ kind: 'sem-copia', campo: 'apelido' });
  });

  it('⚠️ NEAR-MISS: `destaque` null beside `usado` absent ⇒ `destaque`, the first in the body’s order', () => {
    const r = eco({ destaque: null }, { sem: ['usado'] });
    expect(r).toEqual({ kind: 'sem-copia', campo: 'destaque' });
  });

  it('`gtin` empty or null ⇒ the key left out; a text or a number ⇒ sent as text', () => {
    expect(produto({ gtin: '' })).not.toHaveProperty('gtin');
    expect(produto({ gtin: null })).not.toHaveProperty('gtin');
    expect(produto({ gtin: '789' }).gtin).toBe('789');
    expect(produto({ gtin: 789 }).gtin).toBe('789');
  });

  it('a video address ⇒ sent; empty ⇒ left out', () => {
    const url = 'https://video.invalid/v';
    expect(produto({ url_video_youtube: url }).urlVideoYoutube).toBe(url);
    expect(produto({ url_video_youtube: '' })).not.toHaveProperty('urlVideoYoutube');
  });

  it('`mpn` and `ncm` absent ⇒ null; a number ⇒ its digits', () => {
    expect(produto({}, { sem: ['mpn', 'ncm'] })).toMatchObject({ mpn: null, ncm: null });
    expect(produto({ ncm: 12345678 }).ncm).toBe('12345678');
  });

  it('a measure as text ⇒ its number; null or empty ⇒ null', () => {
    expect(produto({ peso: '0.500' }).peso).toBe(0.5);
    expect(produto({ altura: '10' }).altura).toBe(10);
    expect(produto({ peso: null }).peso).toBeNull();
    expect(produto({ largura: '' }).largura).toBeNull();
  });

  it('`marca` null ⇒ null; a brand in another spelling ⇒ its id', () => {
    expect(produto({ marca: null }).marcaId).toBeNull();
    expect(produto({ marca: '/v1/marca/1/' }).marcaId).toBe(1);
  });

  it('`destaque` false ⇒ echoed; `categorias` null ⇒ none sent', () => {
    expect(produto({ destaque: true, usado: true })).toMatchObject({ destaque: true, usado: true });
    expect(produto({ categorias: null }).categoriaIds).toEqual([]);
  });
});

describe('the fence', () => {
  it('a store whose answer reads one way for the body and another for the comparison ⇒ sem-copia', () => {
    const detalhe = lido(paiNaLojaLi());
    let leituras = 0;
    Object.defineProperty(detalhe, 'nome', {
      get: () => (leituras++ === 0 ? 'Produto 500' : 'Produto Outro'),
    });
    expect(ecoDoPaiLi(detalhe, ID_PAI_ANUNCIO_LI, false)).toEqual({
      kind: 'sem-copia',
      campo: 'nome',
    });
  });

  it('a detail the write refuses (`removido` not false) ⇒ sem-copia', () => {
    expect(eco({ removido: null })).toEqual({ kind: 'sem-copia', campo: 'removido' });
  });

  it('⚠️ NEAR-MISS: another store id than the one asked ⇒ sem-copia', () => {
    const r = ecoDoPaiLi(lido(paiNaLojaLi()), ID_PAI_ANUNCIO_LI + 1, false);
    expect(r).toEqual({ kind: 'sem-copia', campo: 'id' });
  });

  it('a body the package refuses (a size that is no whole number) ⇒ sem-copia `corpo`', () => {
    expect(eco({ altura: 10.5 })).toEqual({ kind: 'sem-copia', campo: 'corpo' });
    expect(eco({ peso: -1 })).toEqual({ kind: 'sem-copia', campo: 'corpo' });
  });

  it('any other failure inside the fence is rethrown', () => {
    const detalhe = lido(paiNaLojaLi());
    let leituras = 0;
    Object.defineProperty(detalhe, 'nome', {
      get: () => {
        if (leituras++ === 0) return 'Produto 500';
        throw new RangeError('leitura quebrada');
      },
    });
    expect(() => ecoDoPaiLi(detalhe, ID_PAI_ANUNCIO_LI, false)).toThrow(RangeError);
  });
});
