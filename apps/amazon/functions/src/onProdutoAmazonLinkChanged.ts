import { onDocumentWritten } from 'firebase-functions/v2/firestore';
import { produtoAmazon } from '@delfrance/schemas';

import {
  adicionarContaAmazon,
  lerTitularAmazon,
  planejarMudancaDeLinkAmazon,
  raizDoTitularAmazon,
  removerContaAmazonSeOrfa,
  removerContaDaRaizAmazonSeOrfa,
} from '../../lib/amazon/ancora/integracoesComProdutoAmazon';
import { LOGGER_STDOUT_AMAZON, registrarEventoAmazon } from '../../lib/amazon/core/log';
import { encerrarProblemaDoLinkAmazon } from '../../lib/amazon/problemas/encerrarProblema';
import { getDb } from './lib/admin';

/**
 * The anchor trigger of the Amazon channel (master plan step 9b) — the codebase's THIRD Firestore
 * trigger. It keeps the Amazon half of `produtos.integracoesComProduto` (bare conta ids) in step
 * with the link documents `produtos/{produtoId}/prodAmazon/{linkId}`, through the channel-neutral
 * core `@delfrance/data/admin/produtos`. All the logic is the app's ONE binding,
 * `lib/amazon/ancora/integracoesComProdutoAmazon.ts`, whose header says what counts, for which
 * produtos and why the remove reads more than the add; this file only decides from the payload,
 * reads the holder once and calls the binding in order.
 *
 * Why it exists: no Amazon backend reads the array (the stock and price flows find a SKU through
 * the link partition), but the web does — the `/produtos` badge and filter, and the per-produto
 * push, which calls a conta only when a selected produto's array names it. A root stands for its
 * family: a link on a variation child also lists its conta on the child's root, which is what the
 * manual routes reach for a selected root.
 *
 * Built ahead of the listings discussion (master plan D18) with defaults that are safe without
 * it: what counts, which produtos get the conta and the log line's fields each err to the visible,
 * over-inclusive side. An import fires no trigger: the migrated arrays are the window census's
 * (W11). A link written before its produto document is never anchored: nothing fires again for it,
 * so its add logs `escrito: false` at WARNING, which makes it findable.
 *
 * ---- The decision comes from the payload, BEFORE `getDb()` ----
 * Every step-12/13 outcome write-back lands on a link document, thousands a day once those flows
 * send. None of them moves the conta ref or the `sku`, so the plan is empty and the handler
 * returns with ZERO reads and ZERO writes; so does any status field, and a conta ref rewritten
 * between its equal forms. `produtoId` comes from the PATH, never from a field; the anchor
 * never reads the link's own id (link ids come in more than one shape, and the form of new ones
 * is step 9's).
 *
 * ---- The listing's row in `problemasAnuncio` ----
 * A link that stops naming its SKU (deleted, or re-pointed) closes that SKU's row, because the
 * daily read that fills those rows never sees an unlinked SKU again. It too decides from the
 * payload, before `getDb()`. It is the one arm that reads the link id, to compare it with the row's.
 *
 * ---- Rule 7 ----
 * On a non-empty plan, ONE masked read of the holder (`paiId`), outside any guarded write: a
 * produto never changes its parent, so that pointer is a fact, not a decision predicate. No
 * document ⇒ nothing is written (an add would find no produto, a remove nothing to remove). The
 * adds run first, tier 0 (`arrayUnion`, on the holder and then a child's root); then the checks,
 * tier 1, each inside the core's inventoried guarded write, re-derived from what the binding's
 * closure reads there (a root's check reads its whole family, bounded). This app spells no
 * multi-document atomic write (`lib/amazon/estrutura.test.ts`), so the transaction inventory gains
 * no row. A delivery that dies between the adds and the checks leaves the over-inclusive state,
 * and the redelivery finishes the job.
 *
 * ---- Options ----
 * ⚠️ `database` is the repo's NAMED `default` database, never the `(default)` sentinel: a trigger
 * bound to `(default)` deploys fine and never fires. `build.mjs` defines the id at build time,
 * exactly as for the conta trigger, whose docblock says what the define does and does not cover;
 * `index.test.ts` pins the analysed binding to exactly `'default'`.
 *
 * `retry: true` → Eventarc at-least-once, for transient Firestore failures. A redelivery replays
 * the ORIGINAL before/after and re-runs the whole body: the add is a union, and every remove
 * re-derives from what is stored NOW. ⚠️ The add reads nothing, so an add handled AFTER its link's
 * close (Eventarc guarantees no order) lists a conta with no counting link, and nothing removes it:
 * the fast path ignores every later write to a link that no longer counts. Accepted, as in every
 * other channel's trigger: it is the over-inclusive direction, one call that finds nothing to send.
 *
 * No `region:` — `options.ts` sets it globally (`index.ts` imports it first). NO `secrets:` — this
 * trigger never calls Amazon (D11), and a needless binding is one more Secret Manager grant that
 * can fail the deploy. It stands outside the read switch, which gates calls, and it makes none. No
 * memory or timeout of its own.
 *
 * No `try`/`catch` (root rule 6): the core narrows NOT_FOUND, and every other failure reaches the
 * Eventarc retry with no line for that arm.
 *
 * LOGS — ONE line per arm and produto written, through the app's ONE logger
 * (`LOGGER_STDOUT_AMAZON`, evento `ancora`): `acao` (`add` | `check`), `alvo` (`proprio`, the
 * holder; `raiz`, a child's root), `produtoId` (the produto written), the boolean outcome, and the
 * conta in the envelope. Never the link id, a SKU, an ASIN or a name. WARNING exactly when an add
 * answers `escrito: false`; INFO otherwise.
 *
 * No loop: it writes ONE key on `produtos`, which is not a link document, `integracoesComProduto`
 * is in `onProdutoChanged`'s `PRODUTO_HISTORY_IGNORE_FIELDS`, and this codebase has no `produtos`
 * trigger.
 */
