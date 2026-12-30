import { randomUUID } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  INPUT_TYPE_ATRIBUTO_SHOPEE,
  INPUT_VALIDATION_TYPE_ATRIBUTO_SHOPEE,
  INTEGRACAO_TIPO,
  PADRAO_ID_RASCUNHO_SHOPEE,
  type AtributoDto,
} from '@delfrance/schemas';
import type { ShopeePreflightResult } from '@delfrance/schemas/shopee-preflight';
import { marketplaceRemote, marketplaceTools } from './marketplace';
import { shopeeCategoryRead } from './shopeeCategories';
import { shopeeListingRead } from './shopeeListings';
import type { ToolContext } from './types';

const integracaoId = 'acc';
const AGORA = 1_800_000_000_000;

function atributo(
  attributeId: number,
  name: string,
  inputType: number,
  o: Partial<AtributoDto> & { info?: Partial<NonNullable<AtributoDto['attributeInfo']>> } = {},
): AtributoDto {
  const { info, ...resto } = o;
  return {
    attributeId,
    name,
    mandatory: false,
    attributeValueList: [],
    ...resto,
    attributeInfo: {
      inputType,
      inputValidationType: null,
      formatType: null,
      dateFormatType: null,
      attributeUnitList: null,
      maxValueCount: null,
      introduction: null,
      isOem: null,
      supportSearchValue: null,
      ...info,
    },
  };
}
const opcao = (valueId: number, name: string, childAttributeList: AtributoDto[] = []) => ({
  valueId,
  name,
  valueUnit: null,
  childAttributeList,
});
const TIPO = INPUT_TYPE_ATRIBUTO_SHOPEE;
const VALIDACAO = INPUT_VALIDATION_TYPE_ATRIBUTO_SHOPEE;

const raiz = { categoryId: 100, name: 'Roupas', originalName: 'Clothes', isLeaf: false };
const folha = (categoryId: number, name: string) => {
  const eu = { categoryId, name, originalName: null, isLeaf: true };
  return { ...eu, parentId: 100, pathFromRoot: [raiz, eu], children: [] };
};
const limites = {
  itemNameLengthLimit: { min: 10, max: 60 },
  itemDescriptionLengthLimit: { min: 5, max: 3000 },
};
const camisetas = {
  ...folha(200, 'Camisetas'),
  truncated: false,
  limites,
  atributos: [
    atributo(1, 'Material', TIPO.listaUnicaOuPersonalizado, {
      mandatory: true,
      attributeValueList: [
        opcao(11, 'Algodão', [
          atributo(4, 'Origem', TIPO.listaUnica, { attributeValueList: [opcao(41, 'Brasil')] }),
        ]),
        opcao(12, 'Lã'),
      ],
    }),
    atributo(2, 'Peso', TIPO.textoLivre, {
      info: {
        inputValidationType: VALIDACAO.decimal,
        formatType: 2,
        attributeUnitList: ['kg', 'g'],
      },
    }),
    atributo(3, 'Validade', TIPO.textoLivre, {
      info: { inputValidationType: VALIDACAO.data, dateFormatType: 0 },
    }),
    atributo(5, 'Gênero', TIPO.listaUnica, {
      attributeValueList: [opcao(51, 'Feminino'), opcao(52, 'Masculino')],
    }),
  ],
};
const vestidos = {
  ...folha(300, 'Vestidos'),
  truncated: false,
  limites,
  atributos: [
    atributo(6, 'Comprimento', TIPO.listaUnica, { attributeValueList: [opcao(61, 'Midi')] }),
  ],
};

const conta = 'documents/integracao/acc';
const guardado = (attribute_id: number, value_id: number) => ({
  attribute_id,
  attribute_value_list: [{ value_id }],
});
const rascunho = {
  contaProdutoShopeeOuterRef: conta,
  item_id: null,
  item_name: 'Camiseta básica',
  description: null,
  category_id: 200,
  brand_id: 7,
  original_brand_name: 'Acme',
  attributes: [guardado(1, 11), guardado(5, 51)],
};
const publicado = { ...rascunho, item_id: 987, item_status: 'NORMAL', estadoAnuncio: 'publicado' };

