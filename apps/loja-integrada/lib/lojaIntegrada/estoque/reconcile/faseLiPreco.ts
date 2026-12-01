/**
 * The daily reconcile's PRICE STORE READ (`li-preco`; master plan step 13, PR 13-f2): per priced
 * conta, in the run's `contas` order, every askable snapshot entry asked by id —
 * `GET /v1/produto_preco/set/{id;…}`, at most `MAX_IDS_SET_PRECO_LI` ids per call — and each
 * answer classified into the conta's candidates. One unit at a time
 * ({@link FaseLiPrecoReconcileLi.unidade}); the slice (`despachoReconcile.ts`) owns the loop, the
 * budget's end and every write. The ONLY price module that calls the store; everything it decides
 * is `candidatosPrecoReconcile.ts`'s, pure. Next-free, `db` a parameter, no process environment.
 * Nothing is enqueued here.
 *
 * ## Loja Integrada only through the context loader
 *
 * Every call goes through `loadLojaIntegradaContext` (`core/contexto.ts`), loaded once per conta
 * per slice and only when a call is about to be made: its FIRST act is the read switch (off ⇒
 * its ONE `chamada-bloqueada` line, zero Firestore reads past the conta's root, no call — the
 * conta's read ends, counted `chamadasDesligadas`), then the conta, the credential, and the
 * pacer before every request. The by-id reader is the SLICE's dependency (the functions codebase
 * binds the package's own), called with the context's client and nothing else
 * (`estrutura.test.ts`).
 *
 * ## One unit
 *
 *  1. The conta's root (the slice's shared load): not priced by this run, its price arm already
 *     failed, its parents phase not concluded (no `paisConcluido`: a failure contained on the
 *     queue's last attempt left targets missing, so no read of it could finish), or its read
 *     already ended ⇒ the next conta, with no context and no line.
 *  2. The budget: one call's worst case (`orcamentoPrecoReconcile.ts`), else the slice ends; and,
 *     on the conta's FIRST unit of the slice, the commit's price share — the slice's own check
 *     (`raizCabeNoLote`; `estadoPrecoReconcile.ts`, "The commit's bytes") — else the slice ends as
 *     for the time. Once admitted, a conta is not weighed again in that slice: until the read moves
 *     past it, only its own root changes.
 *  3. The context FIRST (above); a refusal ends the conta's read (counted under the stock store
 *     phase's names, one WARNING — none for the switch, whose line the context wrote).
 *  4. The memory as read (unreadable ⇒ read as empty, one WARNING per conta per run); the cursor —
 *     this run's resumed, else a new one stored at once.
 *  5. The batch, from the snapshot buckets: the ones this slice ALREADY HOLDS in memory first
 *     (an earlier phase of the slice loaded the conta with them, and their targets are not stored
 *     yet), else read-only loads of a few consecutive buckets — another unit's worst case
 *     (buckets + call) checked once per unit. The store read writes NO bucket.
 *  6. Nothing askable left ⇒ the read is FINISHED: the cursor past the last bucket, the anomaly
 *     bound (ONE ERROR when it is passed; it blocks nothing), ONE INFO line of the conta's counts.
 *     Only a finished read lets the conta's end decide the refused-lowering aviso.
 *  7. Otherwise ONE call; the answer classified, the lists capped, the counters, the sample, ONE
 *     INFO line per candidate (every valve mode: what a dry-run review reads), ONE WARNING per
 *     call when ids did not read and one when the answer named what was not asked; the cursor
 *     past the last id asked. A call whose kept memory rows do not fit the root ends the conta's
 *     read there, unsettled (ONE ERROR).
 *
 * The non-askable entries a batch passes (a valid entry with no target, a bucket of another run)
 * are counted when the cursor settles past them, ONE ERROR each the first time per conta per run.
 *
 * ## Failures (root rule 6) — each narrowed to its class
 *
 *  - **429** (`LiThrottleError`) ⇒ a PAUSE: nothing moves, the slice ends and the next comes 60 s
 *    later, no attempt consumed; past `MAX_PAUSAS_429_LI` pauses the conta's read ends (ONE
 *    WARNING).
 *  - **401/403** (`LiAuthError`) ⇒ the shared read-failure mapper parks the conta under the stock
 *    store phase's policy and the conta's read ends; a refusal of an OLDER token (saved meanwhile)
 *    or the park's own contention is retried (below).
 *  - **The conta's refusals** mid-read (the getter: another flow parked it, the token was removed)
 *    ⇒ the conta's read ends, counted.
 *  - **A refusal of the batch** — a 404, a 3xx or another non-transient 4xx — ⇒ HALVING on EVERY
 *    attempt: the next call asks the first half of the same ids; a lone id that still fails is
 *    skipped for the run (ONE ERROR, its memory row kept); a SECOND one ends the conta's read,
 *    unsettled (ONE ERROR). A path-level refusal halves down to two innocent ids that way; the
 *    status in their lines shows the cause.
 *  - **5xx, the deadline, the network, an answer that does not read** ⇒ before the queue's last
 *    attempt the slice writes what it completed and rethrows the ORIGINAL error (the retry resumes
 *    at the same batch); on the LAST attempt the batch HALVES instead.
 *  - **A refusal the retry may change** (an older token's refusal, the park's contention) ⇒
 *    retried; on the last attempt the conta's read ends (ONE ERROR `tentativas-esgotadas`).
 *  - **`LiConfigError`** (the package refused to build the request) ⇒ the conta's read ends (ONE
 *    ERROR `recusa-da-loja`): the ids are canonical by schema, so halving would only blame
 *    innocent ids.
 *  - **Anything else** — Firestore's, a coding bug — is rethrown: the slice's price failure rule
 *    decides (`despachoReconcile.ts`).
 *
 * Every line carries ids, counts, classes, statuses and field paths only — never a price outside a
 * candidate's difference and key, never a name. ⚠️ Never name the Admin SDK's multi-document
 * read-and-write call here — not even in a comment (`estrutura.test.ts`).
 */
