import {
  FieldValue,
  type DocumentData,
  type DocumentReference,
  type Firestore,
  type Timestamp,
} from 'firebase-admin/firestore';
import { logger } from 'firebase-functions';
import { onDocumentWrittenWithAuthContext } from 'firebase-functions/v2/firestore';
import { produtoCollection } from '@delfrance/data/admin/collections';
import { millisToMicros, nowMicros, nowMillis, parseIsoToMillis } from '@delfrance/core/datetime';
import {
  CAMPOS_DIMENSOES_KIT,
  camposEspelhadosQueMudaram,
  planejarSincronizacaoDoMembroUnico,
  ehMembroUnicoImplicito,
  produtoMeta,
  produtoParaDimensoesArmazenado,
  reapontarComponentesKit,
  type ComponentesKit,
  samePrecos,
  temComposicaoDeKit,
  type PrecosMap,
} from '@delfrance/schemas';
import { isFailedPrecondition } from '@delfrance/data/admin';

import { reconcileProdutoMediaMarks } from '../arquivos/mediaMarks';
import { getDb } from '../lib/admin';
import { resolveUsuarioOuterRef } from '../lib/authContext';
import { PRODUTO_HISTORY_ROOT } from '../lib/historyRoots';
import { buildModificationEntry, recordModification } from '../lib/modificationHistory';
import { avisarReceitaKitShopee } from './avisoReceitaKitShopee';

/**
 * Unified produto modification history
 * (`produtos/{produtoId}/historicoDeModificacoes`) + the price propagation
 * this trigger has always owned. Replaces `onProdutoPrecoCustoChanged.ts`
 * (this PR): that trigger's `historicoDePrecos`/`historicoDeCusto` writes are
 * GONE — every produto write now gets one changed-fields entry in the new
 * subcollection instead — while parent→children precos propagation stays
 * byte-identical (owner decision, 2026-07-21). The deployed function's
 * identity is preserved via the aliased export in `index.ts`.
 */

/**
 * Fields whose churn is server/denormalization noise, never a meaningful edit
 * worth a history entry: embeddings, marketplace sync state, and the
 * `ultimaModificacao`/`timestamp` stamps every write already touches.
 */
export const PRODUTO_HISTORY_IGNORE_FIELDS: ReadonlyArray<string> = [
  'componentesKitKeys',
  'fotosArquivosIds',
  'integracoesComProduto',
  // ⚠️ OUTLIVES THE FIELD ON PURPOSE. `nome_embedding` was dropped from
  // `produtoSchema`, and removing this entry with it looks obvious and is
  // backwards: this list is what protects the SWEEP that removes the stored key.
  //
  // The only way to drop a stored key is `update({ nome_embedding:
  // FieldValue.delete() })` per document, which fires this trigger across the
  // whole catalogue. `diffDocumentFields` builds its field set from the UNION of
  // before/after keys, so a key that disappears is a CHANGE — and
  // `valuesEqual(null, undefined)` is false (`a === b` fails, and the
  // object branch is gated on `a !== null`), so even the `null` every prior
  // write from this app stored counts. Without this entry the sweep writes one
  // `historicoDeModificacoes` row per produto, each one recording the removal of
  // a field no operator ever set.
  //
  // Delete this entry only AFTER that sweep has run (see the migration issue).
  'nome_embedding',
  'timestamp',
  'ultimaModificacao',
];

/**
 * A variation child's `precos` may be server-propagated or operator-authored.
 * Admin-SDK writes have no acting user and stay ignored to suppress the
 * propagation echo; an authenticated editor write is audited like any other
 * human change. `after` carries `paiId` on every write except a delete, where
 * only `before` is left.
 */
