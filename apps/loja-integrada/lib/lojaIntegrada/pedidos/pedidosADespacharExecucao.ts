/**
 * "Pedidos a despachar" — the I/O half of the one-time script
 * (`scripts/pedidos-a-despachar.ts`; runbook `scripts/pedidos-a-despachar.README.md`;
 * the pure half `./pedidosADespachar.ts`).
 *
 * One run, conta by conta, in the listing's order:
 *
 *  1. LIST: `GET /v1/pedido/search/?since_atualizado=<now − dias>` through the
 *     context loader (the read switch first, then the conta and its credential;
 *     every call paced 2 000 ms), with the poller's own row schema, path and
 *     page size. Read-only.
 *  2. PLAN: each row classified by its situação codigo, its pedido id derived
 *     (`idPedidoLi`), the existing pedidos read by id (a one-field mask: only
 *     existence matters), folded by the shared `planejarDespachoDaConta`.
 *  3. APPLY (`--apply` only): each order to dispatch goes through the order
 *     notification PIPELINE — `criarPipelineLi(deps).handleTask`, the very entry
 *     the reads queue and the operator's manual import (`despacharPedidoManualLi`)
 *     run — as an `origem: 'manual'` task with no request id and no stamp. So the
 *     importer (`importarPedidoLi`) stays the ONE writer of a Loja Integrada
 *     pedido, and its outcomes keep their usual records: `adiado` writes a
 *     `deferred` row, a refusal a `parked` one (`notificacoesLojaIntegrada`),
 *     exactly as a queue task would. Attempt 0, so a transient failure THROWS
 *     back here instead of persisting a `failed` row: the run records it as a
 *     `falha` and a re-run retries it.
 *
 * ⚠️ The history mode mirrors the queue's ladder without its backoff: the first
 * import reads the situação history STRICTLY (the queue's attempts 0–1); only a
 * `LiHistoricoIncompletoError` re-runs it at once in the DEGRADED mode the queue
 * reaches from attempt 2 and every sweep runs (`modoHistoricoLi`). A permanent
 * hole would cost the queue two backoffs, never a parked order; here it costs
 * one extra import.
 *
 * Containment (root rule 6, narrowed by class, never the `LiError` base — our
 * own `LiConfigError` extends it and must stay loud):
 *  - per CONTA, around steps 1–2: the context's refusals, the package's HTTP,
 *    schema, paging and network classes, and gRPC. The conta is reported
 *    (`conta-erro`) and the run moves on;
 *  - per ORDER, around step 3: what the pipeline rethrows at attempt 0 — the
 *    package's HTTP and network classes, the importer's paid-without-CEP,
 *    history, pedido-batch and freight-mapa conflicts, the park's contention,
 *    and gRPC. The order is a `falha` and the run moves on;
 *  - anything else (`LiConfigError`, a `TypeError`, an unknown) aborts the run.
 *
 * Sequential on purpose: the pacer spaces every call of a context 2 s apart,
 * and a second process (the deployed poller, a queue task) paces on its own.
 * Two writers of one pedido are the importer's to settle: its batch runs under
 * preconditions and re-derives on a loss (root rule 7).
 *
 * ⚠️ The process environment is never read here (`estrutura.test.ts`): the
 * script passes it in `deps.ambiente`.
 */
import type { Firestore } from 'firebase-admin/firestore';
import {
  type ContagemAplicacao,
  type PlanoDespachoConta,
  type ResultadoAlvo,
  contarAplicacao,
  linhaDaAplicacao,
  linhaDoPlano,
  pedidoIdsParaConferir,
  planejarDespachoDaConta,
} from '@delfrance/data/admin/cli';
import { pedidoCollection } from '@delfrance/data/admin/collections';
import { isGrpcStatusError } from '@delfrance/data/admin/grpcErrors';
import {
  LiHttpError,
  LiNetworkError,
  LiPaginacaoError,
  LiSchemaError,
  type PedidoBuscaLinhaLi,
  liPedidoBuscaLinhaSchema,
  paginarLi,
} from '@delfrance/integrations-loja-integrada';
import { ORIGEM_NOTIFICACAO_LI, TIPO_TAREFA_LI } from '@delfrance/schemas';

