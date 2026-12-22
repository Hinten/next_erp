/**
 * The pure rules of the conta's price RUN card in the action rail of
 * `/canais/amazon` (`AtualizacaoPrecosAmazon`, master plan step 13): when to
 * poll the run's status, when to offer Cancelar and the mass-decrease
 * confirmation, when the rail's "Atualizar preços" refuses the conta, the pt-BR
 * labels of what the status answers, and the copy of each way its three calls
 * (status, start, cancel) can fail. No React, no client, no clock: every
 * decision reads the status answer (`resumoExecucaoPrecoAmazonSchema`) alone,
 * whose `parada` and `lotes[].estado` the BACKEND derives from its own clock.
 *
 * ## Polling ({@link intervaloStatusPrecoAmazon})
 *
 * - a LIVE run (walking or deciding) that is not `parada` ⇒
 *   {@link INTERVALO_JOB_MS}, the conta job cards' cadence;
 * - a live run that IS `parada` ⇒ no polling: a stalled run answers the same
 *   summary until the operator's next start click re-kicks it, and the backend's
 *   flag is authoritative (no browser-side "sem progresso" timer here). ONE
 *   exception: right after a start that re-kicked it (`retomada: true`). The
 *   re-kick writes nothing, so the reads right after it still say `parada`
 *   until the re-kicked page records progress; the section keeps the job
 *   cadence for {@link JANELA_RETOMADA_PRECO_AMAZON_MS}, and a re-kick that
 *   never runs stops being polled when that window ends;
 * - an ENDED run with a batch still `pendente`, or a price feed of the conta in
 *   flight ⇒ {@link INTERVALO_ESPERA_PRECO_AMAZON_MS}: what is left is Amazon
 *   processing a feed, which takes minutes, not seconds;
 * - anything else (an ended run with nothing in flight, no run at all) ⇒ no
 *   polling.
 *
 * A hidden tab never polls: TanStack Query's `refetchIntervalInBackground`
 * stays at its default (`false`).
 *
 * ## Cancelar ({@link podeOferecerCancelar})
 *
 * Offered on a SUPERSET of the runs the backend's cancel stops, built only from
 * what the summary states — there is no web copy of the backend's rule. The
 * cancel's answer (`{ execucaoId, fase }`) says what happened: `cancelada`, or
 * the phase of a run it did not cancel, answered unchanged. So an offer the
 * backend does not honour costs one click and an honest sentence, while a
 * missing offer would hide a cancel the operator needed.
 *
 * The cancel names only the CONTA, so it acts on the conta's run as the backend
 * reads it, which need not be the one the card shows: another operator may
 * have started a new run since. {@link avisoDoCancelamentoPrecoAmazon} reads
 * the answer's `execucaoId` against the card's and says so when they differ.
 */
import { FirebaseError } from 'firebase/app';
import {
  CODIGO_ERRO_AMAZON,
  CODIGO_ERRO_PRECO_AMAZON,
  DECISAO_EXECUCAO_PRECO_AMAZON,
  ESTADO_LOTE_RESUMO_PRECO_AMAZON,
  ESTADO_VEZ_FEED_AMAZON,
  FASE_EXECUCAO_PRECO_AMAZON,
  MOTIVO_FIM_EXECUCAO_PRECO_AMAZON,
  type DecisaoExecucaoPrecoAmazon,
  type EstadoLoteResumoPrecoAmazon,
  type EstadoVezFeedAmazon,
  type FaseExecucaoPrecoAmazon,
  type MotivoFimExecucaoPrecoAmazon,
  type RespostaCancelamentoExecucaoPrecoAmazon,
  type ResumoExecucaoPrecoAmazon,
} from '@delfrance/schemas';

import { INTERVALO_JOB_MS } from '@/lib/marketplace/contaJobs/cadencia';

import {
  AmazonBackendError,
  AmazonRedeError,
  AmazonRespostaInvalidaError,
  AmazonTempoEsgotadoError,
  ehCodigoVerifyCallerAmazon,
  mensagemErroAmazon,
  mensagemHttpAmazon,
  repetivelAmazon,
} from './erros';

/* -------------------------------------------------------------------------- */
/*                              Polling and gates                             */
/* -------------------------------------------------------------------------- */