export function produtoExtraIgnores(
  before: DocumentData | undefined,
  after: DocumentData | undefined,
  usuarioOuterRef: string | null = null,
): ReadonlyArray<string> {
  const doc = after ?? before;
  const ignores: string[] = [];
  if (doc?.paiId != null && usuarioOuterRef === null) ignores.push('precos');
  // On a kit WITH components the weight and box are DERIVED — computed on demand
  // from the components at send/quote time (`dimensoesEfetivas`, #2358), never
  // read from the kit's own stored values, which are left over from the retired
  // rollup. PesoField hides the inputs for exactly such a kit, so a row here
  // could only record a leftover machine value, not an operator edit.
  //
  // ⚠️ Gated on `temComposicaoDeKit` — the predicate PesoField and every
  // send/quote reader use — NOT on the `ehKit` flag. A kit with NO components
  // (`ehKit: true`, empty recipe, e.g. an ML IS_KIT import) keeps its own stored
  // values (owner decision 4): the operator edits them, `dimensoesEfetivas`
  // answers with them (`origem: 'proprio'`), and every channel ships them, so
  // they are audited like an ordinary produto's.
  //
  // ⚠️ NOT added to `PRODUTO_HISTORY_IGNORE_FIELDS` either: on an ordinary
  // produto these are exactly the operator edits most worth auditing, since
  // they decide what the freight quote and the NF-e declare.
  if (doc && temComposicaoDeKit(produtoParaDimensoesArmazenado(doc))) {
    ignores.push(...CAMPOS_DIMENSOES_KIT);
  }
  return ignores;
}

/* -------------------------------------------------------------------------- */
/*                                  I/O core                                  */
/* -------------------------------------------------------------------------- */

/**
 * Copy the parent's CURRENT `precos` map onto every variation child
 * (`paiId == parentId`) that differs from it.
 *
 * ⚠️ Rule 7, class A: the parent and the children are read in the SAME
 * transaction that writes the children, never taken from the event. This trigger
 * is `retry: true`, so a delivery can run minutes or hours after its price write,
 * and Firestore events are unordered anyway: copying `after.precos` would put an
 * old price back over a newer one. A re-read alone would still leave a window
 * (parent read → parent changes → children written with the old map); inside the
 * transaction that change aborts the commit and the callback re-reads.
 *
 * So every delivery converges on the parent as it is now, whatever the order or
 * the number of times it runs. The parent's current policy decides too: opted out
 * again, turned into a child, or deleted means there is nothing to copy.
 *
 * A child edited on its own while its parent propagates is overwritten, as before:
 * `propagatePriceToChildren` means the parent owns the price.
 *
 * @returns how many children were written.
 */
async function propagarPrecosDoPai(db: Firestore, parentId: string): Promise<number> {
  return db.runTransaction(async (tx) => {
    const pai = (await tx.get(produtoCollection.docRef(db, {}, parentId))).data();
    if (!pai || pai.paiId != null || pai.propagatePriceToChildren === false) return 0;
    const precos = (pai.precos as PrecosMap) ?? null;

    // `.select`: `precos` is the only field compared, and a whole family's full
    // documents (`fotos`, `descricao`) held at once is memory this function lacks.
    const filhos = await tx.get(
      produtoCollection.ref(db, {}).where('paiId', '==', parentId).select('precos'),
    );
    let escritos = 0;
    for (const filho of filhos.docs) {
      if (filho.id === parentId) continue; // defensive: a produto can't be its own child
      if (samePrecos((filho.data().precos as PrecosMap) ?? null, precos)) continue;
      tx.update(filho.ref, { precos });
      escritos += 1;
    }
    return escritos;
  });
}

