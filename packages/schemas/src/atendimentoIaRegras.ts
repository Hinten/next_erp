import type { AtendimentoIaConversa, AutorIa, ModoAtendimentoIa } from './atendimentoIa';
import {
  MODO_ATENDIMENTO_IA,
  modoAtendimentoIaSchema,
  STATUS_SESSAO_IA,
  TIPO_MENSAGEM_IA,
} from './atendimentoIa';
import type { ConfigAtendimentoIa } from './configAtendimentoIa';
import { ESTADO_CONVERSA, ORIGEM_CONVERSA, type Conversa, type EstadoConversa } from './conversa';
import { idFromRefOrNull } from './shared/outerRef';
import { ESTADO_TURNO_IA, type ControleIa, type TurnoIa } from './turnoIa';

/**
 * Whether the AI may act on a conversa: the only place that decides it.
 *
 * Each rule returns the reason it may NOT, or null when it may. Never write
 * `if (bloqueio…)` for "allowed".
 *
 * ⚠️ Evaluate them on documents read inside the transaction that acts. A person
 * enters, a customer writes and a switch is turned off at any moment, so an
 * answer from before the model call proves nothing (root `CLAUDE.md` rule 7).
 *
 * Every rule fails closed: a missing document, an unknown value or an account
 * nobody configured is a block.
 */
export type BloqueioIa =
  | 'desligada'
  | 'outroCanal'
  | 'semSessao'
  | 'sessaoParada'
  | 'naoAguardaPessoa'
  | 'conversaFechada'
  | 'modoNaoResponde'
  | 'pessoaAtendendo'
  | 'outraSessao'
  | 'tipoErrado'
  | 'mensagemNova'
  | 'outroCliente'
  | 'vencida'
  | 'semSugestao';

/** An answer older than this may no longer fit the conversation. */
export const VALIDADE_RESPOSTA_IA_MS = 2 * 60 * 1000;

export type ConversaParaIa = Pick<
  Conversa,
  | 'atendimentoIa'
  | 'clienteOuterRef'
  | 'estadoConversa'
  | 'iaPausadaEm'
  | 'integracaoOuterRef'
  | 'origem'
>;

export interface ContextoIa {
  /** From `lerConfigAtendimentoIa`: null when missing or broken. */
  config: ConfigAtendimentoIa | null;
  conversa: ConversaParaIa;
}

export interface ContextoEnvioIa extends ContextoIa {
  controle: Pick<ControleIa, 'sessaoId' | 'seq'> | null;
  autor: AutorIa;
  /** When the server wrote the mensagem, in ms. */
  criadaEm: number;
  agora: number;
}

const NIVEIS = modoAtendimentoIaSchema.options;

/**
 * What the AI may do in this conversa now: the LOWER of the account's mode and
 * the one the session started with. Turning a mode down works at once. A session
 * never rises above the mode it started with: one that ran in shadow may have had
 * a person in it, and the AI must not start talking halfway through.
 *
 * ⚠️ A ceiling, not a memory: an account lowered and raised again gives its open
 * sessions back their starting mode. What keeps the AI out of a conversa a person
 * took meanwhile is `iaPausadaEm`.
 */
export function modoEfetivo({ config, conversa }: ContextoIa): ModoAtendimentoIa {
  if (config?.ativo !== true || conversa.origem !== ORIGEM_CONVERSA.whatsapp)
    return MODO_ATENDIMENTO_IA.desligada;
  const contaId = idFromRefOrNull(conversa.integracaoOuterRef);
  const conta =
    contaId != null && Object.hasOwn(config.contas, contaId) ? config.contas[contaId] : null;
  const sessao = conversa.atendimentoIa;
  if (!conta || !sessao) return MODO_ATENDIMENTO_IA.desligada;
  // An unknown mode is -1, which is no level at all.
  return (
    NIVEIS[Math.min(NIVEIS.indexOf(conta.modo), NIVEIS.indexOf(sessao.modo))] ??
    MODO_ATENDIMENTO_IA.desligada
  );
}

/** The states of a conversa somebody still has to answer. */
const ESTADOS_ABERTOS: ReadonlySet<EstadoConversa> = new Set<EstadoConversa>([
  ESTADO_CONVERSA.naoRespondido,
  ESTADO_CONVERSA.emResposta,
  ESTADO_CONVERSA.emEspera,
  ESTADO_CONVERSA.emTransferencia,
]);

/**
 * May the AI generate a turn? True with a person attending, because a shadow
 * turn is only logged and a suggestion is for that person.
 */
export function bloqueioTurno(ctx: ContextoIa): BloqueioIa | null {
  const { conversa } = ctx;
  if (conversa.origem !== ORIGEM_CONVERSA.whatsapp) return 'outroCanal';
  if (!conversa.atendimentoIa) return 'semSessao';
  if (modoEfetivo(ctx) === MODO_ATENDIMENTO_IA.desligada) return 'desligada';
  if (conversa.atendimentoIa.status !== STATUS_SESSAO_IA.ativa) return 'sessaoParada';
  if (!ESTADOS_ABERTOS.has(conversa.estadoConversa)) return 'conversaFechada';
  return null;
}

