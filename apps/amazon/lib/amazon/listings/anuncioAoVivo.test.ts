/**
 * One live listing, field by field, each rule with its near-miss. The listings go through the
 * package's own schema, so the names it does not type (`productTypes`, `itemName`, `mainImage`,
 * `variationTheme`) are proved to arrive. Every value is invented.
 */
import { describe, expect, it } from 'vitest';
import {
  type ListingAmazon,
  MARKETPLACE_ID_BR,
  MAX_SKUS_POR_BUSCA,
  TIPO_PRODUTO_OFERTA,
  listingAmazonSchema,
} from '@delfrance/integrations-amazon-sp-api';
import {
  ESTADO_ANUNCIO_AO_VIVO_AMAZON,
  MAX_SKUS_ANUNCIOS_AO_VIVO_AMAZON,
  anuncioAoVivoAmazonSchema,
} from '@delfrance/schemas';

import {
  DADOS_ANUNCIO_AO_VIVO_AMAZON,
  lerAnuncioAoVivoAmazon,
  tituloDoListingAmazon,
  valorUnico,
} from './anuncioAoVivo';
import {
  type LeituraListingAmazon,
  MOTIVO_GATE_LISTING_AMAZON,
  avaliarGateListingAmazon,
} from './gateListing';

const BR = MARKETPLACE_ID_BR;
const FORA = 'ATVPDKIKX0DER';
const AUSENTE = MOTIVO_GATE_LISTING_AMAZON.naoListado;

/** A listing as Amazon answers it, through the package's schema. */
const listing = (corpo: Record<string, unknown> = {}): ListingAmazon =>
  listingAmazonSchema.parse({ sku: 'SKU-A', ...corpo });

/** One summary of our store. */
const resumo = (over: Record<string, unknown> = {}) => ({ marketplaceId: BR, ...over });

/** One relationship block. */
const bloco = (relationships: unknown, marketplaceId: string = BR) => ({
  marketplaceId,
  relationships,
});

const ler = (corpo: Record<string, unknown>) => lerAnuncioAoVivoAmazon(listing(corpo));

/** The state of each reading, and what the gate says of the same one. */
const ESTADOS: readonly (readonly [string, LeituraListingAmazon, string])[] = [
  ['the SKU’s own 404', AUSENTE, ESTADO_ANUNCIO_AO_VIVO_AMAZON.ausente],
  ['no summaries at all', listing(), ESTADO_ANUNCIO_AO_VIVO_AMAZON.incompleto],
  ['an empty list', listing({ summaries: [] }), ESTADO_ANUNCIO_AO_VIVO_AMAZON.incompleto],
  [
    'only another store’s summary',
    listing({ summaries: [{ marketplaceId: FORA, asin: 'ASIN-FORA' }] }),
    ESTADO_ANUNCIO_AO_VIVO_AMAZON.incompleto,
  ],
  [
    'NEAR-MISS: a summary with an empty status and no ASIN',
    listing({ summaries: [resumo({ status: [] })] }),
    ESTADO_ANUNCIO_AO_VIVO_AMAZON.listado,
  ],
  [
    'another store’s summary beside ours',
    listing({ summaries: [{ marketplaceId: FORA }, resumo({ asin: 'ASIN-UM' })] }),
    ESTADO_ANUNCIO_AO_VIVO_AMAZON.listado,
  ],
];

describe('★ the state', () => {
  it.each(ESTADOS)('%s', (_c, leitura, estado) => {
    expect(lerAnuncioAoVivoAmazon(leitura).estado).toBe(estado);
  });

  it('★ the gate says `nao-listado` exactly where the state is not `listado`', () => {
    for (const [caso, leitura, estado] of ESTADOS) {
      const v = avaliarGateListingAmazon(leitura, { asinsDoVinculo: [] });
      const recusado = !v.enviavel && v.motivo === MOTIVO_GATE_LISTING_AMAZON.naoListado;
      expect(recusado, caso).toBe(estado !== ESTADO_ANUNCIO_AO_VIVO_AMAZON.listado);
    }
  });

  it('an absent SKU has nothing else, and each row its own empty list', () => {
    const ausente = lerAnuncioAoVivoAmazon(AUSENTE);
    expect(ausente).toEqual({
      estado: ESTADO_ANUNCIO_AO_VIVO_AMAZON.ausente,
      asin: null,
      tipoProduto: null,
      titulo: null,
      status: [],
      atributos: null,
      problemas: null,
      relacao: null,
      imagem: null,
    });
    expect(lerAnuncioAoVivoAmazon(AUSENTE).status).not.toBe(ausente.status);
  });

  it('★ an incomplete one keeps what the submission sent: its values, its issues, its type', () => {
    const atributos = { nome_de_teste: [{ value: 'x' }] };
    const issues = [{ code: '1', message: 'Texto de teste', severity: 'ERROR' }];
    expect(
      ler({
        attributes: atributos,
        issues,
        productTypes: [{ marketplaceId: BR, productType: 'TIPO_TESTE' }],
      }),
    ).toMatchObject({
      estado: ESTADO_ANUNCIO_AO_VIVO_AMAZON.incompleto,
      asin: null,
      titulo: null,
      tipoProduto: 'TIPO_TESTE',
      atributos,
      problemas: issues,
    });
  });

  it('asks for the summaries: without them every listing would read `incompleto`', () => {
    expect([...DADOS_ANUNCIO_AO_VIVO_AMAZON].sort()).toEqual([
      'attributes',
      'issues',
      'productTypes',
      'relationships',
      'summaries',
    ]);
  });
});

