/**
 * The MANUAL stock push (master plan step 12, PR 12-h): the core of `POST
 * /api/marketplace/loja-integrada/enviar-estoque`, the produtos table's "enviar estoque" for a
 * Loja Integrada conta. It ENQUEUES; it sends nothing. One `estoque` task (`origem: manual`, ids
 * only) per linked child onto the stock queue, through the merged pure producer
 * (`agendadorEstoque.ts`); the send run decides minutes later, from its own fresh reads, whether
 * anything is written. So a queued row says `enfileirado`, never "sent". Next-free, `db`, the
 * producer and the clock are parameters; no environment read, no Loja Integrada call, no
 * credential read (`estrutura.test.ts` walks the route's closure).
 *
 * The selection, its expansion, the refusal of a whole request over the bound, the listings, the
 * enqueue rounds and their failure rule are the engine it shares with the price push since step
 * 13 (`produtos/envioManualLi.ts`: its header has the order and the cost). What is the STOCK
 * push's own:
 *
 *  - **Reads:** at most {@link MAX_PRODUTOS_ENVIO_ESTOQUE_LI} selected ids, masked to
 *    {@link CAMPOS_PRODUTO_ENVIO_MANUAL_LI}; each child projected to
 *    {@link CAMPOS_FILHO_ENVIO_MANUAL_LI}: parity and the name. No stock record.
 *  - **The verdict on a target's links:** the send run's own link-only plan
 *    (`planoDosVinculosEstoqueLi`, the ONE copy): `vinculado` ⇒ the enqueue; `paridade` (the
 *    operator's per-listing "do not send stock") and `pai` / `nao-suportado` / `vinculo-ambiguo`
 *    ⇒ a `pulado` row; `sem-vinculo` ⇒ no row.
 *  - **The enqueue:** `enfileirarTarefaEstoqueLi`, the clock read right before it, so the task is
 *    NAMED by its minute window — a double click in the same minute meets its own task (an
 *    answered already-exists is success, and still `enfileirado`); a click in the next minute is
 *    one more send run.
 *  - **The pacing of a LARGE push** (below): its ONE Firestore write, the slot's advance.
 *
 * ## What stays the SEND RUN's alone
 *
 * Everything after the links: the never-had-stock hold (`retido`), a duplicate link of the store
 * id (`vinculo-duplicado`), an ambiguous stock record, `refletido` (the store already shows the
 * number), the store's 404, the conta's park and its credential (which this route never reads),
 * the depósito it re-reads, the canary and the cap. A row this route queued may still end in any
 * of those; the send run logs it, and the nightly reconcile re-covers the produto.
 *
 * ## The two bounds: unpaced up to 30 sends, paced up to 100 targets
 *
 * The stock queue is single-file (one dispatch at a time), and a manual run is a read-back run
 * (about 11 s): {@link MAX_ENVIOS_SEM_RITMO_ESTOQUE_LI} = 30 unpaced tasks hold it for about five
 * and a half minutes, the burst the stock trigger already makes for one component's eager kits.
 * Cloud Tasks orders no ready tasks, so a larger UNPACED batch would delay every event-driven send
 * behind it (an oversell window).
 *
 * So a push with more than 30 children to SEND (the skips are not counted: they queue nothing)
 * reserves one instant per send on the ONE global stagger slot (`slotEstoqueLi.ts`),
 * {@link INTERVALO_SLOT_ESTOQUE_MANUAL_LI_MS} (22 s) apart and behind every bulk send already
 * reserved, and enqueues each at its instant: one event run still fits between two of them. 35
 * sends take about 13 min, 100 about 37 min, after whatever backlog the slot holds — each row's
 * sentence says its own wait. The reservation comes after the LAST listing and before the first
 * enqueue, in one write:
 *
 *  - the slot lost to other writers at every attempt (`LiSlotEstoqueEmConflitoError`), or a
 *    schedule past Cloud Tasks' own limit (`excedeLimite`) ⇒ nothing is enqueued, and every send
 *    row is `falha` (`agenda-indisponivel`); any other failure of the write rejects the request,
 *    nothing enqueued;
 *  - a backlog past the slot's horizon (`saturado`) still queues behind it;
 *  - {@link AgendaEnvioManualEstoqueLi} says which, for the route's one log line.
 *
 * ⚠️ Accepted: a double click in one minute reserves twice. Its tasks already exist and keep the
 * FIRST click's instants, so the second reservation is an unused gap (later bulk sends wait
 * longer, the queue never carries more), and the second answer states a longer wait than the real
 * one. A single child clicked in the same minute as its paced family meets the paced task too.
 *
 * {@link MAX_ALVOS_ENVIO_ESTOQUE_LI} = 100 targets is the most one request takes, refused whole
 * above it: room for one family of up to 100 variations, or several smaller ones. The nightly
 * reconcile covers anything larger.
 */