/**
 * Keep a family-of-one's SOLE MEMBER in step with its parent (#1398).
 *
 * After #1398 a produto with no variations is a parent plus one child, and the
 * CHILD is the sellable unit: it owns the stock rows, it is what a pedido line
 * binds, and it is what the Mercado Livre family publishes. Its `nome`, `sku`,
 * kit composition, dimensions and categoria are a MIRROR of the parent's, copied
 * once at creation (`montarMembroUnico`). Nothing refreshed that copy — so
 * renaming a produto, changing its SKU, or editing the components of a kit left
 * the sellable half holding the old values, invisibly: the member has no screen
 * of its own, so the two could disagree indefinitely with nothing to look at.
 *
 * ⚠️ `componentesKit` is the one that costs money rather than confusion. A kit's
 * availability is `min` over its components (ADR 0014), computed from the produto
 * the surface reads — the member. An edited kit whose member kept the old map
 * advertises stock it cannot assemble, and the ML sweep sends that number.
 *
 * ## Four properties, in the order they matter
 *
 * 1. **Zero extra reads on the common path.** `camposEspelhadosQueMudaram` is
 *    pure, so a save that moved nothing mirrored — a stock edit, a photo, a
 *    price — never touches the member.
 * 2. **A three-way merge, never a copy.** The member is an ordinary produto and
 *    appears as a row in the Variações tab, so an operator can diverge it. A
 *    field moves only when the member still holds the parent's PREVIOUS value.
 *
 *    ⚠️ **The merge alone is NOT the ordering guard**, and an earlier version of
 *    this comment claimed it was. Value equality cannot tell "the member still
 *    holds MY before" from "the member holds a NEWER value that happens to equal
 *    my before" — and for the four mirrored BOOLEANS the value space is two, so
 *    an A→B→A sequence of parent saves delivered out of order lands the older
 *    run's value on the member and then FREEZES it there: every later toggle
 *    finds the member diverged and declines. A produto the operator had just
 *    hidden would stay `publicado` on the half that is actually sold.
 * 3. **The patch is derived from the parent as it is NOW, not from `after`.**
 *    That is what actually makes it converge. `after` is this delivery's
 *    snapshot and may already be stale; re-reading makes every concurrent run
 *    compute the SAME target, so a late-arriving older delivery agrees with the
 *    newest state instead of reverting it (rule 7 tier 0 — the race is made
 *    impossible, not detected).
 *
 *    ⚠️ `before` still comes from the delivery, and must: it is what says whether
 *    THIS write moved the field, which is how an operator's own divergence is
 *    told apart from a value the mirror itself set.
 * 4. **A `lastUpdateTime` precondition** closes the remaining window — a write
 *    landing between the member read and the member update. That is rule 7 tier
 *    1, and it is the reason this can stay plain reads + an update rather than a
 *    transaction. A losing write is CORRECT to lose: whoever won wrote either a
 *    newer parent state or an operator's own edit, and both outrank this one, so
 *    it is logged and dropped rather than retried.
 *
 * ⚠️ `precos` is deliberately NOT in the mirror — it has its own propagation
 * above, with an operator opt-out (`propagatePriceToChildren`) that folding it in
 * here would silently defeat. See `espelhoDoMembroUnico`.
 *
 * Exported for the tests: the emulator suite drives the three write outcomes,
 * and the unit suite drives the two error branches with a stub `db` — a losing
 * precondition needs a write to land BETWEEN this read and this update, which no
 * emulator test can interleave.
 *
 * @returns the member id when it was written, else `null`.
 */
export async function sincronizarMembroUnico(
  db: Firestore,
  parentId: string,
  before: DocumentData | undefined,
  after: DocumentData,
): Promise<string | null> {
  if (after.paiId != null) return null; // a child never has a sole member
  const membroId = after.filhoUnicoId;
  if (typeof membroId !== 'string' || membroId === '') return null;
  // ⚠️ Pure, and it runs BEFORE any read: this is what keeps an ordinary produto
  // save at zero extra reads.
  if (camposEspelhadosQueMudaram(before, after).length === 0) return null;

  // ⚠️ The parent as it is NOW, not `after` — see property 3. Two out-of-order
  // deliveries have to compute the same target, or the older one reverts the
  // newer. Read only after the pure gate above said something moved, so an
  // ordinary produto save still costs nothing.
  const paiSnap = await produtoCollection.ref(db, {}).doc(parentId).get();
  const paiAgora = paiSnap.data();
  if (!paiAgora || paiAgora.paiId != null || paiAgora.filhoUnicoId !== membroId) return null;

  const ref = produtoCollection.ref(db, {}).doc(membroId);
  const snap = await ref.get();
  if (!snap.exists) {
    // A pointer naming a document that is gone. Loud, because every stock reader
    // resolves through it — but not thrown: a retry would find the same dangling
    // pointer, and the parent's own write is already durable.
    logger.error(
      `onProdutoChanged: ${parentId}.filhoUnicoId aponta para ${membroId}, que não existe — ` +
        `o espelho do membro único não foi atualizado`,
    );
    return null;
  }

  const membro = snap.data();
  if (!membro) return null;
  const raiz = { ...paiAgora, id: parentId };
  const filho = { ...membro, id: membroId, paiId: membro.paiId ?? null };
  if (
    !ehMembroUnicoImplicito(raiz, filho, null) &&
    !ehMembroUnicoImplicito({ ...raiz, nome: before?.nome, sku: before?.sku }, filho, null)
  ) {
    return null;
  }
  const patch = planejarSincronizacaoDoMembroUnico(before, paiAgora, membro);
  if (patch === null) return null;

  try {
    await ref.update(patch, { lastUpdateTime: snap.updateTime });
  } catch (err: unknown) {
    if (isFailedPrecondition(err)) {
      // Someone wrote the member between the read and the write. They hold a
      // newer state by definition, so losing is the right outcome — retrying
      // with the same stale precondition could only fail again.
      logger.info(`onProdutoChanged: espelho de ${membroId} ignorado — escrita concorrente venceu`);
      return null;
    }
    throw err;
  }
  return membroId;
}

