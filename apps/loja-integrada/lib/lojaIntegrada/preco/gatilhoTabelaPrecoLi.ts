/**
 * The TABELA arm of the conta trigger (`functions/src/onIntegracaoLojaIntegradaChanged.ts`; master
 * plan step 13, PR 13-f4): when an active Loja Integrada conta with a depósito is re-pointed at
 * other price tabelas, every one of its store prices may now be wrong, so ONE full reconcile run is
 * enqueued at once instead of waiting for the night. It reads NOTHING and calls no Loja Integrada
 * endpoint: the decision is the event payload's, the valve the environment's, and the one effect a
 * named enqueue on the reads queue (`estoque/reconcile/agendadorReconcile.ts`).
 *
 * ## When it fires ({@link mudouTabelaDaContaLi}, pure — zero reads)
 *
 * Both sides of the write exist and are Loja Integrada contas (`tipo` 3), the conta is not inactive
 * after it, it HAS a depósito after it (a conta without one is outside every run), and its tabelas
 * AFTER — read by the shared reader (`tabelasDaContaLi`, either stored form) and FOLDED as a run
 * folds them (`tabelasDobradasLi`, `tabelasLi.ts`: the promotional one `null` when it names the
 * normal one again) — name a normal tabela, and are not the folded pair before:
 *
 *  - fires: `N1 → N2`; none → `N` (a conta never priced has no previous price end, so on a drain
 *    night under `on` its run drains it and the next nightly prices it); a promo added, removed or
 *    replaced (`{ N, null }` → `{ N, P }`, `{ N, P }` → `{ N, null }`, `{ N, P }` → `{ N, Q }`);
 *    an inactive conta made active with other tabelas;
 *  - ⚠️ does NOT fire: a CREATE (the nightly run prices a new conta); a delete;
 *    `documents/listaDePrecos/N → listaDePrecos/N` (one tabela, two spellings); `{ N, null }` →
 *    `{ N, N }` (the same pricing); `N → none` (nothing to price); a malformed ref (it names no
 *    tabela); another channel's conta; a conta without a depósito after the write; a write that
 *    moves no tabela (a rename, an `ativo` flip).
 *
 * ## What it does ({@link agendarReconcileDaTabelaLi})
 *
 *  1. A write that also moves the DEPÓSITO is the depósito arm's alone
 *     (`estoque/reconcile/gatilhoDepositoLi.ts`): its full run carries the price arm whenever the
 *     price valve is set, and fixes the tabelas current at its take. So the two arms never both
 *     enqueue for one write.
 *  2. The PRICE arm's valve alone: `LOJA_INTEGRADA_MODO_PRECO` `off` (unset, blank, a typo — the
 *     valve's own registration line for a typo), or the price setting unreadable
 *     (`LOJA_INTEGRADA_PRECO_PROMO_LIMPO`, which every take and slice already reports) ⇒ nothing:
 *     no take would carry price, and a re-point changes nothing a stock-only run sends. `dry-run`
 *     and `on` alike: the run decides itself what a dry-run means.
 *  3. ONE task, seq 0, at once: run `estoque-reconcile-tabela-<µs>`, the µs of the AFTER side's
 *     update time (the app's one conversion module) — so an Eventarc redelivery of the same write
 *     names the same task (an answered already-exists is success), and two re-points are two
 *     runs. The closed sweep-only valve is ONE WARNING; any other failure — a transient Cloud
 *     Tasks one included — is RETHROWN (the trigger runs under `retry: true`, and the name keeps a
 *     retry idempotent).
 *
 * ## A re-point that lands while a run holds the lease
 *
 * The new run's first slice meets the running chain and is refused (`ocupado`). The running chain
 * catches it itself while it carries price (a chain taken before the price valve or its forma was
 * set carries none: an arm is never added mid-run, so that re-point waits for the next nightly):
 * under the exact `on` its price queue phase drops the conta's candidates (`tabela-mudou`) and
 * records the stamp, and at `dry-run` or `on` the slice that releases checks the contas' tabelas
 * once more (`revisaoDeTabelaNaLiberacaoLi`, `contasPrecoReconcile.ts`) and, after the release,
 * enqueues ONE `estoque-reconcile-retabela-<µs>` — unless a depósito re-run is due, which wins.
 *
 * Never logged: a tabela id, the depósito, the conta's name — ids of the conta and the run only.
 * Next-free, no `db`: nothing here touches Firestore. ⚠️ Never import the reconcile's
 * `contasPrecoReconcile.ts` here: it lists the contas through `core/contas.ts`, which loads the
 * credential store; the folds come from `tabelasLi.ts`.
 */
import {
  INTEGRACAO_TIPO,
  TIPO_TAREFA_RECONCILE_ESTOQUE_LI,
  depositoDaContaLi,
} from '@delfrance/schemas';

