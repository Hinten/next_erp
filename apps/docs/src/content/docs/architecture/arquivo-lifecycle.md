---
title: Arquivo (file) lifecycle
description: Upload, reference, maintenance and deletion flow for the arquivos collection — create-first, doc-anchored, owner-scoped and globally shared mensagem media.
---

A managerial, high-level view of how files (`arquivos`) move through the system —
**upload → finalize/resize → maintenance → deletion** — and which mechanism covers
each happy path and each failure mode. The design *decisions* live in
[ADR 0010 — Produto deletion lifecycle](/adr/0010-produto-deletion-lifecycle/); this
page is the **map** to verify nothing falls through the cracks.

## The model in one breath

- The **`arquivos` Firestore doc is the anchor**, not the Storage object.
- **Create-first**: the client writes the doc *before* uploading the bytes, so a dead
  upload leaves a detectable *phantom doc*, never an orphan object.
- **Content-addressed**: uploads derive ids from `sha512(bytes)` and reuse an existing
  completed anchor. Namespaces scope the id where ownership differs:
  `<produtoId>_<hash>` for owner media and `chat_<hash>` for new composer uploads.
- **Two ownership modes**: `produtos/` and `tabMedi/` encode one owner in the path;
  `whatsapp/` and `chat/` may be referenced globally by many mensagens and therefore
  require a collection-group refcount before deletion.
- The relevant Cloud Functions in codebase `storage` are:

| Function | Trigger | Job |
| --- | --- | --- |
| `resizeProductImage` | `onObjectFinalized` | Confirm upload (`uploadState→'finalized'`) + generate image derivatives |
| `reconcileProductImages` | `onSchedule` (48h) | Backfill derivatives the trigger never finished |
| `onArquivoDeleted` | `onDocumentDeleted('arquivos/{id}')` | Free the object + cascade derivatives when a doc is deleted |
| `onProdutoMediaChanged` / `onTabMediMediaChanged` | owner updates | **Eagerly mark** owner media removed from a document (clear on re-add) |
| `onMensagemDeleted` | `onDocumentDeleted('chat/{conversaId}/mensagem/{mensagemId}')` | Mark governed mensagem media; never delete a possibly shared arquivo directly |
| `onFotoReferenciaDeleted` | `onDocumentDeleted('produtos/{produtoId}/fotosReferencia/{arquivoId}')` | Mark the file of a deleted reference photo |
| `reconcileArquivoOrphans` | `onSchedule` (48h) | Reap marked, phantom and globally unreferenced arquivos |

## Storage layout & doc model

| Kind | Storage path | Doc id | Resized? |
| --- | --- | --- | --- |
| Product image **original** | `produtos/<id>/originals/<hash>.<ext>` | `<id>_<hash>` | ✅ (watched) |
| Image **derivative** | `produtos/<id>/derivatives/<hash>_<key>.jpeg` | `<id>_<hash>_<key>` | server-only (`resized:true`) |
| Product **video** | `produtos/<id>/videos/<hash>.<ext>` | `<id>_<hash>` | ❌ |
| Product **attachment** | `produtos/<id>/anexos/<hash>.<ext>` | `<id>_<hash>` | ❌ |
| Size-chart image | `tabMedi/<id>/originals/<hash>.<ext>` | `<id>_<hash>` | ✅ (watched) |
| WhatsApp inbound media | `whatsapp/<contaId>/<mediaId>` | `wa_<mediaId>` | ❌ |
| Chat composer attachment | `chat/<hash>.<ext>` | `chat_<hash>` (legacy `<hash>` remains valid) | ❌ |
| Generic **media** | `media/<hash>.<ext>` | `<hash>` | ❌ |

Each `arquivos` doc carries two **orthogonal** lifecycle markers plus a queryable
timestamp:

- **`uploadState`**: `pending` → `finalized` (the bytes arrived). Set on every
  non-derivative upload.
- **`resizeState`**: `pending` → `done` (derivatives written), or `pending` →
  `failed` when sharp cannot decode the original (HEVC-coded HEIC, a corrupt file) —
  a final verdict that takes it out of the sweep's queue; set it back to `pending` to
  retry. **Product image originals only**; `null` for videos / generic media. The
  photo picker converts HEIC to JPEG in the browser, so `failed` is the backstop.
