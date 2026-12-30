import { CAMPOS_DIMENSOES_KIT } from './dimensoesKit';

/**
 * The product fields the catalog MCP's `propor_produto` and
 * `propor_alteracao_produto` accept, by input key. Two surfaces read this list:
 * the server's input schema in `apps/functions/src/mcp/catalog.ts` (whose
 * `catalog.test.ts` asserts the two key sets are equal) and the review screen in
 * `apps/web`, which makes exactly these fields editable before approval.
 *
 * `categoriaId` is the input name of the produto's `categoriaProdutoOuterRef`
 * (`documents/categorias/<id>`); every other key is the produto field itself.
 */
export const MCP_PRODUTO_CAMPOS = [
  'nome',
  'sku',
  'gtin',
  'codPai',
  'codFornecedor',
  'categoriaId',
  'custo',
  'alturaCm',
  'larguraCm',
  'profundidadeCm',
  'pesoLiquidoKg',
  'pesoBrutoKg',
  'crossdocking',
  'ehUsado',
  'ofereceFreteGratis',
  'publicado',
  'propagatePriceToChildren',
] as const;

/** The `extraData` keys those tools accept (`googleMerchantData` is a map of its own). */
export const MCP_PRODUTO_CAMPOS_EXTRA = [
  'descricao',
  'marca',
  'metaDescricao',
  'keyWords',
  'youtube',
  'condicao',
  'coteudoAdulto',
  'itensNoKit',
  'googleMerchantData',
] as const;

/** The `extraData.googleMerchantData` keys those tools accept. */
export const MCP_PRODUTO_CAMPOS_MERCHANT = [
  'id',
  'title',
  'google_product_category',
  'product_type',
  'age_group',
  'gender',
  'material',
  'pattern',
] as const;

/** Fields a kit's composition determines; the tools refuse them for a kit. */
export const MCP_PRODUTO_CAMPOS_DO_KIT = ['custo', ...CAMPOS_DIMENSOES_KIT] as const;

/**
 * The parts one `propor_edicao_produto` may carry, by input key, in the order the
 * server applies them: each one sees the product as the previous ones leave it.
 * The review screen lists the same parts, so none can be approved unseen.
 */
export const MCP_EDICAO_AREAS = [
  'novasVariacoes',
  'kit',
  'variacoes',
  'alteracoes',
  'tabelaMedidas',
  'fotos',
  'videos',
  'anexos',
  'precos',
] as const;
export type McpEdicaoArea = (typeof MCP_EDICAO_AREAS)[number];

export type McpProdutoCampo = (typeof MCP_PRODUTO_CAMPOS)[number];