/**
 * How many referencing kits one pointer move may repoint inline.
 *
 * ⚠️ Not a round number picked for tidiness. ADR 0014 measured **~2 000 kits
 * sharing one component** on the printed-shirt catalogue, and
 * this sweep is tier 1 — one RPC per document, because a 400-doc `WriteBatch`
 * commits atomically and a single stale kit would fail the other 399. So the
 * fan-out is bounded rather than assumed small: past the cap the trigger stops,
 * says so loudly, and leaves the rest to the migration's re-runnable
 * `--target kits` phase, which is built for exactly this shape of work.
 *
 * The census (`audit:produto-sem-variacoes`) reports the corpus's real worst
 * fan-out. If it comes back near the ADR's number, the fix is a queued, paged
 * worker — the paged index (`componentesKitKeys CONTAINS, __name__ ASC`) already
 * exists — not a bigger cap.
 */
const LIMITE_DE_KITS_INLINE = 200;

/**
 * Repoint every kit that names `produtoId` (or the sole member it just stopped
 * naming) at the produto that now holds the stock.
 *
 * ## ⚠️ Why this exists at all
 *
 * The #1402 migration fixes the corpus once, and deliberately SKIPS produtos
 * that sell on Mercado Livre — publish owns those. Publish's `'adotar'` arm then
 * converts one whenever a seller publishes it, moving its available stock onto a
 * new sole member. A kit naming that produto was correct the day the migration
 * ran and breaks the day the listing goes up, with no migration left to catch it:
 * `kitEstoqueDisponivel` scores the parent 0, and the stock sweep pushes that 0
 * to ML, so the kit stops selling.
 *
 * ## ⚠️ It fires on any pointer MOVE, not just null → set
 *
 * `VariationManager` re-derives `filhoUnicoId` from the surviving child set on
 * every save, so adding a row and delete-marking the old sole member in ONE save
 * moves the pointer A → B. Gating on `before == null` misses that, and then
 * `onProdutoDeleted`'s cascade runs for A instead — whose empty-kit rule forces
 * `ehKit: false` on any kit whose only component was A. **A kit silently stops
 * being a kit.** So the outgoing member is swept too.
 *
 * ## ⚠️ `cleanupInboundKitReferences` is NOT the precedent it looks like
 *
 * That sweep runs the same `array-contains` query with an unguarded 400-doc
 * batch, and gets away with it because `findProdutoReferences` BLOCKS deleting a
 * referenced produto — so it almost always matches zero rows. This one fires
 * precisely when references exist. Hence tier 1 per document and the cap above.
 *
 * ## ⚠️ No re-entry loop
 *
 * The sweep writes other produtos' `componentesKit`; it never writes
 * `filhoUnicoId`. So the trigger re-fired by each of those writes sees no pointer
 * move and exits on the pure gate. Redelivery is idempotent for the same reason
 * the migration's phase is: `unidadeVendavel` is a fixpoint, so a second pass
 * finds `mudou: false` and writes nothing.
 *
 * ## ⚠️ The target is the pointer as it is NOW, not `after.filhoUnicoId`
 *
 * A retried delivery can run after the pointer moved again (A → B, then B → C).
 * Repointing at its own B would send kits to a FORMER member. So a move costs one
 * read of the parent, and every id this event knows about goes to the current one.
 *
 * @returns how many kits were repointed, and how many lost their precondition.
 */