- **`criadoEm`**: microseconds since epoch, schema default `nowMicros()` — a required
  numeric field so the sweeps can range-query it for the grace window.
- **`markedForDeletionAt`**: microseconds since epoch, or `null` (the default = not
  marked). Set by owner-media triggers and `onMensagemDeleted`; cleared on re-add
  or when the sweep finds another live reference. The marked sweep range-queries it.

Derivative variants are `200` (200px), `400` (400px), and `jpeg` (full-size re-encode); all three are flattened on white and each derivative doc records its pixel size in `larguraPx`/`alturaPx`, except derivatives rendered before that change: they have neither field, are not re-rendered automatically, and may be black where a non-JPEG original was transparent.

## Storage rules

`storage.rules` (repo root) is **hand-written** — only two generators exist
(root `CLAUDE.md` rule 3) — but it authorises with the generated
`firestore.rules`' claims: `su`, and the `d_<domain>` bitfields
(k = 1 read, 2 write). An upload writes the `arquivos` anchor doc **and**
attaches it to its owner, so it needs write on both domains.

| Path | Client upload needs | Content | Cap |
| --- | --- | --- | --- |
| `produtos/<id>/originals/*`, `tabMedi/<id>/originals/*` | `d_arquivo` + `d_produto` write | raster `image/*` (no SVG) | 20 MiB |
| `produtos/<id>/videos/*` | `d_arquivo` + `d_produto` write | `video/*` | 32 MiB |
| `produtos/<id>/anexos/*` | `d_arquivo` + `d_produto` write | any | 25 MiB |
| `chat/*` | `d_arquivo` + `d_mensagem` write | any | 100 MiB |
| `media/*` | `d_arquivo` write | any | 50 MiB |
| `*/derivatives/*`, `whatsapp/**`, `mercado-livre/**` | — (Admin SDK only) | | |

Every client write must also be content-addressed (`<sha512 hex>[.<ext>]`), carry
the `customMetadata.arquivoId` its path implies (the finalize trigger trusts that
tag), and never set the server-only `resized` / `originalPath` keys (the resize
trigger skips `resized` objects). Caps are inclusive, matching the Dropzone
`maxSize` in the UI. `get` (the `getDownloadURL` after an upload) needs
`d_arquivo` read, and on `chat/*`, `whatsapp/**` and `mercado-livre/**` — the
files of conversations — `d_mensagem` read as well (`canGetMensagemMedia()`);
**no client may delete or list** — freeing an object is `onArquivoDeleted`'s job.

The `arquivos` records follow the same split, in the generated `firestore.rules`
(a read guard, `packages/rules-gen/src/readGuards.ts`). A record that is the file
of a conversation needs `d_mensagem` read on top of `d_arquivo` read; every other
record needs `d_arquivo` read alone. Which records those are is
`arquivoDeMensagem` (`packages/schemas/src/storage/arquivoAcesso.ts`): the id
shape, the stored folder, or the server-only marker `acesso: 'mensagem'`, which
no client write may set, change or remove. A `get` is judged per record; a
`list` — any query — needs both permissions, because a list cannot be narrowed
per record. A new conversation storage root extends both: the classifier
constants and a `match` block here.

⚠️ Rules do **not** govern reads through the stored, **tokened** `arquivo.url`.
That is deliberate: every display surface, Meta (WhatsApp outbound), Mercado Livre
and Shopee fetch it without credentials.

Tests: `apps/functions/src/arquivos/storageRules.storage.test.ts` (behaviour, on
the Storage emulator in `ci-storage.yml`) and `storageRules.claims.test.ts`
(offline — every `d_*` named is a PERM domain, `p` / `isSuperUser` match
`firestore.rules` byte for byte, and every conversation root of the classifier
is read through `canGetMensagemMedia()`). Deploy is manual: `firebase deploy --only storage`
with `firebase.staging.json` on staging, and the root `firebase.json` inside the
cutover window (ADR 0013).

## 1 · Upload (create-first) + finalize

