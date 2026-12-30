/**
 * One dispatch of a listing job (master plan step 11): ONE step of the job the task names, then
 * the checkpoint that names the next one and queues it, or the end stamp.
 *
 * Order: the payload (unparseable ⇒ dropped, zero reads); the valve, FIRST; the job document (a
 * task of another run, an ended job or an older `seq` does nothing; the stored `seq` one ahead is a
 * courtesy enqueue of its task, nothing else); a closed valve ⇒ `erro valvula`; an action with no
 * entry ⇒ `erro falha-interna`; at `seq` 0 the action's own Firestore check; a step with no
 * executor ⇒ `erro falha-interna`; a write of another dispatch reserved under 5 minutes ago holds
 * the step off (a WAIT); then the step. Every end before the step reads no credential, and the
 * write context opens only when the step asks.
 *
 * Root rule 7: every write to the job document is in `estadoAnuncio.ts` (tier 1 on the version
 * this dispatch read or wrote; a lost reply recognised as ours). A reservation that loses sends
 * NOTHING: to the same step it is a wait, to anything else the dispatch stops with no write. Only
 * one of two dispatches of one `seq` can reserve, so only one sends.
 *
 * The soft pause: a step that ends with nothing of ours in flight (the executor says so, or a
 * transient failure of a read, the run holding no write) checkpoints the SAME step one `seq` ahead
 * and queues it 60 s later, spending no queue attempt. Every pause counts toward the run's cap (an
 * Enviar's starts again at each member); a look (not a wait) also counts toward the step's. Past
 * the cap ⇒ `erro loja-nao-respondeu`.
 *
 * The end: an `erro` end writes the aviso first, then the stamp (a stamp that fails is retried and
 * ends the same way). Any other end stamps first and syncs the aviso only once its own stamp
 * landed, on a clock read before that stamp: a dead job's late end never closes the aviso of the
 * job that took over. ⚠️ Residuals: an `erro` stamp that loses to a takeover after its aviso landed
 * leaves an aviso of a job the card no longer shows; a `concluido` whose aviso sync fails after its
 * stamp landed leaves the aviso open over a `concluido` card.
 *
 * The queue's last attempt re-reads the job: still ours ⇒ the aviso, then the error stamped, then
 * the error rethrown — `criacao-incerta` first of all when the job stands at a `criar` whose intent
 * (a create that may have reached the store) is still open once our own reservation is taken back;
 * one `seq` ahead ⇒ the successor queued again at 60 s, and stamped `erro
 * falha-interna` only when that fails and the checkpoint that moved it was OURS (told by its
 * decision fields, which no fact merge rewrites). No retry follows the last attempt, so there a
 * TRANSIENT Firestore failure of the aviso is logged and the stamp still runs. ⚠️ Residual: the
 * fresh read failing, an aviso failure that is not transient, or the stamp failing leaves the job
 * `executando` with nothing queued.
 */
import type { Firestore } from 'firebase-admin/firestore';
import { LiAuthError, LiHttpError, LiNetworkError } from '@delfrance/integrations-loja-integrada';
import { isGrpcStatusError, isTransientGrpcError } from '@delfrance/data/admin/grpcErrors';
import { TASK_MAX_ATTEMPTS } from '@delfrance/data/admin/notifications';
import {
  ACAO_ANUNCIO_LI,
  type AcaoAnuncioLi,
  type AnuncioLojaIntegrada,
  CODIGO_ANUNCIO_LI,
  ESTADO_ANUNCIO_LI,
  ETAPA_ANUNCIO_LI,
  type EstadoAnuncioLi,
  type EtapaAnuncioLi,
  type TarefaAnuncioLi,
  acaoAnuncioLiSchema,
  anuncioLojaIntegradaSchema,
  isHttpUrl,
  mensagemRecusaAnuncioLi,
  tarefaAnuncioLiSchema,
} from '@delfrance/schemas';