import type { Firestore } from 'firebase-admin/firestore';
import { isGrpcStatusError } from '@delfrance/data/admin/grpcErrors';
import { TASK_MAX_ATTEMPTS } from '@delfrance/data/admin/notifications';
import {
  type LeituraSetPrecoLi,
  LiAuthError,
  LiConfigError,
  LiHttpError,
  LiNetworkError,
  LiNotFoundError,
  LiSchemaError,
  LiThrottleError,
  type lerPrecosPorIdLi,
} from '@delfrance/integrations-loja-integrada';
import {
  type EnviadoPrecoLi,
  type FormaPromoLimpaLi,
  MAX_PAUSAS_429_LI,
  MOTIVO_AMOSTRA_PRECO_LI,
  type ReconcileContaPrecoLi,
} from '@delfrance/schemas';

import { type ContextoLojaIntegrada, loadLojaIntegradaContext } from '../../core/contexto';
import {
  LiAppError,
  LiChamadasDesligadasError,
  LiEstacionamentoEmConflitoError,
} from '../../core/erros';
import { tratarFalhaDeLeituraLi } from '../../core/falhaDeLeituraLi';
import { ritmoDeLeituraLi } from '../../core/ritmo';
import {
  type AplicacaoListasPrecoLi,
  CARGAS_DE_BALDES_POR_LOTE_PRECO_LI,
  CONTADOR_LEITURA_PRECO_LI,
  ListaCandidatosPrecoLi,
  MOTIVO_LEITURA_PRECO_LI,
  type PassadosPrecoLi,
  type PerguntaPrecoLi,
  classificarLotePrecoLi,
  cursorAposRespostaLi,
  cursorConcluidoPrecoLi,
  cursorDoRunPrecoLi,
  decidirFalhaDeLotePrecoLi,
  limiteLeituraSuspeitaPrecoLi,
  proximoLotePrecoLi,
} from './candidatosPrecoReconcile';
import {
  type BaldeLeituraPrecoLi,
  type EstadoContaPrecoLi,
  lerBaldesPrecoLi,
} from './estadoPrecoReconcile';
import {
  type DepsFaseLiReconcileLi,
  POLITICA_DE_FALHA_RECONCILE_LI,
  motivoDoPuloLi,
} from './faseLi';
import {
  UNIDADE_LEITURA_PRECO_RECONCILE_LI,
  type UnidadeLeituraPrecoReconcileLi,
  cabeLeituraPrecoReconcileLi,
} from './orcamentoPrecoReconcile';
import { CONTADOR_ARMA_FALHOU_LI, classeDaFalhaLi } from './paginaErpReconcile';
import { CONTADOR_PAIS_CONCLUIDO_LI } from './paisPrecoReconcile';

const TAG = '[loja-integrada/preco] reconcile';

