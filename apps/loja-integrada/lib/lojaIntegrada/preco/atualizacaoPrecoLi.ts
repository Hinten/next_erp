/**
 * "Atualizar preços" (master plan step 13, PR 13-g): the core of `POST
 * /api/marketplace/loja-integrada/conta/[id]/preco/atualizar`. It enqueues ONE named FULL reconcile
 * run — the first slice (`seq` 0, no delay) on the reads queue, as the operator's stock button does
 * (`estoque/reconcile/reconcileManualLi.ts`) — CARRYING the request: this conta's price sends
 * bypass the nightly mass gate, and may lower a price only with `permitirBaixar`. The run covers
 * every active conta with a depósito, stock included when the functions codebase has it on; only
 * the named conta gets the request. Next-free; `db`, the producer and the clock are parameters; no
 * Loja Integrada call, no credential read, no Firestore write here (`estrutura.test.ts`; the route
 * records the queued request for its progress, `andamentoPrecoLi.ts`).
 *
 * ## In order
 *
 *  1. The reconcile LEASE, one read masked to its four fields: a run that holds it ⇒
 *     `em-andamento`. Unlike the stock button's, this answer is not "the running chain does it":
 *     that chain normally carries no request for this conta. It may be this conta's own earlier one
 *     (a click whose answer was lost, or another operator's), which the lease read does not tell
 *     apart. Read before the slot, because a running chain may still be moving it.
 *  2. The price SLOT (`slotPrecoLi.ts`), one masked read. An instant in the future means bulk sends
 *     are still queued, and a second run would queue another copy of this conta's behind them (load
 *     and latency, never a wrong price: each send derives its own when it runs) ⇒ `drenando` —
 *     UNLESS an open aviso of this conta tells the operator to make this very request
 *     (`avisosDoPedidoPrecoLi.ts`, read only here, one `getAll` of one or two rows). An absent or
 *     malformed slot fails open. The slot is one GLOBAL instant: it does not say whose sends are
 *     queued.
 *  3. ONE enqueue, run {@link idExecucaoPrecoLi}.
 *
 * ## The run's id (root `CLAUDE.md` rule 7, tier 0)
 *
 * `estoque-reconcile-preco-<ms of the request's minute>-<b|n>-<16 hex of sha256(conta)>`: the
 * minute, the lowering choice and the conta. A repeat of the same request in one minute names the
 * same task (an answered already-exists is success: the same 202). Another conta, the other choice,
 * the next minute and the stock button in the same minute name another — sharing the stock button's
 * minute-only id would answer a 202 over a run that never carries the request. The conta is hashed
 * because its id may alone exceed the run id's 100 characters.
 *
 * ## A request can be LOST, and it is said
 *
 * A run that takes the lease between step 1 and this run's first slice makes that slice drop
 * (`ocupado`): nothing retries it, because a retry would outwait nothing (the other run holds the
 * lease to its end). `despachoReconcile.ts` then writes ONE WARNING, `pedido-de-preco-perdido` —
 * no aviso — and the request's progress record, so the screen shows it dropped; the 202's sentence
 * says it may happen. The same line covers a functions codebase
 * whose price arm is inactive, and a conta the run does not price when it starts; a run that
 * carries this very request loses nothing, and writes none. `preco/README.md` has the sequences.
 *
 * A transient Cloud Tasks failure, or anything else the producer rejects with, is rethrown: the
 * outcome is unknown, and a repeat inside the minute collides harmlessly.
 */
import type { Firestore } from 'firebase-admin/firestore';
import { sha256Hex } from '@delfrance/data/admin';
import { MODO_PRECO_LI, type ModoPrecoLi } from '@delfrance/schemas';

import { JANELA_ESTOQUE_LI_MS, janelaEstoqueLi } from '../estoque/agendadorEstoque';
import type { AgendadorReconcileEstoqueLi } from '../estoque/reconcile/agendadorReconcile';
import { PREFIXO_EXECUCAO_RECONCILE_LI } from '../estoque/reconcile/agendamentoReconcile';
import {
  enfileirarPrimeiroSliceLi,
  execucaoEmAndamentoLi,
} from '../estoque/reconcile/reconcileManualLi';
import { pedidoRespondeAvisoAbertoLi } from './avisosDoPedidoPrecoLi';
import { lerSlotPrecoLi } from './slotPrecoLi';

/** Every "Atualizar preços" run's id starts so. */
export const PREFIXO_EXECUCAO_PRECO_LI = `${PREFIXO_EXECUCAO_RECONCILE_LI}-preco`;

/** How much of the conta's digest the run id carries, in hex characters. */
const HEX_DA_CONTA_NO_ID = 16;

