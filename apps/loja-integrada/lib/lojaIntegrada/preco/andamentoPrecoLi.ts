/**
 * The WRITES behind the live progress of one "Atualizar preços" request
 * (`packages/schemas/src/andamentoPrecoLojaIntegrada.ts` has the two documents; the read side is
 * `situacaoPrecoLi.ts`). Next-free; `db`, the clock, the logger and the increment are parameters; no
 * environment read, no Loja Integrada call.
 *
 * It only OBSERVES: no send, no valve, no choice of what goes out reads any of it, and a progress
 * write that fails ends in one WARNING, never in a failed request, slice or send
 * ({@link anotarAtualizacaoPrecoLi}).
 *
 * ## Rule 7 (root `CLAUDE.md`), tier 0
 *
 *  - **The progress** (`atualizacoesPrecoLojaIntegrada/{execucaoId}`) is a merge of flat fields, and
 *    each field has ONE writer: the request route its request, the first slice its take or its drop,
 *    the slice that holds the run's lease the rest — in the checkpoint's own batch
 *    (`estoque/reconcile/progressoPedidoPreco.ts`), so a slice that lost the lease writes nothing.
 *    What two writers share comes from one place, so whoever lands last writes the same value:
 *    `contaId`, `permitirBaixar` and `pedidoEmMs` off the run's id or its request, `iniciadaEmMs`
 *    off the run document (the take writes it first, every checkpoint again: a take whose write was
 *    lost must not leave a running run reading as one that never began).
 *  - **The count** ({@link contarEnvioDaAtualizacaoPrecoLi}): one batch CREATES the send's result, at
 *    the send's own task id, and adds 1 to the run's counter. A retried or duplicated task finds
 *    the result there, the whole batch fails, and nothing is counted twice; a commit whose reply
 *    was lost is met the same way. Only a send's FINAL outcome is counted.
 *
 * ## Which counter
 *
 * A send's payload is ids only and names no run, so the counter's id is what the payload and the run
 * share: the run's window (`janela`, the minute it began, by which its sends are named) and the
 * conta. Two runs never begin in one minute (`adiar`), so no two share a counter.
 *
 * ## What it costs
 *
 * Two writes per send, no read. One counter document per run is no hotspot: the price queue is
 * single-file, one send every several seconds. Counting by query instead would read every result
 * again at each refresh of the screen.
 */
import type { DocumentReference, Firestore } from 'firebase-admin/firestore';
import { ZodError } from 'zod';
import { sha256Hex } from '@delfrance/data/admin';
import {
  atualizacaoPrecoLojaIntegradaCollection,
  contagemEnvioPrecoLojaIntegradaCollection,
  resultadoPrecoLojaIntegradaCollection,
} from '@delfrance/data/admin/collections';
import { isAlreadyExists, isGrpcStatusError } from '@delfrance/data/admin/grpcErrors';
import {
  type AtualizacaoPrecoLiDoc,
  DESFECHO_ENVIO_ATUALIZACAO_LI,
  type DesfechoEnvioAtualizacaoLi,
  RETENCAO_ATUALIZACAO_PRECO_LI_DIAS,
  RETENCAO_RESULTADO_PRECO_LI_DIAS,
  type ResultadoPrecoLiDoc,
  type TarefaPrecoLi,
  expiraEmApos,
  resultadoPrecoLiSchema,
} from '@delfrance/schemas';

import { idDaTarefaPrecoLi } from './agendadorPreco';
import type { ResultadoPrecoLi } from './processarPreco';

/** The WARNING of a progress write that failed: nothing else changes. */
export const LINHA_ANDAMENTO_NAO_SALVO_LI =
  '[loja-integrada/preco] andamento da atualização de preços não salvo';

/** How much of the conta's digest the ids carry, in hex characters. */
const HEX_DA_CONTA = 16;

const hashDaConta = (contaId: string): string => sha256Hex(contaId).slice(0, HEX_DA_CONTA);

/**
 * The id `idExecucaoPrecoLi` builds. Spelled out because the builder's module reaches the valves,
 * which the status route's closure may not; `andamentoPrecoLi.test.ts` reads back what it builds.
 */
const EXECUCAO_PRECO_REGEX = /^estoque-reconcile-preco-(\d{13})-([bn])-([0-9a-f]{16})$/;

/**
 * What an "Atualizar preços" run's id says (`idExecucaoPrecoLi`): the minute of the click and the
 * lowering choice — `null` for any other id, or for one that names another conta.
 */
export function lerIdExecucaoPrecoLi(
  execucaoId: string,
  contaId: string,
): { readonly pedidoEmMs: number; readonly permitirBaixar: boolean } | null {
  const m = EXECUCAO_PRECO_REGEX.exec(execucaoId);
  if (m === null || m[3] !== hashDaConta(contaId)) return null;
  return { pedidoEmMs: Number(m[1]), permitirBaixar: m[2] === 'b' };
}

/** Whether `texto` has the shape of an "Atualizar preços" run id, whatever its conta. */
export function ehIdExecucaoPrecoLi(texto: string): boolean {
  return EXECUCAO_PRECO_REGEX.test(texto);
}

/* ------------------------------ the progress ------------------------------ */

/** The fields a writer adds to the ones every write carries. */
export type CamposAndamentoPrecoLi = Partial<
  Omit<AtualizacaoPrecoLiDoc, 'contaId' | 'permitirBaixar' | 'pedidoEmMs' | 'expiraEm'>
>;