/**
 * The status poll while an ENDED run still has a batch `pendente` or a price
 * feed in flight: Amazon processes a feed in minutes, so a 3-s cadence would
 * only read the same answer twenty times a minute.
 */
export const INTERVALO_ESPERA_PRECO_AMAZON_MS = 60_000;

/**
 * How long, after a start that re-kicked a stalled run (`retomada: true`), the
 * section keeps reading that run at the job cadence while it still reads
 * `parada` (module header, "Polling"). Bounded, because a re-kick whose name was
 * already held (`ja-retomada`) never runs, and the run then stays stalled.
 */
export const JANELA_RETOMADA_PRECO_AMAZON_MS = 5 * 60_000;

/**
 * Whether the run is still LIVE: walking its pages or deciding what to send
 * (`faseExecucaoPrecoAmazonSchema`: `paginando` → `decidindo` → `concluida`,
 * or one other end).
 */
export function faseVivaPrecoAmazon(fase: FaseExecucaoPrecoAmazon): boolean {
  return (
    fase === FASE_EXECUCAO_PRECO_AMAZON.paginando || fase === FASE_EXECUCAO_PRECO_AMAZON.decidindo
  );
}

/** Whether any batch of the run still waits for its end. */
function temLotePendente(resumo: ResumoExecucaoPrecoAmazon): boolean {
  return resumo.lotes.some((lote) => lote.estado === ESTADO_LOTE_RESUMO_PRECO_AMAZON.pendente);
}

/**
 * The status query's `refetchInterval` for the run it last read (module header,
 * "Polling"). `null` (the conta has no run) ⇒ `false`. `seguindoRetomada`: the
 * caller is inside {@link JANELA_RETOMADA_PRECO_AMAZON_MS} after a start that
 * re-kicked the run, so a live run still read `parada` keeps the job cadence;
 * it changes nothing for any other run.
 */
export function intervaloStatusPrecoAmazon(
  resumo: ResumoExecucaoPrecoAmazon | null,
  seguindoRetomada = false,
): number | false {
  if (resumo === null) return false;
  if (faseVivaPrecoAmazon(resumo.fase)) {
    return resumo.parada && !seguindoRetomada ? false : INTERVALO_JOB_MS;
  }
  if (temLotePendente(resumo) || resumo.feedEmCurso !== null) {
    return INTERVALO_ESPERA_PRECO_AMAZON_MS;
  }
  return false;
}

/** The decisions that send something after the run ended (each one queues work). */
const DECISOES_QUE_ENVIAM: ReadonlySet<DecisaoExecucaoPrecoAmazon> =
  new Set<DecisaoExecucaoPrecoAmazon>([
    DECISAO_EXECUCAO_PRECO_AMAZON.tarefas,
    DECISAO_EXECUCAO_PRECO_AMAZON.canario,
    DECISAO_EXECUCAO_PRECO_AMAZON.lotes,
  ]);

/**
 * Whether the section offers Cancelar (module header, "Cancelar"):
 *
 * - a LIVE run ⇒ yes;
 * - a `concluida` run whose decision sends something (`tarefas`, `canario`,
 *   `lotes`), or with any batch still `pendente` ⇒ yes, however long ago it
 *   ended: the backend's own time window is not copied here, so this can never
 *   hide a cancel the backend would honour;
 * - anything else ⇒ no. `cancelada`, `truncada` and `falhou` are ended for
 *   good, and a price feed in flight (`feedEmCurso`) is never a reason: a
 *   submitted feed is not cancelled, it ends on its own. The decisions left out
 *   (`nada`, `dry-run`, `reducao-em-massa`) send nothing.
 */
export function podeOferecerCancelar(resumo: ResumoExecucaoPrecoAmazon): boolean {
  if (faseVivaPrecoAmazon(resumo.fase)) return true;
  if (resumo.fase !== FASE_EXECUCAO_PRECO_AMAZON.concluida) return false;
  if (temLotePendente(resumo)) return true;
  return resumo.decisao !== null && DECISOES_QUE_ENVIAM.has(resumo.decisao);
}

/**
 * Whether the section offers to confirm the mass decrease: the run ENDED on the
 * mass-decrease stop, having sent nothing. A new run started with the
 * confirmation replaces it.
 */