import type { Firestore } from 'firebase-admin/firestore';
import {
  MAX_PRODUTOS_ENVIO_ESTOQUE_LI,
  MOTIVO_ENVIO_ESTOQUE_LI,
  MODO_ESTOQUE_LI,
  ORIGEM_TAREFA_ESTOQUE_LI,
  type ModoEstoqueLi,
  type MotivoEnvioEstoqueLi,
  type RespostaEnvioEstoqueLi,
  respostaEnvioEstoqueLiSchema,
} from '@delfrance/schemas';

import {
  type AlvoEnvioManualLi,
  CAMPOS_INDICE_FILHOS_ENVIO_MANUAL_LI,
  type ClassificacaoAlvoLi,
  type ContagensEnvioManualLi,
  type LinksLidosLi,
  campoProprioLi,
  enviarManualLi,
} from '../produtos/envioManualLi';
import { type AgendadorEstoqueLi, enfileirarTarefaEstoqueLi } from './agendadorEstoque';
import { planoDosVinculosEstoqueLi } from './planoEstoqueLi';
import {
  INTERVALO_SLOT_ESTOQUE_MANUAL_LI_MS,
  LiSlotEstoqueEmConflitoError,
  type ReservaGravadaLi,
  reservarSlotGlobalEstoqueLi,
} from './slotEstoqueLi';

export { CAMPOS_INDICE_FILHOS_ENVIO_MANUAL_LI, MAX_PRODUTOS_ENVIO_ESTOQUE_LI };

/** The most children one push may take (module header, "The two bounds"). */
export const MAX_ALVOS_ENVIO_ESTOQUE_LI = 100;

/** The most sends one push enqueues with no pacing (module header, "The two bounds"). */
export const MAX_ENVIOS_SEM_RITMO_ESTOQUE_LI = 30;

/** The expansion queries, the listings, and the enqueues, in flight at once. */
export const CONCORRENCIA_ENVIO_MANUAL_ESTOQUE_LI = 20;

/** The selected produtos' fields the push reads: its family, its contas, parity, name. */
export const CAMPOS_PRODUTO_ENVIO_MANUAL_LI = [
  'paiId',
  'integracoesComProduto',
  'statusProdutosMarketplace',
  'nome',
] as const;

/** What the expansion projects of each child: parity and the row's name. */
export const CAMPOS_FILHO_ENVIO_MANUAL_LI = ['statusProdutosMarketplace', 'nome'] as const;

/** What every queued row says first: only what this route KNOWS (the task is on the queue). */
const NA_FILA_LI =
  'Na fila: em alguns minutos a fila de estoque relê o ERP e a loja e decide se envia.';

/** The clause a queued row ends with while this backend's stock valve is `dry-run`. */
const EM_MODO_DE_TESTE_LI = 'Este backend está com o estoque em modo de teste.';

/**
 * The pt-BR sentence of a queued row, by the stock valve THIS backend read. Never "enviado", and
 * never a promise about the store: what is written is decided by the send run, from its own reads
 * and from the functions codebase's OWN copies of the valve and the canary (a set-alike pair that
 * nothing cross-checks, and the canary is never applied on this surface), so a sentence derived
 * from this backend's copy could contradict it. The dry-run clause names this backend's setting.
 */
export const MENSAGEM_ENFILEIRADO_LI: Readonly<Record<ModoEstoqueLi, string>> = {
  [MODO_ESTOQUE_LI.on]: NA_FILA_LI,
  [MODO_ESTOQUE_LI.dryRun]: `${NA_FILA_LI} ${EM_MODO_DE_TESTE_LI}`,
};

/** A wait, in pt-BR, in whole minutes rounded up: `13 min`, `2 h`, `1 h 5 min`. */
function esperaPtBr(ms: number): string {
  const minutos = Math.max(1, Math.ceil(ms / 60_000));
  const h = Math.floor(minutos / 60);
  const min = minutos % 60;
  if (h === 0) return `${String(min)} min`;
  return min === 0 ? `${String(h)} h` : `${String(h)} h ${String(min)} min`;
}

/**
 * The pt-BR sentence of a queued row of a LARGE push (module header): the same promise as
 * {@link MENSAGEM_ENFILEIRADO_LI}, with about how long this row's own send waits.
 */
export function mensagemEnfileiradoComRitmoLi(modo: ModoEstoqueLi, esperaMs: number): string {
  const naFila =
    `Na fila, com intervalo entre os envios: em cerca de ${esperaPtBr(esperaMs)} a fila de ` +
    'estoque relê o ERP e a loja e decide se envia.';
  return modo === MODO_ESTOQUE_LI.dryRun ? `${naFila} ${EM_MODO_DE_TESTE_LI}` : naFila;
}