import {
  type ContextoEscritaLojaIntegrada,
  loadLojaIntegradaContextoEscrita,
} from '../core/contextoEscrita';
import {
  LiChamadasDesligadasError,
  LiContaInativaError,
  LiContaNaoEncontradaError,
  LiContaParadaError,
  LiCredencialAusenteError,
  LiCredencialInvalidaError,
  LiCredencialTrocadaError,
} from '../core/erros';
import {
  type InicioEscritaLi,
  type MotorEscritaLi,
  PrazoDeEscritaEsgotadoLiError,
  criarMotorEscritaLi,
  iniciarEscritaLi,
  nadaEnviadoLi,
} from '../core/escrita';
import { FLUXO_LI } from '../core/valvulas';
import type { AgendadorEstoqueLi } from '../estoque/agendadorEstoque';
import type { DepsEstoqueLi } from '../estoque/processarEstoque';
import { lerVinculosDoProdutoLi } from '../estoque/leituraEstoqueErp';
import { guardaOPatchLi } from '../importacao/job';
import type { AgendadorPrecoLi } from '../preco/agendadorPreco';
import type { DepsPrecoLi } from '../preco/processarPreco';
import type { DepsEscritaLi } from '../rastreio/processarRastreio';
import {
  ATRASO_PAUSA_ANUNCIO_LI_S,
  type AgendadorAnuncioLi,
  LiTarefasDesligadasError,
  LiTarefasTransitoriasError,
} from './agendadorAnuncio';
import { avisarFimDoAnuncioLi } from './avisosAnuncio';
import { type CrencasAnuncioLi, crencasDoAnuncioLi, decidirPassoLi } from './decidirPasso';
import {
  type BrutoAnuncioLi,
  type DecisaoAnuncioLi,
  type ErroDoFimLi,
  type FatoAnuncioLi,
  type FimAnuncioLi,
  LiAnuncioConcorrenteError,
  LiReservaPerdidaError,
  MAX_PAUSAS_ANUNCIO_LI,
  type NotaAnuncioLi,
  PRAZO_ESCRITA_EM_VOO_ANUNCIO_LI_MS,
  type PosseAnuncioLi,
  type ProblemaAnuncioLi,
  carimbarLi,
  checkpointLi,
  decisaoSemFatosLi,
  decisoesDoFimLi,
  encerrarLi,
  lerAnuncioLi,
  marcaDoBrutoLi,
  materializarFatosLi,
  mesclarNotasDoBrutoLi,
  mesmoPassoEmExecucaoLi,
  reservarLi,
} from './estadoAnuncio';
import {
  estacionarContaAnuncioLi,
  falhaDaEscritaAnuncioLi,
  linhaDeAvisoAnuncioLi,
  linhaDeErroAnuncioLi,
  nomeDaLojaAnuncioLi,
} from './falhaDaEscritaAnuncio';
import { ACAO_ENVIAR_LI } from './passosEnviar';
import { ACAO_PAUSAR_LI, ACAO_REATIVAR_LI } from './passosStatus';

/** Also importable from here. */
export { falhaDaEscritaAnuncioLi };

export interface DepsAnuncioLi extends DepsEscritaLi {
  /** The Cloud Tasks attempt, 0-based. */
  readonly tentativa: number;
  readonly agendador: AgendadorAnuncioLi;
  /** The price queue's producer, for an edited variation's price task. */
  readonly agendadorPreco: AgendadorPrecoLi;
  /** The stock queue's producer, for an edited variation's stock task. */
  readonly agendadorEstoque: AgendadorEstoqueLi;
  /**
   * The deps of the price and the stock send run, bound by their own binders: what a publish hands
   * them when it runs them for a variation it holds hidden.
   */
  readonly publicacao: { readonly preco: DepsPrecoLi; readonly estoque: DepsEstoqueLi };
  /** One id per dispatch (`randomUUID` in production). */
  readonly novoId: () => string;
  /** Test seam; production = {@link PASSOS_ANUNCIO_LI}. */
  readonly passos?: TabelaDePassosLi;
}

/** The step a dispatch runs, as stored. */
export interface PassoAtualLi {
  readonly produtoId: string;
  readonly etapa: EtapaAnuncioLi;
  /** Looks of this step so far. */
  readonly pausas: number;
}

/** What every executor reads. Firestore only: no store call can come from it. */
export interface EntradaDoPassoLi {
  readonly db: Firestore;
  readonly doc: AnuncioLojaIntegrada;
  readonly posse: PosseAnuncioLi;
  readonly vinculosDaRaiz: readonly unknown[];
  readonly deps: DepsAnuncioLi;
}

export interface MotorAbertoLi {
  readonly motor: MotorEscritaLi;
  readonly contexto: ContextoEscritaLojaIntegrada;
}

export interface EntradaComMotorLi extends EntradaDoPassoLi {
  readonly passo: PassoAtualLi;
  readonly crencas: CrencasAnuncioLi;
  /** The write context and the run, opened on first use: a step that never asks makes no call. */
  readonly abrirMotor: () => Promise<MotorAbertoLi>;
  /**
   * The reservation (`reservarLi`) with these facts, for `antesDeEnviar`: awaited right before a
   * store write.
   */
  readonly reservar: (fatos: readonly FatoAnuncioLi[]) => Promise<void>;
  /**
   * What a detail of the main product answered as its public address: this dispatch's own write
   * stores it. One that is no web address leaves the stored one as it is.
   */
  readonly anotarEndereco: (idLi: number, url: unknown) => void;
}

/** The decision fields a finished step may set. */
export type DecisoesDoPassoLi = Partial<
  Pick<
    AnuncioLojaIntegrada,
    'gate' | 'cadastro' | 'orfaos' | 'progresso' | 'url' | 'urlDe' | 'problemas' | 'membros'
  >
>;

export type DesfechoDoPassoLi =
  | {
      readonly kind: 'feito';
      readonly fatos: readonly FatoAnuncioLi[];
      readonly decisoes: DecisoesDoPassoLi;
      readonly notas: readonly NotaAnuncioLi[];
      /** `false`: the stage loops inside itself, so the same step comes again. */
      readonly estagioTerminado: boolean;
    }
  | {
      readonly kind: 'pausa';
      readonly fatos: readonly FatoAnuncioLi[];
      readonly notas: readonly NotaAnuncioLi[];
      /** A look at the store (counts toward the step's own looks); `false`: a wait. */
      readonly olhada: boolean;
    }
  | { readonly kind: 'fim'; readonly fim: FimAnuncioLi };

export interface ExecutorDePassoLi {
  /** A step that returns before `abrirMotor` makes no call and reads no credential. */
  readonly executar: (e: EntradaComMotorLi) => Promise<DesfechoDoPassoLi>;
}