import { type ContaLojaIntegradaResumo, listarContasLojaIntegrada } from '../core/contas';
import { loadLojaIntegradaContext } from '../core/contexto';
import {
  LiChamadasDesligadasError,
  LiContaInativaError,
  LiContaNaoEncontradaError,
  LiContaParadaError,
  LiCredencialAusenteError,
  LiCredencialInvalidaError,
  LiEstacionamentoEmConflitoError,
} from '../core/erros';
import { ritmoDeLeituraLi } from '../core/ritmo';
import { LiMapaFreteEmConflitoError } from '../frete/mapaFrete';
import {
  type DepsTarefaLi,
  type ResultadoNotificacaoLi,
  criarPipelineLi,
} from '../notificacoes/notificacao';
import { LiPedidoEmConflitoError } from './escritaPedido';
import { MODO_HISTORICO_LI, type ModoHistoricoLi } from './estadoPedidoLi';
import { LiHistoricoIncompletoError } from './importarPedido';
import { CAMINHO_BUSCA_PEDIDOS_LI, LIMITE_PEDIDOS_LI, limiteDeBootstrapLi } from './janelaPoll';
import { LiPedidoPagoSemEnderecoError } from './pedidoPagoSemEndereco';
import {
  DEFINICAO_DESPACHO_LI,
  desfechoDoResultadoLi,
  dicaDoErroDeContaLi,
  pedidoDoProvedorLi,
  selecionarContasLi,
} from './pedidosADespachar';

/** The operation name the search's call lines carry. */
export const OPERACAO_PEDIDOS_A_DESPACHAR_LI = 'pedidosADespachar';

/** The flow the context's call lines carry (`jsonPayload.fluxo`). */
export const FLUXO_PEDIDOS_A_DESPACHAR_LI = 'pedidos-a-despachar';

/**
 * The most search pages one conta reads: 400 × 50 rows, about 13 minutes at the
 * pacer's 2 s. Past it the search stops with `LiPaginacaoError` and the conta is
 * reported (never a truncated plan): a narrower `--dias` is the way out.
 */
export const MAX_PAGINAS_PEDIDOS_A_DESPACHAR_LI = 400;

/** Pedido refs per existence read. */
const LOTE_DE_EXISTENCIA = 100;

/** The one field the existence read asks for: a masked read still says whether the doc exists. */
const CAMPO_DE_EXISTENCIA = 'ultimaModificacao';

/** What the run reaches outside itself — the real bindings in {@link portasDaProducaoLi}, fakes in tests. */
export interface PortasPedidosADespacharLi {
  listarContas(): Promise<readonly ContaLojaIntegradaResumo[]>;
  /** Every row of the conta's order search since `sinceAtualizado` (naive São Paulo seconds). */
  listarLinhas(
    integracaoId: string,
    sinceAtualizado: string,
  ): Promise<readonly PedidoBuscaLinhaLi[]>;
  /** Which of these pedido ids exist. */
  pedidosExistentes(pedidoIds: readonly string[]): Promise<ReadonlySet<string>>;
  /** One order through the notification pipeline; `null` when it answered no outcome. */
  importar(
    integracaoId: string,
    numero: string,
    modo: ModoHistoricoLi,
  ): Promise<ResultadoNotificacaoLi | null>;
}

/** Where the run reports: the operator's console and the JSONL evidence. */
export interface SaidaPedidosADespacharLi {
  linha(texto: string): void;
  evidencia(registro: Record<string, unknown>): void;
}

export interface OpcoesPedidosADespacharLi {
  readonly apply: boolean;
  /** `--conta` ids, or `null` for every active conta. */
  readonly contas: readonly string[] | null;
  readonly dias: number;
  /** The run's clock, read once by the caller: the search's lower bound. */
  readonly agoraMs: number;
}

/** The run's totals: what the evidence's `concluido` line carries and the exit code reads. */
export interface ResumoPedidosADespacharLi {
  readonly contas: number;
  readonly contasComErro: number;
  readonly encontrados: number;
  readonly aDespachar: number;
  readonly pedidos: number;
  readonly criar: number;
  readonly atualizar: number;
  /** `null` on a dry run. */
  readonly aplicacao: ContagemAplicacao | null;
}

/** The error's class, plus the HTTP status or gRPC code — never its message. */
export function classeDoErroLi(err: Error): string {
  if (err instanceof LiHttpError) return `${err.name}/${String(err.status)}`;
  if (isGrpcStatusError(err)) return `grpc/${String(err.code)}`;
  return err.name;
}

/** A conta-wide failure of the list or the plan (module header): reported, and the run moves on. */
function erroDeContaContido(err: unknown): err is Error {
  return (
    err instanceof LiChamadasDesligadasError ||
    err instanceof LiContaNaoEncontradaError ||
    err instanceof LiContaInativaError ||
    err instanceof LiCredencialAusenteError ||
    err instanceof LiCredencialInvalidaError ||
    err instanceof LiContaParadaError ||
    err instanceof LiHttpError ||
    err instanceof LiSchemaError ||
    err instanceof LiPaginacaoError ||
    err instanceof LiNetworkError ||
    isGrpcStatusError(err)
  );
}