describe('the summary’s fields, of our store', () => {
  it('the ASIN our store’s summaries agree on; NEAR-MISS: two are none, another store’s is not ours', () => {
    const asin = (...asins: unknown[]) =>
      ler({ summaries: asins.map((a) => resumo({ asin: a })) }).asin;
    expect(asin('ASIN-UM', 'ASIN-UM')).toBe('ASIN-UM');
    expect(asin(null, 'ASIN-UM')).toBe('ASIN-UM');
    expect(asin('ASIN-UM', 'ASIN-DOIS')).toBeNull();
    expect(asin('')).toBeNull();
    const fora = { marketplaceId: FORA, asin: 'ASIN-FORA' };
    expect(ler({ summaries: [fora] }).asin).toBeNull();
    expect(ler({ summaries: [fora, resumo({ asin: 'ASIN-UM' })] }).asin).toBe('ASIN-UM');
  });

  it('the first title with text; NEAR-MISS: another store’s, an empty one, a number', () => {
    const titulo = (...summaries: unknown[]) => ler({ summaries }).titulo;
    expect(titulo(resumo({ itemName: 'Um' }), resumo({ itemName: 'Dois' }))).toBe('Um');
    expect(titulo(resumo({ itemName: '' }), resumo({ itemName: 'Dois' }))).toBe('Dois');
    expect(titulo({ marketplaceId: FORA, itemName: 'Fora' }, resumo())).toBeNull();
    expect(titulo(resumo({ itemName: 7 }))).toBeNull();
    expect(tituloDoListingAmazon(listing({ summaries: [resumo({ itemName: 'Um' })] }))).toBe('Um');
  });

  it('the status words, each once; NEAR-MISS: another store’s are not ours', () => {
    const summaries = [
      resumo({ status: ['BUYABLE', 'DISCOVERABLE'] }),
      resumo({ status: ['BUYABLE'] }),
      { marketplaceId: FORA, status: ['PALAVRA_FORA'] },
    ];
    expect(ler({ summaries }).status).toEqual(['BUYABLE', 'DISCOVERABLE']);
    expect(ler({ summaries: [resumo({ status: null })] }).status).toEqual([]);
  });

  it.each<[string, unknown, unknown]>([
    [
      'a link and its size',
      { link: 'https://exemplo.test/a.jpg', width: 500, height: 400 },
      { url: 'https://exemplo.test/a.jpg', largura: 500, altura: 400 },
    ],
    [
      'NEAR-MISS: 0 by 0 keeps the link',
      { link: 'https://exemplo.test/a.jpg', width: 0, height: 0 },
      { url: 'https://exemplo.test/a.jpg', largura: null, altura: null },
    ],
    [
      'sizes that are no number',
      { link: 'https://exemplo.test/a.jpg', width: '500' },
      { url: 'https://exemplo.test/a.jpg', largura: null, altura: null },
    ],
    ['an http link', { link: 'http://exemplo.test/a.jpg', width: 1, height: 1 }, null],
    ['no link', { width: 1, height: 1 }, null],
    ['a text for the photo', 'https://exemplo.test/a.jpg', null],
    ['no photo', undefined, null],
  ])('the main photo: %s', (_c, mainImage, esperado) => {
    expect(ler({ summaries: [resumo({ mainImage })] }).imagem).toEqual(esperado);
  });

  it('the first photo that can be shown; another store’s is not ours', () => {
    const foto = (nome: string) => ({ mainImage: { link: `https://exemplo.test/${nome}` } });
    const url = (...summaries: unknown[]) => ler({ summaries }).imagem?.url;
    expect(url(resumo({ mainImage: null }), resumo(foto('b')), resumo(foto('c')))).toBe(
      'https://exemplo.test/b',
    );
    expect(url({ marketplaceId: FORA, ...foto('fora') }, resumo())).toBeUndefined();
  });
});

