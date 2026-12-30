import { describe, expect, it } from 'vitest';

import * as modulo from './anunciosAoVivoAmazon';
import {
  type AnuncioAoVivoAmazonEnviado,
  CODIGO_ERRO_ANUNCIOS_AO_VIVO_AMAZON,
  ESTADO_ANUNCIO_AO_VIVO_AMAZON,
  MAX_SKUS_ANUNCIOS_AO_VIVO_AMAZON,
  MOTIVO_ANUNCIOS_AO_VIVO_AMAZON,
  type RespostaAnunciosAoVivoAmazonEnviada,
  codigoErroAnunciosAoVivoAmazonSchema,
  corpoAnunciosAoVivoAmazonSchema,
  erroAnunciosAoVivoAmazonSchema,
  estadoAnuncioAoVivoAmazonSchema,
  motivoAnunciosAoVivoAmazonSchema,
  respostaAnunciosAoVivoAmazonSchema,
} from './anunciosAoVivoAmazon';
import * as barrel from './index';
import { MAX_UNIDADES_SKU_VINCULO_AMAZON, skuVinculoAmazonSchema } from './vinculoAmazon';

/* Every value here is invented. */
const CONTA = 'conta-amz-teste';

/** `n` different SKUs. */
const skus = (n: number) => Array.from({ length: n }, (_, i) => `SKU-TESTE-${i + 1}`);

describe('the closed sets', () => {
  it.each<[string, readonly string[], Record<string, string>]>([
    ['estado', estadoAnuncioAoVivoAmazonSchema.options, ESTADO_ANUNCIO_AO_VIVO_AMAZON],
    [
      'codigoErro',
      codigoErroAnunciosAoVivoAmazonSchema.options,
      CODIGO_ERRO_ANUNCIOS_AO_VIVO_AMAZON,
    ],
    ['motivo', motivoAnunciosAoVivoAmazonSchema.options, MOTIVO_ANUNCIOS_AO_VIVO_AMAZON],
  ])('the %s companion constant names exactly the enum’s members', (_nome, opcoes, constante) => {
    expect([...Object.values(constante)].sort()).toEqual([...opcoes].sort());
    expect(new Set(Object.values(constante)).size).toBe(opcoes.length);
  });

  it('pins every literal: the envelopes and the rows carry them, and apps/web reads them', () => {
    expect(ESTADO_ANUNCIO_AO_VIVO_AMAZON).toEqual({
      listado: 'listado',
      incompleto: 'incompleto',
      ausente: 'ausente',
      naoLido: 'nao-lido',
    });
    expect(CODIGO_ERRO_ANUNCIOS_AO_VIVO_AMAZON).toEqual({
      CORPO_INVALIDO: 'AMAZON_AO_VIVO_CORPO_INVALIDO',
      EDITOR_DESLIGADO: 'AMAZON_AO_VIVO_EDITOR_DESLIGADO',
      AMAZON_INDISPONIVEL: 'AMAZON_AO_VIVO_AMAZON_INDISPONIVEL',
      CONTA_INDISPONIVEL: 'AMAZON_AO_VIVO_CONTA_INDISPONIVEL',
    });
    expect([...motivoAnunciosAoVivoAmazonSchema.options].sort()).toEqual(
      [
        'limite',
        'transitorio',
        'http',
        'resposta-ilegivel',
        'prazo',
        'ocupado',
        'conta-indisponivel',
        'conta-inativa',
        'auth-lwa',
        'auth-sp-api',
        'sem-caminho',
        'nao-confirmado',
      ].sort(),
    );
  });
});

describe('★ the body, strictly', () => {
  const le = (corpo: unknown) => corpoAnunciosAoVivoAmazonSchema.safeParse(corpo).success;

  it('1 to 20 SKUs pass, as given and in their order; NEAR-MISS: 0 and 21 do not', () => {
    expect(MAX_SKUS_ANUNCIOS_AO_VIVO_AMAZON).toBe(20);
    const pedido = { integracaoId: CONTA, skus: ['SKU-B', 'SKU-A'] };
    expect(corpoAnunciosAoVivoAmazonSchema.parse(pedido)).toEqual(pedido);
    expect(le({ integracaoId: CONTA, skus: skus(1) })).toBe(true);
    expect(le({ integracaoId: CONTA, skus: skus(20) })).toBe(true);
    expect(le({ integracaoId: CONTA, skus: [] })).toBe(false);
    expect(le({ integracaoId: CONTA, skus: skus(21) })).toBe(false);
  });

  it('a SKU asked twice is refused; NEAR-MISS: another case, or a space more, is another SKU', () => {
    expect(le({ integracaoId: CONTA, skus: ['SKU-A', 'SKU-B', 'SKU-A'] })).toBe(false);
    expect(le({ integracaoId: CONTA, skus: ['SKU-A', 'sku-a', 'SKU-A '] })).toBe(true);
  });

  it('★ a space at an end is kept, though the link screen refuses it: an order line’s link may hold one', () => {
    const corpo = { integracaoId: CONTA, skus: [' SKU-A ', 'SKU-B'] };
    expect(corpoAnunciosAoVivoAmazonSchema.parse(corpo).skus).toEqual([' SKU-A ', 'SKU-B']);
    expect(skuVinculoAmazonSchema.safeParse(' SKU-A ').success).toBe(false);
  });

  it('a SKU of 80 units passes; NEAR-MISS: 81, or none', () => {
    const sku = (n: number) => ({ integracaoId: CONTA, skus: ['x'.repeat(n)] });
    expect(MAX_UNIDADES_SKU_VINCULO_AMAZON).toBe(80);
    expect(le(sku(80))).toBe(true);
    expect(le(sku(81))).toBe(false);
    expect(le(sku(0))).toBe(false);
  });

  it.each<[string, unknown]>([
    ['an extra key', { integracaoId: CONTA, skus: ['SKU-A'], incluir: [] }],
    ['no conta', { skus: ['SKU-A'] }],
    ['a conta id with a slash', { integracaoId: 'a/b', skus: ['SKU-A'] }],
    ['one text for the list', { integracaoId: CONTA, skus: 'SKU-A' }],
    ['a number for a SKU', { integracaoId: CONTA, skus: [1] }],
  ])('refuses %s', (_c, corpo) => {
    expect(le(corpo)).toBe(false);
  });
});

