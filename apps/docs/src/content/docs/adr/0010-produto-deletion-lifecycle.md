---
title: 0010 — Produto deletion lifecycle (orphan cleanup + reference cascade)
description: How deleting a produto (or its variation children) cleans up subcollections, storage objects, and inbound references — server-side, in apps/functions.
---

## Context

When the Next app deletes a produto — a variation child via the Variações-tab
flush (the `flushStagedChildren` closure in
`apps/web/app/(app)/produtos/_components/VariationManager.tsx`) or a parent via
the editor's Excluir — it deletes **only the doc**. Three classes of debris are left behind,
each tracked by its own issue:

1. **Subcollection orphans (#136).** The Flutter app's generated
   `Produto.deleteCascade` sweeps the doc's 13 known subcollections:
   `prodshopee`, `variashopee`, `prodAmazon`, `produtoMercadoLivre`,
   `variacaoMercadoLivre`, `produtoMagalu2`, `produtolojaintegrada`, `historicopreco`,
   `historicocusto`, `produtoextradata`, `imposto`, `foto`, `estoque`. Next's
   plain delete leaves all of these as invisible orphans under
   `produtos/<deletedId>/…`.

2. **Arquivo / Storage orphans (#95).** The storage port (#92) deliberately
   shipped **only** the image-resize pipeline. The interim arquivo deletion
   signal (`onArquivoDeleted`, a refcount-aware Storage object delete) and the
   orphan sweep (`cleanupOrphanArquivos`, a daily full-`produtos` scan) were
   **removed** before merge, to be redesigned here: the full-collection scan was
   a per-read-billing workaround, and with **Firebase Enterprise edition + the
   pipeline API** cross-collection joins/anti-joins are now viable, so orphan
   detection should be redesigned rather than ported as-is.

3. **Inbound references (#135).** A variation-deletion-integrity change ships a
   **block** today: a produto cannot be deleted while inbound references exist —
   kit entries (`componentesKit` map keys, queryable via the
   `componentesKitKeys` array) and marketplace variation links (the parent's
   `variacaoMercadoLivre.produtoVariacaoOuterRef`, `variashopee`, Magalu/Amazon/
   Integrada equivalents). The block is correct but blunt; a proper cascade would
   let the user delete in one confirmed operation.

All three share the **same delete event** and the **same deployment surface**
(`apps/functions`, codebase `storage`), so they are designed together here even
though they ship in phases.

**Idempotency constraint.** The `manutencaoFotosProduto` Cloud Function also
cleans up photo orphans, Eventarc delivers every trigger at least once, and the
migrated corpus arrives with legacy cascades already partly applied. Every
function added here must therefore be **idempotent** and tolerate already-clean
docs. (An earlier draft credited this to a concurrent Flutter `deleteCascade`;
there is no dual run — root `CLAUDE.md` rule 8 — and the requirement is unchanged
without it.)

**Emulator constraint.** Firestore **pipeline queries do not run in the
emulator** — the venue for the storage CI suite (`ci-storage.yml`). Phase 2's
unreferenced sweep uses a pipeline for its regex candidate scan, so its **core
logic is emulator-tested via seams** (`fetchCandidates` / `resolveReferenced`
injected) while the **pipeline itself is validated live** against the real test
Firebase project. Every other function here is fully emulator-testable.

## Decision

Handle the lifecycle **server-side** in `apps/functions` (client-side cascade was
considered and rejected — see Alternatives), split into event-triggered cleanup
(cheap, emulator-testable) and scheduled orphan reconciliation (bounded; core
logic emulator-tested via seams, the regex candidate pipeline validated live), and
phase the work so the debris-producing deletes are covered first.

### Phase 1 — event-triggered cleanup (ship first)

- **`onDocumentDeleted('produtos/{id}')` (#136 + #199)** — the authoritative
  produto delete cascade, core `cascadeProdutoDeletion`. **Shipped.** Rather than
  enumerate the known subcollections, one whole-subtree walk over the produto's
  **own document ref** deletes every subcollection Firestore would orphan,
  including new ones, whether or not the parent doc still exists — closing
  **#136**. It also cascades **variation children** (sibling top-level
  `produtos where paiId == id`, not descendants) with a per-child walk, closing
  **#199** and retiring the client-side children cascade (`deleteProdutoCascade`
  now deletes only the parent doc; the inbound-reference guard stays
  client-side). Idempotent; tolerant of partially-cleaned docs (the migrated
  corpus arrives partly swept, and Eventarc redelivers). Fully exercisable on the Firestore emulator in
  `ci-storage.yml`.

  > **Amended 2026-07 (#728/#729).** The walk was originally
  > `db.recursiveDelete(produtoRef)`, chosen here precisely *because* it needed no
  > name enumeration. That reasoning still holds; the mechanism did not.
  > `recursiveDelete` issues a **kindless** all-descendants query
  > (`COLLECTION_GROUP * SELECT __name__ LIMIT 5000`), and Firestore **Enterprise**
  > cannot index it — no wildcard indexes, and a kindless descendant scan has no
  > field predicate to seek on, so no index can be declared for it either. Nothing
  > throws; it silently full-scans and Enterprise bills data scanned. Measured on
  > staging: **~6,184 documents scanned per call, 9,234 calls in 7 days = 57.1M
  > documents, 93% of the project's read volume**, and identical whether the
  > produto had fifty subcollection docs or zero — the query is issued before
  > anything about the subtree is known.
  >
  > The cascade now uses `deleteDocumentSubtree` (`@delfrance/data/admin`):
  > `docRef.listCollections()` (~5 read units, measured) reports the
  > subcollections that actually hold documents, then one **kinded**, key-bounded,
  > keys-only query per child rides the always-available document-key index. The
  > no-enumeration property is preserved — and must stay that way: Flutter writes
  > subcollections this repo deliberately does not register (`variacoesml`), so a
  > registry-derived list would orphan them silently. The emulator suite pins that
  > case.
- **`onArquivoDeleted` (#95)** — on `arquivos/{id}` delete, delete the Storage
  object the doc owned (and, for a product-image original, cascade to its 3
  derivative objects + docs). Product media is **product-scoped** (paths are
  `produtos/<id>/…`, ids are `<produtoId>_<hash>`), so there is no cross-product
  object sharing and an **owner-scoped delete needs no refcount table** — the
  earlier "refcount-aware" framing was for a shared-object model this layout
  rules out. Guards a content-addressed race with a **dedup-resurrection check**
  (skip the delete if a doc with the same id exists again — a re-upload recreated
  it) rather than a `criadoEm` time window. Core extracted as
  `processArquivoDeletion` so the emulator suite drives it directly (Firestore
  triggers on a **named** database are awkward to exercise in the emulator).
  Targets the named `default` database explicitly. Emulator-testable.

  This pairs with a **create-first** upload contract in `@delfrance/storage`
  (the maturation of #202): the client writes the `arquivos` doc — the lifecycle
  **anchor** — BEFORE uploading the bytes, stamping `uploadState: 'pending'` and
  tagging the object with its `arquivoId` in custom metadata; the
  `onObjectFinalized` trigger flips `uploadState` to `'finalized'`. The old order
  (upload-then-`setDoc`) orphaned the OBJECT when the client died mid-write;
  create-first instead leaves a detectable phantom DOC.

- **`onProdutoMediaChanged` (`onDocumentUpdated('produtos/{id}')`)** — the
  produto-**edit** sibling of #136 (which covers produto-**delete**). _Update,
  2026-12: this step now runs inside `onProdutoChanged`
  (`reconcileProdutoMediaMarks`) and the separate function was removed, so a produto
  save starts one function less. The step decides from the STORED produto, because
  that trigger retries, and it covers `anexos` too; the rest of this paragraph still
  describes it._ When an edit
  removes a photo/video, the `fotos`/`videos` array is rewritten without the entry
  but the arquivo is left behind. Rather than wait for Phase 2 to *rediscover* this
  via the paged candidate scan + owner lookup, the trigger diffs `before`/`after` media
  refs (`reconcileProdutoMediaMarks`, exported for the emulator suite) and **marks**
  each removed arquivo (`markedForDeletionAt = now`); a re-added ref clears the mark.
  The mark is only a **signal** — the delete is deferred to Phase 2's
  `sweepMarkedForDeletion` (short grace + owner re-verify), so a buggy/partial/bulk
  save that drops `fotos` can only mark (reversibly), never instantly destroy photos.
  Writes touch only `arquivos` (never `produtos`) → no self-retrigger; one batched
  `getAll` + `WriteBatch` per edit, zero work when the edit doesn't touch media.
  Plain admin writes (no pipeline) → fully emulator-testable. Scoped to `fotos` +
  `videos` + `anexos` (`MEDIA_FIELDS` in `mediaMarks.ts`). Targets the named `default`
  database.

### Phase 2 — scheduled orphan reconciliation (`reconcileArquivoOrphans`)

`onSchedule`, every 48h, three bounded passes:

- **Marked-for-deletion sweep** (`sweepMarkedForDeletion`) — the back half of the
  eager reap above: delete arquivos the produto media step or `onMensagemDeleted` flagged
  (`markedForDeletionAt < cutoff`, past a **short** `ARQUIVO_MARKED_GRACE_HOURS`
  grace, default 1h, oldest-first — single-field index `arquivos(markedForDeletionAt)`),
  **re-verifying** the owner document or global mensagem refcount (a missed unmark
  clears the mark instead of deleting). A
  plain admin range query (no pipeline → emulator-testable), so it runs first and
  cheapest. This makes the common "photo edited out" case prompt; the unreferenced
  sweep below is now the **backstop** (produto deletes until #136, console edits,
  missed trigger deliveries).

- **Phantom-doc sweep** (`sweepPhantomDocs`) — query
  `arquivos where uploadState == 'pending' AND criadoEm < cutoff orderBy criadoEm asc`
  (oldest-first, grace window excluded in the query — composite index
  `arquivos(uploadState, criadoEm)`); for each, if its Storage object is absent,
  delete the doc (an abandoned create-first upload), or self-heal to `'finalized'`
  if the object is present. Subsumes #189's product-image phantoms.
- **Unreferenced-arquivo sweep** (`sweepUnreferencedArquivos`) — the **backstop** for
  owner media (`produtos`/`tabMedi`) and mensagem media (`whatsapp`/`chat`) past the
  grace window with no live reference. Candidates come from a bounded, round-robin
  classic query ordered by document id; ownership and age are classified in code.
  Owner references still use batched owner-document lookups. Mensagem references use
  an indexed `collectionGroup('mensagem')` OR query over the six supported fields and
  both OuterRef encodings, plus a `collectionGroup('mensagens')` lookup by `arquivoId`
  for pending contacts. Both final refcounts and the arquivo delete happen in one Admin
  transaction, paired with arquivo-anchor reads in canonical and pending-contact writers.
  Deleting the doc lets `onArquivoDeleted` free the bytes.

**Emulator note.** The sweep uses classic Admin queries only. Its page scan, owner
lookup, global mensagem lookup and transactional final decision therefore run in the
Firestore emulator. Enterprise still requires the six explicit single-field
collection-group indexes for the mensagem OR query plus the pending-contact arquivo-id
index; `check-sweep-indexes.mjs` validates their real-environment usage with Query
Explain. The earlier storage-orphan scan was
dropped: create-first guarantees an object always has a doc, so object-with-no-doc
cannot arise. `criadoEm` is microseconds-since-epoch (schema default `nowMicros()`),
so the grace window is compared in code for the round-robin candidate page.

**Coverage caveat.** The candidate scan still re-reads the oldest docs, so a large
head of long-lived referenced photos can starve newer orphans; a persisted
round-robin cursor is the planned fix (#234) — and it does not affect the marked sweep,
which only reads what the trigger flagged. This Firestore Enterprise edition creates no
index automatically, so all three sweep indexes — `arquivos(uploadState, criadoEm)`,
`arquivos(criadoEm)` and `arquivos(markedForDeletionAt)` — are declared in
`firestore.indexes.json` and deployed via `firebase deploy --only firestore:indexes`.

The remaining "produto deleted entirely" case is still the **produto-delete**
path (#136: `onDocumentDeleted('produtos/{id}')` deletes the `arquivos` docs →
`onArquivoDeleted` frees Storage).

### Phase 3 — reference cascade (#135), replaces the block

Replace the delete-block with a confirmed cascade:

1. **Kit entries** — remove the deleted id from every referencing produto's
   `componentesKit` map and `componentesKitKeys` array (and decide the
   empty-kit semantics).
2. **Local marketplace variation links** — delete/unlink the parent's
   `variacaoMercadoLivre`/`variashopee`/… docs that point at the deleted child.
3. **Remote marketplace state** — unlinking locally is not enough: the listing
   variation still exists on the channel. A real cascade needs a delist/update
   call per channel, which belongs in that channel's backend (`apps/<channel>` and
   its Functions codebase), not the client. **Open design questions:** ordering
   (remote delist *before* local unlink?) and partial-failure handling
   (marketplace API down mid-cascade).

**Until the remote-delist path exists, keep today's block.** Removing it while
only local unlink is implemented would leave dangling remote listings — worse
than blocking. Phase 3 lands only once the per-channel delist design is
settled.

### Deployment

All functions ship through the manual, coordinated deploy lane added for the
storage codebase in #137 / PR #169 — a functions-only `firebase.functions.deploy.json`
config plus an `apps/functions/DEPLOY.md` runbook (those files land with that PR,
not this one). No automated deploy workflow yet.

## Consequences

- **Easier:** Next-side deletes stop producing orphans (Phase 1); the orphan set
  becomes bounded and then reconcilable (Phase 2); users eventually delete
  referenced produtos in one operation (Phase 3).
- **Harder / new risk:** idempotency is now a hard requirement — at-least-once
  trigger delivery, a second photo-orphan sweep, and a corpus that arrives
  partly cascaded; the cross-package remote-delist
  (Phase 3) introduces partial-failure states that need explicit handling.
- **Cost:** both sweeps are bounded (BATCH 100). The unreferenced sweep's candidate
  batch is regex-scoped server-side (only product photos/videos load) and reads only
  the produtos that own it (one batched `getAll`, field-masked) — O(distinct
  produtos in the batch), never the whole collection. The phantom + candidate queries
  are index-backed via declared composite/single-field entries in
  `firestore.indexes.json` (`arquivos(uploadState, criadoEm)` + `arquivos(criadoEm)`)
  — required because this Enterprise edition auto-creates none. The candidate scan
  being a pipeline (regex) re-cements the firebase-admin v14 dependency in
  `apps/functions`.

## Alternatives considered

- **Client-side cascade** (port `deleteCascade` to the web client) → rejected:
  keeps the client lean and makes cleanup authoritative/server-owned; a client
  cascade can't be trusted to complete (tab closed mid-delete) and can't reach
  Storage refcounts safely.
- **Port the old full-`produtos` orphan scan as-is, or a pipeline anti-join over
  `produtos`** → both rejected: each reads the whole `produtos` collection every
  run (a pipeline's `collection()` source still bills 1 read per produto —
  projection cuts bandwidth, not read count). The owner-document lookup reads only
  the produtos that own the candidate batch, because a product arquivo's storage
  path already names its owner.
- **Keep the delete-block permanently** (no cascade) → rejected as the end state,
  but **retained as the interim** until remote delist exists.

## Status

Proposed (2026-06). Phasing: Phase 1 **arquivo side** done — `onArquivoDeleted`
+ the create-first upload contract (#95/#202) — plus the produto-**edit** eager-reap
step (marks an arquivo when a photo/video is edited out, clears it on re-add; first the
`onProdutoMediaChanged` trigger, since 2026-12 a step of `onProdutoChanged`). The produto-**delete** `onDocumentDeleted('produtos/{id}')`
cascade (`cascadeProdutoDeletion`) is now **shipped** — a whole-subtree walk on the
produto doc ref reclaims every subcollection (#136) and a per-child walk cascades
variation children (#199), retiring the client children cascade. That walk is
`deleteDocumentSubtree`, **not** `recursiveDelete`, since #728 — see the amendment
in Phase 1. Phase 2 **implemented** as
`reconcileArquivoOrphans` (every 48h): the marked-for-deletion sweep (the eager reap's
back half — re-verifies the owner before deleting), the phantom-doc sweep, and the
unreferenced-arquivo sweep (now the backstop), all oldest-first with the grace window
excluded in the query. The unreferenced check is an owner-document lookup
(`resolveReferencedArquivoIds` reads only the owners in the candidate batch via
`getAll`), which replaced the original full-`produtos` pipeline anti-join. The
candidate scan is now a persisted round-robin classic query (#234). Mensagem-owned
media adds the canonical collection-group OR refcount, the pending-contact arquivo-id
refcount, seven declared indexes, the eager
`onMensagemDeleted` marker and a transactional final decision. All sweep paths are
emulator-testable; Query Explain validates index use in the Enterprise environment.
Phase 3 remains blocked on the per-channel remote-delist design (`apps/<channel>` and
its Functions codebase; `apps/integrations` was deleted in #2264). Refs #136,
#95, #135, #202, #234.
