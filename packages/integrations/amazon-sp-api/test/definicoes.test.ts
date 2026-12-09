import { afterEach, describe, expect, it, vi } from 'vitest';

import { criarClienteSpApi, MARKETPLACE_ID_BR } from '../src/client';
import {
  buscarTiposProdutoAmazon,
  CAMINHO_TIPOS_PRODUTO,
  definicaoProdutoAmazonSchema,
  type EntradaDefinicaoProduto,
  lerDefinicaoProdutoAmazon,
  PARAMETROS_DEFINICAO,
  PARENTESCO_DEFINICAO,
  type ParentescoDefinicao,
} from '../src/definicoes';
import { AmazonConfigError, AmazonSchemaError, AmazonThrottleError } from '../src/errors';
import {
  ACCESS_TOKEN,
  falha,
  json,
  mockFetch,
  requisicao,
  textosDoErro,
  USER_AGENT,
  verificarFormaDasRequisicoesSpApi,
} from './_helpers/mockFetch';

/*
 * Every answer here is invented, in the shape of the model
 * (`definitionsProductTypes_2020-09-01.json`). `LUGGAGE` is the model's own
 * example product type.
 */

afterEach(verificarFormaDasRequisicoesSpApi);

const SELLER = 'SELLER-TESTE';

const BUSCA_200 = {
  productTypes: [
    { name: 'LUGGAGE', displayName: 'Mala de teste', marketplaceIds: [MARKETPLACE_ID_BR] },
  ],
  productTypeVersion: 'versao-teste',
};

const URL_ESQUEMA = 'https://example-bucket.s3.amazonaws.com/esquema?X-Amz-Signature=0000';

/** Mixed case, as Base64 is: a fold of any kind would show. */
const CHECKSUM = 'AbC+/teste==';

const DEFINICAO_200 = {
  metaSchema: {
    link: { resource: 'https://example-bucket.s3.amazonaws.com/meta', verb: 'GET' },
    checksum: 'meta-teste==',
  },
  schema: {
    link: { resource: URL_ESQUEMA, verb: 'GET' },
    checksum: CHECKSUM,
  },
  requirements: 'LISTING',
  requirementsEnforced: 'ENFORCED',
  propertyGroups: {
    grupo_teste: {
      title: 'Grupo de teste',
      description: 'Um grupo inventado',
      propertyNames: ['item_name', 'campo_teste'],
    },
  },
  locale: 'pt_BR',
  marketplaceIds: [MARKETPLACE_ID_BR],
  productType: 'LUGGAGE',
  displayName: 'Mala de teste',
  productTypeVersion: { version: 'versao-teste', latest: true, releaseCandidate: false },
};

/** `DEFINICAO_200` with some keys replaced; a key given as `undefined` is absent from the JSON. */
const definicaoCom = (mudancas: Record<string, unknown>) => ({ ...DEFINICAO_200, ...mudancas });

function leitor(fetch: typeof globalThis.fetch) {
  const obterCredencial = vi.fn(() => ({ accessToken: ACCESS_TOKEN, ref: 'ref-A' }));
  const c = criarClienteSpApi({ obterCredencial, userAgent: USER_AGENT, fetch });
  return { c, obterCredencial };
}

const entrada = (mudancas: Partial<EntradaDefinicaoProduto> = {}): EntradaDefinicaoProduto => ({
  tipoProduto: 'LUGGAGE',
  parentesco: PARENTESCO_DEFINICAO.filho,
  sellerId: SELLER,
  ...mudancas,
});

/* -------------------------------------------------------------------------- */
/*                                 The search                                 */
/* -------------------------------------------------------------------------- */

