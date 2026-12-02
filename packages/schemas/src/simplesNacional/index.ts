export {
  FUSO_FISCAL,
  competenciaAnterior,
  competenciaDe,
  formatCompetencia,
  inicioDaCompetencia,
  janelaDaCompetencia,
  janelaRbt12,
  parseCompetencia,
  proximaCompetencia,
  type Competencia,
} from './competencia';
export {
  ANEXO_I,
  ANEXO_II,
  TABELAS_SIMPLES,
  TETO_SIMPLES_NACIONAL,
  type AnexoSimples,
  type FaixaSimples,
} from './tabelas';
export {
  SEM_ALIQUOTA,
  aliquotaEfetiva,
  contribuicaoDaNota,
  faixaDoRbt12,
  impostoDaReceita,
  impostoEstimadoDaNota,
  rbt12Proporcional,
  receitaBrutaDeComponentes,
  receitaBrutaDeNota,
  sinalDaReceita,
  sinalDe,
  type ResultadoAliquota,
  type SemAliquota,
} from './aliquota';
export {
  REGRA_RBT12,
  regraDaRbt12,
  resolverInicioAtividade,
  type DecisaoRbt12,
  type JanelaDeReceita,
  type RegraRbt12,
} from './inicioAtividade';