export function podeConfirmarReducaoEmMassa(resumo: ResumoExecucaoPrecoAmazon | null): boolean {
  return (
    resumo !== null &&
    resumo.fase === FASE_EXECUCAO_PRECO_AMAZON.concluida &&
    resumo.decisao === DECISAO_EXECUCAO_PRECO_AMAZON.reducaoEmMassa
  );
}

/* -------------------------------------------------------------------------- */
/*                         The rail's "Atualizar preços"                       */
/* -------------------------------------------------------------------------- */

/** The read switch is off: the card's own alert title, reused as the tooltip. */
export const MOTIVO_INICIO_INDISPONIVEL_PRECO_AMAZON = 'Atualização de preços indisponível';

/** A start or a cancel of this conta is in flight. */
export const MOTIVO_INICIO_OCUPADO_PRECO_AMAZON =
  'Aguarde: uma ação de preços desta conta está em andamento.';

/** The Amazon client is not ready (no signed-in user to authenticate the call). */
export const MOTIVO_INICIO_SEM_CLIENTE_PRECO_AMAZON =
  'Faça login novamente para usar as ações da Amazon.';

/**
 * Why the action rail's "Atualizar preços" refuses this conta, or `null` when it
 * may open the start dialog. The three states are exactly the ones that disabled
 * the section's own button on `/canais/amazon/[id]` before it moved to the rail
 * (`client === null || desligada || ocupado`); the rail cannot disable a button
 * without saying why, so each one gets its reason. Checked in that order.
 */
export function bloqueioDoInicioPrecoAmazon(estado: {
  readonly clientePronto: boolean;
  readonly desligada: boolean;
  readonly ocupado: boolean;
}): string | null {
  if (!estado.clientePronto) return MOTIVO_INICIO_SEM_CLIENTE_PRECO_AMAZON;
  if (estado.desligada) return MOTIVO_INICIO_INDISPONIVEL_PRECO_AMAZON;
  if (estado.ocupado) return MOTIVO_INICIO_OCUPADO_PRECO_AMAZON;
  return null;
}

/* -------------------------------------------------------------------------- */
/*                                   Labels                                   */
/* -------------------------------------------------------------------------- */

/** The run's phase. TOTAL by typecheck over {@link FaseExecucaoPrecoAmazon}. */
export const ROTULO_FASE_EXECUCAO_PRECO_AMAZON: Readonly<Record<FaseExecucaoPrecoAmazon, string>> =
  {
    [FASE_EXECUCAO_PRECO_AMAZON.paginando]: 'Lendo os anúncios',
    [FASE_EXECUCAO_PRECO_AMAZON.decidindo]: 'Decidindo o envio',
    [FASE_EXECUCAO_PRECO_AMAZON.concluida]: 'Concluída',
    [FASE_EXECUCAO_PRECO_AMAZON.cancelada]: 'Cancelada',
    [FASE_EXECUCAO_PRECO_AMAZON.truncada]: 'Interrompida antes do fim',
    [FASE_EXECUCAO_PRECO_AMAZON.falhou]: 'Falhou',
  };

/** What the run decided. TOTAL by typecheck over {@link DecisaoExecucaoPrecoAmazon}. */
export const ROTULO_DECISAO_EXECUCAO_PRECO_AMAZON: Readonly<
  Record<DecisaoExecucaoPrecoAmazon, string>
> = {
  [DECISAO_EXECUCAO_PRECO_AMAZON.nada]: 'Nada a enviar',
  [DECISAO_EXECUCAO_PRECO_AMAZON.tarefas]: 'Envio anúncio a anúncio',
  [DECISAO_EXECUCAO_PRECO_AMAZON.canario]: 'Envio só para a lista de teste (canário)',
  [DECISAO_EXECUCAO_PRECO_AMAZON.dryRun]: 'Simulação: nada foi enviado',
  [DECISAO_EXECUCAO_PRECO_AMAZON.lotes]: 'Envio em lotes (feed)',
  [DECISAO_EXECUCAO_PRECO_AMAZON.reducaoEmMassa]: 'Parada pela redução em massa: nada foi enviado',
};