/** A failure the pipeline rethrew for ONE order at attempt 0 (module header): a `falha`. */
function falhaDePedidoContida(err: unknown): err is Error {
  return (
    err instanceof LiHttpError ||
    err instanceof LiNetworkError ||
    err instanceof LiPedidoPagoSemEnderecoError ||
    err instanceof LiHistoricoIncompletoError ||
    err instanceof LiPedidoEmConflitoError ||
    err instanceof LiMapaFreteEmConflitoError ||
    err instanceof LiEstacionamentoEmConflitoError ||
    isGrpcStatusError(err)
  );
}

/** Steps 1–2 for one conta. */
async function planejarConta(
  portas: PortasPedidosADespacharLi,
  integracaoId: string,
  sinceAtualizado: string,
): Promise<PlanoDespachoConta> {
  const linhas = await portas.listarLinhas(integracaoId, sinceAtualizado);
  const pedidos = linhas.map((linha) => pedidoDoProvedorLi(integracaoId, linha));
  const existentes = await portas.pedidosExistentes(pedidoIdsParaConferir(pedidos));
  return planejarDespachoDaConta(pedidos, existentes);
}

/** Step 3 for one order: strict first, degraded only after a history hole. */
async function importarAlvo(
  portas: PortasPedidosADespacharLi,
  integracaoId: string,
  alvo: PlanoDespachoConta['alvos'][number],
): Promise<ResultadoAlvo & { readonly modo: ModoHistoricoLi }> {
  let modo: ModoHistoricoLi = MODO_HISTORICO_LI.estrito;
  try {
    let resultado: ResultadoNotificacaoLi | null;
    try {
      resultado = await portas.importar(integracaoId, alvo.chave, modo);
    } catch (err) {
      if (!(err instanceof LiHistoricoIncompletoError)) throw err;
      modo = MODO_HISTORICO_LI.degradado;
      resultado = await portas.importar(integracaoId, alvo.chave, modo);
    }
    const { desfecho, detalhe } = desfechoDoResultadoLi(resultado, alvo.acao === 'atualizar');
    return { chave: alvo.chave, pedidoId: alvo.pedidoId, desfecho, detalhe, modo };
  } catch (err) {
    if (!falhaDePedidoContida(err)) throw err;
    return {
      chave: alvo.chave,
      pedidoId: alvo.pedidoId,
      desfecho: 'falha',
      detalhe: classeDoErroLi(err),
      modo,
    };
  }
}

/** The plan line of the evidence: counts, the motivos and each order to dispatch (ids only). */
function registroDoPlano(integracaoId: string, plano: PlanoDespachoConta): Record<string, unknown> {
  return {
    kind: 'plano',
    integracaoId,
    encontrados: plano.encontrados,
    aDespachar: plano.aDespachar,
    pedidos: plano.pedidos,
    criar: plano.criar,
    atualizar: plano.atualizar,
    ignoradosPorMotivo: plano.ignoradosPorMotivo,
    alvos: plano.alvos.map((a) => ({ numero: a.chave, pedidoId: a.pedidoId, acao: a.acao })),
  };
}

function reportarErroDeConta(
  saida: SaidaPedidosADespacharLi,
  integracaoId: string,
  erro: string,
): void {
  saida.evidencia({ kind: 'conta-erro', integracaoId, erro });
  const dica = dicaDoErroDeContaLi(erro.split('/')[0] ?? erro);
  saida.linha(`conta ${integracaoId}: NÃO LIDA (${erro})${dica === null ? '' : ` — ${dica}`}`);
}

/**
 * One run over the selected contas (module header). Resolves with the totals;
 * rejects only with an error no containment above names, after which the
 * caller marks the evidence aborted.
 */