/**
 * Has a person taken the conversa? `iaPausadaEm` is only compared with null:
 * the operator's browser stamps it, with that computer's clock.
 */
function pessoaAssumiu(conversa: ConversaParaIa): boolean {
  return conversa.iaPausadaEm != null || conversa.estadoConversa !== ESTADO_CONVERSA.naoRespondido;
}

/** May the AI answer the customer by itself? Asked to start a turn and to publish it. */
export function bloqueioRespostaSozinha(ctx: ContextoIa): BloqueioIa | null {
  const bloqueio = bloqueioTurno(ctx);
  if (bloqueio) return bloqueio;
  if (modoEfetivo(ctx) !== MODO_ATENDIMENTO_IA.automatica) return 'modoNaoResponde';
  if (pessoaAssumiu(ctx.conversa)) return 'pessoaAtendendo';
  return null;
}

function bloqueioAutor({ conversa, autor }: ContextoEnvioIa): BloqueioIa | null {
  if (conversa.atendimentoIa?.sessaoId !== autor.sessaoId) return 'outraSessao';
  if (idFromRefOrNull(conversa.clienteOuterRef) !== autor.clienteId) return 'outroCliente';
  return null;
}

/**
 * May this answer leave for WhatsApp? Asked in the claim that sends it. A
 * refused one gets a final state there, or the sweep would send it later.
 */
export function bloqueioEnvioResposta(ctx: ContextoEnvioIa): BloqueioIa | null {
  const { autor, controle, criadaEm, agora } = ctx;
  if (autor.tipo !== TIPO_MENSAGEM_IA.resposta) return 'tipoErrado';
  const bloqueio = bloqueioRespostaSozinha(ctx) ?? bloqueioAutor(ctx);
  if (bloqueio) return bloqueio;
  if (controle?.sessaoId !== autor.sessaoId) return 'outraSessao';
  if (controle.seq !== autor.seq) return 'mensagemNova';
  // `!(… < …)` so that a NaN is refused; `abs` so that a stamp in the future is.
  if (!(Math.abs(agora - criadaEm) < VALIDADE_RESPOSTA_IA_MS)) return 'vencida';
  return null;
}

/**
 * May the "a person will continue" text leave? Only while the session really
 * waits for a person, or the text would promise what nobody was asked to do. A
 * newer customer message does not matter: the text is still true.
 */
export function bloqueioEnvioAviso(ctx: ContextoEnvioIa): BloqueioIa | null {
  const { autor, conversa } = ctx;
  if (autor.tipo !== TIPO_MENSAGEM_IA.aviso) return 'tipoErrado';
  if (!conversa.atendimentoIa) return 'semSessao';
  if (conversa.atendimentoIa.status !== STATUS_SESSAO_IA.aguardandoHumano)
    return 'naoAguardaPessoa';
  const modo = modoEfetivo(ctx);
  if (modo === MODO_ATENDIMENTO_IA.desligada) return 'desligada';
  if (modo !== MODO_ATENDIMENTO_IA.automatica) return 'modoNaoResponde';
  if (pessoaAssumiu(conversa)) return 'pessoaAtendendo';
  return bloqueioAutor(ctx);
}

/**
 * May a person still send this suggestion? Also asked by the browser, to show it. Not
 * about the settings: once a person decides, turning the AI off changes nothing.
 */
export function bloqueioSugestao(
  conversa: ConversaParaIa,
  turno: Pick<TurnoIa, 'estado' | 'sessaoId'>,
): BloqueioIa | null {
  if (conversa.origem !== ORIGEM_CONVERSA.whatsapp) return 'outroCanal';
  const sessao = conversa.atendimentoIa;
  if (!sessao) return 'semSessao';
  if (sessao.sessaoId !== turno.sessaoId) return 'outraSessao';
  // "Trocar cliente" stops the session: the text may state the other person's data.
  if (sessao.status !== STATUS_SESSAO_IA.ativa) return 'sessaoParada';
  if (!ESTADOS_ABERTOS.has(conversa.estadoConversa)) return 'conversaFechada';
  if (turno.estado !== ESTADO_TURNO_IA.sugerido) return 'semSugestao';
  return null;
}

/**
 * The session, now with something waiting for a person. A shadow session stays as it is:
 * nobody may notice it. The first thing that waits sets the time.
 */
export function comEsperaDePessoa(
  sessao: AtendimentoIaConversa,
  agora: number,
): AtendimentoIaConversa {
  if (sessao.modo === MODO_ATENDIMENTO_IA.sombra) return sessao;
  return { ...sessao, aguardandoPessoaDesde: sessao.aguardandoPessoaDesde ?? agora };
}

/**
 * Since when this conversa waits for a person because of the AI, or null. Entering or
 * closing it is enough to leave the queue; leaving it without an answer brings it back.
 */
export const esperaPessoaDesde = (
  conversa: Pick<Conversa, 'atendimentoIa' | 'estadoConversa'>,
): number | null =>
  conversa.estadoConversa === ESTADO_CONVERSA.naoRespondido
    ? (conversa.atendimentoIa?.aguardandoPessoaDesde ?? null)
    : null;