describe('buscarTiposProdutoAmazon: the request', () => {
  it('★ ONE GET with exactly four keys: the text trimmed as itemName, never keywords', async () => {
    const f = mockFetch(() => json(BUSCA_200));
    await buscarTiposProdutoAmazon(leitor(f).c, { busca: '  mala de viagem, azul \n' });
    expect(f).toHaveBeenCalledTimes(1);
    const { url, init } = requisicao(f);
    expect(init.method).toBe('GET');
    expect(url.pathname).toBe('/definitions/2020-09-01/productTypes');
    expect([...url.searchParams.entries()]).toEqual([
      ['marketplaceIds', MARKETPLACE_ID_BR],
      ['locale', 'pt_BR'],
      ['searchLocale', 'pt_BR'],
      ['itemName', 'mala de viagem, azul'],
    ]);
    expect(url.searchParams.has('keywords')).toBe(false);
  });

  it.each([
    ['empty', ''],
    ['spaces', '   '],
    ['a line break and a tab', '\n\t'],
    ['a no-break space', ' '],
    ['not a text (a cast)', undefined as unknown as string],
  ])('★ a text that is %s makes no call (AmazonConfigError definicao)', async (_caso, busca) => {
    const f = mockFetch(() => json(BUSCA_200));
    const { c, obterCredencial } = leitor(f);
    const err = await falha(buscarTiposProdutoAmazon(c, { busca }));
    expect(err).toBeInstanceOf(AmazonConfigError);
    expect(err).toMatchObject({
      motivo: 'definicao',
      operacao: 'searchDefinitionsProductTypes',
      refCredencial: null,
    });
    expect(obterCredencial).not.toHaveBeenCalled();
    expect(f).not.toHaveBeenCalled();
  });

  it('NEAR-MISS: one letter is a search', async () => {
    const f = mockFetch(() => json(BUSCA_200));
    await buscarTiposProdutoAmazon(leitor(f).c, { busca: 'a' });
    expect(requisicao(f).url.searchParams.get('itemName')).toBe('a');
  });

  it('the caller’s abort is rethrown as itself, by both helpers', async () => {
    const sinal = AbortSignal.abort(new RangeError('cancelado'));
    const f = mockFetch(() => json(BUSCA_200));
    const { c } = leitor(f);
    await expect(buscarTiposProdutoAmazon(c, { busca: 'a' }, sinal)).rejects.toBe(sinal.reason);
    await expect(lerDefinicaoProdutoAmazon(c, entrada(), sinal)).rejects.toBe(sinal.reason);
    expect(f).not.toHaveBeenCalled();
  });
});

describe('buscarTiposProdutoAmazon: the answer', () => {
  const buscar = (corpo: unknown) =>
    buscarTiposProdutoAmazon(leitor(mockFetch(() => json(corpo))).c, { busca: 'mala' });

  it('★ answers the name and the label of each row, and NOTHING else', async () => {
    // BUSCA_200 has an unknown key in the row and one beside the list.
    expect((await buscar(BUSCA_200)).dados).toEqual({
      productTypes: [{ name: 'LUGGAGE', displayName: 'Mala de teste' }],
    });
  });

  it('★ keeps Amazon’s order and drops only the rows with no usable name', async () => {
    const r = await buscar({
      productTypes: [
        { name: 'ZZ_TESTE', displayName: 'Último no alfabeto' },
        { name: 'luggage', displayName: 'minúsculas' },
        { name: 'LUGGAGE ', displayName: 'espaço no fim' },
        { displayName: 'sem nome' },
        { name: 7, displayName: 'nome numérico' },
        null,
        'LUGGAGE',
        // NEAR-MISS: a good name is kept whatever its label is.
        { name: 'A1_B', displayName: 7 },
        { name: 'LUGGAGE' },
      ],
    });
    expect(r.dados.productTypes).toEqual([
      { name: 'ZZ_TESTE', displayName: 'Último no alfabeto' },
      { name: 'A1_B', displayName: null },
      { name: 'LUGGAGE', displayName: null },
    ]);
  });

  it('★ rows of which NONE is usable are a schema error, never "nothing found"', async () => {
    const ruins = [{ productType: 'LUGGAGE', displayName: 'campo renomeado' }, { name: 'luggage' }];
    // Two such rows, then ONE alone.
    for (const productTypes of [ruins, ruins.slice(0, 1)]) {
      const err = await falha(buscar({ productTypes }));
      expect(err).toBeInstanceOf(AmazonSchemaError);
      expect(err).toMatchObject({ motivo: 'formato', campos: ['productTypes'] });
    }
    // NEAR-MISS: one usable row among them is an answer.
    const r = await buscar({ productTypes: [...ruins, { name: 'LUGGAGE' }] });
    expect(r.dados.productTypes).toEqual([{ name: 'LUGGAGE', displayName: null }]);
  });

  it('★ an empty list is "nothing found"; an answer WITHOUT the list is a schema error', async () => {
    expect((await buscar({ productTypes: [] })).dados.productTypes).toEqual([]);
    for (const corpo of [{}, { productTypes: null }, { productTypes: {} }]) {
      const err = await falha(buscar(corpo));
      expect(err).toBeInstanceOf(AmazonSchemaError);
      expect(err).toMatchObject({ motivo: 'formato', campos: ['productTypes'] });
    }
  });
});

