/**
 * `@delfrance/data/admin/cli` — support for the one-time admin scripts that live
 * in an app (`apps/<channel>/scripts/`) instead of `tools/migrations`, because
 * they need that app's code: the project check, the JSONL evidence file and the
 * shared pure half of the "pedidos a despachar" scripts.
 */
export { ProjetoDaCredencialError, motivoParaRecusarProjeto } from './projeto';
export {
  abrirEvidenciaJsonl,
  nomeDaEvidenciaJsonl,
  type EvidenciaJsonl,
  type OpcoesDaEvidenciaJsonl,
} from './evidencia';
export {
  ArgumentoDespachoInvalidoError,
  DIAS_MAXIMO_DESPACHO,
  DIAS_PADRAO_DESPACHO,
  contarAplicacao,
  lerArgumentosDespacho,
  linhaDaAplicacao,
  linhaDoPlano,
  pedidoIdsParaConferir,
  planejarDespachoDaConta,
  type AcaoPlanejada,
  type AlvoDespacho,
  type ArgumentosDespacho,
  type ContagemAplicacao,
  type DecisaoDespacho,
  type DesfechoAplicacao,
  type OpcoesArgumentosDespacho,
  type PedidoDoProvedor,
  type PlanoDespachoConta,
  type ResultadoAlvo,
} from './despacho';
