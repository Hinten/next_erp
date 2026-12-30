import { beforeEach, describe, expect, it, vi } from 'vitest';
import { __resetAllReadCaches } from '@delfrance/data/admin/cache';
import { shopeePreflightResult, type ShopeePreflight } from '@delfrance/schemas/shopee-preflight';
import { SHOPEE_GET_VARIATIONS_PATH, type ShopeeClient } from '@delfrance/integrations-shopee';

import { FakeDb, asDb } from '../testing/fakeDb';
import { ConsultaInvalida, lerPreflightDoMcp } from './mcpPreflight';

const COLECAO = 'produtos/P/prodshopee';
const no = (
  category_id: number,
  parent_category_id: number,
  has_children: boolean,
  nome: string,
) => ({
  category_id,
  parent_category_id,
  has_children,
  original_category_name: nome,
  display_category_name: nome,
});
const banda = (min: number, max: number) => ({
  min_limit: min,
  max_limit: max,
  min: null,
  max: null,
});

const cliente = {
  getCategory: vi.fn(),
  getAttributeTree: vi.fn(),
  getItemLimit: vi.fn(),
  categoryRecommend: vi.fn(),
  getItemBaseInfo: vi.fn(),
};
let db: FakeDb;

beforeEach(() => {
  __resetAllReadCaches();
  vi.resetAllMocks();
  db = new FakeDb();
  cliente.getCategory.mockResolvedValue({
    category_list: [no(100, 0, true, 'Roupas'), no(200, 100, false, 'Camisetas')],
  });
  cliente.getAttributeTree.mockResolvedValue({
    list: [
      {
        category_id: 200,
        warning: null,
        attribute_tree: [
          {
            attribute_id: 1,
            mandatory: true,
            name: 'Cor',
            attribute_value_list: [],
            attribute_info: null,
            multi_lang: [],
          },
        ],
      },
    ],
  });
  cliente.getItemLimit.mockResolvedValue({
    response: {
      item_name_length_limit: banda(20, 120),
      item_description_length_limit: banda(60, 3000),
    },
    gtin_limit: null,
  });
  cliente.categoryRecommend.mockResolvedValue({ category_id: [200] });
  cliente.getItemBaseInfo.mockResolvedValue({
    item_list: [
      {
        item_id: 987,
        item_name: 'Ao vivo',
        description: 'Descrição ao vivo',
        description_type: 'normal',
        category_id: 200,
        brand: { brand_id: 7, original_brand_name: 'Acme' },
        item_status: 'NORMAL',
      },
    ],
  });
});

async function perguntar(consulta: ShopeePreflight['consulta']) {
  const lido = await lerPreflightDoMcp(
    asDb(db),
    {
      integracaoId: 'conta',
      // Only the read operations exist: any other call is a TypeError.
      client: cliente as unknown as ShopeeClient,
      variationsPath: SHOPEE_GET_VARIATIONS_PATH,
    },
    555,
    { uid: 'u', integracaoId: 'conta', consulta },
  );
  expect(db.writes).toEqual([]);
  // The contract the MCP parses the answer with.
  return shopeePreflightResult.parse(JSON.parse(JSON.stringify(lido)));
}
const anuncio = (o: Partial<Extract<ShopeePreflight['consulta'], { tipo: 'anuncio' }>> = {}) =>
  perguntar({ tipo: 'anuncio', produtoId: 'P', linkDocId: null, categoria: null, ...o });

const CONTA = 'documents/integracao/conta';