/* -------------------------------------------------------------------------- */
/*                               The definition                               */
/* -------------------------------------------------------------------------- */

describe('lerDefinicaoProdutoAmazon: the request', () => {
  it('★ ONE GET with exactly the seven keys', async () => {
    const f = mockFetch(() => json(DEFINICAO_200));
    await lerDefinicaoProdutoAmazon(leitor(f).c, entrada());
    expect(f).toHaveBeenCalledTimes(1);
    const { url, init } = requisicao(f);
    expect(init.method).toBe('GET');
    expect(url.pathname).toBe('/definitions/2020-09-01/productTypes/LUGGAGE');
    expect([...url.searchParams.entries()]).toEqual([
      ['marketplaceIds', MARKETPLACE_ID_BR],
      ['productTypeVersion', 'LATEST'],
      ['requirements', 'LISTING'],
      ['requirementsEnforced', 'ENFORCED'],
      ['locale', 'pt_BR'],
      ['sellerId', SELLER],
      ['parentageLevel', 'CHILD'],
    ]);
    // The exported constant is ALL of the fixed part: a stored definition's key is built from it.
    url.searchParams.delete('sellerId');
    url.searchParams.delete('parentageLevel');
    expect(Object.fromEntries(url.searchParams)).toEqual(PARAMETROS_DEFINICAO);
  });

  it('★ each parentesco is another URL, apart by parentageLevel alone', async () => {
    const f = mockFetch(() => json(DEFINICAO_200));
    const { c } = leitor(f);
    const niveis: (string | null)[] = [];
    const resto = new Set<string>();
    for (const parentesco of Object.values(PARENTESCO_DEFINICAO)) {
      await lerDefinicaoProdutoAmazon(c, entrada({ parentesco }));
      const { url } = requisicao(f, niveis.length);
      niveis.push(url.searchParams.get('parentageLevel'));
      url.searchParams.delete('parentageLevel');
      resto.add(url.href);
    }
    expect(niveis).toEqual(['NONE', 'PARENT', 'CHILD']);
    expect(resto.size).toBe(1);
  });

  it.each(['LUGGAGE', 'A1_B', 'A', `A${'B'.repeat(63)}`])(
    '★ the product type %s is sent as one path segment',
    async (tipoProduto) => {
      const f = mockFetch(() => json(definicaoCom({ productType: tipoProduto })));
      await lerDefinicaoProdutoAmazon(leitor(f).c, entrada({ tipoProduto }));
      expect(requisicao(f).url.pathname).toBe(`${CAMINHO_TIPOS_PRODUTO}/${tipoProduto}`);
    },
  );

  it.each([
    ['lower case', 'luggage'],
    ['a trailing space', 'LUGGAGE '],
    ['a trailing line break', 'LUGGAGE\n'],
    ['a slash', 'A/B'],
    ['a parent segment', '..'],
    ['a leading digit', '1A'],
    ['65 characters', `A${'B'.repeat(64)}`],
    ['empty', ''],
    ['not a text (a cast)', null as unknown as string],
    ['a list that prints as a good name (a cast)', ['LUGGAGE'] as unknown as string],
  ])('★ NEAR-MISS: %s is refused before any call (tipo-produto)', async (_caso, tipoProduto) => {
    const f = mockFetch(() => json(DEFINICAO_200));
    const { c, obterCredencial } = leitor(f);
    const err = await falha(lerDefinicaoProdutoAmazon(c, entrada({ tipoProduto })));
    expect(err).toBeInstanceOf(AmazonConfigError);
    expect(err).toMatchObject({
      motivo: 'tipo-produto',
      operacao: 'getDefinitionsProductType',
      refCredencial: null,
    });
    expect(obterCredencial).not.toHaveBeenCalled();
    expect(f).not.toHaveBeenCalled();
  });

  it.each(['', '  '])('★ an empty sellerId (%j) is refused: never a generic schema', async (s) => {
    const f = mockFetch(() => json(DEFINICAO_200));
    const err = await falha(lerDefinicaoProdutoAmazon(leitor(f).c, entrada({ sellerId: s })));
    expect(err).toBeInstanceOf(AmazonConfigError);
    expect(err).toMatchObject({ motivo: 'definicao', operacao: 'getDefinitionsProductType' });
    expect(f).not.toHaveBeenCalled();
  });

  it('NEAR-MISS: a padded sellerId is sent as given, never trimmed', async () => {
    const f = mockFetch(() => json(DEFINICAO_200));
    await lerDefinicaoProdutoAmazon(leitor(f).c, entrada({ sellerId: ' S ' }));
    expect(requisicao(f).url.searchParams.get('sellerId')).toBe(' S ');
  });

  it('the product type is checked before the sellerId', async () => {
    const { c } = leitor(mockFetch(() => json(DEFINICAO_200)));
    const err = await falha(
      lerDefinicaoProdutoAmazon(c, entrada({ tipoProduto: 'luggage', sellerId: '' })),
    );
    expect(err).toMatchObject({ motivo: 'tipo-produto' });
  });

  it.each(['child', 'filho', '', undefined])(
    'a parentesco outside the closed set (%j, a cast) is a TypeError, nothing sent',
    async (valor) => {
      const f = mockFetch(() => json(DEFINICAO_200));
      const parentesco = valor as unknown as ParentescoDefinicao;
      const err = await falha(lerDefinicaoProdutoAmazon(leitor(f).c, { ...entrada(), parentesco }));
      expect(err).toBeInstanceOf(TypeError);
      expect(f).not.toHaveBeenCalled();
    },
  );
});