const C = CONTADOR_LEITURA_PRECO_LI;
const M = MOTIVO_LEITURA_PRECO_LI;

/** What the context's call lines carry as `fluxo`. */
export const FLUXO_RECONCILE_PRECO_LI = 'preco-reconcile';

/** The most ids an anomaly line names. */
const MAX_IDS_NA_LINHA_LI = 20;

/** What the store read needs: the stock store phase's deps, and the by-id reader. */
export interface DepsFaseLiPrecoReconcileLi extends DepsFaseLiReconcileLi {
  /** The package's by-id price read, as the functions codebase binds it. */
  readonly lerPrecosPorIdLi: typeof lerPrecosPorIdLi;
}

/** What one {@link FaseLiPrecoReconcileLi.unidade} call decided. */
export type PassoFaseLiPrecoLi =
  /** One unit ran: ask again. */
  | { readonly tipo: 'unidade' }
  /** This conta's read is over for the slice — ended, finished, or nothing to read: the next. */
  | { readonly tipo: 'conta-encerrada' }
  /**
   * The next unit does not fit the slice's budget — its time, or the commit's price share (module
   * header, "One unit", step 2): the slice ends.
   */
  | { readonly tipo: 'sem-orcamento' }
  /** A 429: the slice ends, and the next one comes 60 s later. */
  | { readonly tipo: 'pausa' }
  /** A failure a retry may change: the slice writes what it completed, then rethrows `erro`. */
  | { readonly tipo: 'falha'; readonly erro: unknown };

/** What one slice hands its store read. */
export interface ArgsFaseLiPrecoReconcileLi {
  readonly db: Firestore;
  readonly deps: DepsFaseLiPrecoReconcileLi;
  readonly execucaoId: string;
  /** MS. When the slice began, on `deps.agoraMs`'s clock (the read's budget). */
  readonly inicioMs: number;
  /** The clear's forma the run prices with. */
  readonly forma: FormaPromoLimpaLi;
  /** Whether `contaId`'s lowerings may be candidates (the run's own request, for that conta only). */
  readonly permitirBaixarDe: (contaId: string) => boolean;
  /** The conta's price state, the slice's shared load; `null` = not priced by this run. */
  readonly estadoDe: (idx: number) => Promise<EstadoContaPrecoLi | null>;
  /** The lists' byte bound (default the module's); a test shrinks it. */
  readonly limiteBytesListas?: number;
  /**
   * Whether a store-read unit on `contaId` still fits the slice's commit beside what it already
   * holds pending (module header, "One unit", step 2); asked once per conta per slice. Absent ⇒
   * always: a test of the phase alone (the slice always binds it).
   */
  readonly raizCabeNoLote?: (contaId: string) => boolean;
}

/** One conta of the run, as the store read reaches it. */
export interface ContaDaFaseLiPrecoLi {
  readonly idx: number;
  readonly contaId: string;
}

/** The status of a failure, for its line. */
function statusDaFalhaLi(err: unknown): number | null {
  return err instanceof LiHttpError ? err.status : null;
}

/** The store read of ONE slice (module header). */
export class FaseLiPrecoReconcileLi {
  private readonly args: ArgsFaseLiPrecoReconcileLi;
  private readonly contextos = new Map<string, ContextoLojaIntegrada>();
  private readonly listas = new Map<string, ListaCandidatosPrecoLi>();
  private readonly baldesLidos = new Map<string, Map<string, BaldeLeituraPrecoLi>>();
  /** The contas whose root this slice's commit already admitted (module header, step 2). */
  private readonly admitidas = new Set<string>();

  constructor(args: ArgsFaseLiPrecoReconcileLi) {
    this.args = args;
  }

  private ids(conta: ContaDaFaseLiPrecoLi): Record<string, unknown> {
    return { execucaoId: this.args.execucaoId, contaId: conta.contaId };
  }

  private cabe(unidades: readonly UnidadeLeituraPrecoReconcileLi[]): boolean {
    return cabeLeituraPrecoReconcileLi(this.args.deps.agoraMs, this.args.inicioMs, unidades);
  }

  /** Sets a once-per-run flag counter (0 → 1); `false` when it was already set. */
  private marcar(estado: EstadoContaPrecoLi, nome: string): boolean {
    if (estado.contador(nome) > 0) return false;
    estado.contar(nome);
    return true;
  }