```mermaid
sequenceDiagram
    actor Client
    participant FS as Firestore (arquivos)
    participant GCS as Cloud Storage
    participant Fn as resizeProductImage (onObjectFinalized)

    Note over Client: id = sha512(bytes)
    Client->>FS: getDoc(arquivos/id)
    alt doc already exists (dedup hit)
        FS-->>Client: reuse existing arquivo — stop
    else new file
        Client->>FS: setDoc — uploadState 'pending', url null, criadoEm now, resizeState 'pending' (product images)
        Client->>GCS: uploadBytes — customMetadata.arquivoId = id
        Client->>FS: updateDoc — url (download URL)
        GCS-->>Fn: object finalized event
        Fn->>FS: markUploadFinalized — uploadState 'finalized'
        opt product image original
            Fn->>GCS: write 200 / 400 / jpeg derivatives (resized true)
            Fn->>FS: create derivative docs
            Fn->>FS: original.resizeState 'done' (or 'failed' if sharp cannot decode it)
        end
    end
```

Entry points (`packages/storage/src/upload.ts`): `uploadProductImage` (originals →
resized), `uploadProductVideo`, `uploadChatFile` (`chat/`, namespaced doc id), and
`uploadFile` / `uploadFromUrl` (generic `media/`). All route through the same private
create-first core, which does the dedup check, doc-before-bytes write, object metadata,
and post-upload `url` patch.

## 2 · Lifecycle state machine

```mermaid
stateDiagram-v2
    state "uploadState pending" as Pending
    state "uploadState finalized" as Finalized
    state "finalized + resizeState done" as Resized
    state "finalized + resizeState failed" as Undecodable
    state "phantom (no object)" as Phantom
    state "markedForDeletionAt set" as Marked
    state "unreferenced" as Unreferenced

    [*] --> Pending: create-first setDoc
    Pending --> Finalized: onObjectFinalized (object arrived)
    Pending --> Finalized: sweepPhantomDocs self-heal (object present, trigger missed)
    Finalized --> Resized: processProductOriginal (product image only)
    Finalized --> Undecodable: sharp cannot decode (HEIC, corrupt) — leaves the resize queue
    Pending --> Phantom: object absent, past 48h grace
    Phantom --> [*]: sweepPhantomDocs deletes the doc
    Finalized --> Marked: owner ref or mensagem removed
    Resized --> Marked: owner ref removed
    Marked --> Resized: ref re-added (mark cleared)
    Marked --> [*]: sweepMarkedForDeletion deletes (still unreferenced, past short grace)
    Finalized --> Unreferenced: no owner/mensagem reference, past grace
    Resized --> Unreferenced: no owner reference, past grace
    Unreferenced --> [*]: sweepUnreferencedArquivos deletes (onArquivoDeleted frees object + derivatives)
```

Videos and generic media stop at **finalized** (they never get `resizeState`). Only
owner image originals reach **resized**. The **marked** path is the eager route for a
removed owner or mensagem ref; the **unreferenced** path is the 48h backstop for
abandoned uploads, deletes, console edits and missed deliveries.

## 3 · Eager marks on reference removal

When a user removes media from a produto and saves, its media array
is rewritten *without* that element — but the `arquivos` doc + Storage object are left
behind. Rather than wait for the 48h sweep to *rediscover* this, an `onDocumentUpdated`
trigger diffs the edit and **marks** the orphaned arquivo immediately. The delete still
happens in a grace-protected sweep, so the mark is reversible — a buggy or bulk save that
drops `fotos` can only *mark* (never instantly destroy) photos.

```mermaid
flowchart TD
    Edit["produto saved<br/>onDocumentUpdated(produtos/&lt;id&gt;)"]
    Edit --> Diff["reconcileProdutoMediaMarks<br/>diff fotos + videos + anexos by arquivo id"]
    Diff --> Rem{ref in before<br/>not in after?}
    Rem -->|removed| Mark["arquivos/&lt;id&gt;.markedForDeletionAt = now"]
    Diff --> Add{ref in after<br/>not in before?}
    Add -->|added / re-added| Clear["arquivos/&lt;id&gt;.markedForDeletionAt = null"]
    Mark -.short grace.-> Sweep["sweepMarkedForDeletion<br/>(see §4)"]
```

The trigger writes **only** to `arquivos` docs (never `produtos`), so it can't re-fire
itself. It reads + writes the affected docs in one batched `getAll` + `WriteBatch`, and
touches a doc only when it exists, is genuine owner media (its `filepath` parses to a
governed owner root), and the write actually changes the mark. `onTabMediMediaChanged`
applies the same rule to size-chart photos.

### Reference photos (`produtos/{id}/fotosReferencia/{arquivoId}`)

