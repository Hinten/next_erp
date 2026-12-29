import { z } from 'zod';
import { contaIdLiSchema } from './notificacaoLojaIntegrada';
import { millisSinceEpoch } from './shared/datetime';
import { ttlExpiry } from './shared/ttl';
import { idExecucaoEstoqueLiSchema } from './sincEstoqueLojaIntegrada';

/* -------------------------------------------------------------------------- */
/*     Loja Integrada: the progress of ONE "Atualizar preços na loja" request   */
/* -------------------------------------------------------------------------- */

/**
 * What the screen can say about one "Atualizar preços" request while it runs and after it ends: the
 * two stored documents, and the wire contract of the read-only route that joins them.
 *
 * The request starts one full reconcile run, whose conferência reads the ERP and the store and then
 * queues one price send per variação that differs; the price queue makes those sends one at a time,
 * for minutes or hours after the conferência ended. Two writers, so two documents, and neither ever
 * writes the other's (root `CLAUDE.md` rule 7, tier 0):
 *
 *  - {@link COLECAO_ATUALIZACOES_PRECO_LI}`/{execucaoId}`: the request and its conferência. The route
 *    writes the request, the run's slices the rest, each field with ONE writer;
 *  - {@link COLECAO_CONTAGENS_ENVIO_PRECO_LI}`/{chave}`: how many sends ended, by outcome. Each send
 *    adds 1 in the SAME commit that creates its own result document
 *    (`resultadoPrecoLojaIntegrada.ts`), so a retried or duplicated task never counts twice.
 *
 * Both are admin-only (default-deny: no Meta, outside `ALL_DOMAINS`) and expire
 * {@link RETENCAO_ATUALIZACAO_PRECO_LI_DIAS} days after their last write (`shared/ttl.ts`).
 */
export const COLECAO_ATUALIZACOES_PRECO_LI = 'atualizacoesPrecoLojaIntegrada';
export const COLECAO_CONTAGENS_ENVIO_PRECO_LI = 'contagensEnvioPrecoLojaIntegrada';

/** How long both documents are kept, in days: as long as the results they count. */
export const RETENCAO_ATUALIZACAO_PRECO_LI_DIAS = 30;

const contagemSchema = z.number().int().nonnegative();

/** Why a request was dropped: no run served it. */
export const causaDescartePrecoLiSchema = z.enum([
  'outra-execucao',
  'preco-inativo',
  'conta-fora-da-execucao',
]);
export type CausaDescartePrecoLi = z.infer<typeof causaDescartePrecoLiSchema>;

/** Named members of {@link causaDescartePrecoLiSchema} — see `delfrance/prefer-schema-enum`. */
export const CAUSA_DESCARTE_PRECO_LI = {
  /** Another run took the turn first. */
  outraExecucao: 'outra-execucao',
  /** The functions codebase has the price sending off, or misconfigured. */
  precoInativo: 'preco-inativo',
  /** The run does not price the conta: inactive, no depósito or no normal tabela when it began. */
  contaForaDaExecucao: 'conta-fora-da-execucao',
} as const satisfies Record<string, CausaDescartePrecoLi>;

/** Where the conferência is, for the requested conta. */
export const etapaAtualizacaoPrecoLiSchema = z.enum(['erp', 'loja', 'fila', 'fim']);
export type EtapaAtualizacaoPrecoLi = z.infer<typeof etapaAtualizacaoPrecoLiSchema>;

/** Named members of {@link etapaAtualizacaoPrecoLiSchema} — see `delfrance/prefer-schema-enum`. */
export const ETAPA_ATUALIZACAO_PRECO_LI = {
  /** Reading the ERP: links, prices, parents (and the stock, when the run carries it). */
  erp: 'erp',
  /** Reading the store's prices. */
  loja: 'loja',
  /** Queueing the sends. */
  fila: 'fila',
  /** The run's end, for every conta. */
  fim: 'fim',
} as const satisfies Record<string, EtapaAtualizacaoPrecoLi>;

/**
 * The stored progress. Flat on purpose: every writer merges only its own fields, and a merge of a
 * map would need a rule of its own. Everything but `contaId` and `expiraEm` may be missing: which
 * writer lands first is not fixed, and any of them may fail without stopping a price.
 */