  /** ONE unit of `conta`'s store read (module header, "One unit"). */
  async unidade(conta: ContaDaFaseLiPrecoLi): Promise<PassoFaseLiPrecoLi> {
    const estado = await this.args.estadoDe(conta.idx);
    if (
      estado === null ||
      estado.contador(CONTADOR_ARMA_FALHOU_LI) > 0 ||
      estado.contador(CONTADOR_PAIS_CONCLUIDO_LI) === 0 ||
      estado.contador(C.leituraEncerrada) > 0
    ) {
      return { tipo: 'conta-encerrada' };
    }
    if (!this.cabe([UNIDADE_LEITURA_PRECO_RECONCILE_LI.chamadaPreco])) {
      return { tipo: 'sem-orcamento' };
    }
    if (!this.admitidas.has(conta.contaId)) {
      if (this.args.raizCabeNoLote?.(conta.contaId) === false) return { tipo: 'sem-orcamento' };
      this.admitidas.add(conta.contaId);
    }
    // FIRST the context: the switch off reads nothing more and calls nothing.
    const contexto = await this.contexto(conta, estado);
    if (!('cliente' in contexto)) return contexto;
    const memoria = this.memoria(conta, estado);

    const guardado = estado.cursorPreco();
    const cursor = cursorDoRunPrecoLi(guardado, this.args.execucaoId, this.args.deps.agoraMs());
    if (cursor !== guardado) estado.definirCursorPreco(cursor);

    const lote = await this.lote(conta, estado, cursor);
    if (lote === null) return { tipo: 'sem-orcamento' };
    const { perguntas, passados } = lote;
    if (perguntas.length === 0) return this.concluir(conta, estado, cursor, passados);

    // ONE call, with the context's client and nothing else (module header).
    const { lerPrecosPorIdLi } = this.args.deps;
    const ids = perguntas.map((p) => p.idLi);
    let dados: LeituraSetPrecoLi;
    try {
      const resposta = await lerPrecosPorIdLi(contexto.cliente, ids);
      dados = resposta.dados;
    } catch (err) {
      const passo = await this.tratarFalha(conta, estado, contexto, err, {
        cursor,
        perguntas,
        passados,
        memoria,
      });
      // Not the store read's to answer: rethrown as-is (module header, "Failures").
      if (passo === null) throw err;
      return passo;
    }
    return this.respondida(conta, estado, { cursor, perguntas, passados, memoria }, dados);
  }

  /* ------------------------------ the context ------------------------------ */

  /** The conta's context, loaded once per slice; a refusal ends the conta's read (module header). */
  private async contexto(
    conta: ContaDaFaseLiPrecoLi,
    estado: EstadoContaPrecoLi,
  ): Promise<ContextoLojaIntegrada | PassoFaseLiPrecoLi> {
    const pronto = this.contextos.get(conta.contaId);
    if (pronto !== undefined) return pronto;
    const { deps } = this.args;
    try {
      const contexto = await loadLojaIntegradaContext(this.args.db, conta.contaId, {
        ambiente: deps.ambiente,
        ritmo: ritmoDeLeituraLi(deps.esperar),
        registro: {
          fluxo: FLUXO_RECONCILE_PRECO_LI,
          tentativa: deps.tentativa,
          idTarefa: deps.idTarefa,
          escrever: deps.escrever,
        },
        // Told before EVERY request the client sends (after the pacer).
        aoUsarCredencial: () => {
          estado.contar(C.chamadasPreco);
        },
        fetch: deps.fetch,
      });
      this.contextos.set(conta.contaId, contexto);
      return contexto;
    } catch (err) {
      if (err instanceof LiAppError) {
        const pulo = this.pularConta(conta, estado, err);
        if (pulo !== null) return pulo;
      }
      throw err;
    }
  }

  /** A refusal of the conta that ends its read: counted, one WARNING (not for the switch). */
  private pularConta(
    conta: ContaDaFaseLiPrecoLi,
    estado: EstadoContaPrecoLi,
    err: LiAppError,
  ): PassoFaseLiPrecoLi | null {
    const motivo = motivoDoPuloLi(err);
    if (motivo === null) return null;
    estado.contar(motivo);
    this.marcar(estado, C.leituraEncerrada);
    // The switch off is the state of every environment before the window: the context already
    // logged its one line.
    if (!(err instanceof LiChamadasDesligadasError)) {
      this.args.deps.logger.warn(
        `${TAG} conta indisponível — a leitura de preços desta conta fica para depois`,
        { ...this.ids(conta), motivo },
      );
    }
    return { tipo: 'conta-encerrada' };
  }