describe('★ the product type is the form’s', () => {
  /** `enviados` as the submitted types, `resumos` as the summaries' own. */
  const tipo = (enviados: unknown[], resumos: unknown[] = []) =>
    ler({
      productTypes: enviados.map((t) => ({ marketplaceId: BR, productType: t })),
      summaries: resumos.map((t) => resumo({ productType: t })),
    }).tipoProduto;
  const RAIZ = TIPO_PRODUTO_OFERTA;

  it.each<[string, unknown[], unknown[], string | null]>([
    ['the submitted one', ['TIPO_A'], [], 'TIPO_A'],
    ['the submitted one wins the summary’s', ['TIPO_A'], ['TIPO_B'], 'TIPO_A'],
    ['nothing submitted: the summary’s', [], ['TIPO_B'], 'TIPO_B'],
    ['the root type beside a form', [RAIZ, 'TIPO_A'], [], 'TIPO_A'],
    ['only the root type submitted: the summary’s', [RAIZ], ['TIPO_B'], 'TIPO_B'],
    ['NEAR-MISS: the root type is no form', [RAIZ], [RAIZ], null],
    ['the root type in the summary alone', [], [RAIZ], null],
    [
      '★ two submitted: nobody can say, not even the summary',
      ['TIPO_A', 'TIPO_B'],
      ['TIPO_A'],
      null,
    ],
    ['two different summaries', [], ['TIPO_A', 'TIPO_B'], null],
    ['the same one twice', ['TIPO_A', 'TIPO_A'], [], 'TIPO_A'],
    ['an empty text and a number do not count', ['', 7], ['TIPO_B'], 'TIPO_B'],
    ['nothing', [], [], null],
  ])('%s', (_c, enviados, resumos, esperado) => {
    expect(tipo(enviados, resumos)).toBe(esperado);
  });

  it('another store’s types never count', () => {
    expect(
      ler({
        productTypes: [{ marketplaceId: FORA, productType: 'TIPO_FORA' }],
        summaries: [{ marketplaceId: FORA, productType: 'TIPO_FORA' }],
      }).tipoProduto,
    ).toBeNull();
  });

  it.each([null, 'TIPO_A', { productType: 'TIPO_A' }, [null, 'TIPO_A', ['TIPO_A']]])(
    'a strange shape is nothing, never a throw: %j',
    (productTypes) => {
      expect(ler({ productTypes, summaries: [resumo({ productType: 'TIPO_B' })] })).toMatchObject({
        tipoProduto: 'TIPO_B',
      });
    },
  );
});

describe('★ the attributes and the issues are Amazon’s own, raw and whole', () => {
  it('the very objects: every store, every language, every name', () => {
    const corpo = listing({
      attributes: {
        nome_de_teste: [
          { value: 'x', marketplace_id: BR, language_tag: 'pt_BR' },
          { value: 'y', marketplace_id: FORA, language_tag: 'en_US' },
        ],
      },
      issues: [
        { code: '1', severity: 'ERROR' },
        { code: '2', severity: 'WARNING', marketplaceIds: [FORA], outro: { a: 1 } },
      ],
    });
    const lido = lerAnuncioAoVivoAmazon(corpo);
    expect(lido.atributos).toBe(corpo.attributes);
    expect(lido.problemas).toBe(corpo.issues);
    expect(lido.problemas?.[1]).toEqual({
      code: '2',
      severity: 'WARNING',
      marketplaceIds: [FORA],
      outro: { a: 1 },
    });
  });

  it('★ none sent is `null`; NEAR-MISS: an empty one stays empty', () => {
    expect(ler({})).toMatchObject({ atributos: null, problemas: null });
    expect(ler({ attributes: null, issues: null })).toMatchObject({
      atributos: null,
      problemas: null,
    });
    expect(ler({ attributes: {}, issues: [] })).toMatchObject({ atributos: {}, problemas: [] });
  });

  it.each([[[]], ['texto'], [7]])('attributes that are no object are `null`: %j', (attributes) => {
    expect(ler({ attributes }).atributos).toBeNull();
  });
});