A photo can leave the gallery without being deleted: its refs move to the produto's
`fotosReferencia` subcollection ("Fotos de referência"), under a document whose **id is
the arquivo id**. No Storage object is copied or moved. The gallery edit still marks the
arquivo, and the sweep then finds the reference and clears the mark.

An AI agent archives through the MCP's `organizar_fotos`, applied when an operator approves
it; an operator archives, restores and deletes on the produto's Fotos tab, applied when the
produto is saved. Both commit the gallery and the reference in one transaction. Restoring
keeps the reference, so the file stays protected until a person deletes the reference.

Every owner-media delete is decided by `reconcileOwnerArquivoCandidate`, which reads the
arquivo, the owner's gallery and the reference document in **one transaction**. Archiving
and restoring move a ref between those two places, so separate reads could miss it on both
sides. Deleting a reference marks its file through `onFotoReferenciaDeleted`; the sweep
keeps the file if the photo is back in the gallery. Only produto photos have references:
size charts do not.

⚠️ Never roll the functions back to a version without this check while references exist:
the older sweep deletes their files. Pause `reconcileArquivoOrphans` first.

Deleting a mensagem follows the same mark-first principle. `onMensagemDeleted`
extracts the six supported fields (`anexoStorage`, `audio.audio`, `image.image`,
`video.video`, `sticker.sticker`, `genericDocument.genericDocument`), accepts both
canonical `documents/arquivos/<id>` and older bare `arquivos/<id>`, and marks only files whose
`filepath` is exactly `chat` or `whatsapp/<contaId>`. It never deletes directly: the
same arquivo may still be used by another mensagem or conversa.

The final mensagem-media decision is made in an Admin transaction that rereads the
arquivo and repeats both global collection-group refcount sources before deleting the
anchor: the canonical `mensagem` fields and pending-contact
`whatsappVinculos/*/mensagens.arquivoId`. Canonical mensagem writers and the
pending-contact writer read those arquivo anchors inside their own write transaction.
If a writer commits first, the sweep retries and sees the ref; if deletion commits
first, the writer retries, sees the missing anchor and does not create a dangling ref.

## 4 · Maintenance — scheduled reconciliation (every 48h)

```mermaid
flowchart TD
    Sched[onSchedule · every 48h]

    Sched --> RPI[reconcileProductImages]
    RPI --> RPIQ["query arquivos<br/>where resizeState == 'pending' (limit 100)"]
    RPIQ --> PPO["resizeOriginalIsolated → processProductOriginal<br/>backfill missing 200 / 400 / jpeg derivatives<br/>(undecodable → resizeState 'failed', next doc)"]

    Sched --> RAO[reconcileArquivoOrphans]

    RAO --> SM[sweepMarkedForDeletion]
    SM --> SMQ["query where markedForDeletionAt &lt; cutoff<br/>orderBy markedForDeletionAt (limit 100)"]
    SMQ --> SMR{still unreferenced?<br/>(owner or global mensagem check)}
    SMR -->|yes| DelM["delete doc → onArquivoDeleted"]
    SMR -->|no, re-added| ClearM["clear mark (markedForDeletionAt = null)"]

    RAO --> SP[sweepPhantomDocs]
    SP --> SPQ["query where uploadState == 'pending'<br/>AND criadoEm &lt; cutoff<br/>orderBy criadoEm (oldest first, limit 100)"]
    SPQ --> SPO{object exists?}
    SPO -->|yes| Heal["self-heal → uploadState 'finalized'"]
    SPO -->|no| DelP[delete phantom doc]

    RAO --> SU[sweepUnreferencedArquivos]
    SU --> FUC["round-robin page by document id<br/>classify old owner vs mensagem media"]
    FUC --> RR["owner: getAll owning docs<br/>mensagem: six-field OR + pending-contact arquivoId"]
    RR --> REF{still referenced?}
    REF -->|yes| Keep[keep]
    REF -->|no, mensagem| TX["transaction: reread anchor + repeat global query"]
    REF -->|no, owner| DelU["delete doc → onArquivoDeleted"]
    TX --> DelU
```

Two independent scheduled functions:

- **`reconcileProductImages`** — a *filtered* query (`resizeState == 'pending'`), so it
  scans only originals whose derivatives are missing, never the whole catalog. Shares
  the idempotent `processProductOriginal` with the finalize trigger (writes only what's
  missing, skips the download when complete). No doc may abort the run for the docs
  behind it: an original sharp cannot decode is stamped `failed` (both paths go through
  `resizeOriginalIsolated`), a gRPC-shaped failure stays `pending` for the next run, and
  only an unclassified error still aborts.