export interface InicioDaAcaoLi {
  readonly problemas: readonly ProblemaAnuncioLi[];
  /** The members as the start found them, or `null` to keep the stored ones. */
  readonly membros: AnuncioLojaIntegrada['membros'] | null;
}

export interface AcaoConstruidaLi {
  /** Firestore only, once, at `seq` 0, before the write context. */
  readonly conferirNoInicio: (e: EntradaDoPassoLi) => Promise<InicioDaAcaoLi>;
  readonly passos: Partial<Record<EtapaAnuncioLi, ExecutorDePassoLi>>;
  /**
   * How the job ends when no step is left (default `concluido`), given the last step's decisions
   * and notes (none when no step ran): `e.doc` is the document as this dispatch read it, before them.
   */
  readonly fim?: (
    e: EntradaDoPassoLi,
    decisoes: DecisoesDoPassoLi,
    notas: readonly NotaAnuncioLi[],
  ) => FimAnuncioLi;
}

export type TabelaDePassosLi = Partial<Record<AcaoAnuncioLi, AcaoConstruidaLi>>;

/** Every action. A step its entry has no executor for ends the job `erro falha-interna`. */
export const PASSOS_ANUNCIO_LI: TabelaDePassosLi = {
  [ACAO_ANUNCIO_LI.enviar]: ACAO_ENVIAR_LI,
  [ACAO_ANUNCIO_LI.pausar]: ACAO_PAUSAR_LI,
  [ACAO_ANUNCIO_LI.reativar]: ACAO_REATIVAR_LI,
};

export type DesfechoDespachoAnuncioLi =
  | 'payload-invalido'
  | 'ausente'
  | 'outra-execucao'
  | 'encerrado'
  | 'cortesia'
  | 'passo'
  | 'pausa'
  | 'fim'
  | 'parado';

/** For the queue's log line. */
export interface ResultadoDespachoAnuncioLi {
  readonly desfecho: DesfechoDespachoAnuncioLi;
  readonly estado: EstadoAnuncioLi | null;
  readonly etapa: EtapaAnuncioLi | null;
}

/** One dispatch's state, shared by the run and its last-attempt handling. */
interface DespachoLi {
  readonly db: Firestore;
  readonly tarefa: TarefaAnuncioLi;
  readonly deps: DepsAnuncioLi;
  readonly inicio: InicioEscritaLi;
  readonly despacho: string;
  posse: PosseAnuncioLi | null;
  doc: AnuncioLojaIntegrada | null;
  aberto: MotorAbertoLi | null;
  abrindo: Promise<MotorAbertoLi> | null;
  /** The main product's address as this dispatch read it, with the store id it is of. */
  endereco: Pick<DecisoesDoPassoLi, 'url' | 'urlDe'>;
  /** Every checkpoint patch this dispatch tried: the last attempt's proof of a hand-off. */
  readonly patchesDoCheckpoint: Record<string, unknown>[];
}

function resultado(
  desfecho: DesfechoDespachoAnuncioLi,
  estado: EstadoAnuncioLi | null = null,
  etapa: EtapaAnuncioLi | null = null,
): ResultadoDespachoAnuncioLi {
  return { desfecho, estado, etapa };
}

function idsDe(x: DespachoLi): Record<string, unknown> {
  return {
    contaId: x.tarefa.contaId,
    produtoId: x.tarefa.produtoId,
    execucao: x.tarefa.execucao,
    seq: x.tarefa.seq,
  };
}

const relogioDe = (deps: DepsAnuncioLi) => ({ agoraMs: deps.agoraMs });

/** An error end with no fact and no note. */
function erroFim(e: ErroDoFimLi, problemas: readonly ProblemaAnuncioLi[] = []): FimAnuncioLi {
  return { estado: ESTADO_ANUNCIO_LI.erro, fatos: [], notas: [], problemas, ...e };
}

/** The conta's name for an aviso: the open context's, else its id. */
function lojaDe(x: DespachoLi): string {
  return nomeDaLojaAnuncioLi(x.aberto, x.tarefa.contaId);
}

/** No write of ours landed or may have landed, and the error names no write. */
function nadaEmVoo(x: DespachoLi, err: unknown): boolean {
  if (x.aberto !== null && !nadaEnviadoLi(x.aberto.motor)) return false;
  const metodo =
    err instanceof LiHttpError || err instanceof LiNetworkError ? err.metodo : undefined;
  return metodo === undefined || metodo === 'GET';
}

/**
 * The undoing of every fact our reservations landed, when nothing of ours is in flight: a `tirar`,
 * or for a compare-and-set field the value it replaced, put back only while ours still stands.
 */
function tirarReservado(x: DespachoLi): FatoAnuncioLi[] {
  if (x.posse === null || (x.aberto !== null && !nadaEnviadoLi(x.aberto.motor))) return [];
  return x.posse.reservado.map((f): FatoAnuncioLi => {
    if (!('por' in f)) return f;
    if ('mapa' in f) return { mapa: f.mapa, produtoId: f.produtoId, tirar: f.por };
    return Object.hasOwn(f, 'antes')
      ? { campo: f.campo, por: f.antes, antes: f.por }
      : { campo: f.campo, tirar: f.por };
  });
}