describe('lerDefinicaoProdutoAmazon: the answer', () => {
  const ler = (corpo: unknown) =>
    lerDefinicaoProdutoAmazon(leitor(mockFetch(() => json(corpo))).c, entrada());

  it('★ answers the link, the checksum, the groups and the labels, and NOTHING else', async () => {
    const grupo = DEFINICAO_200.propertyGroups.grupo_teste;
    const { dados } = await ler(
      definicaoCom({
        schema: { ...DEFINICAO_200.schema, campo_novo: 'muda sempre' },
        propertyGroups: { grupo_teste: { ...grupo, campo_novo: 'muda sempre' } },
      }),
    );
    // `toEqual` on the whole answer: no metaSchema (a second link), no unknown key at any level.
    expect(dados).toEqual({
      productType: 'LUGGAGE',
      schema: { link: { resource: URL_ESQUEMA }, checksum: CHECKSUM },
      displayName: 'Mala de teste',
      productTypeVersion: { version: 'versao-teste' },
      propertyGroups: { grupo_teste: grupo },
    });
  });

  it('★ the checksum is kept exactly: case, padding and spaces all tell two schemas apart', async () => {
    const lidos: string[] = [];
    const respondidos = [CHECKSUM, 'abc+/teste==', 'AbC+/teste=', ' AbC+/teste=='];
    for (const checksum of respondidos) {
      const { dados } = await ler(definicaoCom({ schema: { ...DEFINICAO_200.schema, checksum } }));
      lidos.push(dados.schema.checksum);
    }
    expect(lidos).toEqual(respondidos);
  });

  it('★ the groups and their property names keep Amazon’s order', async () => {
    const { dados } = await ler(
      definicaoCom({
        propertyGroups: { m: { propertyNames: ['z', 'a', 'm'] }, z: {}, a: {} },
      }),
    );
    expect(Object.keys(dados.propertyGroups)).toEqual(['m', 'z', 'a']);
    expect(dados.propertyGroups.m?.propertyNames).toEqual(['z', 'a', 'm']);
  });

  it.each([
    ['another type', 'LUGGAGES'],
    ['another case', 'luggage'],
    ['a padded name', 'LUGGAGE '],
  ])('★ an answer for %s is a schema error naming the field alone', async (_caso, productType) => {
    const err = await falha(ler(definicaoCom({ productType })));
    expect(err).toBeInstanceOf(AmazonSchemaError);
    expect(err).toMatchObject({ motivo: 'formato', campos: ['productType'] });
  });

  it.each<[string, Record<string, unknown>, string]>([
    ['no productType', { productType: undefined }, 'productType'],
    ['no schema', { schema: undefined }, 'schema'],
    ['no link', { schema: { checksum: 'x' } }, 'schema.link'],
    [
      'an empty resource',
      { schema: { link: { resource: '' }, checksum: 'x' } },
      'schema.link.resource',
    ],
    ['no checksum', { schema: { link: { resource: 'x' } } }, 'schema.checksum'],
    ['an empty checksum', { schema: { link: { resource: 'x' }, checksum: '' } }, 'schema.checksum'],
  ])('★ %s is a schema error', async (_caso, mudancas, campo) => {
    const err = await falha(ler(definicaoCom(mudancas)));
    expect(err).toBeInstanceOf(AmazonSchemaError);
    expect(err).toMatchObject({ motivo: 'formato', campos: [campo] });
  });

  it.each<[string, unknown]>([
    ['absent', undefined],
    ['null', null],
    ['a list', []],
    ['a text', 'grupos'],
  ])('★ NEAR-MISS: propertyGroups %s reads as {}', async (_caso, propertyGroups) => {
    const { dados } = await ler(definicaoCom({ propertyGroups }));
    expect(dados.propertyGroups).toEqual({});
    expect(dados.schema.checksum).toBe(CHECKSUM);
  });

  it('an unreadable group is an empty one, and never costs its neighbours', async () => {
    const { dados } = await ler(
      definicaoCom({
        propertyGroups: {
          ruim: 7,
          vazio: {},
          semNomes: { title: 't', propertyNames: 7 },
          parcial: { title: 7, description: 'd', propertyNames: ['a', 7, null, 'b'] },
        },
      }),
    );
    const vazio = { title: null, description: null, propertyNames: [] };
    expect(dados.propertyGroups).toEqual({
      ruim: vazio,
      vazio,
      semNomes: { title: 't', description: null, propertyNames: [] },
      parcial: { title: null, description: 'd', propertyNames: ['a', 'b'] },
    });
  });

  it.each<[unknown, unknown]>([
    [undefined, undefined],
    [null, null],
    [7, { latest: true }],
    [null, { version: null }],
  ])('a displayName of %j and a version of %j read as null', async (displayName, versao) => {
    const { dados } = await ler(definicaoCom({ displayName, productTypeVersion: versao }));
    expect(dados.displayName).toBeNull();
    expect(dados.productTypeVersion).toBeNull();
  });

  it('no two default objects or lists are shared, across parses or inside one', () => {
    const corpo = definicaoCom({ propertyGroups: null });
    const a = definicaoProdutoAmazonSchema.parse(corpo);
    const b = definicaoProdutoAmazonSchema.parse(corpo);
    expect(a.propertyGroups).not.toBe(b.propertyGroups);
    const { ruim, outro, vazio, semNomes } = definicaoProdutoAmazonSchema.parse(
      definicaoCom({ propertyGroups: { ruim: 7, outro: 7, vazio: {}, semNomes: {} } }),
    ).propertyGroups;
    expect(ruim).toEqual(outro);
    expect(ruim).not.toBe(outro);
    expect(vazio?.propertyNames).toEqual([]);
    expect(vazio?.propertyNames).not.toBe(semNomes?.propertyNames);
  });
});