describe('categorias', () => {
  it('busca devolve o caminho; sugestão devolve a folha', async () => {
    expect((await perguntar({ tipo: 'busca', termo: 'camiseta' })).busca).toMatchObject({
      truncated: false,
      resultados: [
        {
          categoryId: 200,
          isLeaf: true,
          pathFromRoot: [{ name: 'Roupas' }, { name: 'Camisetas' }],
        },
      ],
    });
    expect(
      (await perguntar({ tipo: 'recomendacao', nome: 'camiseta' })).recomendacoes,
    ).toMatchObject([{ categoryId: 200, isLeaf: true }]);
  });

  it('uma folha traz atributos e limites; um nó intermediário só os filhos', async () => {
    const [folha] = (await perguntar({ tipo: 'categoria', categoryId: 200 })).categorias ?? [];
    expect(folha).toMatchObject({
      isLeaf: true,
      atributos: [{ attributeId: 1, name: 'Cor', mandatory: true }],
      limites: { itemNameLengthLimit: { min: 20, max: 120 } },
    });
    cliente.getAttributeTree.mockClear();
    const [meio] = (await perguntar({ tipo: 'categoria', categoryId: 100 })).categorias ?? [];
    expect(meio).toMatchObject({ isLeaf: false, children: [{ categoryId: 200 }], limites: null });
    expect(cliente.getAttributeTree).not.toHaveBeenCalled();
  });

  it('um id fora da árvore não vem, em vez de vir vazio', async () => {
    expect((await perguntar({ tipo: 'categoria', categoryId: 999 })).categorias).toEqual([]);
  });
});

describe('anúncios', () => {
  it('lê só os da conta: o publicado ao vivo, o rascunho sem consulta', async () => {
    db.seed(`${COLECAO}/A`, {
      contaProdutoShopeeOuterRef: CONTA,
      item_id: 987,
      category_id: 200,
    });
    db.seed(`${COLECAO}/B`, { contaProdutoShopeeOuterRef: 'integracao/conta', item_id: null });
    db.seed(`${COLECAO}/C`, {
      contaProdutoShopeeOuterRef: 'documents/integracao/outra',
      item_id: 1,
    });
    const lido = await anuncio();
    expect(lido.anuncios).toEqual([
      {
        linkDocId: 'A',
        itemId: 987,
        aoVivo: {
          item_name: 'Ao vivo',
          description: 'Descrição ao vivo',
          category_id: 200,
          brand_id: 7,
          original_brand_name: 'Acme',
          status: 'NORMAL',
        },
      },
      { linkDocId: 'B', itemId: null, aoVivo: null },
    ]);
    expect(cliente.getItemBaseInfo).toHaveBeenCalledExactlyOnceWith({ itemIds: [987] });
    expect(lido.categorias?.map((c) => c.categoryId)).toEqual([200]);
  });

  it('a categoria pedida vem junto da gravada, sem repetir', async () => {
    db.seed(`${COLECAO}/A`, { contaProdutoShopeeOuterRef: CONTA, item_id: null, category_id: 100 });
    const ids = async (categoria: number) =>
      (await anuncio({ categoria })).categorias?.map((c) => c.categoryId);
    expect(await ids(200)).toEqual([100, 200]);
    expect(await ids(100)).toEqual([100]);
  });

  it('um item que a Shopee não devolve fica sem conteúdo ao vivo', async () => {
    db.seed(`${COLECAO}/A`, { contaProdutoShopeeOuterRef: CONTA, item_id: 987 });
    cliente.getItemBaseInfo.mockResolvedValue({ item_list: [null] });
    expect((await anuncio()).anuncios).toEqual([{ linkDocId: 'A', itemId: 987, aoVivo: null }]);
  });

  it('um kit nativo não puxa a categoria', async () => {
    db.seed(`${COLECAO}/K`, {
      contaProdutoShopeeOuterRef: CONTA,
      item_id: 987,
      category_id: 200,
      kitNativo: true,
    });
    expect((await anuncio()).categorias).toEqual([]);
  });

  it('anúncios demais: recusa, e um linkDocId resolve', async () => {
    for (let i = 0; i < 11; i += 1)
      db.seed(`${COLECAO}/L${String(i)}`, { contaProdutoShopeeOuterRef: CONTA, item_id: null });
    await expect(anuncio()).rejects.toBeInstanceOf(ConsultaInvalida);
    expect((await anuncio({ linkDocId: 'L3' })).anuncios).toHaveLength(1);
  });
});