/** The stored document, parsed: a decision is never written over one that does not read. */
function docDoBruto(bruto: BrutoAnuncioLi): AnuncioLojaIntegrada {
  const lido = anuncioLojaIntegradaSchema.safeParse(bruto);
  if (!lido.success) throw new TypeError('anuncio: documento ilegível');
  return lido.data;
}

function acaoDoBruto(x: DespachoLi, bruto: BrutoAnuncioLi): AcaoAnuncioLi {
  if (x.doc !== null) return x.doc.acao;
  const acao = acaoAnuncioLiSchema.safeParse(Object.hasOwn(bruto, 'acao') ? bruto.acao : null);
  return acao.success ? acao.data : ACAO_ANUNCIO_LI.enviar;
}

/** One dispatch (module header). The queue's last attempt never rethrows a stamped error silently. */
export async function despacharAnuncioLi(
  db: Firestore,
  dados: unknown,
  deps: DepsAnuncioLi,
): Promise<ResultadoDespachoAnuncioLi> {
  const lida = tarefaAnuncioLiSchema.safeParse(dados);
  if (!lida.success) return resultado('payload-invalido');
  const tarefa = lida.data;
  const inicio = iniciarEscritaLi(FLUXO_LI.anuncio, deps.ambiente, {
    ...deps.registro,
    conta: tarefa.contaId,
  });
  const x: DespachoLi = {
    db,
    tarefa,
    deps,
    inicio,
    despacho: deps.novoId(),
    posse: null,
    doc: null,
    aberto: null,
    abrindo: null,
    endereco: {},
    patchesDoCheckpoint: [],
  };
  try {
    return await executar(x);
  } catch (err) {
    if (deps.tentativa < TASK_MAX_ATTEMPTS - 1) throw err;
    return naUltimaTentativa(x, err);
  }
}

async function executar(x: DespachoLi): Promise<ResultadoDespachoAnuncioLi> {
  const { db, tarefa, deps } = x;
  const leitura = await lerAnuncioLi(db, tarefa.contaId, tarefa.produtoId);
  if (leitura.kind === 'ausente') {
    linhaDeAvisoAnuncioLi(deps, 'anuncio-ausente', idsDe(x));
    return resultado('ausente');
  }
  if (leitura.kind === 'ilegivel') throw new TypeError('anuncio: documento ilegível');
  const { doc } = leitura;
  if (doc.execucao !== tarefa.execucao) return resultado('outra-execucao', doc.estado);
  if (doc.estado !== ESTADO_ANUNCIO_LI.executando) return resultado('encerrado', doc.estado);
  if (doc.seq === tarefa.seq + 1) return cortesiaNaLeitura(x, leitura.bruto, leitura.versao);
  if (doc.seq !== tarefa.seq) return resultado('outra-execucao', doc.estado);

  x.doc = doc;
  const posse: PosseAnuncioLi = {
    contaId: tarefa.contaId,
    produtoId: tarefa.produtoId,
    execucao: tarefa.execucao,
    seq: tarefa.seq,
    despacho: x.despacho,
    versao: leitura.versao,
    bruto: leitura.bruto,
    marca: marcaDoBrutoLi(leitura.bruto),
    reservado: [],
  };
  x.posse = posse;

  if (x.inicio.kind === 'desligado') {
    return terminar(x, erroFim({ codigo: CODIGO_ANUNCIO_LI.valvula, params: { acao: doc.acao } }));
  }
  const construida = (deps.passos ?? PASSOS_ANUNCIO_LI)[doc.acao];
  if (construida === undefined) return naoConstruido(x, doc.acao, null);

  const vinculosDaRaiz = await lerVinculosDoProdutoLi(db, doc.produtoId);
  const base: EntradaDoPassoLi = { db, doc, posse, vinculosDaRaiz, deps };
  let membros: AnuncioLojaIntegrada['membros'] | null = null;
  if (doc.seq === 0) {
    const r = await construida.conferirNoInicio(base);
    membros = r.membros;
    if (r.problemas.length > 0) {
      const fim = erroFim(
        { codigo: CODIGO_ANUNCIO_LI.conferencia, params: { acao: doc.acao } },
        r.problemas,
      );
      return terminar(x, fim, membros === null ? {} : { membros });
    }
  }
  const atual: AnuncioLojaIntegrada = membros === null ? doc : { ...doc, membros };
  const crencas = crencasDoAnuncioLi(tarefa.contaId, atual, vinculosDaRaiz);
  let passo: PassoAtualLi;
  if (atual.passo !== null) {
    passo = atual.passo;
  } else {
    const primeiro = decidirPassoLi(atual, null, crencas);
    const marcados = marcarFeitos(atual.membros, primeiro.concluidos);
    if (primeiro.kind === 'fim') {
      return terminar(x, construida.fim?.(base, {}, []) ?? concluido(), { membros: marcados });
    }
    passo = primeiro.passo;
    membros = marcados;
  }
  const executor = construida.passos[passo.etapa];
  if (executor === undefined) return naoConstruido(x, doc.acao, passo.etapa);

  // A write another dispatch reserved may still reach the store: wait it out, with zero calls.
  // (This dispatch drew its id before its first read, so no stored entry can be its own.)
  const emEscrita = Object.hasOwn(atual.emEscrita, passo.produtoId)
    ? atual.emEscrita[passo.produtoId]
    : undefined;
  if (
    emEscrita !== undefined &&
    deps.agoraMs() - emEscrita.em < PRAZO_ESCRITA_EM_VOO_ANUNCIO_LI_MS
  ) {
    return pausar(x, atual, passo, membros, espera());
  }

  const entrada: EntradaComMotorLi = {
    ...base,
    doc: atual,
    passo,
    crencas,
    abrirMotor: () => abrirMotor(x),
    reservar: (fatos) => reservarLi(db, posse, fatos, relogioDe(deps)),
    anotarEndereco: (idLi, url) => {
      if (typeof url === 'string' && isHttpUrl(url)) x.endereco = { url, urlDe: idLi };
    },
  };
  let d: DesfechoDoPassoLi;
  try {
    d = await executor.executar(entrada);
  } catch (err) {
    if (err instanceof LiReservaPerdidaError) {
      if (err.veredito === 'parar') return resultado('parado', null, passo.etapa);
      return pausar(x, docDoBruto(posse.bruto), passo, membros, espera());
    }
    const classificado = await classificarFalhaDoPassoLi(x, doc.acao, err);
    if (classificado === null) throw err;
    d = classificado;
  }
  switch (d.kind) {
    case 'fim':
      return terminar(x, d.fim, membros === null ? {} : { membros }, passo.etapa);
    case 'pausa':
      return pausar(x, docDoBruto(posse.bruto), passo, membros, d);
    case 'feito':
      return seguir(x, construida, base, passo, membros, vinculosDaRaiz, d);
  }
}

