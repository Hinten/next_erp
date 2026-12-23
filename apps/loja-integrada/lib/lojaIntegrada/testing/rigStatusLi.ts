/**
 * A Pausar or a Reativar end to end, **for tests only** (the `fakeDb.ts` rule: nothing outside a
 * `*.test.ts` imports this) — master plan step 11. The start core and the REAL dispatch with the
 * production table, over the fake Firestore and the listing store of `lojaAnuncioLi.ts`.
 *
 * The ERP holds one family — the root (`prod-pai` unless asked otherwise, SKU `SKU-A`) and its
 * variation `prod-filho-1` — each linked for `conta-1` to the store's 500 and 501. The store holds
 * {@link paiNaLojaLi} and a priced {@link filhoNaLojaLi}. Valve and read switch `on`, canary `*`.
 *
 * The queue keeps every task by name (a name already queued is not queued again), runs the one due
 * first, and answers a failed dispatch as Cloud Tasks does: the same task again 300 s later, up to
 * the queue's attempts. Every value is invented.
 */
import { type Mock, vi } from 'vitest';
import { PRAZO_LI_MS } from '@delfrance/integrations-loja-integrada';
import { TASK_MAX_ATTEMPTS } from '@delfrance/data/admin/notifications';
import {
  ACAO_ANUNCIO_LI,
  CODIGO_ANUNCIO_LI,
  ESTADO_ANUNCIO_LI,
  type TarefaFilaEstoqueLi,
  type TarefaPrecoLi,
  anuncioLojaIntegradaSchema,
} from '@delfrance/schemas';

import {
  type OpcoesEnfileiramentoAnuncioLi,
  criarAgendadorAnuncioLi,
} from '../anuncio/agendadorAnuncio';
import { avisarFimDoAnuncioLi, chaveDoAvisoStatusAnuncioLi } from '../anuncio/avisosAnuncio';
import {
  type DepsAnuncioLi,
  type ResultadoDespachoAnuncioLi,
  type TabelaDePassosLi,
  despacharAnuncioLi,
} from '../anuncio/despachoAnuncio';
import { iniciarStatusAnuncioLi } from '../anuncio/inicioStatus';
import { CANARIO_ENV_LI, CHAMADAS_ENV_LI, MODO_LI, VALVULA_ENV_LI } from '../core/valvulas';
import { criarAgendadorEstoqueLi } from '../estoque/agendadorEstoque';
import { criarAgendadorPrecoLi } from '../preco/agendadorPreco';
import { falhaDoFunctions } from './falhaDeEnfileiramento';
import { type DocData, FakeDb, asDb, increment } from './fakeDb';
import { AGORA_MS, caminhoAviso, gravadorDeLog, seedConta, seedCredencial } from './fixtures';
import {
  ID_FILHO_ANUNCIO_LI,
  ID_PAI_ANUNCIO_LI,
  type OpcoesLojaAnuncioLi,
  criarLojaAnuncioLi,
  filhoNaLojaLi,
  paiNaLojaLi,
} from './lojaAnuncioLi';
import { criarPlataformaEscritaLi, respostaJson } from './plataformaEscritaLi';
import { seedLinkFilho } from './reconcileEstoqueLi';

const CONTA = 'conta-1';
const FILHO = 'prod-filho-1';
/** The queue's backoff between two attempts of one task. */
const BACKOFF_MS = 300_000;