/** How the status shows one batch. TOTAL by typecheck over {@link EstadoLoteResumoPrecoAmazon}. */
export const ROTULO_ESTADO_LOTE_PRECO_AMAZON: Readonly<
  Record<EstadoLoteResumoPrecoAmazon, string>
> = {
  [ESTADO_LOTE_RESUMO_PRECO_AMAZON.concluido]: 'Concluído',
  [ESTADO_LOTE_RESUMO_PRECO_AMAZON.falhou]: 'Falhou',
  [ESTADO_LOTE_RESUMO_PRECO_AMAZON.cancelado]: 'Cancelado',
  [ESTADO_LOTE_RESUMO_PRECO_AMAZON.abandonado]: 'Abandonado',
  [ESTADO_LOTE_RESUMO_PRECO_AMAZON.incerto]: 'Resultado incerto',
  [ESTADO_LOTE_RESUMO_PRECO_AMAZON.semEnvio]: 'Sem envio',
  [ESTADO_LOTE_RESUMO_PRECO_AMAZON.pendente]: 'Aguardando o resultado da Amazon',
  [ESTADO_LOTE_RESUMO_PRECO_AMAZON.semDesfecho]: 'Sem resultado registrado',
};

/** Why a run ended `truncada` or `falhou`. TOTAL by typecheck over {@link MotivoFimExecucaoPrecoAmazon}. */
export const ROTULO_MOTIVO_FIM_EXECUCAO_PRECO_AMAZON: Readonly<
  Record<MotivoFimExecucaoPrecoAmazon, string>
> = {
  [MOTIVO_FIM_EXECUCAO_PRECO_AMAZON.partesDemais]:
    'a conta tem anúncios demais para uma só atualização',
  [MOTIVO_FIM_EXECUCAO_PRECO_AMAZON.prazo]: 'uma etapa passou do tempo limite',
  [MOTIVO_FIM_EXECUCAO_PRECO_AMAZON.cursorIlegivel]:
    'a posição da leitura dos anúncios não pôde ser recuperada',
  [MOTIVO_FIM_EXECUCAO_PRECO_AMAZON.semTabelaNormal]:
    'a conta não indica uma tabela de preços normal',
  [MOTIVO_FIM_EXECUCAO_PRECO_AMAZON.enfileiramentoFalhou]:
    'a primeira etapa não pôde ser colocada na fila',
};

/** A price feed of the conta in flight (the lease is never `livre` while one is). */
export type EstadoFeedEmCursoPrecoAmazon = Exclude<
  EstadoVezFeedAmazon,
  typeof ESTADO_VEZ_FEED_AMAZON.livre
>;

/**
 * Where the conta's price feed in flight stands, completing "…está ___.". TOTAL
 * by typecheck. Only `enviado` is AT Amazon: the other two are the ERP building
 * or uploading the batch, which the backend never promises survives a cancel —
 * so only `enviado` gets the section's "Cancelar não o interrompe" line.
 */
export const ROTULO_ESTADO_FEED_PRECO_AMAZON: Readonly<
  Record<EstadoFeedEmCursoPrecoAmazon, string>
> = {
  [ESTADO_VEZ_FEED_AMAZON.montando]: 'sendo montado pelo ERP',
  [ESTADO_VEZ_FEED_AMAZON.enviando]: 'sendo enviado à Amazon pelo ERP',
  [ESTADO_VEZ_FEED_AMAZON.enviado]: 'enviado à Amazon e em processamento',
};

/** One entry of the run's decrease sample, read back. */
export interface AmostraReducaoPrecoAmazon {
  readonly sku: string;
  /** The live `our_price` before. */
  readonly antes: number;
  /** The price the run would send. */
  readonly depois: number;
}

/**
 * The contract's sample grammar (`AMOSTRA_REDUCAO_PRECO_AMAZON_REGEX`,
 * `<sku>:<before>><after>`) with capture groups. The SKU may itself hold `:` or
 * `>`; the two prices never do, so the GREEDY SKU group stops at the last `:`
 * that still leaves two prices behind it.
 */
const AMOSTRA_REDUCAO = /^(.+):([0-9][0-9.e+]*)>([0-9][0-9.e+]*)$/;