  /* ------------------------- the memory and the batch ------------------------ */

  /** The conta's memory as read; an unreadable one is empty, ONE WARNING per conta per run. */
  private memoria(
    conta: ContaDaFaseLiPrecoLi,
    estado: EstadoContaPrecoLi,
  ): ReadonlyMap<string, EnviadoPrecoLi> {
    const memoria = estado.memoriaPreco();
    if (memoria !== 'ilegivel') return memoria;
    if (this.marcar(estado, C.memoriaIlegivel)) {
      this.args.deps.logger.warn(`${TAG} memória de envios ilegível — lida como vazia`, {
        ...this.ids(conta),
        motivo: M.memoriaIlegivel,
      });
    }
    return new Map();
  }

  /** The conta's capped lists for this slice, from the root as the slice holds it. */
  private lista(conta: ContaDaFaseLiPrecoLi, estado: EstadoContaPrecoLi): ListaCandidatosPrecoLi {
    let lista = this.listas.get(conta.contaId);
    if (lista === undefined) {
      lista = new ListaCandidatosPrecoLi({
        candidatos: estado.candidatosPreco(),
        mantidos: estado.mantidosPreco(),
        ...(this.args.limiteBytesListas === undefined
          ? {}
          : { limite: this.args.limiteBytesListas }),
      });
      this.listas.set(conta.contaId, lista);
    }
    return lista;
  }

  /**
   * The next batch (module header, step 5): the buckets this slice holds in memory FIRST, else
   * read-only loads into the slice's own copy. `null` when a load no longer fits the budget.
   */
  private async lote(
    conta: ContaDaFaseLiPrecoLi,
    estado: EstadoContaPrecoLi,
    cursor: ReconcileContaPrecoLi,
  ): Promise<{ perguntas: readonly PerguntaPrecoLi[]; passados: PassadosPrecoLi } | null> {
    let lidos = this.baldesLidos.get(conta.contaId);
    if (lidos === undefined) {
      lidos = new Map();
      this.baldesLidos.set(conta.contaId, lidos);
    }
    const daLeitura = lidos;
    const baldeDe = estado.comBaldes
      ? (id: string) => estado.baldeDeLeituraPreco(id)
      : (id: string) => daLeitura.get(id);
    let orcado = false;
    for (let carga = 0; carga <= CARGAS_DE_BALDES_POR_LOTE_PRECO_LI; carga += 1) {
      const lote = proximoLotePrecoLi(baldeDe, cursor);
      if (lote.tipo === 'lote') return lote;
      if (!orcado) {
        if (
          !this.cabe([
            UNIDADE_LEITURA_PRECO_RECONCILE_LI.baldesPreco,
            UNIDADE_LEITURA_PRECO_RECONCILE_LI.chamadaPreco,
          ])
        ) {
          return null;
        }
        orcado = true;
      }
      const novos = await lerBaldesPrecoLi(
        this.args.db,
        conta.contaId,
        this.args.execucaoId,
        lote.baldes,
      );
      for (const [id, balde] of novos) daLeitura.set(id, balde);
    }
    throw new TypeError('leitura de preços do reconcile: baldes que não se completam');
  }

  /** Counts what the cursor settles past (module header): ONE ERROR each, the first time. */
  private liquidar(
    conta: ContaDaFaseLiPrecoLi,
    estado: EstadoContaPrecoLi,
    passados: PassadosPrecoLi,
  ): void {
    const { logger } = this.args.deps;
    if (passados.semAlvo.length > 0) {
      const antes = estado.contador(C.semAlvo);
      estado.contar(C.semAlvo, passados.semAlvo.length);
      if (antes === 0) {
        logger.error(`${TAG} entrada válida sem alvo — não perguntada`, {
          ...this.ids(conta),
          motivo: M.entradaSemAlvo,
          ids: passados.semAlvo.slice(0, MAX_IDS_NA_LINHA_LI),
        });
      }
    }
    if (passados.baldesDeOutraExecucao.length > 0) {
      const antes = estado.contador(C.baldesDeOutraExecucao);
      estado.contar(C.baldesDeOutraExecucao, passados.baldesDeOutraExecucao.length);
      if (antes === 0) {
        logger.error(`${TAG} balde de outra execução — não perguntado`, {
          ...this.ids(conta),
          motivo: M.baldeDeOutraExecucao,
          baldes: [...passados.baldesDeOutraExecucao],
        });
      }
    }
  }

