/**
 * The PRICE queue's bulk stagger slot (master plan step 13, PR 13-f3):
 * `reconcileEstoqueLojaIntegrada/slot-preco.proximoSlotMs`, the next free instant at which a BULK
 * price send may be scheduled. A SECOND document beside the stock slot (`atual`), so a price drain
 * never moves the stock slot and the reverse (the schema's own docblock, "The price slot").
 *
 * ## The writer
 *
 * The stock slot's own writer (`estoque/slotEstoqueLi.ts`), naming this document and the price
 * interval: tier 1, advance-only, its read MASKED to `proximoSlotMs`, `create` when the document is
 * absent and otherwise `update` under that read's `updateTime`, a 9 or a 6 re-read and re-derived
 * (at most three attempts, then `LiSlotEstoqueEmConflitoError`), a write that landed and lost only
 * its reply recognised. Its floor, its 29-day schedule limit and its 12 h horizon cut are the stock
 * slot's constants. Its ONLY writer today is the reconcile's price queue phase
 * (`estoque/reconcile/filaPrecoReconcile.ts`: the nightly runs and the "Atualizar preços" ones),
 * one reservation per batch. The other sends (the trigger's, a `deriva` follow-up, the operator's
 * push) are never slotted.
 *
 * ## The interval
 *
 * {@link INTERVALO_SLOT_PRECO_LOTE_LI_MS} = ONE bulk price run — two pacer intervals, then the
 * deciding GET and the PUT at the stock slot's per-call budget each, no read-back for a bulk send —
 * plus {@link MARGEM_SLOT_PRECO_LI_MS}: 2 × 2 s + 2 × 1 s + 2 s = 8 s. So an event run normally
 * waits behind at most one bulk run. A LITERAL, pinned against the pacer in `slotPrecoLi.test.ts`
 * (never the pacer imported here: the no-call rosters of `estrutura.test.ts`). The owner's decided
 * figure; the staging measurement of a run's duration retunes it.
 *
 * ## The drain
 *
 * A stored instant in the future means a bulk price drain is under way: the nightly queue phase
 * reads it once per run ({@link lerSlotPrecoLi}) and, while it lasts, enqueues no nightly price
 * but for a conta re-pointed since its previous price end (PR 13-f4, `filaPrecoReconcile.ts`). The
 * "Atualizar preços" route reads it too (`atualizacaoPrecoLi.ts`, PR 13-g).
 *
 * Next-free, `db` a parameter. No transaction (the inventory guard greps for the API's name, so it
 * is never written here).
 */
import type { Firestore } from 'firebase-admin/firestore';
import { ID_SLOT_PRECO_RECONCILE_LI } from '@delfrance/schemas';

import {
  type ReservaGravadaLi,
  lerProximoSlotLi,
  reservarSlotGlobalEstoqueLi,
} from '../estoque/slotEstoqueLi';

/** The margin added to one bulk price run on the slot, in ms (module header, "The interval"). */
export const MARGEM_SLOT_PRECO_LI_MS = 2_000;

/**
 * The spacing of two bulk price sends on the slot, in ms: two pacer intervals, the deciding GET
 * and the PUT, plus the margin (module header, "The interval"). A literal, pinned in the test.
 */
export const INTERVALO_SLOT_PRECO_LOTE_LI_MS = 8_000;

/**
 * Reserve `quantidade` bulk price sends on the price slot and write its advance (module header,
 * "The writer"): the stock writer on `slot-preco` at {@link INTERVALO_SLOT_PRECO_LOTE_LI_MS}.
 * Rejects as that writer does.
 */
export function reservarSlotPrecoLi(
  db: Firestore,
  args: {
    readonly quantidade: number;
    /** Read AFTER each read of the slot, never before. */
    readonly agoraMs: () => number;
    /** The horizon cut; absent = none. */
    readonly ateHorizonteMs?: number;
  },
): Promise<ReservaGravadaLi> {
  return reservarSlotGlobalEstoqueLi(db, {
    quantidade: args.quantidade,
    agoraMs: args.agoraMs,
    ...(args.ateHorizonteMs === undefined ? {} : { ateHorizonteMs: args.ateHorizonteMs }),
    documentoId: ID_SLOT_PRECO_RECONCILE_LI,
    intervaloMs: INTERVALO_SLOT_PRECO_LOTE_LI_MS,
  });
}

/**
 * The price slot's stored instant (module header, "The drain"): ONE masked read, `null` when
 * absent or not a valid instant (fail open). Writes nothing.
 */
export function lerSlotPrecoLi(db: Firestore): Promise<number | null> {
  return lerProximoSlotLi(db, ID_SLOT_PRECO_RECONCILE_LI);
}