export async function reapontarKitsQueReferenciam(
  db: Firestore,
  produtoId: string,
  before: DocumentData | undefined,
  after: DocumentData,
): Promise<{ reapontados: number; conflitos: number } | null> {
  // A child never has a sole member of its own, whatever it stores.
  if (after.paiId != null) return null;
  const novo = typeof after.filhoUnicoId === 'string' ? after.filhoUnicoId : '';
  if (novo === '') return null;
  const anterior = typeof before?.filhoUnicoId === 'string' ? before.filhoUnicoId : null;
  if (anterior === novo) return null;

  const pai = (await produtoCollection.docRef(db, {}, produtoId).get()).data();
  if (!pai || pai.paiId != null) return null;
  const atual = typeof pai.filhoUnicoId === 'string' ? pai.filhoUnicoId : '';
  if (atual === '') return null;

  // The parent (whose stock has just moved to the member), the member it stopped
  // naming — which `onProdutoDeleted` may be about to strip out of every kit rather
  // than repoint — and, on a late delivery only, this event's own superseded member.
  const alvos = [...new Set([produtoId, anterior ?? '', novo])].filter(
    (id) => id !== '' && id !== atual,
  );
  const resolver = (id: string): string => (alvos.includes(id) ? atual : id);

  const porId = new Map<string, DocumentReference>();
  const dados = new Map<string, DocumentData>();
  const versoes = new Map<string, Timestamp>();
  for (const alvo of alvos) {
    const snap = await produtoCollection
      .ref(db, {})
      .where('componentesKitKeys', 'array-contains', alvo)
      // ⚠️ `.select()`, because Enterprise bills DATA SCANNED (root rule 1) and
      // this is the only field the rewrite reads. Unprojected, each match pulls
      // the whole produto — `fotos`, the marketplace
      // denorms — and the cap below fires AFTER the query, so the ADR 0014 ~2 000
      // case would read 2 000 full documents just to log that it wrote nothing.
      .select('componentesKit')
      // ⚠️ Bounds the SCAN, not just the writes. `+ 1` is what lets the cap tell
      // "exactly at the limit" from "over it" without reading the whole tail.
      .limit(LIMITE_DE_KITS_INLINE + 1)
      .get();
    for (const doc of snap.docs) {
      // A kit cannot list itself, but be defensive — `cleanupInboundKitReferences`
      // filters the same id for the same reason.
      if (doc.id === produtoId) continue;
      // ⚠️ A pointer move queries TWO ids and one kit can reference both. Keying
      // by doc id is what makes it read and written once; a plain array here would
      // write the same document twice and the second write would lose its own
      // precondition against the first.
      porId.set(doc.id, doc.ref);
      dados.set(doc.id, doc.data() ?? {});
      if (doc.updateTime) versoes.set(doc.id, doc.updateTime);
    }
  }

  if (porId.size > LIMITE_DE_KITS_INLINE) {
    logger.error(
      `onProdutoChanged: ${produtoId} é componente de mais de ${LIMITE_DE_KITS_INLINE} kit(s) — ` +
        `acima do limite para reaponte inline. NENHUM foi reapontado; rode ` +
        `\`migrate:produto-sem-variacoes --target kits\` para esse produto`,
    );
    // ⚠️ The count is a FLOOR, not a total: the query stops at the cap + 1, so
    // saying how many there really are would need the scan the cap exists to
    // avoid. The census reports the true fan-out.
    return { reapontados: 0, conflitos: porId.size };
  }

  let reapontados = 0;
  let conflitos = 0;
  for (const [id, ref] of porId) {
    const plano = reapontarComponentesKit(
      (dados.get(id) ?? {}).componentesKit as ComponentesKit | null,
      resolver,
    );
    if (!plano.mudou) continue;
    for (const colisao of plano.colisoes) {
      if (colisao.quantidadeSomada !== null) continue;
      // ⛔ `limitarEstoque` disagrees between the two entries, so there is no
      // correct sum — see `reapontarComponentesKit`. Both were left alone; a human
      // has to choose, and this is the only place that will ever say so.
      logger.error(
        `onProdutoChanged: kit ${id} tem componentes que colidem em ${colisao.alvo} com ` +
          `limitarEstoque divergente (${colisao.de.join(', ')}) — ficaram como estavam`,
      );
    }
    const versao = versoes.get(id);
    const patch = {
      componentesKit: plano.componentesKit,
      componentesKitKeys: plano.componentesKitKeys,
    };
    try {
      // ⚠️ Tier 1. The patch is derived from the document just read, and the Kit
      // tab is a live editor surface — a blind write would silently drop an
      // operator's whole component list.
      await (versao ? ref.update(patch, { lastUpdateTime: versao }) : ref.update(patch));
      reapontados += 1;
    } catch (err) {
      if (!isFailedPrecondition(err)) throw err;
      conflitos += 1;
      // Losing is safe but NOT silent: the rewrite is idempotent and
      // `--target kits` is the reconciler, so the kit is recoverable — but nothing
      // else would ever mention it.
      logger.warn(
        `onProdutoChanged: kit ${id} não reapontado (escrita concorrente venceu) — ` +
          `ainda aponta para ${produtoId}`,
      );
    }
  }
  return { reapontados, conflitos };
}

