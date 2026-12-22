/**
 * `@delfrance/schemas/amazon-ficha`: an Amazon listing draft against the JSON Schema of its product
 * type. Pure and total, so the browser and the server run the same code. The contract is in
 * `validar.ts`.
 *
 * A subpath, and never re-exported by the package root: every app imports the root, and only the
 * listing editor and its server need this. `schemas-root-amazon-ficha.test.js` in
 * `packages/config-eslint/rules` keeps the two apart.
 */
export {
  CONTEXTO_FICHA_AMAZON_BR,
  type ContextoFichaAmazon,
  type SeletorAutomaticoAmazon,
} from './contexto';
export { regrasNaoSuportadasAmazon } from './esquema';
export { textoComoCorrigirAmazon } from './mensagens';
export {
  MOTIVO_OBRIGATORIO_AMAZON,
  type MotivoObrigatorioAmazon,
  type ObrigatorioAmazon,
  atributosObrigatoriosAmazon,
} from './obrigatorios';
export { type OpcaoFichaAmazon, opcoesDaFichaAmazon, valorDoRotuloAmazon } from './opcoes';
export {
  type ControleFichaAmazon,
  MOTIVO_JSON_FICHA_AMAZON,
  type MotivoJsonFichaAmazon,
  type NoFichaAmazon,
  type NoFolhaAmazon,
  type NoGrupoAmazon,
  type NoListaAmazon,
  type NumeroFichaAmazon,
  type OpcoesFichaAmazon,
  type ProjecaoFichaAmazon,
  type SecaoProjetadaAmazon,
  idDoCampoAmazon,
  noNoCaminhoAmazon,
  projetarFichaAmazon,
} from './projecao';
export {
  type CaminhoFichaAmazon,
  type ErroFichaAmazon,
  NIVEL_FICHA_AMAZON,
  type NivelFichaAmazon,
  REGRA_FICHA_AMAZON,
  type RegraFichaAmazon,
  type RegraNaoSuportadaAmazon,
  type RegraNaoVerificadaAmazon,
  type ResultadoFichaAmazon,
} from './regras';
export { validarFichaAmazon } from './validar';