export const atualizacaoPrecoLiSchema = z.object({
  contaId: contaIdLiSchema,
  permitirBaixar: z.boolean().default(false),
  /** MS. The minute of the click, off the run's id: the route and the slices write the SAME value. */
  pedidoEmMs: millisSinceEpoch(),

  /* The dropped request (the first slice, when no run serves it). */
  descarteCausa: causaDescartePrecoLiSchema.nullable().default(null),
  /** The run that was in the way, when there was one. */
  descarteEmCurso: idExecucaoEstoqueLiSchema.nullable().default(null),
  /** The run that serves this very request: two clicks, one run. Not a drop. */
  atendidaPorExecucaoId: idExecucaoEstoqueLiSchema.nullable().default(null),

  /* The conferência (the slice that holds the run's lease). */
  /** MS. The run's own start: the window its sends are named by. */
  iniciadaEmMs: millisSinceEpoch().nullable().default(null),
  etapa: etapaAtualizacaoPrecoLiSchema.nullable().default(null),
  /** The price valve of the functions codebase, as the slice read it. */
  modo: z.string().nullable().default(null),
  /** MS. The last slice's clock. */
  atualizadaEmMs: millisSinceEpoch().nullable().default(null),
  /** Vínculos read in the ERP, of EVERY conta of the run. */
  vinculosLidos: contagemSchema.nullable().default(null),
  /** Variações of this conta with a price to compare: known once the ERP side ended. */
  variacoes: contagemSchema.nullable().default(null),
  /** Of `variacoes`, those the store was asked for and answered about. */
  variacoesLidas: contagemSchema.nullable().default(null),
  /** Of `variacoesLidas`, those whose store price could be compared. */
  variacoesComparadas: contagemSchema.nullable().default(null),
  /** Of the compared ones: the store already shows the ERP's price. */
  variacoesIguais: contagemSchema.nullable().default(null),
  /** Of the compared ones: the ERP is lower, and the request may not lower. */
  variacoesNaoBaixadas: contagemSchema.nullable().default(null),
  /** Of the compared ones: a price to send. */
  variacoesDiferentes: contagemSchema.nullable().default(null),
  /** Of the different ones: kept out of the queue by a rule (a send already in flight, a price that
   * never settles, outside the test list, past the list's size). */
  variacoesRetidas: contagemSchema.nullable().default(null),
  /**
   * Preços this run has to queue for the conta: the sends' total, fixed when the queueing starts.
   * `null` before that.
   */
  aEnviar: contagemSchema.nullable().default(null),
  /** Of `aEnviar`, those already on the queue. */
  enfileirados: contagemSchema.nullable().default(null),
  /** Of `aEnviar`, those given up on: they never reach the queue. */
  naoEnfileirados: contagemSchema.nullable().default(null),
  /** MS. The last instant reserved for a send, as the newest slice that queued one saw it. */
  ultimoEnvioPrevistoMs: millisSinceEpoch().nullable().default(null),
  /** The conta's price part ended early: some prices may never have been compared or queued. */
  interrompida: z.boolean().default(false),
  /** MS. The run reached its end. */
  concluidaEmMs: millisSinceEpoch().nullable().default(null),
  /** MS. The run was released after a failure: nothing more of the conferência runs. */
  falhouEmMs: millisSinceEpoch().nullable().default(null),
  expiraEm: ttlExpiry(),
});
export type AtualizacaoPrecoLiDoc = z.infer<typeof atualizacaoPrecoLiSchema>;

/** What a send of the request ended in, as the counter groups it. */
export const desfechoEnvioAtualizacaoLiSchema = z.enum([
  'enviados',
  'iguais',
  'naoBaixados',
  'variacaoSuspeita',
  'pulados',
  'falhas',
]);
export type DesfechoEnvioAtualizacaoLi = z.infer<typeof desfechoEnvioAtualizacaoLiSchema>;

/** Named members of {@link desfechoEnvioAtualizacaoLiSchema} — see `delfrance/prefer-schema-enum`. */
export const DESFECHO_ENVIO_ATUALIZACAO_LI = {
  /** The price was written to the store. */
  enviados: 'enviados',
  /** The store already had it when the send ran. */
  iguais: 'iguais',
  /** Held: it would lower the price, and the request may not. */
  naoBaixados: 'naoBaixados',
  /** Held: a drop past the safety limit. */
  variacaoSuspeita: 'variacaoSuspeita',
  /** Nothing to send, or not allowed: a link, a price or a conta that changed since. */
  pulados: 'pulados',
  /** It could not be sent, and nothing will try again. */
  falhas: 'falhas',
} as const satisfies Record<string, DesfechoEnvioAtualizacaoLi>;

/** The stored counter: one per run and conta, one field per outcome, only ever incremented. */
export const contagemEnvioPrecoLiSchema = z.object({
  contaId: contaIdLiSchema,
  enviados: contagemSchema.default(0),
  iguais: contagemSchema.default(0),
  naoBaixados: contagemSchema.default(0),
  variacaoSuspeita: contagemSchema.default(0),
  pulados: contagemSchema.default(0),
  falhas: contagemSchema.default(0),
  /** MS. The last send counted. */
  atualizadaEmMs: millisSinceEpoch(),
  expiraEm: ttlExpiry(),
});
export type ContagemEnvioPrecoLi = z.infer<typeof contagemEnvioPrecoLiSchema>;

/* ------------------------------- the route -------------------------------- */

/** What the request is doing. */
export const situacaoAtualizacaoPrecoLiSchema = z.enum([
  'aguardando',
  'lendo',
  'enviando',
  'concluida',
  'descartada',
  'parada',
]);
export type SituacaoAtualizacaoPrecoLi = z.infer<typeof situacaoAtualizacaoPrecoLiSchema>;