/**
 * Record one modification-history entry for this produto write, then —
 * parent writes only, and only when `precos` actually changed and the parent
 * didn't opt out — propagate its CURRENT map to every existing variation child.
 * Exported (I/O core) for the emulator suite; the trigger below wraps it.
 *
 * A produto DELETE (`after === undefined`) writes NO entry:
 * `onProdutoDeleted`'s subtree walk sweeps everything below the produto — including
 * `historicoDeModificacoes` — so a delete-time entry would be either swept a
 * moment later or orphaned outright (owner decision, 2026-07-21).
 */
export async function recordProdutoModificationAndPropagate(
  db: Firestore,
  produtoId: string,
  before: DocumentData | undefined,
  after: DocumentData | undefined,
  eventId: string,
  /**
   * MICROSECONDS since epoch (`microsSinceEpoch` convention) to stamp on the
   * entry — derived from the CloudEvent's `event.time`, NOT `Date.now()`: a
   * redelivered event must rewrite its deterministic doc id with IDENTICAL
   * content, and a wall-clock timestamp would differ per delivery (Copilot
   * review, PR #609).
   */
  eventTimeMicros: number,
  /**
   * Resolved acting user (`documents/usuarios/<uid>`) or `null` for an
   * Admin-SDK write. Threaded in rather than resolved here so this core stays
   * pure and drivable from the emulator suite.
   */
  usuarioOuterRef: string | null = null,
): Promise<void> {
  if (after === undefined) return; // produto delete — no entry (see doc comment)

  const entry = buildModificationEntry({
    before,
    after,
    ignore: [
      ...PRODUTO_HISTORY_IGNORE_FIELDS,
      ...produtoExtraIgnores(before, after, usuarioOuterRef),
    ],
    path: `produtos/${produtoId}`,
    subcolecao: null,
    docId: produtoId,
    eventId,
    eventTimeMicros,
    usuarioOuterRef,
  });

  // An empty diff writes no entry and propagates nothing — but it must NOT skip
  // the mirror and the sweeps below, which are decided independently.
  if (entry !== null) {
    // A retried delivery can outlive its produto. `onProdutoDeleted` has already swept
    // the subtree by then, so a row written now would stay forever, and every step
    // below has nothing left to act on.
    const registrado = await recordModification(db, PRODUTO_HISTORY_ROOT, produtoId, entry, {
      requireParentExists: true,
    });
    if (!registrado) return;

    // Propagation is gated on a parent price change — never on custo alone, a
    // custo edit never touches a child's precos — OR on the explicit false →
    // true re-enable transition. The latter is the confirmed UI action that
    // deliberately replaces each independent child map with the parent's
    // current map, even when the parent price itself was not edited.
    // `!== false` treats a missing field (every produto written before this
    // field existed) the same as the schema default `true`. Authenticated child
    // price edits are now audited, so `entry.campos` may contain `precos`; the
    // `paiId == null` guard is what keeps them out of parent propagation.
    const priceChanged = entry.campos.includes('precos');
    const propagationReenabled =
      before?.propagatePriceToChildren === false && after.propagatePriceToChildren !== false;
    // The event only says WHETHER to propagate; WHAT is read inside the transaction.
    const propagados =
      after.paiId == null &&
      after.propagatePriceToChildren !== false &&
      (propagationReenabled || priceChanged)
        ? await propagarPrecosDoPai(db, produtoId)
        : 0;

    logger.info(
      `onProdutoChanged: ${produtoId} → entry ${entry.eventId} (${entry.campos.join(', ')}), ` +
        `${propagados} filho(s) propagado(s)`,
    );
  }

  // ⚠️ Below the history row, and OUTSIDE the `entry !== null` block.
  //
  // Outside, because the mirror is decided from the raw before/after — an
  // ignore-list edit that hides a field from the history must not stop the
  // sellable half of the produto from following it.
  //
  // ⛔ Below the history row, because `sincronizarMembroUnico` RETHROWS
  // everything that is not `FAILED_PRECONDITION` (rule 6): a transient
  // `UNAVAILABLE` from either read, or a `NOT_FOUND` from a member deleted between
  // the read and the update, fails the delivery. It is retried, but only for
  // `LIMITE_DE_REENTREGA_MS`, and must not cost the operator's audit row above.
  //
  // ⚠️ Still below the precos propagation, which is what it needs: that write is
  // inside the `entry !== null` block above either way, so the member read here
  // sees it rather than racing it.
  const membroSincronizado = await sincronizarMembroUnico(db, produtoId, before, after);
  if (membroSincronizado !== null) {
    logger.info(`onProdutoChanged: ${produtoId} → espelho do membro único ${membroSincronizado}`);
  }

  // ⚠️ LAST, below the mirror, and for the same reason the mirror sits below the
  // history row: this one rethrows anything that is not `FAILED_PRECONDITION` (rule
  // 6), and an error that never clears must not keep the work above from landing.
  //
  // It is also the only piece here that writes OTHER produtos, so running it last
  // means every effect on THIS produto has already landed.
  const kitsReapontados = await reapontarKitsQueReferenciam(db, produtoId, before, after);
  if (kitsReapontados !== null && kitsReapontados.reapontados > 0) {
    logger.info(
      `onProdutoChanged: ${produtoId} → ${kitsReapontados.reapontados} kit(s) reapontado(s) ` +
        `para o membro único`,
    );
  }

  // ⚠️ LAST of all (Shopee step 19, #1527, L4(2)): a kit recipe edit opens — or a
  // recipe edited back resolves — the Shopee native-kit aviso of every (conta,
  // kit) this produto's `variashopee` rows name. Last for the reason the two
  // above are: it RETHROWS (rule 6), so placed higher an error from its reads that
  // never clears would cost the mirror and the repoint on every attempt.
  // And below the mirror on purpose: a família-de-um parent's recipe reaches the
  // member through the mirror, whose own write re-fires this trigger for the
  // member — the produto that actually holds the kit-model rows.
  //
  // Zero reads unless the recipe fingerprint moved (a pure gate). The aviso write
  // is rule 7 tier 2, inside the shared decision: it is clocked by the newest
  // commit time of every document that decision read, so a stale delivery lands
  // as a no-op. `agoraUs` is the event time, stable across redeliveries.
  const avisosDeKit = await avisarReceitaKitShopee(db, produtoId, before, after, {
    agoraUs: eventTimeMicros,
    increment: (n) => FieldValue.increment(n),
  });
  if (avisosDeKit !== null && avisosDeKit.reavaliados > 0) {
    logger.info(
      `onProdutoChanged: ${produtoId} → aviso de receita de kit Shopee reavaliado para ` +
        `${avisosDeKit.reavaliados} par(es) conta/kit`,
    );
  }
}