function fixture(link: Record<string, unknown> | null) {
  const docs: Record<string, Record<string, unknown>> = {
    'integracao/acc': { ativo: true, tipo: INTEGRACAO_TIPO.shopee, shop_id: 555 },
    'integracao/acc/brandshopee/7': { brand_id: 7, original_brand_name: 'Acme' },
    'integracao/acc/brandshopee/8': { brand_id: 8, original_brand_name: 'Outra' },
    'produtos/p': { nome: 'Camiseta básica lisa', fotos: [{ arquivoOuterRef: 'arquivos/f' }] },
    'produtos/p/extraData/singleton': { descricao: 'Camiseta de algodão.' },
    ...(link ? { 'produtos/p/prodshopee/a': link } : {}),
  };
  const snap = (path: string) => ({
    exists: !!docs[path],
    id: path.split('/').pop(),
    ref: { path },
    data: () => docs[path],
    get: (key: string) => docs[path]?.[key],
  });
  const db = {
    collection: (collection: string) => ({
      doc: (id: string) => ({ path: collection + '/' + id }),
      limit: () => ({ collection }),
    }),
  };
  const tx = {
    create: vi.fn(),
    update: vi.fn(),
    get: async ({ path, collection }: { path?: string; collection?: string }) => {
      if (path) return snap(path);
      const rows = Object.keys(docs)
        .filter((ref) => ref.substring(0, ref.lastIndexOf('/')) === collection)
        .map(snap);
      return { size: rows.length, docs: rows };
    },
  };
  const remote: ShopeePreflightResult = {
    shopId: 555,
    raizes: null,
    busca: null,
    recomendacoes: null,
    categorias: [camisetas, vestidos],
    anuncios: link
      ? [{ linkDocId: 'a', itemId: (link.item_id as number | null) ?? null, aoVivo: null }]
      : [],
  };
  // `now` is when the proposal was created, long before the approval clock.
  const ctx = { db, tx, remote, id: randomUUID(), now: 1, uid: 'u', applying: false, bits: 0n };
  const contexto = ctx as unknown as ToolContext;
  return {
    docs,
    tx,
    ctx: contexto,
    remote,
    call: (name: string, fields: Record<string, unknown> = {}) =>
      marketplaceTools[name]!.run(contexto, { integracaoId, ...fields }),
    propor: (fields: Record<string, unknown>) =>
      marketplaceTools.propor_anuncio_shopee!.run(contexto, {
        integracaoId,
        produtoId: 'p',
        motivo: 'Correção',
        ...(fields.novo ? {} : { linkDocId: 'a' }),
        ...fields,
      }),
  };
}
/** What approving writes, or `undefined`. */
function escrito(f: ReturnType<typeof fixture>, result: { apply?: () => void }) {
  result.apply!();
  const [chamada] = [...f.tx.update.mock.calls, ...f.tx.create.mock.calls];
  return chamada as [{ path: string }, Record<string, unknown>] | undefined;
}

beforeEach(() => {
  vi.useFakeTimers({ now: AGORA, toFake: ['Date'] });
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
});