  /* --------------------------- the end and the call -------------------------- */

  /** Nothing askable is left: the read is FINISHED (module header, step 6). */
  private concluir(
    conta: ContaDaFaseLiPrecoLi,
    estado: EstadoContaPrecoLi,
    cursor: ReconcileContaPrecoLi,
    passados: PassadosPrecoLi,
  ): PassoFaseLiPrecoLi {
    this.liquidar(conta, estado, passados);
    estado.definirCursorPreco(cursorConcluidoPrecoLi(cursor));
    this.marcar(estado, C.leituraCompleta);
    this.marcar(estado, C.leituraEncerrada);
    const { logger } = this.args.deps;
    const n = (nome: string) => estado.contador(nome);
    const pedidos = n(C.pedidos);
    const limite = limiteLeituraSuspeitaPrecoLi(pedidos);
    if (n(C.naoEncontrados) + n(C.semResposta) > limite) {
      this.marcar(estado, C.leituraSuspeita);
      logger.error(`${TAG} leitura de preços suspeita`, {
        ...this.ids(conta),
        motivo: M.leituraSuspeita,
        naoEncontrados: n(C.naoEncontrados),
        semResposta: n(C.semResposta),
        pedidos,
        limite,
      });
    }
    logger.info(`${TAG} leitura de preços da conta concluída`, {
      ...this.ids(conta),
      chamadasPreco: n(C.chamadasPreco),
      pedidos,
      avaliados: n(C.avaliados),
      refletidos: n(C.refletidos),
      candidatos: n(C.candidatos),
      candidatosDescartados: n(C.candidatosDescartados),
      naoBaixados: n(C.naoBaixados),
      baixadosNoErp: n(C.baixadosNoErp),
      naoEncontrados: n(C.naoEncontrados),
      semResposta: n(C.semResposta),
      ilegiveis: n(C.ilegiveis),
      repetidos: n(C.repetidos),
      naoPedidos: n(C.naoPedidos),
      idsPulados: n(C.idsPulados),
      metadesDeLote: n(C.metadesDeLote),
      semAlvo: n(C.semAlvo),
      baldesDeOutraExecucao: n(C.baldesDeOutraExecucao),
    });
    return { tipo: 'conta-encerrada' };
  }

  /** The kept rows do not fit the root: the read ends, the batch NOT settled (module header). */
  private raizCheia(
    conta: ContaDaFaseLiPrecoLi,
    estado: EstadoContaPrecoLi,
    r: Extract<AplicacaoListasPrecoLi, { tipo: 'raiz-cheia' }>,
  ): PassoFaseLiPrecoLi {
    this.marcar(estado, C.raizCheia);
    this.marcar(estado, C.leituraEncerrada);
    this.args.deps.logger.error(`${TAG} raiz de preço cheia — leitura da conta interrompida`, {
      ...this.ids(conta),
      motivo: M.raizPrecoCheia,
      bytes: r.bytes,
      limite: r.limite,
    });
    return { tipo: 'conta-encerrada' };
  }