/**
 * An entry of `amostraReducoes` as its parts, or `null` when it is not the
 * grammar or a price is not a finite number (then the section shows the raw
 * entry).
 */
export function lerAmostraReducaoPrecoAmazon(entrada: string): AmostraReducaoPrecoAmazon | null {
  const m = AMOSTRA_REDUCAO.exec(entrada);
  if (m === null) return null;
  const antes = Number(m[2]);
  const depois = Number(m[3]);
  if (!Number.isFinite(antes) || !Number.isFinite(depois)) return null;
  return { sku: m[1] ?? '', antes, depois };
}

/* -------------------------------------------------------------------------- */
/*                                    Copy                                    */
/* -------------------------------------------------------------------------- */

/** Why the read switch refuses, shared by the section's three switch-off sentences. */
const CHAMADAS_DESLIGADAS =
  'as chamadas à Amazon estão desligadas neste backend até a virada do sistema (ou por ' +
  'configuração).';

/**
 * The SECTION's own sentence for the read switch's refusal
 * (`AMAZON_CHAMADAS_DESLIGADAS`) of its STATUS read — shown on mount, before
 * the operator did anything, so it says what cannot be done, never what a click
 * did. The start and the cancel have their own
 * ({@link MENSAGEM_INICIO_CHAMADAS_DESLIGADAS_PRECO_AMAZON},
 * {@link MENSAGEM_CANCELAMENTO_CHAMADAS_DESLIGADAS_PRECO_AMAZON}).
 *
 * ⚠️ Deliberately NOT `MENSAGENS_CODIGO_ERRO_AMAZON`'s: that is the conta
 * panel's sentence ("…nem salvo…"), which a Conectar click toasts, and the
 * section sits on the same page — the same words here would read as the
 * panel's refusal, and could satisfy a check meant for it.
 */
export const MENSAGEM_PRECOS_CHAMADAS_DESLIGADAS_AMAZON =
  'A atualização de preços desta conta não pode ser feita agora: ' + CHAMADAS_DESLIGADAS;

/** The read switch refused a START: what that click did. */
export const MENSAGEM_INICIO_CHAMADAS_DESLIGADAS_PRECO_AMAZON =
  'Nenhuma atualização de preços foi iniciada: ' + CHAMADAS_DESLIGADAS;

/** The read switch refused a CANCEL: what that click did. */
export const MENSAGEM_CANCELAMENTO_CHAMADAS_DESLIGADAS_PRECO_AMAZON =
  'O cancelamento não foi registrado: ' + CHAMADAS_DESLIGADAS;

/** Whether a failure is the read switch's refusal. */
export function ehChamadasDesligadasAmazon(err: unknown): boolean {
  return err instanceof AmazonBackendError && err.codigo === CODIGO_ERRO_AMAZON.CHAMADAS_DESLIGADAS;
}

/**
 * The one-shot notice when a start found a run already in progress — a 409
 * (the run continues, this click attached to it) or a 202 `retomada: true` (a
 * stalled run re-kicked). Either way the run goes on with the options it was
 * STARTED with, which the card shows; the ones picked now were not applied.
 */
export const AVISO_EXECUCAO_PRECO_EXISTENTE_AMAZON =
  'Já havia uma atualização de preços desta conta em andamento, e ela segue com as opções com ' +
  'que foi iniciada (veja "Opções desta execução" abaixo); as opções escolhidas agora não foram ' +
  'aplicadas. Para mudá-las, cancele a atualização e inicie outra.';

/**
 * The one-shot notice when a start made while the card showed a STALLED run
 * claimed a NEW one (a 202 `retomada: false` with another `execucaoId`): a
 * run stalled for over 2 hours is replaced, not resumed, and the new one runs
 * with the options picked in the dialog — never the stalled run's.
 */
export const AVISO_EXECUCAO_PRECO_SUBSTITUIDA_AMAZON =
  'A atualização que estava parada foi substituída por uma nova, iniciada com as opções ' +
  'escolhidas agora (veja "Opções desta execução" abaixo).';

/** The start's 503 `fila-desligada`: nothing was claimed. */
export const MENSAGEM_FILA_DESLIGADA_PRECO_AMAZON =
  'A fila de tarefas da Amazon está desligada neste backend, então nenhuma atualização de ' +
  'preços foi iniciada. Avise quem cuida do deploy.';