describe('propor_anuncio_shopee: novo rascunho', () => {
  it('cria com o relógio da aprovação e um id que o editor aceita', async () => {
    const f = fixture(null);
    const result = await f.propor({
      novo: true,
      category_id: 200,
      brand_id: 7,
      attributes: [{ attribute_id: 1, values: [{ value_id: 11 }] }],
    });
    expect(result.confirmations).toEqual([]);
    expect(result.preview).toMatchObject({
      tipo: 'novo',
      antes: null,
      depois: {
        item_name: 'Camiseta básica lisa',
        categoria: 'Roupas > Camisetas',
        marca: 'Acme',
        attributes: [{ nome: 'Material', valores: [{ value_id: 11, texto: 'Algodão' }] }],
      },
      pendencias: [],
    });
    expect(JSON.stringify(result.preview)).not.toContain(String(AGORA));
    const [ref, dados] = escrito(f, result)!;
    const id = ref.path.split('/').pop()!;
    expect(ref.path).toBe('produtos/p/prodshopee/' + id);
    expect(id).toMatch(PADRAO_ID_RASCUNHO_SHOPEE);
    expect(result.preview.linkDocId).toBe(id);
    expect(dados).toMatchObject({
      contaProdutoShopeeOuterRef: conta,
      item_id: null,
      category_id: 200,
      brand_id: 7,
      original_brand_name: 'Acme',
      attributes: [guardado(1, 11)],
      dataCadastro: AGORA,
    });
    expect(f.tx.update).not.toHaveBeenCalled();
  });

  it('repetir a execução dá a mesma prévia: a aprovação compara as duas', async () => {
    const f = fixture(null);
    const pedido = { novo: true, category_id: 200 };
    const { preview } = await f.propor(pedido);
    vi.setSystemTime(AGORA + 3_600_000);
    expect((await f.propor(pedido)).preview).toEqual(preview);
  });

  it('um segundo anúncio na conta pede confirmação; em outra conta, não', async () => {
    const outra = { ...rascunho, contaProdutoShopeeOuterRef: 'documents/integracao/acc2' };
    expect((await fixture(outra).propor({ novo: true })).confirmations).toEqual([]);
    expect((await fixture(rascunho).propor({ novo: true })).confirmations).toHaveLength(1);
  });

  it('o que falta é pendência, não recusa', async () => {
    const { preview } = await fixture(null).propor({ novo: true, item_name: 'Curto' });
    expect(preview.pendencias).toEqual(
      expect.arrayContaining([expect.stringMatching(/categoria/), expect.stringMatching(/marca/i)]),
    );
  });

  it('recusa variação, e linkDocId junto de novo', async () => {
    const f = fixture(null);
    f.docs['produtos/p']!.paiId = 'pai';
    await expect(f.propor({ novo: true })).rejects.toThrow(/produto pai/);
    await expect(fixture(rascunho).propor({ novo: true, linkDocId: 'a' })).rejects.toThrow(
      /vínculo existente/,
    );
  });
});