- **`reconcileArquivoOrphans`** — three bounded passes:
  - **`sweepMarkedForDeletion`** — the back half of the eager reap: deletes arquivos
    owner/mensagem triggers marked (`markedForDeletionAt < cutoff`) once they're past a
    **short** grace (`ARQUIVO_MARKED_GRACE_HOURS`, default 1h), re-verifying the owning
    document or global mensagem refs. A missed unmark clears the mark instead. If scope
    cannot be derived from `filepath`, it clears and logs — never deletes blind. Plain
    Admin queries (no Pipelines), so the pass is emulator-testable.
  - **`sweepPhantomDocs`** — a `pending` doc past the grace window whose object never
    arrived is deleted; if the object *is* present (the finalize event was missed), the
    doc self-heals to `finalized`. The selection (pending + past grace + oldest first)
    is entirely in the query, backed by the composite index
    `arquivos(uploadState, criadoEm)`.
  - **`sweepUnreferencedArquivos`** — round-robin pages `arquivos` by document id,
    applies age/scope in code, then checks only the relevant owner documents (plus the
    `fotosReferencia` docs of the photos those galleries no longer list) or performs
    bounded-concurrency collection-group queries per mensagem-media candidate. The
    canonical lookup is an OR over all six fields and both ref encodings; the second
    lookup covers pending-contact `mensagens.arquivoId`. Both are limited to one result.
    Its final no-ref verdict is recomputed transactionally before deleting the anchor.

## 5 · Deletion + cascade

```mermaid
flowchart TD
    T1[App / admin deletes the arquivo doc]
    T2[sweepUnreferencedArquivos]
    T4[sweepMarkedForDeletion]
    T3["onProdutoDeleted<br/>owner cascade"]

    T1 --> OAD
    T2 --> OAD
    T4 --> OAD
    T3 --> OAD

    OAD["onArquivoDeleted<br/>onDocumentDeleted(arquivos/&lt;id&gt;)"]
    OAD --> G{"same id re-created?<br/>(dedup-resurrection)"}
    G -->|yes| Skip[skip — a new upload owns the object]
    G -->|no| DelObj[delete the owned Storage object]
    DelObj --> Orig{product image original?}
    Orig -->|yes| Casc["cascade: delete 200 / 400 / jpeg<br/>objects + derivative docs"]
    Orig -->|no| Done[done]
```

Deletion is **doc-anchored**: deleting the `arquivos` doc is what frees Storage, so the
same code path covers an explicit delete, a sweep delete, and the produto-delete
cascade. The dedup-resurrection guard skips the object delete if a doc
with the same content-addressed id exists again (a re-upload recreated it).

## Coverage matrix

| Scenario | Covered? | By what |
| --- | --- | --- |
| Normal upload (image / video / media) | ✅ | create-first + `onObjectFinalized` → `finalized` (+ derivatives for images) |
| Re-upload of identical bytes (dedup) | ✅ | content-addressed id → `putArquivo` reuses the existing doc, no re-upload/re-trigger |
| Client dies **before** the doc write | ✅ | nothing created — no debris |
| Client dies **mid-upload** (doc, no object) | ✅ | phantom doc → `sweepPhantomDocs` deletes after grace |
| Client dies **after upload, before url patch** | ⚠️ partial | `uploadState` still finalizes; `url` stays `null` — product images render via derivative URLs; generic media needs a re-patch (deferred refinement) |
| Finalize event missed / lagged | ✅ | `sweepPhantomDocs` self-heals to `finalized` when the object is present |
| Resize fails / partial derivatives | ✅ | `reconcileProductImages` retries; `processProductOriginal` writes only the missing variants |
| Resize trigger fires twice (race) | ✅ | idempotent — second run sees the derivatives exist and only stamps `done` |
| Photo edited out of a produto | ✅ | **eagerly** marked by `onProdutoMediaChanged` → `sweepMarkedForDeletion` deletes after short grace (re-verified); `sweepUnreferencedArquivos` is the 48h backstop |
| Photo moved to `fotosReferencia` | ✅ kept | the sweep finds the reference in its delete transaction and clears the mark; the file is freed only after the reference is deleted |
| Photo removed then re-added before the sweep | ✅ | the re-add clears `markedForDeletionAt`; even if that unmark is missed, the sweep re-verifies the produto reference and clears instead of deleting |
| Bulk/partial save accidentally drops `fotos` | ✅ guarded | only *marks* (reversible) — the grace window + owner re-verify prevent an instant destructive delete |
| Explicit arquivo delete (app/admin) | ✅ | `onArquivoDeleted` frees object + cascades derivatives |
| Re-upload races a delete (resurrection) | ✅ | dedup-resurrection guard skips the object delete |
| Abandoned WhatsApp inbound / composer upload | ✅ | `whatsapp/` / `chat/` candidate → global refcount → transactional delete |
| Mensagem or conversa deleted | ✅ | `onMensagemDeleted` marks; marked sweep preserves shared refs and deletes after the last ref + grace |
| Same arquivo shared across mensagens/conversas | ✅ | global collection-group refcount; no single-message delete |
| Sweep races a new mensagem | ✅ | both sides read the arquivo anchor transactionally; loser retries against winner |
| **Produto deleted** | ✅ | `onProdutoDeleted` cascades owner media; round-robin sweep remains the backstop |
| Manual Firestore-console produto delete | ✅ eventual | owner becomes missing; the round-robin sweep reaps its old media |

