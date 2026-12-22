/**
 * Shared server-side produto resolution for marketplace order lines. The
 * channel-specific link rungs (ML's `produtoMercadoLivre`/`variacaoMercadoLivre`,
 * Shopee's `prodshopee`/`variashopee`) stay in their apps; only the SKU stage,
 * which is identical on every channel and whose guards are expensive to get
 * wrong, lives here — and with it `unidadeVendavelDaRaiz`, the stage's kit
 * guard + family hop, exported so Shopee's native-kit component resolution
 * (step 19) reaches the same sellable unit instead of a second copy of the rule.
 *
 * The same rule brought the `integracoesComProduto` maintenance here in #1519:
 * the denorm array, the two write tiers and the payload-only plan are
 * channel-neutral, while the link subcollections and survivor queries that feed
 * them are not. Each channel binds the plan with its own conta-ref reader.
 * Three channels' survivor reads live here anyway: Loja Integrada's
 * (`sobrevivemVinculosDoProdutoLi`, `sobreviventesLi.ts`), Shopee's
 * (`sobrevivemAnunciosDoProduto`, `sobreviventesShopee.ts`) and Amazon's
 * one-produto read (`sobrevivemVinculosDoProdutoAmazon`,
 * `sobreviventesAmazon.ts`), because a second caller of each, a
 * `tools/migrations` anchor census, needs the identical read and cannot import
 * an app. Each still enters the guarded writes as a closure.
 *
 * And the Loja Integrada product import's create-time SKU probe
 * (`sondarSkusLi`, master plan step 9): it reads Firestore AND folds a SKU, so
 * it lives here with its inventory row, and the import's create paths only
 * call it.
 *
 * And the weight + box read behind a pedido's default freight Volume
 * (`lerMedidasDoPedidoAdmin`), the server twin of the Frete tab's read — a
 * kit line computed from its components (#2358) — so an order importer builds
 * the Volume the Frete tab would.
 *
 * And the read behind every server send path's kit weight and box
 * (`CarregadorDimensoes` / `carregarDimensoesEfetivas`, #2358): a kit's values
 * are computed from its components at send time, never read from the kit.
 */
export {
  resolverProdutoPorSku,
  resolverProdutoPorSkuExato,
  unidadeVendavelDaRaiz,
  type RaizResolvida,
  type ResolvedProdutoPorSku,
  type ResolverProdutoPorSkuArgs,
  type SkuMatchKind,
  type SkuMissKind,
} from './resolveProdutoPorSku';
export {
  adicionarConta,
  adicionarContaSeViva,
  contaIdFromRef,
  contaRefForms,
  planLinkChange,
  removerContaSeOrfa,
  type SentinelasDeArray,
} from './integracoesComProduto';
export { readChartImpact } from './chartImpact';
export { marcarProdutoPublicado, type DesfechoMarcarPublicado } from './marcarPublicado';
export { sobrevivemVinculosDoProdutoAmazon } from './sobreviventesAmazon';
export { sobrevivemVinculosDoProdutoLi } from './sobreviventesLi';
export { sobrevivemAnunciosDoProduto } from './sobreviventesShopee';
export { MAX_VALORES_IN_SONDA_SKU_LI, sondarSkusLi, type SondaSkuLi } from './sondaSkuLi';
export { lerMedidasDoPedidoAdmin } from './medidasProdutos';
export {
  CarregadorDimensoes,
  MAX_PRODUTOS_POR_LEITURA_DIMENSOES,
  carregarDimensoesEfetivas,
  type MapaParaDimensoes,
} from './dimensoes';