/** A row the server builds: Amazon's issue as it came, with names missing and one more. */
const LISTADO: AnuncioAoVivoAmazonEnviado = {
  sku: 'SKU-A',
  estado: ESTADO_ANUNCIO_AO_VIVO_AMAZON.listado,
  motivo: null,
  asin: 'ASIN-UM',
  tipoProduto: 'TIPO_TESTE',
  titulo: 'Título de teste',
  status: ['BUYABLE'],
  atributos: { nome_de_teste: [{ value: 'x', marketplace_id: 'M' }] },
  problemas: [{ code: '1', message: 'Texto de teste', marketplaceIds: ['M'] }],
  relacao: { pais: ['PAI'], temas: ['TEMA'], filhos: 0 },
  imagem: { url: 'https://exemplo.test/a.jpg', largura: null, altura: 10 },
};

/** A row nobody read. */
const NAO_LIDO: AnuncioAoVivoAmazonEnviado = {
  sku: 'SKU-B',
  estado: ESTADO_ANUNCIO_AO_VIVO_AMAZON.naoLido,
  motivo: MOTIVO_ANUNCIOS_AO_VIVO_AMAZON.limite,
  asin: null,
  tipoProduto: null,
  titulo: null,
  status: [],
  atributos: null,
  problemas: null,
  relacao: null,
  imagem: null,
};

describe('the answer', () => {
  it('★ reads what the server builds: an issue keeps its extra names, a missing one becomes null', () => {
    const resposta: RespostaAnunciosAoVivoAmazonEnviada = {
      lidoEmMs: 1,
      anuncios: [LISTADO, NAO_LIDO],
    };
    const lida = respostaAnunciosAoVivoAmazonSchema.parse(JSON.parse(JSON.stringify(resposta)));
    expect(lida).toEqual({
      lidoEmMs: 1,
      anuncios: [
        {
          ...LISTADO,
          problemas: [
            {
              code: '1',
              message: 'Texto de teste',
              severity: null,
              attributeNames: null,
              categories: null,
              marketplaceIds: ['M'],
            },
          ],
        },
        NAO_LIDO,
      ],
    });
  });

  it('★ an estado or a motivo a newer backend adds still reads', () => {
    const futuro = { ...NAO_LIDO, estado: 'estado-futuro', motivo: 'motivo-futuro' };
    const lida = respostaAnunciosAoVivoAmazonSchema.parse({ lidoEmMs: 1, anuncios: [futuro] });
    expect(lida.anuncios[0]).toEqual(futuro);
  });

  it('no bound on the rows: a longer answer still reads', () => {
    const anuncios = skus(25).map((sku) => ({ ...NAO_LIDO, sku }));
    expect(respostaAnunciosAoVivoAmazonSchema.parse({ lidoEmMs: 1, anuncios }).anuncios).toEqual(
      anuncios,
    );
  });

  it.each<[string, Record<string, unknown>]>([
    ['no estado', { estado: undefined }],
    ['no motivo key', { motivo: undefined }],
    ['a list of attributes', { atributos: [] }],
    ['a null status', { status: null }],
    ['a fractional number of children', { relacao: { pais: [], temas: [], filhos: 1.5 } }],
    ['a photo with no link', { imagem: { largura: 1, altura: 1 } }],
  ])('NEAR-MISS: refuses %s', (_c, mudanca) => {
    expect(
      respostaAnunciosAoVivoAmazonSchema.safeParse({
        lidoEmMs: 1,
        anuncios: [{ ...LISTADO, ...mudanca }],
      }).success,
    ).toBe(false);
  });

  it('the envelope keeps a code and a motivo it does not know', () => {
    const erro = { error: 'x', code: 'AMAZON_AO_VIVO_FUTURO', motivo: 'motivo-futuro' };
    expect(erroAnunciosAoVivoAmazonSchema.parse(erro)).toEqual(erro);
  });
});

describe('the module', () => {
  it('every export reaches the package barrel', () => {
    for (const [nome, valor] of Object.entries(modulo)) {
      expect(Reflect.get(barrel, nome), nome).toBe(valor);
    }
  });
});