/** The pt-BR sentence of each skip and failure. */
export const MENSAGEM_MOTIVO_ENVIO_ESTOQUE_LI: Readonly<Record<MotivoEnvioEstoqueLi, string>> = {
  [MOTIVO_ENVIO_ESTOQUE_LI.semVinculo]: 'Sem anúncio vinculado nesta conta da Loja Integrada.',
  [MOTIVO_ENVIO_ESTOQUE_LI.pai]:
    'Só o produto pai está vinculado nesta conta, sem variação vinculada: nada a enviar.',
  [MOTIVO_ENVIO_ESTOQUE_LI.naoSuportado]:
    'Vinculado a um produto simples da loja (sem grade): o envio de estoque ainda não cobre esse caso.',
  [MOTIVO_ENVIO_ESTOQUE_LI.vinculoAmbiguo]:
    'Vinculado a dois produtos desta loja: corrija o vínculo antes de enviar.',
  [MOTIVO_ENVIO_ESTOQUE_LI.paridade]: 'Envio de estoque desligado para este anúncio.',
  [MOTIVO_ENVIO_ESTOQUE_LI.produtoAusente]: 'Produto não encontrado no ERP.',
  [MOTIVO_ENVIO_ESTOQUE_LI.filaIndisponivel]:
    'Não confirmado pela fila; repetir no mesmo minuto não duplica.',
  [MOTIVO_ENVIO_ESTOQUE_LI.agendaIndisponivel]:
    'Não enfileirado: a agenda da fila de estoque não aceitou este lote. Tente de novo em alguns minutos.',
};

/** What the push was asked: the conta, the selection, and the stock valve the route read. */
export interface PedidoEnvioManualEstoqueLi {
  readonly contaId: string;
  readonly produtoIds: readonly string[];
  readonly modo: ModoEstoqueLi;
}

export interface DepsEnvioManualEstoqueLi {
  readonly db: Firestore;
  readonly agendador: AgendadorEstoqueLi;
  /** Read right before each enqueue (the task's minute window). */
  readonly agoraMs: () => number;
}

/** The push's counts, for its one log line. */
export type ContagensEnvioManualEstoqueLi = ContagensEnvioManualLi;

/** What became of a push's reservation on the global slot, for its one log line (module header). */
export interface AgendaEnvioManualEstoqueLi {
  /**
   * `sem-ritmo`: few enough sends, no reservation; `reservada`; `saturada`: reserved behind a
   * backlog past the slot's horizon; `limite`: past the schedule limit, and `conflito`: every
   * write lost — nothing reserved and nothing enqueued under either.
   */
  readonly estado: 'sem-ritmo' | 'reservada' | 'saturada' | 'limite' | 'conflito';
  /**
   * How far ahead of now the slot stands after this push, in ms (`limite`: where it would have
   * stood); `null` with no reservation to speak of (`sem-ritmo`, `conflito`).
   */
  readonly horizonteMs: number | null;
}

export type ResultadoEnvioManualEstoqueLi =
  | {
      readonly tipo: 'respondido';
      readonly resposta: RespostaEnvioEstoqueLi;
      readonly contagens: ContagensEnvioManualEstoqueLi;
      readonly agenda: AgendaEnvioManualEstoqueLi;
    }
  /** More targets than {@link MAX_ALVOS_ENVIO_ESTOQUE_LI}: nothing listed, nothing enqueued. */
  | {
      readonly tipo: 'excede-limite';
      readonly limite: number;
      readonly alvos: number;
      readonly contagens: ContagensEnvioManualEstoqueLi;
    };

/** One target's links, by the send run's own link-only plan (module header). */
function classificarAlvoEstoqueLi(
  contaId: string,
  alvo: AlvoEnvioManualLi,
  links: LinksLidosLi,
): ClassificacaoAlvoLi<MotivoEnvioEstoqueLi> {
  const plano = planoDosVinculosEstoqueLi({
    contaId,
    links,
    produto: {
      statusProdutosMarketplace: campoProprioLi(alvo.dados, 'statusProdutosMarketplace'),
    },
  });
  switch (plano.tipo) {
    case 'sem-vinculo':
      return { tipo: 'sem-vinculo' };
    case 'pai':
    case 'nao-suportado':
    case 'vinculo-ambiguo':
      return { tipo: 'pulado', motivo: plano.tipo, idLi: null };
    case 'paridade':
      return { tipo: 'pulado', motivo: MOTIVO_ENVIO_ESTOQUE_LI.paridade, idLi: plano.idLi };
    case 'vinculado':
      return { tipo: 'enviar', idLi: plano.idLi };
  }
}