/** A wait: nothing looked at, so the step's own looks do not move. */
function espera(): Extract<DesfechoDoPassoLi, { kind: 'pausa' }> {
  return { kind: 'pausa', fatos: [], notas: [], olhada: false };
}

function concluido(): FimAnuncioLi {
  return { estado: ESTADO_ANUNCIO_LI.concluido, fatos: [], notas: [] };
}

function marcarFeitos(
  membros: AnuncioLojaIntegrada['membros'],
  concluidos: readonly string[],
): AnuncioLojaIntegrada['membros'] {
  if (concluidos.length === 0) return membros;
  const feitos = new Set(concluidos);
  return membros.map((m) => (feitos.has(m.produtoId) ? { ...m, feito: true } : m));
}

/** Status notes carry `caso: acao`; an Enviar's keep theirs. */
function notasDaAcao(acao: AcaoAnuncioLi, notas: readonly NotaAnuncioLi[]): NotaAnuncioLi[] {
  return acao === ACAO_ANUNCIO_LI.enviar ? [...notas] : notas.map((n) => ({ ...n, caso: acao }));
}

function comNotas(
  bruto: BrutoAnuncioLi,
  acao: AcaoAnuncioLi,
  notas: readonly NotaAnuncioLi[],
): Record<string, unknown> {
  if (notas.length === 0) return {};
  const avisos = mesclarNotasDoBrutoLi(bruto, notasDaAcao(acao, notas));
  return avisos === null ? {} : { avisos };
}

async function abrirMotor(x: DespachoLi): Promise<MotorAbertoLi> {
  if (x.inicio.kind !== 'ativo') throw new TypeError('anuncio: válvula desligada');
  const inicio = x.inicio;
  x.abrindo ??= (async () => {
    const contexto = await loadLojaIntegradaContextoEscrita(x.db, x.tarefa.contaId, {
      ambiente: x.deps.ambiente,
      esperar: x.deps.esperar,
      registro: { ...x.deps.registro, fluxo: FLUXO_LI.anuncio },
      fetch: x.deps.fetch,
    });
    const motor = criarMotorEscritaLi({
      inicio,
      contexto,
      agora: x.deps.agoraMs,
      inicioDaTarefaMs: x.deps.inicioDaTarefaMs,
      registro: { ...x.deps.registro },
    });
    x.aberto = { motor, contexto };
    return x.aberto;
  })();
  return x.abrindo;
}

/** A step or an action with no executor: never a silent success. */
function naoConstruido(
  x: DespachoLi,
  acao: AcaoAnuncioLi,
  etapa: EtapaAnuncioLi | null,
): Promise<ResultadoDespachoAnuncioLi> {
  linhaDeErroAnuncioLi(x.deps, 'passo-nao-construido', { ...idsDe(x), acao, etapa });
  const fim = erroFim({ codigo: CODIGO_ANUNCIO_LI.falhaInterna, params: { acao } });
  return terminar(x, fim, {}, etapa ?? undefined);
}

/**
 * A step's throw the dispatch answers itself: the write context's refusals, a read refused with
 * 401/403 (park), and a transient failure with nothing of ours in flight (a look). `null` =
 * rethrow the ORIGINAL error.
 */
