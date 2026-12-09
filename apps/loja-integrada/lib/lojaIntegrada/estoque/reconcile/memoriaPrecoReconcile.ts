/**
 * The daily reconcile's NON-CONVERGENCE MEMORY rewrite (master plan step 13, PR 13-f3), PURE: no
 * I/O, no clock. The memory is the conta root's `enviadosPreco` (`sincPrecoLojaIntegrada.ts`), one
 * row `{ i, h, n }` per store id: `h` the key of the send a run enqueued, `n` on how many
 * consecutive runs that SAME key was enqueued. The queue phase (`filaPrecoReconcile.ts`) decides
 * with it and rewrites it; this module is every rule it applies, so each is tested on its own.
 *
 * ## Held as non-converging ({@link naoConvergePrecoLi})
 *
 * A candidate whose key `h` equals its row's, with `n` at least
 * {@link ENVIOS_ATE_NAO_CONVERGIR_PRECO_LI}, was enqueued on each of the last two runs and the store
 * still shows the same value: it is HELD — kept out of the queue, its row kept unchanged — until
 * the target or the store value changes, which changes the key. Equal (⇒ held): the same `h` with
 * `n` 2 or 3. Distinct: `n` 1; an `h` that differs in one digit; no row.
 *
 * ## The memory at the queue phase's start ({@link memoriaNoInicioDaFilaPrecoLi})
 *
 * The schema's contract, read literally. One row per id, sorted by numeric id, made of:
 *
 *  - every `mantidos` row, unchanged (the ids the store read asked and could not evaluate);
 *  - every HELD id's row, unchanged;
 *  - every PENDING candidate's row as read, unchanged — so its batch can count `n`;
 *  - when the conta's store read did NOT finish, every row of an id PAST this run's cursor
 *    ({@link aposOCursorPrecoLi}; no cursor of this run ⇒ every row: a read that never started keeps
 *    the memory whole).
 *
 * Every other row is dropped: an id evaluated and neither enqueued nor held (reflected, a refused
 * lowering, deferred in transit, or taken out by the mass gate, a drain, the conta's revision, the
 * canary, a valve not exactly `on`), an id the read did not ask (held in the ERP, with no target, in
 * a bucket of another run, no longer valid, unlinked) — and a candidate the store read's byte cap
 * DROPPED: it has no `mantidos` row, so its row is not kept and its count restarts (the schema's
 * contract taken literally).
 *
 * ⚠️ `n` counts consecutive runs AT THE SAME TABELAS (PR 13-f4). A conta re-pointed since its
 * previous price end is handed an EMPTY memory and no `mantidos` — the contract applied to a
 * memory read as empty, as an unreadable one is (`filaPrecoReconcile.ts`, step 3): its rows count
 * sends enqueued at the old tabelas, which the send run drops once the conta is re-pointed
 * (`tabela-mudou`), so counting them could hold a key no send ever reached (two re-points inside
 * one slot tail). The price: a store that keeps refusing is held at most two sends later.
 *
 * ## After one batch ({@link memoriaAposLotePrecoLi})
 *
 * An enqueued id's row becomes {@link linhaEnfileiradaPrecoLi} of its CURRENT row: `n + 1` on the
 * same key, else `1`. A row that left the list without an enqueue (refused by the strict parse,
 * deferred past the horizon, the slot exhausted, the valve changed, the tasks valve closed, the
 * queue's last attempt) is dropped. So once the conta's list is drained the memory is exactly the
 * schema's set: the rows of the candidates enqueued or held, `mantidos`, and the rows past the
 * cursor of an unfinished read.
 *
 * Residuals: a run abandoned mid-queue (the lease lost, a crash, a last-attempt release) leaves
 * the OLD rows of the candidates it had not reached, so the next run counts from them as if it had
 * not existed; a drain night or a `dry-run` night restarts the counts of its candidates (no send
 * that night, so the runs are not consecutive). ⚠️ A drained run is not only a night's: a same-day
 * RE-RUN meets the nightly's own sends still ahead on `slot-preco` — the depósito re-run the release
 * enqueues at once, a depósito-arm run, a tabela-arm or `retabela` run, an "Atualizar preços" run
 * for every conta but its own — and drains (a conta re-pointed since its previous end is not
 * drained, PR 13-f4: `filaPrecoReconcile.ts`, step 4, and its memory reads as empty, above). The
 * nightly DID
 * send, and the candidates it sent are candidates again (the store has not changed yet), but the
 * re-run holds none pending, so it drops their rows: the next nightly counts
 * `n: 1` again, consecutive with the one that sent, and a key is never held while such re-runs
 * recur. The schema's contract read literally; keeping a drained run's candidates' rows unchanged,
 * as the held rows are, would amend that contract's text, not its shape.
 *
 * ## Equality of two memories ({@link mesmaMemoriaPrecoLi})
 *
 * EXACT: the same length and, at each index, the same `i`, `h` and `n`. Nothing is normalised (no
 * fold): equal ⇒ the same rows in the same order; distinct ⇒ `n` 1 against 2, or two rows swapped.
 */
