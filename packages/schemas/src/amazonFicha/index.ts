/**
 * `@delfrance/schemas/amazon-ficha`: the listing draft of one SKU on Amazon. Pure and total, so the
 * browser and the server run the same code. What each file decides:
 * - `validar.ts`: is the draft right for the JSON Schema of its product type;
 * - `projecao.ts`: that schema as a form; `desenho.ts`: a draft laid over it; `escrita.ts`: one field
 *   changed; `calculados.ts`: what the ERP fills in by itself;
 * - `problemasLocais.ts`: what is wrong, as rows a person can act on; `problemas.ts`: the row, and one
 *   list from every source; `lugares.ts`: where a row leads on the page;
 * - `familia.ts`: what only the whole family can tell; `problemasErp.ts`: what the produto lacks;
 *   `parentesco.ts`: the three attributes that tie a family together;
 * - `issues.ts`: Amazon's stored answers, as the same rows; `contagem.ts`: the numbers and the filters
 *   of the page, all from the joined rows; `busca.ts`: its search box;
 * - `cobertura.ts`: how much of a product type is a form, and how much is only JSON;
 * - `textoJson.ts`: the values as they are stored; `skuProposto.ts`: the SKU of a new listing.
 *
 * The page, on every change: `parentescoAmazon`, for the computed values it knows;
 * `valoresConferidosAmazon` with them; `avaliarFichaAmazon` with `pendentesDoEnvioAmazon`;
 * `problemasDaAmazon`; `desenharFichaAmazon` with what those rows mark; `problemasLocaisAmazon`; the
 * rows of `conferirFamiliaAmazon` and `problemasDoErpAmazon` beside them; `juntarProblemasAmazon`;
 * `buscarNaFichaAmazon`; and then the numbers. The server: the first three, with every computed value
 * and nothing pending, and the same rows.
 *
 * A subpath, and never re-exported by the package root: every app imports the root, and only the
 * listing editor and its server need this. `schemas-root-amazon-ficha.test.js` in
 * `packages/config-eslint/rules` keeps the two apart.
 */
export { type IndiceBuscaAmazon, buscarNaFichaAmazon, indexarBuscaAmazon } from './busca';
export {
  ATRIBUTOS_CALCULADOS_AMAZON,
  CALCULO_AMAZON,
  type CalculadosFichaAmazon,
  type CalculoAmazon,
  calculoDoAtributoAmazon,
  pendentesDoEnvioAmazon,
} from './calculados';
export { type CaixaJsonAmazon, coberturaDaFichaAmazon } from './cobertura';
export {
  FILTRO_FICHA_AMAZON,
  type FiltroFichaAmazon,
  type ResumoSecaoAmazon,
  avisoNaoVerificadasAmazon,
  contarProblemasAmazon,
  resumirSecoesAmazon,
} from './contagem';
export {
  CONTEXTO_FICHA_AMAZON_BR,
  type ContextoFichaAmazon,
  type SeletorAutomaticoAmazon,
} from './contexto';
export {
  type AtributoDesenhadoAmazon,
  type CampoFichaAmazon,
  type EntradaDesenhoAmazon,
  type GrupoDesenhadoAmazon,
  type LinhaDesenhadaAmazon,
  type ListaDesenhadaAmazon,
  type PecaFichaAmazon,
  SITUACAO_CAMPO_AMAZON,
  type SecaoDesenhadaAmazon,
  type SituacaoCampoAmazon,
  camposDoDesenhoAmazon,
  desenharFichaAmazon,
} from './desenho';
export {
  comValorDoCampoAmazon,
  semItemAmazon,
  valoresConferidosAmazon,
  vazioFichaAmazon,
} from './escrita';
export { regrasNaoSuportadasAmazon } from './esquema';
export { type MembroFamiliaAmazon, conferirFamiliaAmazon } from './familia';
export { problemasDaAmazon } from './issues';
export { type LugarNaTelaAmazon, ondeCorrigirAmazon } from './lugares';
export { type NomesNaFraseAmazon, textoComoCorrigirAmazon } from './mensagens';
export {
  type AvaliacaoFichaAmazon,
  MOTIVO_OBRIGATORIO_AMAZON,
  type MotivoObrigatorioAmazon,
  type ObrigatorioAmazon,
  avaliarFichaAmazon,
} from './obrigatorios';
export { type OpcaoFichaAmazon, opcoesDaFichaAmazon, valorDoRotuloAmazon } from './opcoes';
export { parentescoAmazon } from './parentesco';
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
  type DestinoProblemaFichaAmazon,
  type ProblemaFichaAmazon,
  type RespostaAmazon,
  TIPO_PROBLEMA_FICHA_AMAZON,
  type TipoProblemaFichaAmazon,
  juntarProblemasAmazon,
} from './problemas';
export {
  SITUACAO_FOTO_FICHA_AMAZON,
  type SituacaoFotoFichaAmazon,
  problemasDoErpAmazon,
} from './problemasErp';
export { problemasLocaisAmazon } from './problemasLocais';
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
export {
  MOTIVO_SKU_RECUSADO_AMAZON,
  type MotivoSkuRecusadoAmazon,
  conferirSkuPropostoAmazon,
  skusRepetidosNaFamiliaAmazon,
  textoSkuRecusadoAmazon,
} from './skuProposto';
export {
  type EscritaTextoJsonAmazon,
  type LeituraTextoJsonAmazon,
  MOTIVO_TEXTO_JSON_AMAZON,
  type MotivoTextoJsonAmazon,
  lerTextoJsonAmazon,
  textoJsonAmazon,
} from './textoJson';
export {
  type AtributoIlegivelAmazon,
  type ValoresFichaAmazon,
  valoresDaFichaAmazon,
} from './valoresDaFicha';