async function classificarFalhaDoPassoLi(
  x: DespachoLi,
  acao: AcaoAnuncioLi,
  err: unknown,
): Promise<DesfechoDoPassoLi | null> {
  const fim = (f: FimAnuncioLi): DesfechoDoPassoLi => ({ kind: 'fim', fim: f });
  if (err instanceof LiChamadasDesligadasError) {
    return fim(erroFim({ codigo: CODIGO_ANUNCIO_LI.valvula, params: { acao } }));
  }
  if (err instanceof LiContaNaoEncontradaError || err instanceof LiContaInativaError) {
    const problema: ProblemaAnuncioLi = {
      produtoId: null,
      codigo: 'conta-inativa',
      mensagem: mensagemRecusaAnuncioLi('conta-inativa', {}),
    };
    return fim(erroFim({ codigo: CODIGO_ANUNCIO_LI.conferencia, params: { acao } }, [problema]));
  }
  if (
    err instanceof LiContaParadaError ||
    err instanceof LiCredencialAusenteError ||
    err instanceof LiCredencialInvalidaError
  ) {
    return fim(erroFim({ codigo: CODIGO_ANUNCIO_LI.credencial, params: { conta: lojaDe(x) } }));
  }
  if (!nadaEmVoo(x, err)) return null;
  if (err instanceof LiAuthError) {
    if (x.aberto === null) return null;
    const parque = await estacionarContaAnuncioLi(x, x.aberto, err);
    if (parque === null) return null;
    return fim(erroFim({ codigo: CODIGO_ANUNCIO_LI.credencial, params: { conta: lojaDe(x) } }));
  }
  if (!falhaPassageiraLi(err)) return null;
  return { kind: 'pausa', fatos: [], notas: [], olhada: true };
}

/**
 * Transient: the store busy or down (a 429 or a 5xx, both `transitorio`), a cut connection, the
 * credential pin, the write deadline.
 */
function falhaPassageiraLi(err: unknown): boolean {
  return (
    (err instanceof LiHttpError && err.transitorio) ||
    err instanceof LiNetworkError ||
    err instanceof LiCredencialTrocadaError ||
    err instanceof PrazoDeEscritaEsgotadoLiError
  );
}

/** A step that ended: the next one is decided on the stored document the checkpoint writes over. */
async function seguir(
  x: DespachoLi,
  construida: AcaoConstruidaLi,
  base: EntradaDoPassoLi,
  passo: PassoAtualLi,
  membros: AnuncioLojaIntegrada['membros'] | null,
  vinculosDaRaiz: readonly unknown[],
  d: Extract<DesfechoDoPassoLi, { kind: 'feito' }>,
): Promise<ResultadoDespachoAnuncioLi> {
  const posse = x.posse;
  if (posse === null) throw new TypeError('anuncio: posse ausente');
  if (membros !== null && d.decisoes.membros !== undefined) {
    throw new TypeError('anuncio: membros decididos duas vezes');
  }
  const terminado = {
    etapa: passo.etapa,
    produtoId: passo.produtoId,
    estagioTerminado: d.estagioTerminado,
  };
  const decidir = (bruto: BrutoAnuncioLi) => {
    const guardado = docDoBruto(bruto);
    const doc: AnuncioLojaIntegrada = {
      ...guardado,
      ...d.decisoes,
      ...(membros === null ? {} : { membros }),
    };
    const crencas = crencasDoAnuncioLi(x.tarefa.contaId, doc, vinculosDaRaiz);
    const proximo = decidirPassoLi(doc, terminado, crencas);
    return { proximo, membros: marcarFeitos(doc.membros, proximo.concluidos) };
  };
  const agora = decidir(posse.bruto);
  const fatos = [...d.fatos, ...tirarReservado(x)];
  if (agora.proximo.kind === 'fim') {
    const fimDaAcao = construida.fim?.(base, d.decisoes, d.notas) ?? concluido();
    const fim = {
      ...fimDaAcao,
      fatos: [...fatos, ...fimDaAcao.fatos],
      notas: [...d.notas, ...fimDaAcao.notas],
    };
    return terminar(x, fim, { ...d.decisoes, membros: agora.membros }, passo.etapa);
  }
  const acao = base.doc.acao;
  const montar = (bruto: BrutoAnuncioLi): Record<string, unknown> => {
    const r = decidir(bruto);
    if (r.proximo.kind !== 'passo') throw new LiAnuncioConcorrenteError('o passo seguinte mudou');
    // An Enviar's pauses count per member: the next member starts from none.
    const outroMembro =
      acao === ACAO_ANUNCIO_LI.enviar && r.proximo.passo.produtoId !== passo.produtoId;
    return {
      ...d.decisoes,
      membros: r.membros,
      seq: x.tarefa.seq + 1,
      passo: { ...r.proximo.passo, pausas: 0 },
      ...(outroMembro ? { pausas: 0 } : {}),
      ...comNotas(bruto, acao, d.notas),
    };
  };
  const proximaEtapa = agora.proximo.passo.etapa;
  return gravarCheckpoint(x, { fatos, montar }, 0, 'passo', proximaEtapa);
}

/** The soft pause: the SAME step one `seq` ahead, 60 s later. Past the cap ⇒ `loja-nao-respondeu`. */
function pausar(
  x: DespachoLi,
  lido: AnuncioLojaIntegrada,
  passo: PassoAtualLi,
  membros: AnuncioLojaIntegrada['membros'] | null,
  d: Extract<DesfechoDoPassoLi, { kind: 'pausa' }>,
): Promise<ResultadoDespachoAnuncioLi> {
  const acao = lido.acao;
  const fatos = [...d.fatos, ...tirarReservado(x)];
  if (lido.pausas + 1 > MAX_PAUSAS_ANUNCIO_LI) {
    const fim = erroFim({ codigo: CODIGO_ANUNCIO_LI.lojaNaoRespondeu, params: { acao } });
    const decisoes = membros === null ? {} : { membros };
    return terminar(x, { ...fim, fatos, notas: d.notas }, decisoes, passo.etapa);
  }
  const montar = (bruto: BrutoAnuncioLi): Record<string, unknown> => ({
    ...(membros === null ? {} : { membros }),
    seq: x.tarefa.seq + 1,
    pausas: docDoBruto(bruto).pausas + 1,
    passo: { ...passo, pausas: passo.pausas + (d.olhada ? 1 : 0) },
    ...comNotas(bruto, acao, d.notas),
  });
  return gravarCheckpoint(x, { fatos, montar }, ATRASO_PAUSA_ANUNCIO_LI_S, 'pausa', passo.etapa);
}