describe('★ no error carries the search text, the seller id or the link', () => {
  it('a throttled search, a throttled definition, another type and a bad parentesco', async () => {
    const limite = leitor(mockFetch(() => json({}, 429))).c;
    const schema = { link: { resource: 'https://SENTINELA-DO-LINK' }, checksum: 'x' };
    const trocada = leitor(
      mockFetch(() => json(definicaoCom({ productType: 'SENTINELA_DO_TIPO', schema }))),
    ).c;
    const sellerId = 'SENTINELA-DO-VENDEDOR';
    const erros = [
      await falha(buscarTiposProdutoAmazon(limite, { busca: 'SENTINELA-DA-BUSCA' })),
      await falha(lerDefinicaoProdutoAmazon(limite, entrada({ sellerId }))),
      await falha(lerDefinicaoProdutoAmazon(trocada, entrada({ sellerId }))),
      await falha(
        lerDefinicaoProdutoAmazon(limite, {
          ...entrada({ sellerId }),
          parentesco: 'SENTINELA' as unknown as ParentescoDefinicao,
        }),
      ),
    ];
    expect(erros[0]).toBeInstanceOf(AmazonThrottleError);
    expect(erros[1]).toBeInstanceOf(AmazonThrottleError);
    expect(erros[2]).toBeInstanceOf(AmazonSchemaError);
    expect(erros[3]).toBeInstanceOf(TypeError);
    // Each request is labelled with its own operation.
    expect(erros[0]).toMatchObject({ operacao: 'searchDefinitionsProductTypes' });
    expect(erros[1]).toMatchObject({ operacao: 'getDefinitionsProductType' });
    for (const t of erros.flatMap(textosDoErro)) expect(t).not.toContain('SENTINELA');
  });
});