describe('propor_anuncio_shopee: edição', () => {
  it('num rascunho grava só o que mudou', async () => {
    const f = fixture(rascunho);
    const result = await f.propor({ item_name: 'Camiseta básica azul', brand_id: 7 });
    const [ref, dados] = escrito(f, result)!;
    expect(ref.path).toBe('produtos/p/prodshopee/a');
    expect(dados).toEqual({ item_name: 'Camiseta básica azul', ultimaModificacao: AGORA });
    expect(result.warnings).toEqual([expect.stringMatching(/«Publicar»/)]);
  });

  it('num publicado marca a edição como não enviada', async () => {
    const f = fixture(publicado);
    const result = await f.propor({ item_name: 'Camiseta básica azul' });
    expect(result.preview).toMatchObject({ tipo: 'publicado', itemId: 987 });
    expect(result.warnings).toEqual([expect.stringMatching(/«Republicar»/)]);
    expect(escrito(f, result)![1]).toMatchObject({
      edicaoErpPendenteEm: AGORA,
      edicaoErpRevisao: 1,
    });
  });

  it('valores iguais aos gravados não são uma alteração', async () => {
    await expect(
      fixture(rascunho).propor({ item_name: rascunho.item_name, brand_id: 7, category_id: 200 }),
    ).rejects.toThrow('Nenhuma alteração no anúncio.');
  });

  it('a trava de publicação vale no relógio da aprovação, não no da proposta', async () => {
    const travado = {
      ...rascunho,
      publicacaoEmCurso: { desde: AGORA - 1000, expiraEm: AGORA + 60_000, token: 't' },
    };
    await expect(fixture(travado).propor({ item_name: 'Camiseta nova' })).rejects.toThrow(
      /sendo publicado agora/,
    );
    vi.setSystemTime(AGORA + 86_400_000);
    await expect(fixture(travado).propor({ item_name: 'Camiseta nova' })).resolves.toBeDefined();
  });

  it('recusa kit nativo, vínculo de outra conta e resposta de outra versão', async () => {
    await expect(
      fixture({ ...publicado, kitNativo: true }).propor({ item_name: 'Novo nome' }),
    ).rejects.toThrow(/kit nativo/);
    await expect(
      fixture({ ...rascunho, contaProdutoShopeeOuterRef: 'documents/integracao/ac' }).propor({
        item_name: 'Novo nome',
      }),
    ).rejects.toThrow(/outra conta/);
    const f = fixture(rascunho);
    f.docs['produtos/p/prodshopee/a'] = publicado;
    await expect(f.propor({ item_name: 'Novo nome' })).rejects.toThrow(/mudou durante a consulta/);
  });

  it('recusa outra loja, conta inativa e conta de outro canal', async () => {
    for (const errado of [
      { shop_id: 556 },
      { ativo: false },
      { tipo: INTEGRACAO_TIPO.mercadoLivre },
    ]) {
      const f = fixture(rascunho);
      Object.assign(f.docs['integracao/acc']!, errado);
      await expect(f.propor({ item_name: 'Novo nome' })).rejects.toThrow(/conta/i);
    }
  });
});

