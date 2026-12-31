/**
 * Canonical registry of Admin-SDK collection handles. Every
 * `defineAdminCollection()` instance lives here (one file per collection) so
 * server apps import a ready-made, schema-validated handle instead of
 * re-declaring one. Add a new handle by dropping a `<domain>Collection.ts`
 * file alongside these and re-exporting it below.
 *
 * Defining a handle in app code instead is flagged by the
 * `delfrance/no-inline-admin-collection` ESLint rule (warn).
 */
export { cmunCollection } from './cmunCollection';
export { mcpRecords } from './erpMcpCollection';
export { configIaCollection } from './configIaCollection';
export {
  configAtendimentoIaCollection,
  controleIaCollection,
  limiteIaCollection,
  turnoIaCollection,
  versaoPromptIaCollection,
} from './atendimentoIaCollection';
export { nfev4Collection } from './nfev4Collection';
export { enviNfeMsgCollection } from './enviNfeMsgCollection';
export { nfeConfigCollection } from './nfeConfigCollection';
export {
  apuracaoSimplesCollection,
  simplesNacionalConfigCollection,
} from './simplesNacionalConfigCollection';
export { certificadoSecretoCollection } from './certificadoSecretoCollection';
export { filialCollection } from './filialCollection';
export { inutNumeracaoCollection } from './inutNumeracaoCollection';
export { cartaCorrecaoCollection } from './cartaCorrecaoCollection';
export { counterCollection } from './counterCollection';
export { cargoCollection } from './cargoCollection';
export { usuarioCollection } from './usuarioCollection';
export { arquivoCollection } from './arquivoCollection';
export { arquivoOrphanSweepStateCollection } from './arquivoOrphanSweepStateCollection';
export { categoriaCollection } from './categoriaCollection';
export { categoriaLojaIntegradaLinkCollection } from './categoriaLojaIntegradaLinkCollection';
export { produtoCollection } from './produtoCollection';
export { estoqueCollection } from './estoqueCollection';
export { depositoCollection } from './depositoCollection';
export {
  balancoCollection,
  movimentoBalancoCollection,
  relatorioBalancoCollection,
} from './balancoCollection';
export { historicoEstoqueCollection } from './historicoEstoqueCollection';
export { fotoReferenciaCollection } from './fotoReferenciaCollection';
export { historicoModificacaoCollection } from './historicoModificacaoCollection';
export { historicoModificacaoPedidoCollection } from './historicoModificacaoPedidoCollection';
export { historicoModificacaoOperacaoCollection } from './historicoModificacaoOperacaoCollection';
export { tabelaDeMedidasCollection } from './tabelaDeMedidasCollection';
export {
  mlChartSyncCollection,
  mlChartOperationCollection,
  type MlChartOperation,
} from './mlChartSyncCollection';
export { listaDePrecosCollection } from './listaDePrecosCollection';
export { intFreteCollection } from './intFreteCollection';
export { tokenMelEnvCollection } from './tokenMelEnvCollection';
export { integracaoCollection } from './integracaoCollection';
export { credenciaisIntegracaoCollection } from './credenciaisIntegracaoCollection';
export {
  oauthStateCollection,
  oauthStateIntFreteCollection,
  oauthStateMetodoPgtoCollection,
} from './oauthStateCollection';
export { tokenDuravelCollection } from './tokenDuravelCollection';
export { usuariosTesteCollection } from './usuariosTesteCollection';
export { marcaShopeeCollection } from './marcaShopeeCollection';
export {
  produtoMercadoLivreLinkCollection,
  variacaoMercadoLivreLinkCollection,
} from './produtoMercadoLivreLinkCollection';
export {
  produtoShopeeLinkCollection,
  variacaoShopeeLinkCollection,
} from './produtoShopeeLinkCollection';
export { produtoAmazonLinkCollection } from './produtoAmazonLinkCollection';
export { produtoMagaluLinkCollection } from './produtoMagaluLinkCollection';
export { produtoLojaIntegradaLinkCollection } from './produtoLojaIntegradaLinkCollection';
export { grupoDeVariacoesCollection } from './grupoDeVariacoesCollection';
export { produtoExtraDataCollection } from './produtoExtraDataCollection';
export { notificacaoMercadoLivreCollection } from './notificacaoMercadoLivreCollection';
export { importacaoMercadoLivreCollection } from './importacaoMercadoLivreCollection';
export { migracaoUptinMercadoLivreCollection } from './migracaoUptinMercadoLivreCollection';
export { importacaoShopeeCollection } from './importacaoShopeeCollection';
export {
  detalheImportacaoLiCollection,
  evidenciaImportacaoLiCollection,
  importacaoLojaIntegradaCollection,
  itemImportacaoLiCollection,
  paginaImportacaoLiCollection,
  revisaoFiscalImportacaoLiCollection,
} from './importacaoLojaIntegradaCollection';
export { pedidoManualLojaIntegradaCollection } from './pedidoManualLojaIntegradaCollection';
export { resultadoPrecoLojaIntegradaCollection } from './resultadoPrecoLojaIntegradaCollection';
export { atualizacaoPrecoLojaIntegradaCollection } from './atualizacaoPrecoLojaIntegradaCollection';
export { contagemEnvioPrecoLojaIntegradaCollection } from './contagemEnvioPrecoLojaIntegradaCollection';
export { pedidoCollection } from './pedidoCollection';
export {
  COMPRA_ETIQUETA_DOC_ID,
  etiquetaIncidenteCollection,
  compraEtiquetaCollection,
  compraEtiquetaSchema,
  type CompraEtiqueta,
} from './compraEtiquetaCollection';
export { operacaoCollection } from './operacaoCollection';
export {
  impostoCategoriaCollection,
  impostoProdutoCollection,
  regraImpostoCollection,
} from './impostoCollection';
export { incidenteCollection } from './incidenteCollection';
export { metodoPagamentoCollection } from './metodoPagamentoCollection';
export { pagamentoCollection } from './pagamentoCollection';
export { linkPgtoMercadoPagoCollection } from './linkPgtoMercadoPagoCollection';
export { historicoEstadoPedidoCollection } from './historicoEstadoPedidoCollection';
export { historicoFreteInicialCollection } from './historicoFreteInicialCollection';
export { credenciaisMetodoPgtoCollection } from './credenciaisMetodoPgtoCollection';
export { notificacaoMercadoPagoCollection } from './notificacaoMercadoPagoCollection';
export { notificacaoMelhorEnvioCollection } from './notificacaoMelhorEnvioCollection';
export { notificacaoShopeeCollection } from './notificacaoShopeeCollection';
export { notificacaoLojaIntegradaCollection } from './notificacaoLojaIntegradaCollection';
export { notificacaoEscritaLojaIntegradaCollection } from './notificacaoEscritaLojaIntegradaCollection';
export { pollPedidosLojaIntegradaCollection } from './pollPedidosLojaIntegradaCollection';
export {
  fatiaKitsComponenteEstoqueLiCollection,
  kitsComponenteEstoqueLiCollection,
  paisSnapshotEstoqueLiCollection,
  reconcileEstoqueLojaIntegradaCollection,
  sincEstoqueLojaIntegradaCollection,
  snapshotEstoqueLiCollection,
} from './sincEstoqueLojaIntegradaCollection';
export {
  paisErpSnapshotPrecoLiCollection,
  sincPrecoLojaIntegradaCollection,
  snapshotPrecoLiCollection,
} from './sincPrecoLojaIntegradaCollection';
export { anuncioLojaIntegradaCollection } from './anuncioLojaIntegradaCollection';
export { notificacaoAmazonCollection } from './notificacaoAmazonCollection';
export { importacaoManualAmazonCollection } from './importacaoManualAmazonCollection';
export { pollPedidosAmazonCollection } from './pollPedidosAmazonCollection';
export { feedAmazonCollection } from './feedAmazonCollection';
export { vezFeedAmazonCollection } from './vezFeedAmazonCollection';
export { sincronizacaoEstoqueAmazonCollection } from './sincronizacaoEstoqueAmazonCollection';
export { reconciliacaoEstoqueAmazonCollection } from './reconciliacaoEstoqueAmazonCollection';
export { pedidoReconciliacaoEstoqueAmazonCollection } from './pedidoReconciliacaoEstoqueAmazonCollection';
export { divergenciaEstoqueAmazonCollection } from './divergenciaEstoqueAmazonCollection';
export { precoAmazonCollection } from './precoAmazonCollection';
export { divergenciaPrecoAmazonCollection } from './divergenciaPrecoAmazonCollection';
export { definicaoAmazonCollection } from './definicaoAmazonCollection';
export { clienteCollection } from './clienteCollection';
export { clienteIdentidadeCollection } from './clienteIdentidadeCollection';
export { conversaCollection } from './conversaCollection';
export { mensagemCollection } from './mensagemCollection';
export { credenciaisWhatsappCollection } from './credenciaisWhatsappCollection';
export { credenciaisLojaIntegradaCollection } from './credenciaisLojaIntegradaCollection';
export { notificacoesWhatsappCollection } from './notificacoesWhatsappCollection';
export { orderMLCollection } from './orderMLCollection';
export { enderecoCollection } from './enderecoCollection';
export { backfillPedidosMercadoLivreCollection } from './backfillPedidosMercadoLivreCollection';
export { backfillPedidosShopeeCollection } from './backfillPedidosShopeeCollection';
export { kitCriacaoShopeeCollection } from './kitCriacaoShopeeCollection';
export { liquidacaoShopeeCollection } from './liquidacaoShopeeCollection';
export { missedFeedsMercadoLivreCollection } from './missedFeedsMercadoLivreCollection';
export { estoqueMercadoLivreSyncCollection } from './estoqueMercadoLivreSyncCollection';
export { estoqueShopeeSyncCollection } from './estoqueShopeeSyncCollection';
export {
  envioPrecoMercadoLivreCollection,
  relatorioEnvioPrecoMercadoLivreCollection,
} from './envioPrecoMercadoLivreCollection';
export {
  envioPrecoShopeeCollection,
  relatorioEnvioPrecoShopeeCollection,
} from './envioPrecoShopeeCollection';
export { avisoCollection } from './avisoCollection';
export { problemaAnuncioCollection } from './problemaAnuncioCollection';
export * from './whatsappContatoCollection';