/** Named members of {@link situacaoAtualizacaoPrecoLiSchema} — see `delfrance/prefer-schema-enum`. */
export const SITUACAO_ATUALIZACAO_PRECO_LI = {
  /** Queued: its run has not begun. */
  aguardando: 'aguardando',
  /** The conferência is reading the ERP or the store. */
  lendo: 'lendo',
  /** The sends' total is known, and they are going out. */
  enviando: 'enviando',
  /** Every send of the request ended, or there was none to make. */
  concluida: 'concluida',
  /** No run served it. */
  descartada: 'descartada',
  /** It stopped before its end. */
  parada: 'parada',
} as const satisfies Record<string, SituacaoAtualizacaoPrecoLi>;

/** The situations nothing moves from on its own, but a late result under `parada`. */
export function atualizacaoPrecoLiTerminou(s: SituacaoAtualizacaoPrecoLi): boolean {
  return (
    s === SITUACAO_ATUALIZACAO_PRECO_LI.concluida || s === SITUACAO_ATUALIZACAO_PRECO_LI.descartada
  );
}

/** Why a request reads as `parada`. */
export const motivoParadaPrecoLiSchema = z.enum([
  'nao-comecou',
  'conferencia-parou',
  'envios-sem-resultado',
]);
export type MotivoParadaPrecoLi = z.infer<typeof motivoParadaPrecoLiSchema>;

/** Named members of {@link motivoParadaPrecoLiSchema} — see `delfrance/prefer-schema-enum`. */
export const MOTIVO_PARADA_PRECO_LI = {
  naoComecou: 'nao-comecou',
  conferenciaParou: 'conferencia-parou',
  enviosSemResultado: 'envios-sem-resultado',
} as const satisfies Record<string, MotivoParadaPrecoLi>;

/** The conferência's counts, in VARIAÇÕES of the conta but `vinculosLidos`. */
export const leituraAtualizacaoPrecoLiSchema = z.object({
  vinculosLidos: contagemSchema.nullable(),
  variacoes: contagemSchema.nullable(),
  lidas: contagemSchema.nullable(),
  comparadas: contagemSchema.nullable(),
  iguais: contagemSchema.nullable(),
  naoBaixadas: contagemSchema.nullable(),
  diferentes: contagemSchema.nullable(),
  /** Of `diferentes`: kept out of the queue by a rule. */
  retidas: contagemSchema.nullable(),
});
export type LeituraAtualizacaoPrecoLi = z.infer<typeof leituraAtualizacaoPrecoLiSchema>;

/**
 * The sends' counts, all in PREÇOS (one send = the price of one variação). `total` never grows once
 * it is known, and the outcomes, `naoEnfileirados` and `pendentes` always add up to it.
 */
export const enviosAtualizacaoPrecoLiSchema = z.object({
  total: contagemSchema,
  enviados: contagemSchema,
  iguais: contagemSchema,
  naoBaixados: contagemSchema,
  variacaoSuspeita: contagemSchema,
  pulados: contagemSchema,
  falhas: contagemSchema,
  /** Given up on before reaching the queue. */
  naoEnfileirados: contagemSchema,
  /** No result yet. */
  pendentes: contagemSchema,
  /** MS. When the sends should end, when known: the last scheduled one, later if they run behind. */
  previstoAteMs: millisSinceEpoch().nullable(),
});
export type EnviosAtualizacaoPrecoLi = z.infer<typeof enviosAtualizacaoPrecoLiSchema>;

/** One request's progress, as the route answers it. */
export const andamentoAtualizacaoPrecoLiSchema = z.object({
  /** The request asked about (the run that serves it may be another: two clicks, one run). */
  execucaoId: idExecucaoEstoqueLiSchema,
  permitirBaixar: z.boolean(),
  modo: z.string().nullable(),
  situacao: situacaoAtualizacaoPrecoLiSchema,
  etapa: etapaAtualizacaoPrecoLiSchema.nullable(),
  causaDescarte: causaDescartePrecoLiSchema.nullable(),
  motivoParada: motivoParadaPrecoLiSchema.nullable(),
  /** The conferência ended early: said beside whatever the sends did. */
  interrompida: z.boolean(),
  pedidoEmMs: millisSinceEpoch(),
  iniciadaEmMs: millisSinceEpoch().nullable(),
  /** The newest sign of life: a slice's, or a send's. */
  atualizadaEmMs: millisSinceEpoch().nullable(),
  leitura: leituraAtualizacaoPrecoLiSchema,
  /** `null` until the total is known. */
  envios: enviosAtualizacaoPrecoLiSchema.nullable(),
});
export type AndamentoAtualizacaoPrecoLi = z.infer<typeof andamentoAtualizacaoPrecoLiSchema>;

/**
 * The route's 200. `null` = nothing recorded: no request in the last
 * {@link RETENCAO_ATUALIZACAO_PRECO_LI_DIAS} days, or one whose record did not land yet.
 */
export const respostaAndamentoAtualizacaoPrecoLiSchema = z.object({
  atualizacao: andamentoAtualizacaoPrecoLiSchema.nullable(),
});
export type RespostaAndamentoAtualizacaoPrecoLi = z.infer<
  typeof respostaAndamentoAtualizacaoPrecoLiSchema
>;