  /** One ANSWERED call (module header, step 7). */
  private respondida(
    conta: ContaDaFaseLiPrecoLi,
    estado: EstadoContaPrecoLi,
    chamada: ChamadaPrecoLi,
    dados: LeituraSetPrecoLi,
  ): PassoFaseLiPrecoLi {
    const { cursor, perguntas, passados, memoria } = chamada;
    const s = classificarLotePrecoLi({
      perguntas,
      resposta: dados,
      forma: this.args.forma,
      permitirBaixar: this.args.permitirBaixarDe(conta.contaId),
      memoria,
    });
    const lista = this.lista(conta, estado);
    const r = lista.aplicar(estado.bytesDaRaizSemListasPreco(), {
      mantidos: s.mantidos,
      candidatos: s.candidatos,
    });
    if (r.tipo === 'raiz-cheia') return this.raizCheia(conta, estado, r);

    this.liquidar(conta, estado, passados);
    for (const [nome, n] of s.contadores) estado.contar(nome, n);
    estado.contar(C.candidatosDescartados, r.descartados);
    estado.amostrar(MOTIVO_AMOSTRA_PRECO_LI.naoBaixado, s.naoBaixados);
    estado.definirListasPreco(lista.lista());
    const { logger } = this.args.deps;
    for (const c of s.candidatos) {
      // `d` and `h` are the review: the difference and the four values, in centavos.
      logger.info(`${TAG} diferença de preço na loja`, {
        ...this.ids(conta),
        idLi: c.i,
        produtoId: c.p,
        d: c.d,
        h: c.h,
        descartado: !lista.temCandidato(c.i),
      });
    }
    const a = s.anomalias;
    if (
      a.naoEncontrados.length + a.semResposta.length + a.ilegiveis.length + a.repetidos.length >
      0
    ) {
      logger.warn(`${TAG} ids não lidos na resposta`, {
        ...this.ids(conta),
        motivo: M.idsNaoLidos,
        naoEncontrados: a.naoEncontrados,
        semResposta: a.semResposta,
        ilegiveis: a.ilegiveis,
        repetidos: a.repetidos,
      });
    }
    if (a.naoPedidos.length + a.semProduto + a.naoEncontradosIlegiveis > 0) {
      logger.warn(`${TAG} respostas fora do pedido`, {
        ...this.ids(conta),
        motivo: M.respostasForaDoPedido,
        naoPedidos: a.naoPedidos,
        semProduto: a.semProduto,
        naoEncontradosIlegiveis: a.naoEncontradosIlegiveis,
      });
    }
    const ultimo = perguntas.at(-1);
    if (ultimo === undefined) throw new TypeError('leitura de preços: chamada sem perguntas');
    estado.definirCursorPreco(cursorAposRespostaLi(cursor, ultimo));
    return { tipo: 'unidade' };
  }

  /* ------------------------------- the failures ----------------------------- */

  private ultimaTentativa(): boolean {
    return this.args.deps.tentativa >= TASK_MAX_ATTEMPTS - 1;
  }

  /** A failed call (module header, "Failures"); `null` = rethrow `err` as-is. */
  private async tratarFalha(
    conta: ContaDaFaseLiPrecoLi,
    estado: EstadoContaPrecoLi,
    contexto: ContextoLojaIntegrada,
    err: unknown,
    chamada: ChamadaPrecoLi,
  ): Promise<PassoFaseLiPrecoLi | null> {
    if (err instanceof LiThrottleError) {
      if (estado.contador(C.pausas429) >= MAX_PAUSAS_429_LI) {
        estado.contar(C.limiteDeChamadas);
        this.marcar(estado, C.leituraEncerrada);
        this.args.deps.logger.warn(
          `${TAG} limite de chamadas — a leitura de preços da conta fica para depois`,
          { ...this.ids(conta), motivo: M.limiteDeChamadas },
        );
        return { tipo: 'conta-encerrada' };
      }
      estado.contar(C.pausas429);
      return { tipo: 'pausa' };
    }
    if (err instanceof LiAuthError) {
      const { deps, db } = this.args;
      const r = await tratarFalhaDeLeituraLi(
        { db, agoraMs: deps.agoraMs, increment: deps.increment, logger: deps.logger },
        err,
        contexto,
        POLITICA_DE_FALHA_RECONCILE_LI,
      );
      if (r.tipo === 'propria' && r.falha.tipo === 'conta') {
        const pulo = this.pularConta(conta, estado, r.falha.erro);
        if (pulo !== null) return pulo;
        // A token saved meanwhile, or the park's contention: the retry reads with what is stored.
        return this.falhaRetentavel(conta, estado, err);
      }
      if (r.tipo === 'alheia' && r.erro !== err) {
        // The park failed on its own: retried when a retry may change it, else rethrown.
        if (isGrpcStatusError(r.erro)) return this.falhaRetentavel(conta, estado, r.erro);
        throw r.erro;
      }
      return null;
    }
    if (err instanceof LiAppError) {
      const pulo = this.pularConta(conta, estado, err);
      if (pulo !== null) return pulo;
      if (err instanceof LiEstacionamentoEmConflitoError) {
        return this.falhaRetentavel(conta, estado, err);
      }
      return null;
    }
    if (err instanceof LiConfigError) return this.recusaDaLoja(conta, estado, err);
    if (err instanceof LiNotFoundError || (err instanceof LiHttpError && !err.transitorio)) {
      return this.metade(conta, estado, chamada, err);
    }
    if (
      (err instanceof LiHttpError && err.transitorio) ||
      err instanceof LiNetworkError ||
      err instanceof LiSchemaError
    ) {
      if (this.ultimaTentativa()) return this.metade(conta, estado, chamada, err);
      return { tipo: 'falha', erro: err };
    }
    return null;
  }