export interface OpcoesRigStatusLi {
  /** The ERP root's id (default `prod-pai`). */
  readonly raiz?: string;
  readonly loja?: OpcoesLojaAnuncioLi;
  /** Over the store's main product and its variation. */
  readonly pai?: DocData;
  readonly filho?: DocData;
  /** The listing valve (default `on`) and its canary (default `*`). */
  readonly valvula?: string;
  readonly canario?: string;
  /** More of the environment, over the rest (other flows' valves). */
  readonly ambiente?: Readonly<Record<string, string>>;
  /** Every store call takes its whole deadline, and every wait its length, on the rig's clock. */
  readonly cronometrado?: boolean;
  /** The dispatch's step table (default: the production one). */
  readonly passos?: TabelaDePassosLi;
  /** The price and stock producers built with their sweep-only valve closed. */
  readonly tarefasDesligadas?: boolean;
  /** How long a failed task waits before its retry (default: the queue's 300 s). */
  readonly backoffMs?: number;
  /** No link documents, and the store holds neither product: a family not published yet. */
  readonly semFamiliaNaLoja?: boolean;
}

/** A price or stock queue as the rig records it: every enqueue, and the next one's failure. */
export interface FilaGravadaLi<T> {
  /**
   * `depoisDe`: how many store requests the rig had seen when the task was queued; `execucao`: the
   * job document's run then.
   */
  readonly chamadas: {
    readonly payload: T;
    readonly id: string;
    readonly scheduleTime: Date;
    readonly depoisDe: number;
    readonly execucao: unknown;
  }[];
  /** The next enqueue throws this (one-shot). */
  falha: Error | null;
  /** The next enqueue first awaits this, then queues (one-shot). */
  antes: (() => Promise<unknown>) | null;
}

/** A queue that keeps one task per name: a name already queued answers as Cloud Tasks does. */
function filaGravadaLi<T>(
  requisicoes: () => number,
  execucao: () => unknown,
): FilaGravadaLi<T> & {
  readonly fila: () => {
    enqueue: (
      payload: T,
      opcoes: { readonly id: string; readonly scheduleTime: Date },
    ) => Promise<void>;
  };
} {
  const nomes = new Set<string>();
  const gravada: FilaGravadaLi<T> = { chamadas: [], falha: null, antes: null };
  return Object.assign(gravada, {
    fila: () => ({
      enqueue: async (payload: T, opcoes: { readonly id: string; readonly scheduleTime: Date }) => {
        const { falha, antes } = gravada;
        gravada.falha = null;
        gravada.antes = null;
        if (antes !== null) await antes();
        if (falha !== null) throw falha;
        if (nomes.has(opcoes.id)) throw falhaDoFunctions('task-already-exists', 409);
        nomes.add(opcoes.id);
        gravada.chamadas.push({
          payload,
          ...opcoes,
          depoisDe: requisicoes(),
          execucao: execucao(),
        });
      },
    }),
  });
}

/** One dispatch as the queue saw it: its answer or its throw, and how long it took. */
export type RodadaStatusLi = {
  readonly tarefa: unknown;
  readonly tentativa: number;
  readonly decorridoMs: number;
} & ({ readonly resultado: ResultadoDespachoAnuncioLi } | { readonly erro: unknown });

interface TarefaNaFila {
  readonly payload: unknown;
  readonly id: string;
  readonly prontaEm: number;
  readonly tentativa: number;
}

type LinhaDeLogLi = (mensagem: string, meta?: Record<string, unknown>) => void;

/**
 * A PUT as the store received it, with the reservation the job document held at that moment and the
 * main product's variations the store showed then without a full price above zero.
 */
export interface PutRegistrado {
  readonly caminho: string;
  readonly corpo: DocData;
  readonly acao: unknown;
  readonly reserva: DocData | null;
  readonly despacho: string | null;
  readonly visiveisSemPreco: readonly number[];
  /** Every fingerprint the job document held, the job's state, and the product's `ativo` before. */
  readonly emEscrita: Record<string, DocData>;
  readonly estado: unknown;
  readonly ativoNaLoja: unknown;
  /** The step the job document named when the PUT went out, and that step's member. */
  readonly etapa: unknown;
  readonly membro: unknown;
}

/** A product's POST as the store received it, with the job's run, state and intent at that moment. */
export interface PostRegistrado {
  readonly caminho: string;
  readonly corpo: DocData;
  readonly execucao: unknown;
  readonly despacho: string | null;
  readonly estado: unknown;
  readonly intencao: DocData | null;
}