describe('★ the family Amazon formed', () => {
  const variacao = (over: Record<string, unknown>) => ({ type: 'VARIATION', ...over });
  const relacao = (...relationships: unknown[]) => ler({ relationships }).relacao;

  it('a child: its parent and the theme', () => {
    expect(
      relacao(
        bloco([
          variacao({ parentSkus: ['PAI'], variationTheme: { theme: 'TEMA', attributes: ['a'] } }),
        ]),
      ),
    ).toEqual({ pais: ['PAI'], temas: ['TEMA'], filhos: 0 });
  });

  it('a parent: its children and its theme, each once, over every block of our store', () => {
    const variationTheme = { theme: 'TEMA' };
    expect(
      relacao(
        bloco([variacao({ childSkus: ['F1', 'F2'], variationTheme })]),
        bloco([variacao({ childSkus: ['F2', 'F3'], variationTheme })]),
      ),
    ).toEqual({ pais: [], temas: ['TEMA'], filhos: 3 });
  });

  it('★ NEAR-MISS: another store’s family beside ours is not ours', () => {
    const fora = { parentSkus: ['PAI-FORA'], childSkus: ['F9'], variationTheme: { theme: 'FORA' } };
    expect(
      relacao(bloco([variacao(fora)], FORA), bloco([variacao({ parentSkus: ['PAI'] })])),
    ).toEqual({ pais: ['PAI'], temas: [], filhos: 0 });
  });

  it('★ two parents, and two themes, are both seen', () => {
    expect(
      relacao(
        bloco([
          variacao({ parentSkus: ['PAI-1'], variationTheme: { theme: 'TEMA-1' } }),
          variacao({ parentSkus: ['PAI-2', 'PAI-1'], variationTheme: { theme: 'TEMA-2' } }),
        ]),
      ),
    ).toEqual({ pais: ['PAI-1', 'PAI-2'], temas: ['TEMA-1', 'TEMA-2'], filhos: 0 });
  });

  it('★ no block of our store is `null`, not known; NEAR-MISS: an empty block is an empty family', () => {
    const vazia = { pais: [], temas: [], filhos: 0 };
    expect(ler({}).relacao).toBeNull();
    expect(relacao()).toBeNull();
    expect(relacao(bloco([variacao({ parentSkus: ['PAI'] })], FORA))).toBeNull();
    expect(relacao(bloco([]))).toEqual(vazia);
    expect(relacao(bloco(null))).toEqual(vazia);
  });

  it('NEAR-MISS: a package, and a type in another case, are no family; a strange theme is none', () => {
    const vazia = { pais: [], temas: [], filhos: 0 };
    const cheia = { parentSkus: ['CAIXA'], childSkus: ['F1'], variationTheme: { theme: 'TEMA' } };
    expect(relacao(bloco([{ type: 'PACKAGE_HIERARCHY', ...cheia }]))).toEqual(vazia);
    expect(relacao(bloco([{ type: 'variation', ...cheia }]))).toEqual(vazia);
    for (const variationTheme of ['TEMA', null, ['TEMA'], { theme: 7 }, { theme: '' }]) {
      expect(relacao(bloco([variacao({ variationTheme })]))).toEqual(vazia);
    }
  });
});

describe('the wire', () => {
  it('one request is one page of Amazon’s search', () => {
    expect(MAX_SKUS_ANUNCIOS_AO_VIVO_AMAZON).toBe(MAX_SKUS_POR_BUSCA);
  });

  it('★ every reading fits the row the web reads', () => {
    const leituras: LeituraListingAmazon[] = [
      ...ESTADOS.map(([, leitura]) => leitura),
      listing({
        summaries: [resumo({ mainImage: { link: 'https://exemplo.test/a.jpg' } })],
        attributes: { nome_de_teste: [] },
        issues: [{ code: '1' }],
        relationships: [bloco([])],
      }),
    ];
    for (const leitura of leituras) {
      const linha = { sku: 'SKU-A', motivo: null, ...lerAnuncioAoVivoAmazon(leitura) };
      expect(anuncioAoVivoAmazonSchema.safeParse(linha).success).toBe(true);
    }
  });

  it('the one value: the empty and the non-text are left out, the exact text decides', () => {
    expect(valorUnico(['a', '', null, undefined, 7, 'a'])).toBe('a');
    expect(valorUnico([])).toBeNull();
    // NEAR-MISS: another case, or a space, is another value.
    expect(valorUnico(['a', 'A'])).toBeNull();
    expect(valorUnico(['a', 'a '])).toBeNull();
  });
});