  /** The halving rule (module header, "Failures"; `candidatosPrecoReconcile.ts`). */
  private metade(
    conta: ContaDaFaseLiPrecoLi,
    estado: EstadoContaPrecoLi,
    chamada: ChamadaPrecoLi,
    err: unknown,
  ): PassoFaseLiPrecoLi {
    const { cursor, perguntas, passados, memoria } = chamada;
    const d = decidirFalhaDeLotePrecoLi({
      cursor,
      perguntas,
      puladosAntes: estado.contador(C.idsPulados),
    });
    const falha = { classe: classeDaFalhaLi(err), status: statusDaFalhaLi(err) };
    switch (d.tipo) {
      case 'metade':
        estado.contar(C.metadesDeLote);
        estado.definirCursorPreco(d.cursor);
        return { tipo: 'unidade' };
      case 'pular': {
        const linha = memoria.get(d.pergunta.idLi);
        const lista = this.lista(conta, estado);
        const r = lista.aplicar(estado.bytesDaRaizSemListasPreco(), {
          mantidos: linha === undefined ? [] : [linha],
          candidatos: [],
        });
        if (r.tipo === 'raiz-cheia') return this.raizCheia(conta, estado, r);
        this.liquidar(conta, estado, passados);
        estado.contar(C.idsPulados);
        estado.contar(C.candidatosDescartados, r.descartados);
        estado.definirListasPreco(lista.lista());
        estado.definirCursorPreco(d.cursor);
        this.args.deps.logger.error(`${TAG} id recusado sozinho — pulado nesta execução`, {
          ...this.ids(conta),
          motivo: M.idRecusado,
          idLi: d.pergunta.idLi,
          produtoId: d.pergunta.produtoId,
          ...falha,
        });
        return { tipo: 'unidade' };
      }
      case 'interromper':
        this.marcar(estado, C.leituraInterrompida);
        this.marcar(estado, C.leituraEncerrada);
        this.args.deps.logger.error(`${TAG} segundo id recusado — leitura da conta interrompida`, {
          ...this.ids(conta),
          motivo: M.leituraInterrompida,
          idLi: d.pergunta.idLi,
          produtoId: d.pergunta.produtoId,
          ...falha,
        });
        return { tipo: 'conta-encerrada' };
    }
  }

  /** The package refused to build the request: the conta's read ends (module header). */
  private recusaDaLoja(
    conta: ContaDaFaseLiPrecoLi,
    estado: EstadoContaPrecoLi,
    err: LiConfigError,
  ): PassoFaseLiPrecoLi {
    estado.contar(C.recusasDaLoja);
    this.marcar(estado, C.leituraEncerrada);
    this.args.deps.logger.error(
      `${TAG} a loja recusou a leitura de preços — a conta fica incompleta`,
      {
        ...this.ids(conta),
        motivo: M.recusaDaLoja,
        classe: classeDaFalhaLi(err),
        // The package's operation name, never a value.
        operacao: err.operacao,
      },
    );
    return { tipo: 'conta-encerrada' };
  }

  /** A failure a retry may change: retried, or — on the queue's last attempt — the read ended. */
  private falhaRetentavel(
    conta: ContaDaFaseLiPrecoLi,
    estado: EstadoContaPrecoLi,
    err: unknown,
  ): PassoFaseLiPrecoLi {
    if (!this.ultimaTentativa()) return { tipo: 'falha', erro: err };
    estado.contar(C.tentativasEsgotadas);
    this.marcar(estado, C.leituraEncerrada);
    this.args.deps.logger.error(
      `${TAG} tentativas esgotadas na leitura de preços — a conta fica incompleta`,
      { ...this.ids(conta), motivo: M.tentativasEsgotadas, classe: classeDaFalhaLi(err) },
    );
    return { tipo: 'conta-encerrada' };
  }
}

/** One call in flight: what its failure or its answer needs. */
interface ChamadaPrecoLi {
  readonly cursor: ReconcileContaPrecoLi;
  readonly perguntas: readonly PerguntaPrecoLi[];
  readonly passados: PassadosPrecoLi;
  readonly memoria: ReadonlyMap<string, EnviadoPrecoLi>;
}