import {
  type EnviadoPrecoLi,
  type ReconcileContaPrecoLi,
  baldeSnapshotEstoqueLi,
} from '@delfrance/schemas';

import { compararIdLi } from '../planoEstoqueLi';

/** A key enqueued on this many consecutive runs, met again, is held (module header). */
export const ENVIOS_ATE_NAO_CONVERGIR_PRECO_LI = 2;

/** Whether a candidate of key `h` is held as non-converging by its row (module header). Pure. */
export function naoConvergePrecoLi(linha: EnviadoPrecoLi | undefined, h: string): boolean {
  return linha !== undefined && linha.h === h && linha.n >= ENVIOS_ATE_NAO_CONVERGIR_PRECO_LI;
}

/** The row an enqueued candidate leaves (module header, "After one batch"). Pure. */
export function linhaEnfileiradaPrecoLi(
  antiga: EnviadoPrecoLi | undefined,
  c: { readonly i: string; readonly h: string },
): EnviadoPrecoLi {
  return { i: c.i, h: c.h, n: antiga !== undefined && antiga.h === c.h ? antiga.n + 1 : 1 };
}

/**
 * Whether store id `i` lies past THIS run's cursor (module header): no cursor ⇒ every id; the read
 * done (bucket 32) ⇒ none; a later bucket ⇒ past; the cursor's bucket ⇒ past when nothing of it is
 * settled yet (`apos` `null`) or `i` comes after `apos` by NUMERIC value (`'9'` before `'10'`).
 * Throws `RangeError` for a non-canonical id (a bug: every row is schema-checked).
 */
export function aposOCursorPrecoLi(i: string, cursor: ReconcileContaPrecoLi | null): boolean {
  if (cursor === null) return true;
  const id = baldeSnapshotEstoqueLi(i);
  if (id === null) throw new RangeError('memória de preço: id fora da forma canônica');
  const balde = Number(id);
  if (balde !== cursor.balde) return balde > cursor.balde;
  return cursor.apos === null || compararIdLi(i, cursor.apos) > 0;
}

/** The rows of `m`, one per id, sorted by numeric id. */
function ordenadas(m: ReadonlyMap<string, EnviadoPrecoLi>): EnviadoPrecoLi[] {
  return [...m.values()].sort((a, b) => compararIdLi(a.i, b.i));
}

/** The memory at the queue phase's start (module header). Pure. */
export function memoriaNoInicioDaFilaPrecoLi(args: {
  /** The memory as read (an unreadable one: empty, the caller's). */
  readonly memoria: ReadonlyMap<string, EnviadoPrecoLi>;
  readonly mantidos: readonly EnviadoPrecoLi[];
  /** The HELD non-converging ids. */
  readonly retidos: readonly string[];
  /** The rows left to enqueue after the start. */
  readonly pendentes: readonly string[];
  /** THIS run's cursor, else `null`. */
  readonly cursor: ReconcileContaPrecoLi | null;
  readonly leituraCompleta: boolean;
}): EnviadoPrecoLi[] {
  const saida = new Map<string, EnviadoPrecoLi>();
  const manter = (linha: EnviadoPrecoLi | undefined): void => {
    if (linha !== undefined && !saida.has(linha.i)) saida.set(linha.i, linha);
  };
  for (const linha of args.mantidos) manter(linha);
  for (const i of args.retidos) manter(args.memoria.get(i));
  for (const i of args.pendentes) manter(args.memoria.get(i));
  if (!args.leituraCompleta) {
    for (const linha of args.memoria.values()) {
      if (aposOCursorPrecoLi(linha.i, args.cursor)) manter(linha);
    }
  }
  return ordenadas(saida);
}

/** The memory after one batch (module header, "After one batch"). Pure. */
export function memoriaAposLotePrecoLi(
  memoria: ReadonlyMap<string, EnviadoPrecoLi>,
  args: {
    readonly enfileirados: readonly { readonly i: string; readonly h: string }[];
    /** Left the list without being enqueued. */
    readonly sairam: readonly string[];
  },
): EnviadoPrecoLi[] {
  const saida = new Map(memoria);
  for (const c of args.enfileirados) saida.set(c.i, linhaEnfileiradaPrecoLi(memoria.get(c.i), c));
  for (const i of args.sairam) saida.delete(i);
  return ordenadas(saida);
}

/** Exact equality of two row arrays (module header, "Equality of two memories"). Pure. */
export function mesmaMemoriaPrecoLi(
  a: readonly EnviadoPrecoLi[],
  b: readonly EnviadoPrecoLi[],
): boolean {
  if (a.length !== b.length) return false;
  return a.every((x, k) => {
    const y = b[k];
    return y !== undefined && x.i === y.i && x.h === y.h && x.n === y.n;
  });
}