async function gravarCheckpoint(
  x: DespachoLi,
  decisao: DecisaoAnuncioLi,
  atrasoS: 0 | typeof ATRASO_PAUSA_ANUNCIO_LI_S,
  desfecho: 'passo' | 'pausa',
  etapa: EtapaAnuncioLi,
): Promise<ResultadoDespachoAnuncioLi> {
  const posse = x.posse;
  if (posse === null) throw new TypeError('anuncio: posse ausente');
  const montar = (bruto: BrutoAnuncioLi) => ({ ...x.endereco, ...decisao.montar(bruto) });
  const r = await checkpointLi(x.db, posse, { ...decisao, montar }, relogioDe(x.deps), (patch) => {
    x.patchesDoCheckpoint.push(patch);
  });
  if (r === 'parado') return resultado('parado', null, etapa);
  if (r === 'sucessor-de-outro') {
    // Another dispatch of this task finished the step: a courtesy that never rethrows.
    return (await cortesia(x)) ? resultado('cortesia') : resultado('parado');
  }
  // A failure rethrows: the retry, or this attempt's last-attempt handling, meets `seq + 1`.
  await x.deps.agendador.enfileirar(sucessor(x), { atrasoS });
  return resultado(desfecho, ESTADO_ANUNCIO_LI.executando, etapa);
}

function sucessor(x: DespachoLi): TarefaAnuncioLi {
  return { ...x.tarefa, seq: x.tarefa.seq + 1 };
}

function erroDeFila(err: unknown): err is LiTarefasDesligadasError | LiTarefasTransitoriasError {
  return err instanceof LiTarefasDesligadasError || err instanceof LiTarefasTransitoriasError;
}

/** The successor of `seq` queued at 60 s. `false`: the queue refused it by name. */
async function cortesia(x: DespachoLi): Promise<boolean> {
  try {
    await x.deps.agendador.enfileirar(sucessor(x), { atrasoS: ATRASO_PAUSA_ANUNCIO_LI_S });
    return true;
  } catch (err) {
    if (!erroDeFila(err)) throw err;
    linhaDeAvisoAnuncioLi(x.deps, 'cortesia-recusada', { ...idsDe(x), classe: err.name });
    return false;
  }
}

/**
 * The first read found `seq + 1` still running: the successor queued again, nothing else. A named
 * queue refusal rethrows, but on the last attempt it is stamped on that `seq`.
 */
async function cortesiaNaLeitura(
  x: DespachoLi,
  bruto: BrutoAnuncioLi,
  versao: PosseAnuncioLi['versao'],
): Promise<ResultadoDespachoAnuncioLi> {
  try {
    await x.deps.agendador.enfileirar(sucessor(x), { atrasoS: ATRASO_PAUSA_ANUNCIO_LI_S });
    return resultado('cortesia');
  } catch (err) {
    if (!erroDeFila(err) || x.deps.tentativa < TASK_MAX_ATTEMPTS - 1) throw err;
    await carimbarFilaNoSeguinte(x, bruto, versao);
    return resultado('parado');
  }
}

/**
 * The queue refused the successor on the last attempt: `erro falha-interna` on `seq + 1` (a step
 * already ran, so never the start's `fila`), aviso first, on the version of the read that saw it.
 */
async function carimbarFilaNoSeguinte(
  x: DespachoLi,
  bruto: BrutoAnuncioLi,
  versao: PosseAnuncioLi['versao'],
): Promise<void> {
  const acao = acaoDoBruto(x, bruto);
  const fim = erroFim({ codigo: CODIGO_ANUNCIO_LI.falhaInterna, params: { acao } });
  await avisarNaUltima(x, acao, fim);
  await carimbarLi(
    x.db,
    { contaId: x.tarefa.contaId, produtoId: x.tarefa.produtoId, versao },
    {
      ...decisoesDoFimLi(bruto, acao, fim),
      despacho: x.despacho,
      atualizadoEm: x.deps.agoraMs(),
    },
  );
}

function avisar(
  x: DespachoLi,
  acao: AcaoAnuncioLi,
  fim: FimAnuncioLi,
  agoraMs: number = x.deps.agoraMs(),
): Promise<unknown> {
  return avisarFimDoAnuncioLi(
    x.db,
    {
      contaId: x.tarefa.contaId,
      loja: lojaDe(x),
      produtoId: x.tarefa.produtoId,
      acao,
      fim,
      agoraMs,
    },
    { increment: x.deps.increment, logger: x.deps.logger },
  );
}

