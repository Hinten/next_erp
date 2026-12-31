/**
 * Produto domain schemas. The folder layout makes it explicit what lands in the
 * database and what doesn't:
 *
 *  - collection/          → each file is a Firestore COLLECTION (has a `*Meta`
 *                           with collectionPath + perms; registered in
 *                           `../registry`).
 *  - collection/embedded/ → value objects EMBEDDED inside those collection
 *                           documents; no `meta`, never their own collection.
 *  - pureLogic/           → no schema / no DB (pricing engine + variation
 *                           helpers).
 *  - pageModel/           → the aggregate validation model for the whole editor
 *                           screen; NOT a collection.
 *
 * Domains produto only *references* (grupoDeVariacoes, listaDePrecos, deposito,
 * categoria, tabelaDeMedidas, the imposto tribute domain) live at the schemas
 * root — they are their own collections, shared with pedido / NF-e.
 */

// === Firestore COLLECTIONS ===
export * from './collection/produto'; // produtos
export * from './collection/extraData'; // produtos/{id}/extraData (singleton)
export * from './collection/estoque'; // produtos/{id}/estoques
export * from './collection/historicoEstoque'; // produtos/{id}/estoques/{estId}/historicoEstoque
export * from './collection/historicoModificacoes'; // produtos/{id}/historicoDeModificacoes
export * from './collection/fotoReferencia'; // produtos/{id}/fotosReferencia (doc id = arquivo id)
export * from './collection/subcollections'; // produtos/{id}/<marketplace link docs>
export * from './collection/mercadoLivreLink'; // typed ML link-doc write shapes (not DomainSchemas)
export * from './collection/shopeeLink'; // typed Shopee link-doc write shapes (not DomainSchemas)
export * from './collection/shopeeLinkLeitura'; // pure READ rules over a stored Shopee link (refusal legibility, stock skip set, vivo)
export * from './collection/shopeeRecriacao'; // the 409 of a republish that re-creates a Shopee listing's variations
export * from './collection/shopeeRascunho'; // pure DRAFT rules (#1911): the publish lock's reading + constants, codes, brand pendency, second-listing set
export * from './collection/pendenciaRascunhoShopee'; // the pt-BR sentence of each draft pendência
export * from './collection/shopeeEdicaoRascunho'; // pure WRITE decisions of a Shopee draft/listing edit and create — the draft route and the MCP share them
export * from './collection/kitCriacaoShopee'; // Admin-only (NOT in ALL_DOMAINS) — the single-flight lease of a native kit create (#1912) + its pure reading
export * from './collection/vinculosShopee'; // pure link folds: a prodshopee's conta, a variashopee's listing
export * from './collection/shopeeLinkVariacoes'; // typed grupoDeVariacoes.linksVariacoesShopee[] element (bare const)
export * from './collection/lojaIntegradaLinkVariacoes'; // typed grupoDeVariacoes.linksVariacoesli[] element + its reader and validator (bare const)
export * from './collection/amazonLink'; // typed Amazon link-doc write shapes (not DomainSchemas)
export * from './collection/amazonLinkFicha'; // the step-11 `ficha` map of an Amazon doc (draft, family, link)
export * from './collection/amazonLinkDocs'; // the Amazon doc kinds: fixed ids, the ONE classifier, the new-doc builders
export * from './collection/magaluLink'; // typed Magalu link-doc write shapes (not DomainSchemas)
export * from './collection/lojaIntegradaLink'; // typed Loja Integrada link-doc write shapes (not DomainSchemas)

// === EMBEDDED value objects (nested in a collection doc; NOT collections) ===
export * from './collection/embedded/kit'; // produto.componentesKit[*]
export * from './collection/embedded/anexo'; // produto.anexos[*]

// === PURE LOGIC (no database) ===
export * from './pureLogic/precoCalculo'; // price-formula engine, kit cost, precos diff
export * from './pureLogic/variacoes'; // variation cartesian / reconstruct / reconcile helpers
export * from './pureLogic/familia'; // parent ⇄ sole-member identity + ehKitVirtualEfetivo (shared by web and the backends)
export * from './pureLogic/skuExato'; // exact seller SKU candidate selection
export * from './pureLogic/skuUnico'; // unique SKU minting (web "Gerar SKU único" + MCP propor_produto)
export * from './pureLogic/unidadeVinculoAmazon'; // the Amazon unit rule: a link's holder, its unit, refusal 4
export * from './pureLogic/fotosVariacao'; // per-variant gallery resolution (own → tagged → parent)
export * from './pureLogic/kitVariacoes'; // "Gerar Variações" kit-component matcher
export * from './pureLogic/kitEstoque'; // kit available-stock (min over limitarEstoque components)
export * from './pureLogic/estoqueMarketplace'; // quantities published to sales channels
export * from './pureLogic/estoqueDeposito'; // choose one stock record at the selected warehouse
export * from './pureLogic/kitUnidadeVendavel'; // repoint componentesKit at the sellable unit (#1398)
export * from './pureLogic/dimensoes'; // box/bag estimator + the ProdutoMedidas shape it reads
export * from './pureLogic/dimensoesKit'; // kit weight + box rollup (the ONE impl client & server share)
export * from './pureLogic/padroesNovoProduto'; // what a new produto starts with (web "Novo produto" + MCP propor_produto)
export * from './pureLogic/dimensoesPublicacaoMl'; // ML publish weight/box plan (#2358), shared by publish and the web ML tab
export * from './pureLogic/volumeConhecido';
export * from './pureLogic/volumePadrao'; // pedido weight + default Volume (the Frete tab and the LI importer share it)
export * from './pureLogic/medidasEfetivasDoPedido'; // the pedido view of a kit-computed map (#2358): measures, refusals, boxless kits
export * from './pureLogic/googleMerchantFeed'; // Google Merchant complementary XML feed (#553)
export * from './pureLogic/mcpCamposPropostos'; // product fields the catalog MCP may propose

export * from './pureLogic/decidirComponente';
export * from './pureLogic/opcoesVariacoes';
export * from './pureLogic/buscaProduto';
export * from './pureLogic/precoEmMassa';
export * from './pureLogic/estrategiasPreco';

// === PAGE MODEL (aggregate for the screen; NOT a collection) ===
export * from './pageModel/pageModel';