/* -------------------------------------------------------------------------- */
/*                                Entry point                                 */
/* -------------------------------------------------------------------------- */

/**
 * How long an event may keep being redelivered. Without a limit the platform retries
 * for 24 h and then drops the event with no trace; stopping earlier bounds what an
 * event that can never succeed costs, and the `logger.error` names the produto.
 */
export const LIMITE_DE_REENTREGA_MS = 6 * 3_600_000;

/**
 * The produto modification-history + propagation trigger. Fires on EVERY
 * produto write (create/update/delete); the guards above make a delete or a
 * write that changes nothing outside the ignore list a zero-write no-op —
 * only a real change writes the entry. A parent precos change, or re-enabling
 * propagation, reads the parent and its children in one transaction. A
 * custo-only change does neither. A kit
 * RECIPE change (`componentesKit`, as the Shopee kit fingerprint measures it)
 * re-reads the produto and its `variashopee` rows, then re-decides the Shopee
 * native-kit aviso per (conta, kit) — see `avisoReceitaKitShopee.ts`.
 * Targets the NAMED `default` database (gotcha #8).
 *
 * ## The media step runs here too, beside the history
 *
 * An UPDATE that removed or re-added a photo, video or anexo (un)marks its
 * `arquivos` document (`reconcileProdutoMediaMarks`). It used to be a function of
 * its own (the removed `onProdutoMediaChanged`), which a bulk price recalculation started
 * 102,214 times on 2026-12-29 to do nothing: a price change touches no media. Here
 * a write with no media change costs a pure diff and no read.
 *
 * The two steps are independent (`Promise.allSettled`): a failing media step never
 * costs the history row or the price copy, and the other way round. Either failure
 * rejects the delivery, so the event is retried and both run again.
 *
 * ## ⚠️ `retry: true`, because a killed instance loses every event it holds
 *
 * On 2026-12-28 a bulk price recalculation ran instances of this function out of
 * memory. Nothing threw, no request was logged as failed, and the variations of 5
 * produtos silently kept their old price. Only a redelivery recovers that, and it is
 * safe because each step runs twice to the same result: the history row's id is the
 * event id, and every other step re-reads the stored state before it writes.
 * Keep it that way: a new step here must also survive a delivery hours late.
 *
 * `memory`: loading this codebase takes ~165 MiB on its own, so the 256 MiB default
 * leaves too little for up to 80 events at once, each carrying the whole produto
 * twice. Measured under a hard limit with 120 KB mock produtos: 256 MiB was killed;
 * 512 MiB peaked near 300; `concurrency: 10` at 256 MiB survived with ~30 to spare.
 */