/**
 * The start's 503 `enfileiramento-incerto`: a new run's first step could not be
 * queued (the run was closed as failed), or a stalled run's could not (it stays
 * stalled). The status shows which.
 */
export const MENSAGEM_ENFILEIRAMENTO_INCERTO_PRECO_AMAZON =
  'Não foi possível colocar a atualização de preços na fila. A situação abaixo mostra como ela ' +
  'ficou: uma atualização nova aparece como falha, e uma que estava parada continua parada. ' +
  'Aguarde alguns minutos e clique em "Atualizar preços" de novo.';

/** The start's own deadline: the run may have been claimed. */
export const MENSAGEM_INICIO_TEMPO_ESGOTADO_PRECO_AMAZON =
  'O backend da Amazon não respondeu a tempo, e a atualização de preços pode ter sido iniciada. ' +
  'Confira a situação abaixo antes de iniciar de novo.';

/** The cancel's own deadline: the cancel may have been recorded. */
export const MENSAGEM_CANCELAMENTO_TEMPO_ESGOTADO_PRECO_AMAZON =
  'O backend da Amazon não respondeu a tempo, e o cancelamento pode ter sido registrado. ' +
  'Confira a situação da atualização.';

/** What a 2xx this build could not read may have done, appended to its sentence. */
const CONFIRA_A_SITUACAO = ' Confira a situação da atualização abaixo.';

/** `getIdToken()` failed before any request: nothing reached the backend. */
export const MENSAGEM_SESSAO_PRECO_AMAZON =
  'Não foi possível confirmar sua sessão para falar com o backend da Amazon. Recarregue a página.';

/** A start failure this module does not recognise (it is logged too). */
export const MENSAGEM_INICIO_FALHOU_PRECO_AMAZON =
  'Não foi possível iniciar a atualização de preços. Confira a situação abaixo.';

/** A cancel failure this module does not recognise (it is logged too). */
export const MENSAGEM_CANCELAMENTO_FALHOU_PRECO_AMAZON =
  'Não foi possível cancelar a atualização de preços. Confira a situação da atualização.';

/** The cancel answered `cancelada` for the run the card showed. */
export const AVISO_ATUALIZACAO_PRECOS_CANCELADA_AMAZON =
  'Atualização de preços cancelada. Um envio em lote (feed) que já estava na Amazon termina ' +
  'sozinho.';

/** The cancel answered `cancelada` for ANOTHER run than the card showed. */
export const AVISO_CANCELADA_OUTRA_EXECUCAO_PRECO_AMAZON =
  'Atenção: a atualização de preços cancelada não é a que estava na tela, e sim uma iniciada ' +
  'depois dela nesta conta. Confira a situação abaixo.';

/**
 * The cancel answered a LIVE phase of another run: a run claimed after the one
 * the card showed is answered unchanged, never cancelled.
 */
export const AVISO_OUTRA_EXECUCAO_EM_CURSO_PRECO_AMAZON =
  'Nada foi cancelado: uma nova atualização de preços desta conta foi iniciada depois da que ' +
  'estava na tela e continua em andamento. Confira a situação abaixo; para interrompê-la, ' +
  'cancele de novo.';

/** The cancel answered a LIVE phase of the run the card showed (the backend never should). */
export const AVISO_CANCELAMENTO_SEM_EFEITO_PRECO_AMAZON =
  'Nada foi cancelado: a atualização de preços continua em andamento. Confira a situação abaixo.';

/** The cancel answered any ended phase but `cancelada`: the run had nothing left to stop. */
export const AVISO_NADA_A_INTERROMPER_PRECO_AMAZON =
  'Não havia envio em andamento para interromper: a atualização de preços já tinha terminado.';

/** A one-shot notice the cancel's answer becomes. */
export interface AvisoCancelamentoPrecoAmazon {
  readonly cor: 'green' | 'blue' | 'yellow';
  readonly texto: string;
}