export const onProdutoAmazonLinkChanged = onDocumentWritten(
  {
    // The meta, never a literal: `produtos/{produtoId}/prodAmazon`. A guessed leaf spelling
    // matches a collection nothing writes — silently.
    document: `${produtoAmazon.meta.collectionPath}/{linkId}`,
    database: process.env.FIREBASE_DATABASE_ID ?? 'default',
    retry: true,
    // ⚠️ No `region:` (options.ts), no `secrets:` (no Amazon call, D11), no memory/timeout.
  },
  async (event) => {
    // The middle `{produtoId}` wildcard sits inside the meta-derived prefix, so its type is not
    // inferred into `event.params`; it is present at runtime.
    const { produtoId, linkId } = event.params as { produtoId: string; linkId: string };
    const antes = event.data?.before.exists
      ? (event.data.before.data() as Record<string, unknown>)
      : null;
    const depois = event.data?.after.exists
      ? (event.data.after.data() as Record<string, unknown>)
      : null;

    await encerrarProblemaDoLinkAmazon(getDb, linkId, antes, depois, Date.now());

    const plano = planejarMudancaDeLinkAmazon(antes, depois);
    if (plano.add.length === 0 && plano.check.length === 0) return; // 0 reads, 0 writes

    const db = getDb();
    const titular = await lerTitularAmazon(db, produtoId); // ONE masked read
    if (titular === null) {
      // No document: nothing to add to, nothing to remove from.
      for (const conta of plano.add) {
        registrar('add', 'proprio', produtoId, { escrito: false }, conta);
      }
      for (const conta of plano.check) {
        registrar('check', 'proprio', produtoId, { removido: false }, conta);
      }
      return;
    }
    const raizId = raizDoTitularAmazon(produtoId, titular); // null: the holder IS a root

    for (const conta of plano.add) {
      const escrito = await adicionarContaAmazon(db, produtoId, conta);
      registrar('add', 'proprio', produtoId, { escrito }, conta);
      if (raizId !== null) {
        const naRaiz = await adicionarContaAmazon(db, raizId, conta);
        registrar('add', 'raiz', raizId, { escrito: naRaiz }, conta);
      }
    }

    for (const conta of plano.check) {
      // A root's own link: its family decides. A child's: its partition, then its root's family.
      const removido =
        raizId === null
          ? await removerContaDaRaizAmazonSeOrfa(db, produtoId, conta)
          : await removerContaAmazonSeOrfa(db, produtoId, conta);
      registrar('check', 'proprio', produtoId, { removido }, conta);
      if (raizId !== null) {
        const daRaiz = await removerContaDaRaizAmazonSeOrfa(db, raizId, conta);
        registrar('check', 'raiz', raizId, { removido: daRaiz }, conta);
      }
    }
  },
);

/** The line's fixed message: the function's name, so every line of it greps alike. */
const MENSAGEM = '[amazon] onProdutoAmazonLinkChanged';

/**
 * ONE line for one arm on one produto. WARNING exactly for an add that wrote nothing (no produto
 * document: a link written before its produto, or a deletion race); INFO otherwise.
 */
function registrar(
  acao: 'add' | 'check',
  alvo: 'proprio' | 'raiz',
  produtoId: string,
  resultado: { readonly escrito: boolean } | { readonly removido: boolean },
  conta: string,
): void {
  registrarEventoAmazon(
    LOGGER_STDOUT_AMAZON,
    'ancora',
    'escrito' in resultado && !resultado.escrito ? 'WARNING' : 'INFO',
    MENSAGEM,
    { acao, alvo, produtoId, ...resultado },
    { conta },
  );
}