/** A photo's POST, or any DELETE, as the store received it, with the job document at that moment. */
export interface EscritaDeFotoRegistrada {
  readonly metodo: 'POST' | 'DELETE';
  readonly caminho: string;
  readonly corpo: DocData | null;
  readonly despacho: string | null;
  readonly doc: DocData;
}

const CAMINHO_FOTO_NOVA = '/v1/produto_imagem';

export function montarStatusLi(o: OpcoesRigStatusLi = {}) {
  const raiz = o.raiz ?? 'prod-pai';
  const caminhoDoc = `anunciosLojaIntegrada/${CONTA}:${raiz}`;
  const db = new FakeDb();
  seedConta(db, CONTA);
  seedCredencial(db, CONTA);
  const naLoja = o.semFamiliaNaLoja !== true;
  db.seed(`produtos/${raiz}`, { sku: 'SKU-A', nome: 'Produto A' });
  db.seed(`produtos/${FILHO}`, {
    sku: 'SKU-A-1',
    nome: 'Produto A 1',
    paiId: raiz,
    ...(naLoja ? { integracoesComProduto: [CONTA] } : {}),
  });
  if (naLoja) {
    seedLinkFilho(db, raiz, 'link-500', CONTA, ID_PAI_ANUNCIO_LI, { paiProdutoIntegradaId: null });
    seedLinkFilho(db, FILHO, 'link-501', CONTA, ID_FILHO_ANUNCIO_LI, {
      paiProdutoIntegradaId: ID_PAI_ANUNCIO_LI,
    });
  }
  const p = criarPlataformaEscritaLi({
    produtos: naLoja
      ? [paiNaLojaLi(o.pai), filhoNaLojaLi({ preco_cheio: '10.00', ...o.filho })]
      : [],
    anuncio: criarLojaAnuncioLi(o.loja),
  });
  const relogio = { agoraMs: AGORA_MS };
  const gravador = gravadorDeLog();
  const logger: { readonly warn: Mock<LinhaDeLogLi>; readonly error: Mock<LinhaDeLogLi> } = {
    warn: vi.fn(),
    error: vi.fn(),
  };

  const pendentes: TarefaNaFila[] = [];
  const nomes = new Set<string>();
  const fila = {
    /** The next enqueue throws this (one-shot). */
    falha: null as Error | null,
    /** The tasks valve of the listing queue: closed while `true`. */
    desligado: false,
    chamadas: [] as { payload: unknown; opcoes: OpcoesEnfileiramentoAnuncioLi }[],
  };
  const agendador = criarAgendadorAnuncioLi({
    fila: () => ({
      enqueue: (payload, opcoes) => {
        fila.chamadas.push({ payload, opcoes });
        const falha = fila.falha;
        fila.falha = null;
        if (falha !== null) return Promise.reject(falha);
        if (nomes.has(opcoes.id)) return Promise.resolve();
        nomes.add(opcoes.id);
        const atrasoMs = (opcoes.scheduleDelaySeconds ?? 0) * 1000;
        pendentes.push({
          payload,
          id: opcoes.id,
          prontaEm: relogio.agoraMs + atrasoMs,
          tentativa: 0,
        });
        return Promise.resolve();
      },
    }),
    get desligado() {
      return fila.desligado;
    },
  });

  const execucaoDoDoc = () => db.ler(caminhoDoc)?.execucao;
  const filaPreco = filaGravadaLi<TarefaPrecoLi>(() => p.requisicoes.length, execucaoDoDoc);
  const filaEstoque = filaGravadaLi<TarefaFilaEstoqueLi>(() => p.requisicoes.length, execucaoDoDoc);
  const desligado = o.tarefasDesligadas === true;
  const agendadorPreco = criarAgendadorPrecoLi({ fila: filaPreco.fila, desligado });
  const agendadorEstoque = criarAgendadorEstoqueLi({ fila: filaEstoque.fila, desligado });

  let despachoAtual: string | null = null;
  const registroDosPuts: PutRegistrado[] = [];
  const registroDosPosts: PostRegistrado[] = [];
  const registroDasFotos: EscritaDeFotoRegistrada[] = [];
  /** The variations the store lists under the main product, visible, with no price above zero. */
  const visiveisSemPreco = (): number[] => {
    const filhos = p.estado.produtos.get(ID_PAI_ANUNCIO_LI)?.filhos;
    const ids = (Array.isArray(filhos) ? filhos : []).map((uri) =>
      Number(/\d+$/.exec(String(uri))?.[0]),
    );
    return ids.filter((id) => {
      const filho = p.estado.produtos.get(id);
      if (filho === undefined || filho.ativo === false || filho.removido === true) return false;
      return !(Number(filho.preco_cheio ?? 0) > 0);
    });
  };
  const fetch: typeof globalThis.fetch = (input, init) => {
    const metodo = init?.method ?? 'GET';
    if (o.cronometrado === true) {
      relogio.agoraMs += metodo === 'GET' ? PRAZO_LI_MS.leitura : PRAZO_LI_MS.escrita;
    }
    const destino = new URL(String(input)).pathname;
    if (metodo === 'DELETE' || (metodo === 'POST' && destino === CAMINHO_FOTO_NOVA)) {
      const corpo: unknown = typeof init?.body === 'string' ? JSON.parse(init.body) : null;
      registroDasFotos.push({
        metodo,
        caminho: destino,
        corpo: corpo as DocData | null,
        despacho: despachoAtual,
        doc: db.ler(caminhoDoc) ?? {},
      });
    } else if (metodo === 'POST') {
      const doc = db.ler(caminhoDoc);
      const corpo: unknown = typeof init?.body === 'string' ? JSON.parse(init.body) : null;
      registroDosPosts.push({
        caminho: destino,
        corpo: corpo as DocData,
        execucao: doc?.execucao,
        despacho: despachoAtual,
        estado: doc?.estado,
        intencao: (doc?.intencao ?? null) as DocData | null,
      });
    }
    if (metodo === 'PUT') {
      const doc = db.ler(caminhoDoc);
      const emEscrita = doc?.emEscrita as Record<string, DocData> | undefined;
      const corpo: unknown = typeof init?.body === 'string' ? JSON.parse(init.body) : null;
      const caminho = new URL(String(input)).pathname;
      registroDosPuts.push({
        caminho,
        corpo: corpo as DocData,
        acao: doc?.acao,
        reserva: emEscrita?.[raiz] ?? null,
        despacho: despachoAtual,
        visiveisSemPreco: visiveisSemPreco(),
        emEscrita: { ...emEscrita },
        estado: doc?.estado,
        ativoNaLoja: p.estado.produtos.get(Number(/\d+$/.exec(caminho)?.[0]))?.ativo,
        etapa: (doc?.passo as DocData | null | undefined)?.etapa,
        membro: (doc?.passo as DocData | null | undefined)?.produtoId,
      });
    }
    return p.fetch(input, init);
  };
  const esperar = async (ms: number) => {
    await p.esperar(ms);
    if (o.cronometrado === true) relogio.agoraMs += ms;
  };
  /** Mutable: a test may switch a valve mid-run. */
  const ambiente: Record<string, string> = {
    [CHAMADAS_ENV_LI]: MODO_LI.on,
    [VALVULA_ENV_LI.anuncio]: o.valvula ?? MODO_LI.on,
    [CANARIO_ENV_LI.anuncio]: o.canario ?? '*',
    ...o.ambiente,
  };
  let despachos = 0;
  let execucoes = 0;
  const deps = (t: TarefaNaFila): DepsAnuncioLi => {
    const base = {
      ambiente,
      esperar,
      inicioDaTarefaMs: relogio.agoraMs,
      registro: { escrever: gravador.escrever, tentativa: t.tentativa, idTarefa: t.id },
      logger,
      fetch,
      agoraMs: () => relogio.agoraMs,
      increment,
    };
    return {
      ...base,
      tentativa: t.tentativa,
      agendador,
      agendadorPreco,
      agendadorEstoque,
      publicacao: {
        preco: { ...base, tentativa: t.tentativa, agendador: agendadorPreco },
        estoque: { ...base, tentativa: t.tentativa, agendador: agendadorEstoque },
      },
      novoId: () => {
        despachoAtual = `despacho-${String(++despachos)}`;
        return despachoAtual;
      },
      ...(o.passos === undefined ? {} : { passos: o.passos }),
    };
  };

  /** A click: the start core. */
  const iniciar = (
    acao: typeof ACAO_ANUNCIO_LI.pausar | typeof ACAO_ANUNCIO_LI.reativar,
    produtoId: string = raiz,
  ) =>
    iniciarStatusAnuncioLi(
      asDb(db),
      { contaId: CONTA, produtoId, acao },
      {
        agoraMs: () => relogio.agoraMs,
        novoId: () => `exec-${String(++execucoes)}`,
        agendador,
      },
    );

  /** The task due first, dispatched 1 s after it is due. */
  async function rodarProxima(): Promise<RodadaStatusLi> {
    const proxima = pendentes.reduce<TarefaNaFila | undefined>(
      (a, t) => (a === undefined || t.prontaEm < a.prontaEm ? t : a),
      undefined,
    );
    if (proxima === undefined) throw new Error('rigStatusLi: a fila está vazia');
    pendentes.splice(pendentes.indexOf(proxima), 1);
    relogio.agoraMs = Math.max(relogio.agoraMs, proxima.prontaEm) + 1_000;
    const inicio = relogio.agoraMs;
    const base = { tarefa: proxima.payload, tentativa: proxima.tentativa };
    // The queue sees every failure of a dispatch: it retries the task, whatever was thrown.
    return despacharAnuncioLi(asDb(db), proxima.payload, deps(proxima)).then(
      (resultado) => ({ ...base, resultado, decorridoMs: relogio.agoraMs - inicio }),
      (erro: unknown) => {
        if (proxima.tentativa + 1 < TASK_MAX_ATTEMPTS) {
          pendentes.push({
            ...proxima,
            tentativa: proxima.tentativa + 1,
            prontaEm: relogio.agoraMs + (o.backoffMs ?? BACKOFF_MS),
          });
        }
        return { ...base, erro, decorridoMs: relogio.agoraMs - inicio };
      },
    );
  }

  /** Cloud Tasks may deliver a task twice: a copy of the task due first, queued beside it. */
  function duplicarProxima(): void {
    const proxima = pendentes.reduce<TarefaNaFila | undefined>(
      (a, t) => (a === undefined || t.prontaEm < a.prontaEm ? t : a),
      undefined,
    );
    if (proxima === undefined) throw new Error('rigStatusLi: a fila está vazia');
    pendentes.push({ ...proxima });
  }

  /** Every task until the queue is empty; more than `max` dispatches is a loop. */
  async function rodarTudo(max = 40): Promise<RodadaStatusLi[]> {
    const rodadas: RodadaStatusLi[] = [];
    while (pendentes.length > 0) {
      if (rodadas.length >= max) throw new Error('rigStatusLi: despachos demais');
      rodadas.push(await rodarProxima());
    }
    return rodadas;
  }

  /** The next GET after a PUT answers `status` (one-shot). */
  function depoisDoPut(status: number): void {
    let putou = false;
    p.fila.push((r) => {
      if (r.metodo === 'PUT') putou = true;
      return putou && r.metodo === 'GET' ? respostaJson(status, {}) : null;
    });
  }

  const bruto = () => db.ler(caminhoDoc);
  /** The store's main product, as stored (writes to it change the store). */
  const paiNaLoja = () => p.estado.produtos.get(ID_PAI_ANUNCIO_LI) ?? {};
  const lido = () => anuncioLojaIntegradaSchema.parse(bruto());
  const puts = () => p.puts();
  const metodos = () => p.requisicoes.map((r) => r.metodo);
  const corpoDosPuts = () => p.puts().map((r) => r.corpo as DocData);

  /**
   * What every pause and resume keeps: each PUT is on the main product, after a reservation of the
   * dispatch that sent it for that very product; a Pausar never sends `ativo: true`; no PUT shows the
   * main product while a visible variation has no price above zero; nothing else is written to the
   * store.
   */
  function invariantes(): readonly string[] {
    const quebras: string[] = [];
    for (const [n, put] of registroDosPuts.entries()) {
      const onde = `PUT ${String(n + 1)}`;
      if (put.caminho !== `/v1/produto/${String(ID_PAI_ANUNCIO_LI)}`) {
        quebras.push(`${onde}: ${put.caminho}`);
      }
      const reserva = put.reserva;
      if (reserva?.idLi !== ID_PAI_ANUNCIO_LI || reserva.despacho !== put.despacho) {
        quebras.push(`${onde}: sem a reserva deste despacho`);
      }
      if (put.acao === ACAO_ANUNCIO_LI.pausar && put.corpo.ativo !== false) {
        quebras.push(`${onde}: um Pausar mandou ativo ${String(put.corpo.ativo)}`);
      }
      if (put.corpo.ativo === true && put.visiveisSemPreco.length > 0) {
        quebras.push(`${onde}: mostrou com ${put.visiveisSemPreco.join(', ')} sem preço`);
      }
    }
    const outras = p.requisicoes.filter((r) => r.metodo !== 'GET' && r.metodo !== 'PUT');
    for (const r of outras) quebras.push(`${r.metodo} ${r.caminho}`);
    return quebras;
  }

  return {
    db,
    p,
    fila,
    filaPreco,
    filaEstoque,
    logger,
    gravador,
    relogio,
    agendador,
    ambiente,
    caminhos: {
      doc: caminhoDoc,
      avisoStatus: caminhoAviso(chaveDoAvisoStatusAnuncioLi(CONTA, raiz)),
    },
    iniciar,
    rodarProxima,
    rodarTudo,
    duplicarProxima,
    depoisDoPut,
    pendentes: () => pendentes.length,
    lido,
    bruto,
    paiNaLoja,
    puts,
    metodos,
    corpoDosPuts,
    registroDosPuts,
    registroDosPosts,
    registroDasFotos,
    invariantes,
  };
}