import { relogioDoDocumentoUs } from '../avisos/avisos';
import {
  type AmbienteLi,
  FLUXO_LI,
  MODO_LI,
  lerValvula,
  registrarValvulaLi,
} from '../core/valvulas';
import {
  type AgendadorReconcileEstoqueLi,
  LiTarefasDesligadasError,
} from '../estoque/reconcile/agendadorReconcile';
import { mudouDepositoDaContaLi } from '../estoque/reconcile/gatilhoDepositoLi';
import { lerFormaPromoLimpaLi } from './configPrecoLi';
import { mesmasTabelasPrecoLi, tabelasDaContaLi, tabelasDobradasLi } from './tabelasLi';

const TAG = '[loja-integrada/preco] reconcile da tabela';

/** The id of the run a tabela re-point asks for (module header, step 3). */
export function idExecucaoDaTabelaLi(versaoUs: number): string {
  return `estoque-reconcile-tabela-${String(versaoUs)}`;
}

/**
 * Whether this write re-points an active Loja Integrada conta WITH a depósito at other folded
 * tabelas (module header, "When it fires"). Pure.
 */
export function mudouTabelaDaContaLi(
  before: Readonly<Record<string, unknown>> | null,
  after: Readonly<Record<string, unknown>> | null,
): boolean {
  if (before === null || after === null) return false;
  if (before.tipo !== INTEGRACAO_TIPO.lojaIntegrada) return false;
  if (after.tipo !== INTEGRACAO_TIPO.lojaIntegrada) return false;
  if (after.ativo === false) return false;
  if (depositoDaContaLi(after) === null) return false;
  const depois = tabelasDobradasLi(tabelasDaContaLi(after));
  if (depois === null) return false;
  const antes = tabelasDobradasLi(tabelasDaContaLi(before));
  return antes === null || !mesmasTabelasPrecoLi(antes, depois);
}

/** What the arm did. */
export type ResultadoReconcileDaTabelaLi =
  | { readonly kind: 'ignorado' }
  | { readonly kind: 'desligado' }
  | { readonly kind: 'tarefas-desligadas'; readonly execucaoId: string }
  | { readonly kind: 'enfileirado'; readonly execucaoId: string };

/** The arm (module header). The same arguments as `agendarReconcileDoDepositoLi`. */
export async function agendarReconcileDaTabelaLi(args: {
  readonly integracaoId: string;
  readonly before: Readonly<Record<string, unknown>> | null;
  readonly after: Readonly<Record<string, unknown>> | null;
  /** The AFTER side's commit stamp; absent ⇒ nothing (no deterministic name). */
  readonly atualizadoEm: { readonly seconds: number; readonly nanoseconds: number } | undefined;
  readonly ambiente: AmbienteLi;
  /** The reads-queue producer ROOT, built only when the enqueue is due. */
  readonly agendador: () => AgendadorReconcileEstoqueLi;
  readonly logger: {
    info(msg: string, meta?: Record<string, unknown>): void;
    warn(msg: string, meta?: Record<string, unknown>): void;
  };
}): Promise<ResultadoReconcileDaTabelaLi> {
  if (!mudouTabelaDaContaLi(args.before, args.after) || args.atualizadoEm === undefined) {
    return { kind: 'ignorado' };
  }
  // 1. A write that moves the depósito too is the depósito arm's alone (module header).
  if (mudouDepositoDaContaLi(args.before, args.after)) return { kind: 'ignorado' };
  // 2. The price arm's valve alone (module header).
  const valvula = lerValvula(FLUXO_LI.preco, args.ambiente);
  if (valvula.modo === MODO_LI.off || lerFormaPromoLimpaLi(args.ambiente) === null) {
    if (!valvula.modoReconhecido) registrarValvulaLi(valvula, { conta: args.integracaoId });
    return { kind: 'desligado' };
  }
  // 3. ONE named task (module header).
  const execucaoId = idExecucaoDaTabelaLi(relogioDoDocumentoUs(args.atualizadoEm));
  const meta = { integracaoId: args.integracaoId, execucaoId };
  try {
    await args
      .agendador()
      .enfileirar({ tipo: TIPO_TAREFA_RECONCILE_ESTOQUE_LI, execucaoId, seq: 0 }, { atrasoS: 0 });
  } catch (err) {
    if (!(err instanceof LiTarefasDesligadasError)) throw err;
    args.logger.warn(`${TAG} — tarefas desligadas, nada enfileirado`, meta);
    return { kind: 'tarefas-desligadas', execucaoId };
  }
  args.logger.info(`${TAG} — execução completa enfileirada`, meta);
  return { kind: 'enfileirado', execucaoId };
}