/**
 * What a cancel's ANSWER says (module header, "Cancelar"), read against the run
 * the card showed when the operator confirmed (`execucaoIdMostrada`; `null` ⇒
 * none, never "another run"):
 *
 * - `cancelada`, same run ⇒ cancelled; another run ⇒ cancelled, but NOT the run
 *   on screen — said, never left for the operator to notice;
 * - a LIVE phase ⇒ nothing was cancelled (the backend answers a run claimed
 *   in between unchanged), never "já tinha terminado";
 * - any other ended phase ⇒ there was nothing left to stop.
 */
export function avisoDoCancelamentoPrecoAmazon(
  resposta: RespostaCancelamentoExecucaoPrecoAmazon,
  execucaoIdMostrada: string | null,
): AvisoCancelamentoPrecoAmazon {
  const outra = execucaoIdMostrada !== null && resposta.execucaoId !== execucaoIdMostrada;
  if (resposta.fase === FASE_EXECUCAO_PRECO_AMAZON.cancelada) {
    return outra
      ? { cor: 'yellow', texto: AVISO_CANCELADA_OUTRA_EXECUCAO_PRECO_AMAZON }
      : { cor: 'green', texto: AVISO_ATUALIZACAO_PRECOS_CANCELADA_AMAZON };
  }
  if (faseVivaPrecoAmazon(resposta.fase)) {
    return outra
      ? { cor: 'yellow', texto: AVISO_OUTRA_EXECUCAO_EM_CURSO_PRECO_AMAZON }
      : { cor: 'yellow', texto: AVISO_CANCELAMENTO_SEM_EFEITO_PRECO_AMAZON };
  }
  return { cor: 'blue', texto: AVISO_NADA_A_INTERROMPER_PRECO_AMAZON };
}

/** What the status query's failure shows, and whether "Tentar novamente" can help. */
export interface FalhaStatusPrecoAmazon {
  readonly mensagem: string;
  readonly repetivel: boolean;
}

/**
 * A failed status read, as operator copy plus a retryability verdict. TOTAL: a
 * query error has nowhere to be rethrown to, so every input produces copy.
 */
export function descreverFalhaStatusPrecoAmazon(err: unknown): FalhaStatusPrecoAmazon {
  if (ehChamadasDesligadasAmazon(err)) {
    return { mensagem: MENSAGEM_PRECOS_CHAMADAS_DESLIGADAS_AMAZON, repetivel: false };
  }
  if (err instanceof AmazonBackendError) {
    return { mensagem: mensagemErroAmazon(err), repetivel: repetivelAmazon(err) };
  }
  if (err instanceof AmazonRedeError) {
    // The deadline's own fixed sentence, else the network's.
    return {
      mensagem:
        err instanceof AmazonTempoEsgotadoError
          ? err.message
          : 'Não foi possível contatar o backend da Amazon.',
      repetivel: true,
    };
  }
  if (err instanceof FirebaseError)
    return { mensagem: MENSAGEM_SESSAO_PRECO_AMAZON, repetivel: true };
  return {
    mensagem: 'Não foi possível consultar a atualização de preços desta conta.',
    repetivel: false,
  };
}

/** The failures this module describes for the start and the cancel; anything else is logged. */
export type FalhaConhecidaPrecoAmazon = AmazonBackendError | AmazonRedeError | FirebaseError;

/** The slugs the start's 503 `AMAZON_PRECO_ENFILEIRAMENTO_FALHOU` carries as `motivo`. */
const MOTIVO_FILA_DESLIGADA = 'fila-desligada';
const MOTIVO_ENFILEIRAMENTO_INCERTO = 'enfileiramento-incerto';

/**
 * The copy of a coded or codeless non-2xx no flow-specific branch took;
 * `desligadas` is the calling flow's own switch-off sentence.
 */
function mensagemDoBackend(err: AmazonBackendError, desligadas: string): string {
  if (err.codigo === CODIGO_ERRO_AMAZON.CHAMADAS_DESLIGADAS) return desligadas;
  if (ehCodigoVerifyCallerAmazon(err.codigo)) return mensagemErroAmazon(err);
  // A flow code (or one a newer backend added): the backend's own pt-BR sentence.
  if (err.codigo !== null) return err.message;
  return mensagemHttpAmazon(err.status);
}