/** The run id of one request (module header, "The run's id"). */
export function idExecucaoPrecoLi(p: {
  readonly contaId: string;
  readonly permitirBaixar: boolean;
  readonly agoraMs: number;
}): string {
  // The `adiar` rule's own window function: one minute, one id.
  const minuto = janelaEstoqueLi(p.agoraMs) * JANELA_ESTOQUE_LI_MS;
  const conta = sha256Hex(p.contaId).slice(0, HEX_DA_CONTA_NO_ID);
  return `${PREFIXO_EXECUCAO_PRECO_LI}-${String(minuto)}-${p.permitirBaixar ? 'b' : 'n'}-${conta}`;
}

/** What the request did. */
export type ResultadoAtualizacaoPrecoLi =
  /** A run holds the lease: nothing enqueued. */
  | { readonly tipo: 'em-andamento'; readonly execucaoId: string }
  /** Bulk price sends are queued until about `ateMs`: nothing enqueued. */
  | { readonly tipo: 'drenando'; readonly ateMs: number }
  /** The sweep-only valve closed under the route's own check: nothing enqueued. */
  | { readonly tipo: 'tarefas-desligadas'; readonly execucaoId: string }
  /**
   * The run's first slice is queued (or already was, this minute). `atrasDaFila`: bulk sends are
   * still queued, and this request passed because an open aviso asks for it.
   */
  | { readonly tipo: 'enfileirado'; readonly execucaoId: string; readonly atrasDaFila: boolean };

/** The request (module header). */
export async function iniciarAtualizacaoPrecoLi(args: {
  readonly db: Firestore;
  readonly contaId: string;
  readonly permitirBaixar: boolean;
  /** The reads-queue producer ROOT, built only when the enqueue is due. */
  readonly agendador: () => AgendadorReconcileEstoqueLi;
  readonly agoraMs: number;
}): Promise<ResultadoAtualizacaoPrecoLi> {
  const { db, contaId, permitirBaixar, agoraMs } = args;
  const emAndamento = await execucaoEmAndamentoLi(db, agoraMs);
  if (emAndamento !== null) return { tipo: 'em-andamento', execucaoId: emAndamento };

  const slot = await lerSlotPrecoLi(db);
  const atrasDaFila = slot !== null && slot > agoraMs;
  if (atrasDaFila && !(await pedidoRespondeAvisoAbertoLi(db, { contaId, permitirBaixar }))) {
    return { tipo: 'drenando', ateMs: slot };
  }

  const execucaoId = idExecucaoPrecoLi({ contaId, permitirBaixar, agoraMs });
  const enfileirado = await enfileirarPrimeiroSliceLi(args.agendador, {
    execucaoId,
    precoSolicitado: { contaId, permitirBaixar },
  });
  return enfileirado
    ? { tipo: 'enfileirado', execucaoId, atrasDaFila }
    : { tipo: 'tarefas-desligadas', execucaoId };
}

/**
 * The 202's pt-BR sentence, each clause only when true. Every clause is about THIS REQUEST or THIS
 * BACKEND: never what the functions codebase will send (it holds its own copies of the valve, the
 * canary and the read switch), nor what another request, a push or a price event may lower. The
 * request is "esta atualização", never "este pedido" (a sales order everywhere else on this
 * channel). Its last clause names no aviso: a dropped request raises none, and the run that beat it
 * may leave the conta unsent with none open.
 */
export function mensagemAtualizacaoPrecoLi(p: {
  readonly modo: ModoPrecoLi;
  readonly permitirBaixar: boolean;
  /** This backend's read switch. */
  readonly chamadas: boolean;
  readonly atrasDaFila: boolean;
}): string {
  return [
    'Atualização de preços enfileirada. A conferência passa por todas as contas ativas com ' +
      'depósito (e pelo estoque, quando ligado); a fila decide pela própria configuração o que ' +
      'envia desta conta, um preço de cada vez.',
    p.permitirBaixar
      ? 'Esta atualização permite enviar também preços menores.'
      : 'Esta atualização não permite baixar preços.',
    ...(p.atrasDaFila ? ['O que for enviado sai depois dos envios que já estão na fila.'] : []),
    ...(p.modo === MODO_PRECO_LI.dryRun ? ['Este backend está com o preço em modo de teste.'] : []),
    ...(p.chamadas ? [] : ['As chamadas à Loja Integrada estão desligadas neste backend.']),
    'Se outra conferência começar antes, esta atualização é descartada, e nenhum aviso é criado ' +
      'por isso: se os preços não mudarem na loja, peça de novo quando a outra terminar. Peça uma ' +
      'conta por vez.',
  ].join(' ');
}