## Indexes & cost

This project runs Firestore **Enterprise**, which **auto-creates no indexes**. The
index-dependent sweep queries are declared in `firestore.indexes.json` and must be
deployed manually:

- `arquivos(uploadState, criadoEm)` — the phantom sweep (equality + range + orderBy).
- `arquivos(markedForDeletionAt)` — the marked sweep (range + sort; `null` docs are
  excluded by the range predicate).
- `arquivos(__name__ ASC)` — the round-robin page of the unreferenced sweep. Enterprise
  has no implicit document-key index (#1874): without this entry the page walks another
  arquivos index end to end and sorts in memory, reading the whole collection on every
  tick to keep 100 rows.
- Six single-field, `COLLECTION_GROUP` indexes on `mensagem`: `anexoStorage`,
  `audio.audio`, `image.image`, `video.video`, `sticker.sticker`, and
  `genericDocument.genericDocument`. The OR refcount query depends on all six.
- One single-field, `COLLECTION_GROUP` index on `mensagens.arquivoId` for media
  retained while a WhatsApp contact awaits identification.

All three sweeps are bounded at **100 docs/run**. Grace windows:
`ARQUIVO_ORPHAN_GRACE_HOURS` (48h) for the phantom + unreferenced passes;
`ARQUIVO_MARKED_GRACE_HOURS` (1h) for the marked pass. The round-robin page orders by
document id and rides the declared key index above. Owner refchecks use `getAll` only for
the distinct owners in the page. Mensagem refchecks run with concurrency 8 and
`limit(1)`; only candidates that look unreferenced pay the second transactional query.

`packages/schemas/src/mensagemArquivoRefs.indexes.test.ts` keeps the field inventory and
index declarations synchronized. `apps/functions/scripts/check-sweep-indexes.mjs` explains
every sweep query against the named `default` database — classic `explain()` where the
database accepts it, else (Enterprise refuses it) the SDK's pipeline translation of the
same query — prints each plan with its read counters, and fails if a plan does not ride
its declared index or the round-robin page reads more than its own rows. The emulator
cannot run either explain; this check belongs to the coordinated deployment runbook,
after indexes reach `READY`.

## Known gaps & follow-ups

- **#135 — reference cascade (Phase 3, blocked).** Replace the produto delete-*block* with
  a confirmed cascade (kit entries, marketplace variation links, remote delist) — blocked
  on the remote-delist design, which belongs to each channel's backend (`apps/<channel>`
  and its Functions codebase).

## See also

- [ADR 0010 — Produto deletion lifecycle](/adr/0010-produto-deletion-lifecycle/) — the design decisions behind this lifecycle.
- `apps/functions/CLAUDE.md` — operational notes for the functions + deploy gotchas.
- Source: `packages/storage/src/upload.ts`, `apps/functions/src/arquivos/*`,
  `apps/functions/src/product-images/*`, `packages/schemas/src/mensagemArquivoRefs.ts`,
  `packages/schemas/src/storage/{arquivo,storagePaths}.ts`.
