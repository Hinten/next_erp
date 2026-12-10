/**
 * The write brake of a pause or a resume: the fingerprint a PUT leaves and a later read judged
 * against it. Every verdict has its neighbour. Invented values only.
 */
import { liProdutoCompletoDetalheSchema } from '@delfrance/integrations-loja-integrada';
import { describe, expect, it } from 'vitest';

import type { DocData } from '../testing/fakeDb';
import { AGORA_MS } from '../testing/fixtures';
import { ID_PAI_ANUNCIO_LI, paiNaLojaLi } from '../testing/lojaAnuncioLi';
import { ecoDoPaiLi } from './ecoAnuncio';
import {
  type EmEscritaAnuncioLi,
  conferirFreioLi,
  hashCurtoLi,
  impressaoDoStatusLi,
} from './freio';

const ID = ID_PAI_ANUNCIO_LI;

const lido = (detalhe: DocData) => liProdutoCompletoDetalheSchema.parse(detalhe);

/** The fingerprint of a Pausar's PUT over a visible main product weighing 0.45 kg. */
function impressao(over: DocData = {}): EmEscritaAnuncioLi {
  const detalhe = lido(paiNaLojaLi({ peso: 0.45, ...over }));
  const eco = ecoDoPaiLi(detalhe, ID, false);
  if (eco.kind !== 'eco') throw new TypeError(`sem eco: ${eco.campo}`);
  return impressaoDoStatusLi(detalhe, eco, { idLi: ID, despacho: 'despacho-1', agoraMs: AGORA_MS });
}

/** A later read of the paused product, with `over`. */
const conferir = (entrada: EmEscritaAnuncioLi | undefined, over: DocData = {}) =>
  conferirFreioLi(entrada, lido(paiNaLojaLi({ peso: 0.45, ativo: false, ...over })), ID);

describe('hashCurtoLi', () => {
  it('EQUAL: the same text ⇒ the same 16 hex characters', () => {
    expect(hashCurtoLi('Produto 500')).toBe(hashCurtoLi('Produto 500'));
    expect(hashCurtoLi('Produto 500')).toMatch(/^[0-9a-f]{16}$/);
  });

  it('⚠️ NEAR-MISS: one space more is another hash; an empty text is not `null`', () => {
    expect(hashCurtoLi('a')).not.toBe(hashCurtoLi('a '));
    expect(hashCurtoLi(null)).toBeNull();
    expect(hashCurtoLi('')).toMatch(/^[0-9a-f]{16}$/);
  });
});

describe('impressaoDoStatusLi', () => {
  it('every field the body carries but `ativo`, and `ativo` as it was and as sent', () => {
    const i = impressao();
    expect(Object.keys(i.resumo.ecoados)).toEqual([
      'nome',
      'descricao',
      'peso',
      'altura',
      'largura',
      'profundidade',
      'categorias',
      'marca',
      'destaque',
      'usado',
      'sku',
      'grades',
      'gtin',
      'mpn',
      'ncm',
      'video',
    ]);
    expect(i.resumo.ecoados).toMatchObject({ nome: hashCurtoLi('Produto 500'), gtin: null });
    expect(i.resumo.enviados).toEqual({
      ativo: { antes: hashCurtoLi('true'), enviado: hashCurtoLi('false') },
    });
    expect(i).toMatchObject({ idLi: ID, vezes: 0, despacho: 'despacho-1', em: AGORA_MS });
  });

  it.each([
    [{ preco_cheio: '0.00', estoque_gerenciado: false }, false, false],
    [{ preco_cheio: null, estoque_gerenciado: 'sim' }, false, false],
    [{ preco_cheio: '10.00', estoque_gerenciado: true }, true, true],
  ])('the store’s flags %j ⇒ price %s, managed stock %s', (over, tinhaPreco, gerenciado) => {
    expect(impressao(over).resumo).toMatchObject({ tinhaPreco, estoqueGerenciado: gerenciado });
  });
});

describe('conferirFreioLi', () => {
  it('no fingerprint ⇒ livre; ⚠️ NEAR-MISS: one of an earlier store product ⇒ livre too', () => {
    expect(conferir(undefined)).toEqual({ kind: 'livre' });
    expect(conferir({ ...impressao(), idLi: ID + 1 })).toEqual({ kind: 'livre' });
    expect(conferir(impressao())).toEqual({ kind: 'conferido' });
  });

  it('EQUAL: the weight read back as `0.450` after 0.45 ⇒ conferido', () => {
    expect(conferir(impressao(), { peso: '0.450' })).toEqual({ kind: 'conferido' });
  });

  it('⚠️ NEAR-MISS: `0.451` ⇒ mudou peso, with the strikes it had', () => {
    expect(conferir(impressao(), { peso: '0.451' })).toEqual({
      kind: 'mudou',
      campo: 'peso',
      vezes: 0,
    });
    expect(conferir({ ...impressao(), vezes: 1 }, { peso: '0.451' })).toEqual({
      kind: 'mudou',
      campo: 'peso',
      vezes: 1,
    });
  });

  it('the description wiped to blank ⇒ mudou descricao', () => {
    expect(conferir(impressao(), { descricao_completa: '<p><br/></p>' })).toEqual({
      kind: 'mudou',
      campo: 'descricao',
      vezes: 0,
    });
  });

  it.each([
    ['a fingerprinted field', { peso: 'abc' }, 'peso'],
    ['`ativo`', { ativo: 'talvez' }, 'ativo'],
  ])('%s the read does not say ⇒ olhar-de-novo, never changed', (_caso, over, campo) => {
    expect(conferir(impressao(), over)).toEqual({ kind: 'olhar-de-novo', campo });
  });

  it('first match wins: a field unknown beside one changed ⇒ olhar-de-novo', () => {
    const over = { descricao_completa: '', altura: 'abc' };
    expect(conferir(impressao(), over)).toEqual({ kind: 'olhar-de-novo', campo: 'altura' });
  });

  it('`ativo` as it was, or as sent ⇒ conferido; ⚠️ NEAR-MISS: `null` ⇒ mudou ativo', () => {
    expect(conferir(impressao(), { ativo: true })).toEqual({ kind: 'conferido' });
    expect(conferir(impressao(), { ativo: false })).toEqual({ kind: 'conferido' });
    expect(conferir(impressao(), { ativo: null })).toEqual({
      kind: 'mudou',
      campo: 'ativo',
      vezes: 0,
    });
  });

  it('a new photo, or another URL, is no change of ours', () => {
    const over = {
      imagens: [{ id: 77, caminho: 'x.jpg', posicao: 0, principal: true }],
      url: 'https://loja.invalid/outro',
    };
    expect(conferir(impressao(), over)).toEqual({ kind: 'conferido' });
  });

  it('a stored key that is no field name is ignored', () => {
    const i = impressao();
    const entrada = { ...i, resumo: { ...i.resumo, ecoados: { ...i.resumo.ecoados, nada: 'x' } } };
    expect(conferir(entrada)).toEqual({ kind: 'conferido' });
  });
});