describe('categoria, marca e atributos', () => {
  it('trocar a categoria exige os atributos da nova', async () => {
    const f = fixture(rascunho);
    await expect(f.propor({ category_id: 300 })).rejects.toThrow(/apaga os atributos/);
    const result = await f.propor({
      category_id: 300,
      attributes: [{ attribute_id: 6, values: [{ value_id: 61 }] }],
    });
    expect(escrito(f, result)![1]).toMatchObject({
      category_id: 300,
      attributes: [guardado(6, 61)],
    });
  });

  it('atributos se juntam pelo id, e lista vazia remove', async () => {
    const f = fixture(rascunho);
    const result = await f.propor({
      attributes: [
        { attribute_id: 5, values: [] },
        { attribute_id: 2, values: [{ value_name: '0,30', value_unit: 'kg' }] },
        { attribute_id: 3, values: [{ value_name: '02/01/1970' }] },
      ],
    });
    expect(escrito(f, result)![1].attributes).toEqual([
      guardado(1, 11),
      {
        attribute_id: 2,
        attribute_value_list: [{ value_id: 0, original_value_name: '0.30', value_unit: 'kg' }],
      },
      // Noon UTC of that day, in Unix seconds.
      { attribute_id: 3, attribute_value_list: [{ value_id: 0, original_value_name: '129600' }] },
    ]);
    expect(result.preview.depois).toMatchObject({
      attributes: [
        { valores: [{ texto: 'Algodão' }] },
        { valores: [{ value_id: null, texto: '0,30 kg' }] },
        { valores: [{ texto: '02/01/1970' }] },
      ],
    });
  });

  it('só um texto IGUAL a uma opção vira a opção', async () => {
    const gravado = async (value_name: string) => {
      const f = fixture(rascunho);
      const result = await f.propor({
        attributes: [{ attribute_id: 1, values: [{ value_name }] }],
      });
      return (escrito(f, result)![1].attributes as unknown[])[0];
    };
    expect(await gravado('Lã')).toEqual(guardado(1, 12));
    // Near-miss: another accent is another text, kept as the custom value the agent sent.
    expect(await gravado('La')).toEqual({
      attribute_id: 1,
      attribute_value_list: [{ value_id: 0, original_value_name: 'La' }],
    });
  });

  it('um atributo aberto por uma opção é aceito na mesma proposta, em qualquer ordem', async () => {
    const f = fixture({ ...rascunho, attributes: [] });
    const result = await f.propor({
      attributes: [
        { attribute_id: 4, values: [{ value_id: 41 }] },
        { attribute_id: 1, values: [{ value_id: 11 }] },
      ],
    });
    expect(escrito(f, result)![1].attributes).toEqual([guardado(1, 11), guardado(4, 41)]);
  });

  it('a recusa traz todos os problemas de uma vez, e nada é gravado', async () => {
    const f = fixture(rascunho);
    const erro = await f
      .propor({
        brand_id: 9,
        attributes: [
          { attribute_id: 1, values: [{ value_id: 12 }] },
          { attribute_id: 4, values: [{ value_id: 41 }] },
          { attribute_id: 5, values: [{ value_name: 'Unissex' }] },
          { attribute_id: 2, values: [{ value_name: '1.500', value_unit: 'kg' }] },
          { attribute_id: 3, values: [{ value_name: '2026' }] },
          { attribute_id: 99, values: [{ value_id: 1 }] },
        ],
      })
      .then(
        () => '',
        (e: Error) => e.message,
      );
    for (const trecho of [
      'Marca não cadastrada',
      'Atributo 4: não existe nesta categoria, ou depende',
      'Atributo Gênero: só aceita uma das opções',
      'Atributo Peso: envie como decimal com vírgula',
      'Atributo Validade: envie como data DD/MM/AAAA',
      'Atributo 99:',
    ])
      expect(erro).toContain(trecho);
    expect(f.tx.update).not.toHaveBeenCalled();
  });

  it('unidade: só a da lista, exata, e só onde existe', async () => {
    const enviar = (attribute_id: number, value: Record<string, unknown>) =>
      fixture(rascunho).propor({ attributes: [{ attribute_id, values: [value] }] });
    await expect(enviar(2, { value_name: '1', value_unit: 'KG' })).rejects.toThrow(/unidades/);
    await expect(enviar(2, { value_name: '1' })).rejects.toThrow(/unidades/);
    await expect(enviar(1, { value_name: 'Linho', value_unit: 'kg' })).rejects.toThrow(
      /não tem unidade/,
    );
  });

  it('marca: da lista da conta ou "Sem marca"', async () => {
    const f = fixture(publicado);
    const result = await f.propor({ brand_id: 0 });
    expect(escrito(f, result)![1]).toMatchObject({ brand_id: 0, original_brand_name: null });
    expect(result.preview.depois).toMatchObject({ marca: 'Sem marca' });
  });

  it('uma categoria que não é final é recusada', async () => {
    const f = fixture(rascunho);
    f.remote.categorias = [{ ...vestidos, isLeaf: false, limites: null }];
    await expect(f.propor({ category_id: 300, attributes: [] })).rejects.toThrow(/categoria final/);
  });
});