/** What a failed start turned into. */
export type DesfechoFalhaInicioPrecoAmazon =
  /** A run was already in progress: this click attached to it (not an error). */
  { readonly tipo: 'anexada' } | { readonly tipo: 'falha'; readonly mensagem: string };

/**
 * A failed START (`atualizarPrecos`), in order:
 *
 * 1. a 2xx this build cannot read (narrowed BEFORE its parent) ⇒ its sentence,
 *    plus "confira a situação": the run may have been claimed;
 * 2. 409 `AMAZON_PRECO_EXECUCAO_EM_CURSO` ⇒ `anexada`, never an error;
 * 3. 503 `AMAZON_PRECO_ENFILEIRAMENTO_FALHOU` ⇒ its `motivo`'s sentence, or the
 *    backend's own for a `motivo` this build does not know;
 * 4. any other non-2xx ⇒ the read switch's start copy, the session / deploy
 *    copy of `verifyCaller`'s families, the backend's sentence for a code, the
 *    status copy for none;
 * 5. our deadline (narrowed BEFORE its parent) and the network ⇒ "confira a
 *    situação", since the request may have reached the route;
 * 6. a token failure ⇒ the session copy.
 */
export function desfechoDaFalhaAoIniciarPrecoAmazon(
  err: FalhaConhecidaPrecoAmazon,
): DesfechoFalhaInicioPrecoAmazon {
  if (err instanceof AmazonRespostaInvalidaError) {
    return { tipo: 'falha', mensagem: err.message + CONFIRA_A_SITUACAO };
  }
  if (err instanceof AmazonBackendError) {
    if (err.codigo === CODIGO_ERRO_PRECO_AMAZON.EXECUCAO_EM_CURSO) return { tipo: 'anexada' };
    if (err.codigo === CODIGO_ERRO_PRECO_AMAZON.ENFILEIRAMENTO_FALHOU) {
      if (err.motivo === MOTIVO_ENFILEIRAMENTO_INCERTO) {
        return { tipo: 'falha', mensagem: MENSAGEM_ENFILEIRAMENTO_INCERTO_PRECO_AMAZON };
      }
      if (err.motivo === MOTIVO_FILA_DESLIGADA) {
        return { tipo: 'falha', mensagem: MENSAGEM_FILA_DESLIGADA_PRECO_AMAZON };
      }
      return { tipo: 'falha', mensagem: err.message };
    }
    return {
      tipo: 'falha',
      mensagem: mensagemDoBackend(err, MENSAGEM_INICIO_CHAMADAS_DESLIGADAS_PRECO_AMAZON),
    };
  }
  if (err instanceof AmazonTempoEsgotadoError) {
    return { tipo: 'falha', mensagem: MENSAGEM_INICIO_TEMPO_ESGOTADO_PRECO_AMAZON };
  }
  if (err instanceof AmazonRedeError) {
    return { tipo: 'falha', mensagem: err.message + CONFIRA_A_SITUACAO };
  }
  return { tipo: 'falha', mensagem: MENSAGEM_SESSAO_PRECO_AMAZON };
}

/**
 * A failed CANCEL (`cancelarAtualizacaoPrecos`): the start's step 4 for any
 * non-2xx, with the cancel's OWN switch-off sentence (a conta with no run
 * answers the backend's own "nenhuma atualização" sentence), "confira a
 * situação" for an unreadable 2xx and for our deadline
 * (the cancel may have been recorded), the network's fixed sentence, the
 * session copy for a token failure.
 */
export function descreverFalhaCancelamentoPrecoAmazon(err: FalhaConhecidaPrecoAmazon): string {
  if (err instanceof AmazonRespostaInvalidaError) return err.message + CONFIRA_A_SITUACAO;
  if (err instanceof AmazonBackendError) {
    return mensagemDoBackend(err, MENSAGEM_CANCELAMENTO_CHAMADAS_DESLIGADAS_PRECO_AMAZON);
  }
  if (err instanceof AmazonTempoEsgotadoError) {
    return MENSAGEM_CANCELAMENTO_TEMPO_ESGOTADO_PRECO_AMAZON;
  }
  if (err instanceof AmazonRedeError) return err.message;
  return MENSAGEM_SESSAO_PRECO_AMAZON;
}