/** The last attempt's aviso: no retry follows, so a TRANSIENT failure is logged, never fatal. */
async function avisarNaUltima(
  x: DespachoLi,
  acao: AcaoAnuncioLi,
  fim: FimAnuncioLi,
): Promise<void> {
  try {
    await avisar(x, acao, fim);
  } catch (falha) {
    if (!isTransientGrpcError(falha)) throw falha;
    const code = isGrpcStatusError(falha) ? falha.code : null;
    linhaDeErroAnuncioLi(x.deps, 'aviso-falhou', { ...idsDe(x), code });
  }
}

/** The end (module header): `erro` ⇒ the aviso, then the stamp; else the stamp, then the aviso. */
async function terminar(
  x: DespachoLi,
  fim: FimAnuncioLi,
  decisoes: Record<string, unknown> = {},
  etapa: EtapaAnuncioLi | null = x.doc?.passo?.etapa ?? null,
): Promise<ResultadoDespachoAnuncioLi> {
  const posse = x.posse;
  const doc = x.doc;
  if (posse === null || doc === null) throw new TypeError('anuncio: posse ausente');
  const agoraMs = x.deps.agoraMs();
  const erro = fim.estado === ESTADO_ANUNCIO_LI.erro;
  if (erro) await avisar(x, doc.acao, fim, agoraMs);
  const fatos = [...fim.fatos, ...tirarReservado(x)];
  const r = await encerrarLi(
    x.db,
    posse,
    {
      fatos,
      montar: (bruto) => ({
        ...x.endereco,
        ...decisoes,
        ...decisoesDoFimLi(bruto, doc.acao, fim),
      }),
    },
    relogioDe(x.deps),
  );
  if (r !== 'gravado') return resultado('parado');
  if (!erro) await avisar(x, doc.acao, fim, agoraMs);
  return resultado('fim', fim.estado, etapa);
}

/**
 * The SKU of a create that may have reached the store: the job stands at a `criar` and the intent
 * names that step's produto. `null`: none, or a field that does not read.
 */
function criacaoEmAbertoLi(depois: BrutoAnuncioLi): string | null {
  const campo = (chave: string): unknown => (Object.hasOwn(depois, chave) ? depois[chave] : null);
  const passo = anuncioLojaIntegradaSchema.shape.passo.safeParse(campo('passo'));
  const intencao = anuncioLojaIntegradaSchema.shape.intencao.safeParse(campo('intencao'));
  if (!passo.success || !intencao.success || passo.data === null || intencao.data === null) {
    return null;
  }
  const { etapa, produtoId } = passo.data;
  return etapa === ETAPA_ANUNCIO_LI.criar && intencao.data.produtoId === produtoId
    ? intencao.data.sku
    : null;
}

/**
 * The code the last attempt stamps for an error no step concluded on, over the document as the stamp
 * leaves its facts (`depois`).
 */
function erroDaUltimaTentativa(
  x: DespachoLi,
  acao: AcaoAnuncioLi,
  err: unknown,
  depois: BrutoAnuncioLi,
): FimAnuncioLi {
  const sku = criacaoEmAbertoLi(depois);
  if (sku !== null) return erroFim({ codigo: CODIGO_ANUNCIO_LI.criacaoIncerta, params: { sku } });
  if (err instanceof LiAuthError) {
    return erroFim({ codigo: CODIGO_ANUNCIO_LI.credencial, params: { conta: lojaDe(x) } });
  }
  if (falhaPassageiraLi(err)) {
    return erroFim({ codigo: CODIGO_ANUNCIO_LI.lojaNaoRespondeu, params: { acao } });
  }
  if (err instanceof LiHttpError) {
    return erroFim({
      codigo: CODIGO_ANUNCIO_LI.recusadoPelaLoja,
      params: { rotulo: x.tarefa.produtoId, status: err.status },
    });
  }
  return erroFim({ codigo: CODIGO_ANUNCIO_LI.falhaInterna, params: { acao } });
}

/** The queue's last attempt (module header). */
async function naUltimaTentativa(x: DespachoLi, err: unknown): Promise<ResultadoDespachoAnuncioLi> {
  const leitura = await lerAnuncioLi(x.db, x.tarefa.contaId, x.tarefa.produtoId);
  if (leitura.kind === 'ausente') throw err;
  const { bruto, versao } = leitura;
  const acao = acaoDoBruto(x, bruto);
  if (mesmoPassoEmExecucaoLi(bruto, x.tarefa)) {
    const fatos = materializarFatosLi(bruto, tirarReservado(x));
    const fim = erroDaUltimaTentativa(x, acao, err, { ...bruto, ...fatos });
    await avisarNaUltima(x, acao, fim);
    await carimbarLi(
      x.db,
      { contaId: x.tarefa.contaId, produtoId: x.tarefa.produtoId, versao },
      {
        ...fatos,
        ...decisoesDoFimLi(bruto, acao, fim),
        despacho: x.despacho,
        atualizadoEm: x.deps.agoraMs(),
      },
    );
    throw err;
  }
  if (mesmoPassoEmExecucaoLi(bruto, sucessor(x))) {
    // Our own hand-off only when the checkpoint that moved it is ours, judged on its decisions.
    const nosso = x.patchesDoCheckpoint.some((p) => guardaOPatchLi(bruto, decisaoSemFatosLi(p)));
    if (await cortesia(x)) return resultado('cortesia');
    if (nosso) await carimbarFilaNoSeguinte(x, bruto, versao);
    return resultado('parado');
  }
  throw err;
}
