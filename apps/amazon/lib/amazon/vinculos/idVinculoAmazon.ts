/**
 * The document id of a link doc this app creates (master plan step 9): ONE id per (conta, seller
 * SKU), so a retry after a crash, a double click and two operators linking the same SKU at once
 * all land on the SAME `produtos/<unit>/prodAmazon/<id>` under one unit (root rule 7, tier 0:
 * the race is made impossible, `.create()` answers `ALREADY_EXISTS` to the loser).
 *
 * ## The preimage, `<contaId>|<sku>`
 *
 * `|` lies outside the conta-id grammar (`core/idConta.ts`), and the SKU comes LAST, so no two
 * (conta, SKU) pairs share a preimage, whatever the SKU holds (a `|` included). The SKU is
 * hashed as its EXACT bytes: never trimmed, never case-folded (a seller SKU is the seller's own
 * identifier, and `' X'` is another listing than `'X'`). The spelling is load-bearing: a
 * reformat re-homes every link minted before it, so the test pins the digest.
 *
 * Only `apps/amazon` computes it; the web never does. A link doc this app did not create keeps
 * whatever id it has: the stock task after a link (`vinculoManual.ts`) compares a found link's
 * id with this one to tell its own links apart.
 *
 * PURE: no Firestore, no clock, no network.
 */
import { sha256Hex } from '@delfrance/data/admin';

import { idDeContaValido } from '../core/idConta';

/** The separator of the preimage: outside the conta-id grammar (module header). */
const SEPARADOR = '|';

/**
 * The link doc id for `sku` on conta `contaId`: the SHA-256 hex of `<contaId>|<sku>` (module
 * header). A `RangeError` for a conta id outside the grammar (a `|` would make the preimage
 * ambiguous) or an empty SKU.
 */
export function idVinculoAmazon(contaId: string, sku: string): string {
  if (!idDeContaValido(contaId)) {
    throw new RangeError('[amazon/vinculos] o id da conta não segue a gramática');
  }
  if (sku === '') throw new RangeError('[amazon/vinculos] o SKU do vínculo está vazio');
  return sha256Hex(`${contaId}${SEPARADOR}${sku}`);
}
