/**
 * Pedido domain use-cases behind an SDK-agnostic port (mirrors `../produto`).
 * The web app and a future MCP/admin agent share this orchestration; each
 * supplies its own {@link PedidoDataPort} adapter.
 */
export type {
  PedidoDataPort,
  PedidoDevolucaoDataPort,
  PedidoDocData,
  PedidoTransactArgs,
  PedidoWriteOp,
} from './port';
export {
  buildPedidoPatch,
  savePedido,
  deveReconciliarAposSalvar,
  type SavePedidoResultado,
  isIgnoredForConcurrency,
  remotelyChangedFields,
  buildIncidenteOp,
  saveIncidente,
  FreteIncidenteProtegidoError,
  deleteIncidente,
  buildPagamentoOp,
  savePagamento,
  deletePagamento,
  saveChequeSplit,
  nextPedidoEstado,
  freteComDespachoAutorizado,
  aplicarQuitacaoNaCriacao,
  cancelarPedido,
  confirmarEntregaPedido,
  type ConfirmarEntregaResultado,
  PedidoConflictError,
  PedidoNothingChangedError,
  PagamentoConflictError,
  PagamentoNothingChangedError,
  type SavePagamentoArgs,
} from './usecases';
export {
  PEDIDO_COUNTER_DOC_ID,
  PEDIDO_COUNTER_PATH,
  PEDIDO_NUMERO_NO_OPERACAO_PREFIX,
  PEDIDO_NUMERO_WIDTH,
  formatPedidoNumero,
  mintNumeros,
  operacaoNumeroPrefix,
} from './numero';
export { criarPedidoComNumero } from './create';
export {
  PedidoEnderecoOrigemAusenteError,
  aplicarPlanoDeCopiaAoPatch,
  aplicarPlanoDeCopiaDeEndereco,
  buildEnderecoCopyOps,
  detectarEnderecosDeOutroCliente,
  ehEnderecoSemCliente,
  enderecoCopyReadPaths,
  planejarCopiasDeEndereco,
  type PedidoEnderecoCopyEntry,
  type PedidoEnderecoCopyPlan,
  type PedidoEnderecoMismatch,
  type PedidoEnderecoUso,
} from './enderecoCopy';
export {
  DEVOLUCAO_INTEGRAL_STRIP_KEYS,
  DevolucaoInvalidaError,
  PEDIDO_PATH,
  buildDevolucaoIntegralSeed,
  buildDevolucaoPedido,
  criarEntradaDevolucaoIntegral,
  criarSaidaComDevolucao,
  estadoInicialDevolucaoIntegral,
  lerOperacaoDevolucao,
  novosOriginsDeTroca,
  prepareDevolucaoSave,
  registrarIncidenteDeDevolucaoIntegral,
  registrarIncidentesDeTroca,
  resolveDevolucaoOperacao,
  type AuditoriaDaDevolucao,
  type DevolucaoOperacaoInfo,
  type DevolucaoSavePrepared,
} from './devolucao';
export {
  lerDevolucoesDaVenda,
  localizarAuditoriasDevolucao,
  type AlvoAuditoriaExistente,
  type AlvoConsultaDevolucao,
  type AuditoriasLocalizadas,
  type DevolucoesDaVenda,
  type ParAuditoria,
  type RecusaAuditoria,
} from './auditoriaExistente';
export {
  lerNotasDeOrigem,
  notasDeOrigemDe,
  preencherReferenciasPendentes,
  referenciaCompleta,
  referenciarItensDaDevolucao,
  referenciasPendentes,
  type ItemParaReferenciar,
  type NotaDeOrigem,
} from './referenciaDevolucao';
export {
  DUPLICAR_PEDIDO_STRIP_KEYS,
  FRETE_QUOTE_RESET_KEYS,
  FRETE_SERVICO_KEYS,
  buildDuplicarPedidoSeed,
} from './duplicar';
export {
  DESVINCULO_COPIA_STRIP_KEYS,
  FRETE_IDENTIDADE_KEYS,
  buildPedidoDesvinculoSeed,
  registrarNfeDesvinculada,
} from './desvincular';
export {
  CAMPOS_ESTOQUE_SYNC,
  calcularAlteracoesEstoque,
  planSincronizacaoEstoque,
  temEfeitoAplicado,
  temMovimentoAplicado,
  type EstoqueDelta,
  type ItemParaEstoque,
  type PlanoSincronizacaoEstoque,
  type ProdutoParaEstoque,
  type SincronizacaoEstoqueInput,
} from './estoquePlan';