/** One merge-`set` of the progress document. */
export interface EscritaAndamentoPrecoLi {
  readonly ref: DocumentReference;
  readonly dados: Readonly<Record<string, unknown>>;
}

/**
 * The merge a writer makes, validated; `null` when the id is not this conta's "Atualizar preços" run
 * (a task built by hand: nothing to show, nothing to write).
 */
export function escritaDoAndamentoPrecoLi(
  db: Firestore,
  pedido: { readonly execucaoId: string; readonly contaId: string },
  campos: CamposAndamentoPrecoLi,
  agoraMs: number,
): EscritaAndamentoPrecoLi | null {
  const doId = lerIdExecucaoPrecoLi(pedido.execucaoId, pedido.contaId);
  if (doId === null) return null;
  return {
    ref: atualizacaoPrecoLojaIntegradaCollection.docRef(db, {}, pedido.execucaoId),
    dados: atualizacaoPrecoLojaIntegradaCollection.parseMerge({
      contaId: pedido.contaId,
      ...doId,
      ...campos,
      expiraEm: expiraEmApos(agoraMs, RETENCAO_ATUALIZACAO_PRECO_LI_DIAS),
    }),
  };
}

/**
 * One progress write on its own, CONTAINED (module header): a Firestore or schema failure is one
 * WARNING. For the writers with no batch to ride: the route, the take, a drop, a release.
 */
export async function anotarAtualizacaoPrecoLi(
  db: Firestore,
  pedido: { readonly execucaoId: string; readonly contaId: string },
  campos: CamposAndamentoPrecoLi,
  deps: {
    readonly agoraMs: number;
    /** The caller's WARNING writer. */
    readonly avisar: (msg: string, campos: Record<string, string | number>) => void;
  },
): Promise<void> {
  try {
    const escrita = escritaDoAndamentoPrecoLi(db, pedido, campos, deps.agoraMs);
    if (escrita !== null) await escrita.ref.set({ ...escrita.dados }, { merge: true });
  } catch (err) {
    if (!isGrpcStatusError(err) && !(err instanceof ZodError)) throw err;
    deps.avisar(LINHA_ANDAMENTO_NAO_SALVO_LI, {
      ...pedido,
      erro: err instanceof ZodError ? 'ZodError' : err.code,
    });
  }
}

/* -------------------------------- the count ------------------------------- */

/** The counter of the sends of `contaId` queued by the run of window `janela` (module header). */
export function chaveContagemEnvioPrecoLi(p: {
  readonly contaId: string;
  readonly janela: number;
}): string {
  return `${String(p.janela)}-${hashDaConta(p.contaId)}`;
}

/** How a send that ANSWERED is counted. Exhaustive: a new kind does not compile until it is placed. */
export function desfechoDoEnvioPrecoLi(r: ResultadoPrecoLi): DesfechoEnvioAtualizacaoLi {
  switch (r.kind) {
    case 'escrito':
    case 'escrito-lote':
      return DESFECHO_ENVIO_ATUALIZACAO_LI.enviados;
    case 'refletido':
      return DESFECHO_ENVIO_ATUALIZACAO_LI.iguais;
    case 'nao-baixado':
      return DESFECHO_ENVIO_ATUALIZACAO_LI.naoBaixados;
    case 'variacao-suspeita':
      return DESFECHO_ENVIO_ATUALIZACAO_LI.variacaoSuspeita;
    case 'pulado':
    case 'nao-enviado':
      return DESFECHO_ENVIO_ATUALIZACAO_LI.pulados;
    case 'payload-invalido':
    case 'desligado':
    case 'forma-invalida':
    case 'variacao-invalida':
    case 'descartado':
    case 'recusado':
      return DESFECHO_ENVIO_ATUALIZACAO_LI.falhas;
  }
}

/** Save and count one send's FINAL outcome (module header). A Firestore failure rejects as thrown. */
export async function contarEnvioDaAtualizacaoPrecoLi(
  db: Firestore,
  tarefa: TarefaPrecoLi,
  resultado: Omit<ResultadoPrecoLiDoc, 'atualizadoEmMs' | 'expiraEm' | 'contaId' | 'produtoId'>,
  desfecho: DesfechoEnvioAtualizacaoLi,
  deps: { readonly agoraMs: number; readonly increment: (by: number) => unknown },
): Promise<'contado' | 'ja-contado'> {
  const { agoraMs } = deps;
  const { contaId, produtoId, janela } = tarefa;
  const lote = db.batch();
  lote.create(
    resultadoPrecoLojaIntegradaCollection.docRef(db, {}, idDaTarefaPrecoLi(tarefa)),
    resultadoPrecoLiSchema.parse({
      ...resultado,
      contaId,
      produtoId,
      atualizadoEmMs: agoraMs,
      expiraEm: expiraEmApos(agoraMs, RETENCAO_RESULTADO_PRECO_LI_DIAS),
    }),
  );
  lote.set(
    contagemEnvioPrecoLojaIntegradaCollection.docRef(
      db,
      {},
      chaveContagemEnvioPrecoLi({ contaId, janela }),
    ),
    {
      ...contagemEnvioPrecoLojaIntegradaCollection.parseMerge({
        contaId,
        atualizadaEmMs: agoraMs,
        expiraEm: expiraEmApos(agoraMs, RETENCAO_ATUALIZACAO_PRECO_LI_DIAS),
      }),
      [desfecho]: deps.increment(1),
    },
    { merge: true },
  );
  try {
    await lote.commit();
    return 'contado';
  } catch (err) {
    if (!isAlreadyExists(err)) throw err;
    return 'ja-contado';
  }
}