export async function executarPedidosADespacharLi(
  opcoes: OpcoesPedidosADespacharLi,
  portas: PortasPedidosADespacharLi,
  saida: SaidaPedidosADespacharLi,
): Promise<ResumoPedidosADespacharLi> {
  const sinceAtualizado = limiteDeBootstrapLi(opcoes.agoraMs, opcoes.dias * 24);
  const selecao = selecionarContasLi(await portas.listarContas(), opcoes.contas);
  saida.linha(DEFINICAO_DESPACHO_LI);
  saida.linha(
    `busca: pedidos modificados desde ${sinceAtualizado} (horário de São Paulo, ${String(opcoes.dias)} dias) · ` +
      `${String(selecao.alvos.length)} conta(s)` +
      (selecao.inativasFora > 0 ? ` · ${String(selecao.inativasFora)} inativa(s) fora` : ''),
  );
  saida.evidencia({
    kind: 'contas',
    sinceAtualizado,
    dias: opcoes.dias,
    alvos: selecao.alvos,
    inexistentes: selecao.inexistentes,
    inativasFora: selecao.inativasFora,
  });

  let contasComErro = 0;
  for (const id of selecao.inexistentes) {
    contasComErro += 1;
    reportarErroDeConta(saida, id, 'conta-inexistente');
  }

  const planos: PlanoDespachoConta[] = [];
  const resultados: ResultadoAlvo[] = [];
  for (const integracaoId of selecao.alvos) {
    let plano: PlanoDespachoConta;
    try {
      plano = await planejarConta(portas, integracaoId, sinceAtualizado);
    } catch (err) {
      if (!erroDeContaContido(err)) throw err;
      contasComErro += 1;
      reportarErroDeConta(saida, integracaoId, classeDoErroLi(err));
      continue;
    }
    planos.push(plano);
    saida.evidencia(registroDoPlano(integracaoId, plano));
    saida.linha(linhaDoPlano(integracaoId, plano));
    if (!opcoes.apply) continue;

    const daConta: ResultadoAlvo[] = [];
    for (const alvo of plano.alvos) {
      const resultado = await importarAlvo(portas, integracaoId, alvo);
      daConta.push(resultado);
      saida.evidencia({
        kind: 'resultado',
        integracaoId,
        numero: resultado.chave,
        pedidoId: resultado.pedidoId,
        acaoPlanejada: alvo.acao,
        desfecho: resultado.desfecho,
        detalhe: resultado.detalhe,
        modoHistorico: resultado.modo,
      });
    }
    resultados.push(...daConta);
    saida.linha(linhaDaAplicacao(integracaoId, contarAplicacao(daConta)));
  }

  const soma = (campo: 'encontrados' | 'aDespachar' | 'pedidos' | 'criar' | 'atualizar') =>
    planos.reduce((total, p) => total + p[campo], 0);
  return {
    contas: selecao.alvos.length + selecao.inexistentes.length,
    contasComErro,
    encontrados: soma('encontrados'),
    aDespachar: soma('aDespachar'),
    pedidos: soma('pedidos'),
    criar: soma('criar'),
    atualizar: soma('atualizar'),
    aplicacao: opcoes.apply ? contarAplicacao(resultados) : null,
  };
}

/**
 * The real bindings: the conta list, the context loader and `paginarLi` for the
 * search, a masked `getAll` for existence, and the notification pipeline for
 * the import. `deps` is the script's binding of a read run (the
 * `functions/src/depsLeitura.ts` shape); only its `registro.tentativa` is
 * replaced per import, to pick the history mode.
 */
export function portasDaProducaoLi(db: Firestore, deps: DepsTarefaLi): PortasPedidosADespacharLi {
  return {
    async listarContas() {
      return (await listarContasLojaIntegrada(db)).contas;
    },

    async listarLinhas(integracaoId, sinceAtualizado) {
      const contexto = await loadLojaIntegradaContext(db, integracaoId, {
        ambiente: deps.ambiente,
        ritmo: ritmoDeLeituraLi(deps.esperar),
        registro: deps.registro,
      });
      const linhas: PedidoBuscaLinhaLi[] = [];
      for await (const pagina of paginarLi(contexto.cliente, {
        operacao: OPERACAO_PEDIDOS_A_DESPACHAR_LI,
        caminho: CAMINHO_BUSCA_PEDIDOS_LI,
        query: { since_atualizado: sinceAtualizado, limit: LIMITE_PEDIDOS_LI },
        schemaLinha: liPedidoBuscaLinhaSchema,
        maxPaginas: MAX_PAGINAS_PEDIDOS_A_DESPACHAR_LI,
      })) {
        linhas.push(...pagina.objetos);
      }
      return linhas;
    },

    async pedidosExistentes(pedidoIds) {
      const existentes = new Set<string>();
      for (let i = 0; i < pedidoIds.length; i += LOTE_DE_EXISTENCIA) {
        const lote = pedidoIds.slice(i, i + LOTE_DE_EXISTENCIA);
        if (lote.length === 0) continue;
        const snaps = await db.getAll(...lote.map((id) => pedidoCollection.docRef(db, {}, id)), {
          fieldMask: [CAMPO_DE_EXISTENCIA],
        });
        for (const snap of snaps) if (snap.exists) existentes.add(snap.id);
      }
      return existentes;
    },

    async importar(integracaoId, numero, modo) {
      const depsDoModo: DepsTarefaLi = {
        ...deps,
        registro: {
          ...deps.registro,
          // Attempt 0 reads the history strictly; `null` is a sweep's run, degraded.
          tentativa: modo === MODO_HISTORICO_LI.estrito ? 0 : null,
        },
      };
      const tarefa = await criarPipelineLi(depsDoModo).handleTask(
        db,
        {
          tipo: TIPO_TAREFA_LI.pedido,
          contaId: integracaoId,
          numero,
          origem: ORIGEM_NOTIFICACAO_LI.manual,
          dataModificacaoLi: null,
          solicitacaoId: null,
        },
        0,
      );
      return tarefa.result ?? null;
    },
  };
}