export const onProdutoChanged = onDocumentWrittenWithAuthContext(
  {
    document: `${produtoMeta.collectionPath}/{produtoId}`,
    database: process.env.FIREBASE_DATABASE_ID ?? 'default',
    retry: true,
    memory: '512MiB',
  },
  async (event) => {
    const { produtoId } = event.params;
    const before = event.data?.before?.data();
    const after = event.data?.after?.data();
    // `event.time` is the CloudEvent occurrence time — stable across
    // redeliveries of the SAME event, so the deterministic entry doc stays
    // content-identical on retries. Stored as MICROSECONDS since epoch
    // (`microsSinceEpoch`, the repo's datetime standard).
    const eventTimeMillis = parseIsoToMillis(event.time);
    if (eventTimeMillis != null && nowMillis() - eventTimeMillis > LIMITE_DE_REENTREGA_MS) {
      logger.error(
        `onProdutoChanged: ${produtoId} — evento ${event.id} descartado depois de ` +
          `${LIMITE_DE_REENTREGA_MS / 3_600_000} h sem sucesso; histórico, preços das variações, ` +
          `membro único, kits e marcas de mídia podem estar desatualizados`,
      );
      return;
    }
    const db = getDb();
    const [historico, midia] = await Promise.allSettled([
      recordProdutoModificationAndPropagate(
        db,
        produtoId,
        before,
        after,
        event.id,
        eventTimeMillis == null ? nowMicros() : millisToMicros(eventTimeMillis),
        resolveUsuarioOuterRef(event.authType, event.authId),
      ),
      // An UPDATE only, as the trigger this step came from: a create has removed
      // nothing, and a delete is `onProdutoDeleted`'s.
      before && after ? reconcileProdutoMediaMarks(db, produtoId, before, after) : null,
    ]);
    if (historico.status === 'rejected') {
      // Only one reason can be rethrown; the other must not vanish.
      if (midia.status === 'rejected') {
        logger.error(`onProdutoChanged: ${produtoId} — as marcas de mídia também falharam`, {
          erro: midia.reason,
        });
      }
      throw historico.reason;
    }
    if (midia.status === 'rejected') throw midia.reason;
  },
);