export type RigStatusLi = ReturnType<typeof montarStatusLi>;

/** Both alerts of a family of the conta `Loja 1`, as an Enviar and a Pausar that failed raise them. */
export async function levantarAvisosDoAnuncioLi(
  db: FakeDb,
  e: { readonly contaId: string; readonly produtoId: string; readonly agoraMs: number },
): Promise<void> {
  for (const acao of [ACAO_ANUNCIO_LI.enviar, ACAO_ANUNCIO_LI.pausar]) {
    await avisarFimDoAnuncioLi(
      asDb(db),
      {
        ...e,
        loja: 'Loja 1',
        acao,
        fim: {
          estado: ESTADO_ANUNCIO_LI.erro,
          fatos: [],
          notas: [],
          problemas: [],
          codigo: CODIGO_ANUNCIO_LI.lojaNaoRespondeu,
          params: { acao },
        },
      },
      { increment },
    );
  }
}

/** The rig with the main product hidden in the store. */
export const ocultoStatusLi = (o: OpcoesRigStatusLi = {}): RigStatusLi =>
  montarStatusLi({ ...o, pai: { ativo: false, ...o.pai } });

/** What a dispatch answered, or `lancou` when it threw. */
export const desfechoStatusLi = (r: RodadaStatusLi): string =>
  'resultado' in r ? r.resultado.desfecho : 'lancou';