/** What the slot answered a large push: its instants when it may go on, and the log line's account. */
interface ReservaDoEnvioManualLi {
  /** `null`: nothing may be enqueued. */
  readonly reserva: ReservaGravadaLi | null;
  readonly agenda: AgendaEnvioManualEstoqueLi;
}

/** Reserve `quantidade` instants on the global slot (module header, "The two bounds"). */
async function reservarEnvioManualLi(
  deps: DepsEnvioManualEstoqueLi,
  quantidade: number,
): Promise<ReservaDoEnvioManualLi> {
  let reserva: ReservaGravadaLi;
  try {
    reserva = await reservarSlotGlobalEstoqueLi(deps.db, {
      quantidade,
      agoraMs: deps.agoraMs,
      intervaloMs: INTERVALO_SLOT_ESTOQUE_MANUAL_LI_MS,
    });
  } catch (err) {
    if (!(err instanceof LiSlotEstoqueEmConflitoError)) throw err;
    return { reserva: null, agenda: { estado: 'conflito', horizonteMs: null } };
  }
  const horizonteMs = reserva.proximoMs - reserva.agoraMs;
  if (reserva.excedeLimite) return { reserva: null, agenda: { estado: 'limite', horizonteMs } };
  return {
    reserva,
    agenda: { estado: reserva.saturado ? 'saturada' : 'reservada', horizonteMs },
  };
}

/** The push (module header). */
export async function enviarEstoqueManualLi(
  pedido: PedidoEnvioManualEstoqueLi,
  deps: DepsEnvioManualEstoqueLi,
): Promise<ResultadoEnvioManualEstoqueLi> {
  const { contaId } = pedido;
  let reserva: ReservaGravadaLi | null = null;
  let agenda: AgendaEnvioManualEstoqueLi = { estado: 'sem-ritmo', horizonteMs: null };
  /** Queued produto → how long after the reservation its send waits, in ms: a paced push's alone. */
  const esperas = new Map<string, number>();
  const r = await enviarManualLi<MotivoEnvioEstoqueLi>(deps.db, pedido, {
    camposProduto: CAMPOS_PRODUTO_ENVIO_MANUAL_LI,
    camposFilho: CAMPOS_FILHO_ENVIO_MANUAL_LI,
    limite: MAX_ALVOS_ENVIO_ESTOQUE_LI,
    concorrencia: CONCORRENCIA_ENVIO_MANUAL_ESTOQUE_LI,
    classificar: (alvo, links) => classificarAlvoEstoqueLi(contaId, alvo, links),
    antesDeEnfileirar: async (quantidade) => {
      if (quantidade <= MAX_ENVIOS_SEM_RITMO_ESTOQUE_LI) return null;
      ({ reserva, agenda } = await reservarEnvioManualLi(deps, quantidade));
      return reserva === null ? MOTIVO_ENVIO_ESTOQUE_LI.agendaIndisponivel : null;
    },
    enfileirar: async (alvo, posicao) => {
      const inicioMs = reserva?.inicios[posicao];
      if (reserva !== null && inicioMs === undefined) {
        throw new TypeError('envio manual de estoque: envio sem instante reservado');
      }
      await enfileirarTarefaEstoqueLi(
        deps.agendador,
        deps.agoraMs,
        {
          contaId,
          produtoId: alvo.produtoId,
          origem: ORIGEM_TAREFA_ESTOQUE_LI.manual,
          estoqueId: null,
          apagado: false,
          estoqueIds: null,
          geracao: 0,
        },
        inicioMs === undefined ? {} : { naoAntesDeMs: inicioMs },
      );
      if (reserva !== null && inicioMs !== undefined) {
        esperas.set(alvo.produtoId, inicioMs - reserva.agoraMs);
      }
    },
  });
  /** A queued row's sentence: a paced one says its own wait. */
  const mensagemEnfileirado = (produtoId: string): string => {
    const esperaMs = esperas.get(produtoId);
    return esperaMs === undefined
      ? MENSAGEM_ENFILEIRADO_LI[pedido.modo]
      : mensagemEnfileiradoComRitmoLi(pedido.modo, esperaMs);
  };
  if (r.tipo === 'excede-limite') return r;
  return {
    tipo: 'respondido',
    resposta: respostaEnvioEstoqueLiSchema.parse({
      contaId,
      modo: pedido.modo,
      solicitados: r.contagens.solicitados,
      listings: r.linhas.map((l) => ({
        ...l,
        mensagem:
          l.motivo === null
            ? mensagemEnfileirado(l.produtoId)
            : MENSAGEM_MOTIVO_ENVIO_ESTOQUE_LI[l.motivo],
      })),
      produtosSemEnvio: r.semEnvio.map((p) => ({
        ...p,
        mensagem: MENSAGEM_MOTIVO_ENVIO_ESTOQUE_LI[p.motivo],
      })),
    }),
    contagens: r.contagens,
    agenda,
  };
}