describe('leituras', () => {
  it('a auditoria traz nomes, pendências e o que está no ar', async () => {
    const f = fixture({ ...publicado, attributes: [guardado(5, 51)], brand_id: null });
    f.remote.anuncios![0]!.aoVivo = {
      item_name: 'No ar',
      description: null,
      category_id: 200,
      brand_id: 7,
      original_brand_name: 'Acme',
      status: 'NORMAL',
    };
    const { preview } = await f.call('auditar_anuncios_shopee', { produtoId: 'p' });
    expect(preview.anuncios).toEqual([
      expect.objectContaining({
        linkDocId: 'a',
        tipo: 'publicado',
        editavel: true,
        edicaoNaoEnviada: false,
        categoria: 'Roupas > Camisetas',
        naShopee: f.remote.anuncios![0]!.aoVivo,
        // The missing brand is a draft's pendência only.
        pendencias: [expect.stringMatching(/obrigatórios: Material/)],
      }),
    ]);
  });

  it('a consulta local funciona sem perguntar à Shopee', async () => {
    const f = fixture(rascunho);
    f.ctx.remote = undefined;
    const { preview } = await f.call('consultar_anuncios_shopee', { produtoId: 'p' });
    expect(preview.anuncios).toEqual([
      expect.objectContaining({ tipo: 'rascunho', publicacao: 'livre', category_id: 200 }),
    ]);
  });

  it('a categoria final mostra atributos, formatos e o que cada opção abre', async () => {
    const f = fixture(null);
    const { preview } = await f.call('buscar_categorias_shopee', { categoria: 200 });
    expect(preview.categoria).toMatchObject({
      caminho: 'Roupas > Camisetas',
      tamanhoDoTitulo: { min: 10, max: 60 },
      atributos: [
        {
          tipo: 'listaOuTexto',
          obrigatorio: true,
          opcoes: [{ value_id: 11, desbloqueia: [{ attribute_id: 4 }] }, { value_id: 12 }],
        },
        { tipo: 'texto', unidades: ['kg', 'g'] },
        { formato: 'data DD/MM/AAAA' },
        { tipo: 'lista' },
      ],
    });
    await expect(f.call('buscar_categorias_shopee', { categoria: 999 })).rejects.toThrow(
      /não existe/,
    );
  });

  it('busca marcas pelo nome', async () => {
    const marcas = async (termo?: string) =>
      (await fixture(null).call('buscar_marcas_shopee', { termo })).preview.marcas;
    expect(await marcas()).toHaveLength(2);
    expect(await marcas('ACME')).toEqual([{ brand_id: 7, nome: 'Acme' }]);
    expect(await marcas('acmo')).toEqual([]);
  });
});

describe('o que cada ferramenta pergunta à Shopee', () => {
  const base = { integracaoId, produtoId: 'p' };
  it('consultar e buscar marcas não perguntam nada', async () => {
    vi.stubEnv('ERP_MCP_SHOPEE_URL', '');
    for (const [name, input] of [
      ['consultar_anuncios_shopee', base],
      ['buscar_marcas_shopee', { integracaoId }],
      ['auditar_anuncios_shopee', { ...base, online: false }],
    ] as const)
      expect(await marketplaceRemote(name, input, 'u')).toBeUndefined();
    await expect(marketplaceRemote('auditar_anuncios_shopee', base, 'u')).rejects.toThrow(
      'A consulta à Shopee está desativada.',
    );
  });
  it('a proposta pergunta também pela categoria nova', () => {
    expect(
      shopeeListingRead('propor_anuncio_shopee', {
        ...base,
        linkDocId: 'a',
        motivo: 'x',
        category_id: 300,
      }),
    ).toEqual({ tipo: 'anuncio', produtoId: 'p', linkDocId: 'a', categoria: 300 });
    expect(shopeeListingRead('propor_anuncio', base)).toBeUndefined();
  });
  it('a pesquisa de categoria aceita um critério por vez', () => {
    const ler = (input: Record<string, unknown>) =>
      shopeeCategoryRead('buscar_categorias_shopee', { integracaoId, ...input });
    expect(ler({})).toEqual({ tipo: 'categorias' });
    expect(ler({ termo: 'camiseta' })).toEqual({ tipo: 'busca', termo: 'camiseta' });
    expect(ler({ nomeDoProduto: 'Camiseta' })).toEqual({ tipo: 'recomendacao', nome: 'Camiseta' });
    expect(() => ler({ termo: 'camiseta', categoria: 200 })).toThrow();
  });
  it('não aceita preço, estoque nem canais de envio', () => {
    const schema = marketplaceTools.propor_anuncio_shopee!.schema;
    const pedido = { ...base, linkDocId: 'a', motivo: 'x' };
    expect(schema.safeParse(pedido).success).toBe(true);
    for (const campo of ['price', 'stock', 'logistic_info', 'item_status', 'fotos'])
      expect(schema.safeParse({ ...pedido, [campo]: 1 }).success, campo).toBe(false);
  });
});
