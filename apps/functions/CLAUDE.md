# apps/functions — CLAUDE.md

Guidance for Claude Code when working in the `@delfrance/functions` package
(the gen2 Cloud Functions, codebase `storage`). The root `CLAUDE.md` still
applies — this file adds what is specific to deploying and building functions.

## What this is

gen2 (2nd-gen / Eventarc) Cloud Functions. Storage lifecycle exports include:

- **`resizeProductImage`** (`onObjectFinalized`) — runs on every non-derivative
  finalize. (1) **Upload confirmed**: flips the owning `arquivos` doc's
  `uploadState` to `'finalized'` (`src/arquivos/markUploadFinalized.ts`) — the
  authoritative "the bytes arrived" signal, for images, videos AND generic media.
  (2) **Resize**: for a fresh product-image original (`src/product-images/guards.ts`:
  `produtos/<produtoId>/originals/<hash>.<ext>`, `image/*`, no `resized=true`
  loop-guard marker) generates the **200px / 400px / full-JPEG** derivatives + docs, flattened on white; each derivative doc records `larguraPx`/`alturaPx` (derivatives rendered before that have neither and are not re-rendered).
- **`reconcileProductImages`** (`onSchedule`, every 48h) — backfills derivatives for
  originals the trigger never finished (issue #189). Uploads are content-addressed
  and deduped, so a re-upload won't re-fire the trigger; instead, the client stamps
  each original's `arquivos` doc `resizeState: 'pending'`, the resize flips it to
  `'done'`, and the sweep queries ONLY `where resizeState == 'pending'` — a filtered
  query (O(missing)), never a full catalog scan, **because** `arquivos(resizeState)`
  is declared in `firestore.indexes.json` (it was not until the 2026-12 read-cost
  audit, so every run scanned all arquivos; `reconcileSweep.indexes.test.ts` pins
  the pairing). Both share the idempotent
  `processProductOriginal` (`src/product-images/processOriginal.ts`), which writes
  only missing derivatives and skips the download when complete. Both call it via
  `resizeOriginalIsolated`: an original sharp cannot decode (HEVC HEIC, corrupt) is
  stamped `resizeState: 'failed'` and leaves the queue — it used to abort every sweep.
  ⚠️ **Live diagnostic for "some produtos show no thumbnail":**
  `scripts/check-derivatives.mjs` (read-only, `limit()`-bounded; its `resizeState`
  query rides the `arquivos(resizeState)` index once that is deployed — before it
  is, every run scans all arquivos, and Enterprise bills data scanned).
  It reports the `resizeState: 'pending'` backlog with its oldest entry, and
  over a sample of produtos how many cover fotos name a derivative document that
  **does not exist**. That last count separates the two causes: a produto whose
  photo renders in the editor but not in the list has an intact ORIGINAL and a
  missing DERIVATIVE, and whether any derivative resolves at all tells you if
  this is a regression or if resize has never run against the project.
- **`onArquivoDeleted`** (`onDocumentDeleted('arquivos/{id}')`) — doc-anchored
  Storage cleanup: deleting an `arquivos` doc deletes the object it owned; for a
  product-image original it cascades to the 3 derivative objects + docs. Core logic
  in `processArquivoDeletion` (exported for the emulator suite); a dedup-resurrection
  guard skips the delete if a doc with the same content-addressed id exists again.
  Pairs with the **create-first** upload contract in `@delfrance/storage`: the doc
  is written BEFORE the bytes (so a dead upload leaves a `uploadState: 'pending'`
  phantom, not an orphan object) and the object carries its `arquivoId` in custom
  metadata. ⚠️ Like every Firestore access here, the trigger targets the **named
  `default`** database (`database: FIREBASE_DATABASE_ID ?? 'default'`) — see
  gotcha #8; a trigger that omits `database` binds to `(default)` and never fires.
- **The media step of `onProdutoChanged`** (`reconcileProdutoMediaMarks`, update events
  only) — the eager produto-**edit** reaper (sibling of the planned produto-**delete**
  #136). It was a function of its own, `onProdutoMediaChanged`, until a produto save
  was made to start one function less (2026-12; `DEPLOY.md`, "Removed functions").
  The event says WHICH arquivos a write touched; the STORED produto decides what to do
  with each, because that trigger retries and an event can arrive late. Diffs the
  edit's `before`/`after` `fotos` + `videos` + `anexos` arrays by **arquivo id**
  (`arquivoIdDaRefDeMidia`, so `arquivos/<id>` ≡ `documents/arquivos/<id>`); a ref
  that disappeared → stamp `markedForDeletionAt: now` on that `arquivos` doc; a re-added ref
  → clear it (`null`). The mark is a **signal only** — `sweepMarkedForDeletion` does the
  delete after a short grace + owner re-verify, so a buggy/bulk save that drops `fotos`
  can only mark (reversibly), never instantly destroy photos. Core
  `reconcileProdutoMediaMarks` (exported for the emulator suite); one batched `getAll` +
  `WriteBatch`, touching only existing `arquivos` docs (already-swept ref → no-op, no
  resurrected phantom). Writes never touch `produtos` → no self-retrigger. Plain admin
  writes (no pipeline) → fully emulator-testable. All three media kinds are product-scoped
  (`produtos/<id>/originals|videos|anexos`). Targets the named `default` database (gotcha #8).
- **`onMensagemDeleted`** (`onDocumentDeleted('chat/{conversaId}/mensagem/{mensagemId}')`)
  — extracts the six supported arquivo refs, de-duplicates both legacy ref encodings, and
  stamps `markedForDeletionAt` only on governed `whatsapp/` / `chat/` media. It never
  deletes directly because one arquivo may be shared across messages or conversations;
  the scheduled sweep performs the global recheck. This also makes the conversa cascade
  naturally mark every referenced attachment as it removes the mensagem subtree.
- **`onFotoReferenciaDeleted`** (`produtos/{id}/fotosReferencia/{arquivoId}`) — marks the
  file of a deleted reference photo. ⚠️ That doc's id IS the arquivo id: both sweeps delete
  owner media only through `reconcileOwnerArquivoCandidate`, which reads the gallery and
  the reference in one transaction. Never delete an owner arquivo around it.
- **`reconcileArquivoOrphans`** (`onSchedule`, every 48h) — orphan cleanup, **three**
  bounded passes (ADR 0010 Phase 2), all **oldest-first** and excluding the grace
  window **in the query**. **Marked sweep** (`sweepMarkedForDeletion`, runs first —
  cheapest): `arquivos where markedForDeletionAt<cutoff orderBy markedForDeletionAt asc`
  (single-field index `arquivos(markedForDeletionAt)`, short grace
  `ARQUIVO_MARKED_GRACE_HOURS` default 1h) — deletes what `onProdutoChanged`'s media step
  flagged, re-verifying owner refs with `resolveReferencedArquivoIds` and mensagem refs
  with indexed canonical-mensagem and pending-contact collection-group queries (a live
  ref clears the mark instead). Plain
  Admin queries, no pipeline → emulator-testable. **Phantom-doc sweep** (`sweepPhantomDocs`):
  `arquivos where uploadState=='pending' AND criadoEm<cutoff orderBy criadoEm asc`
  (composite index `arquivos(uploadState, criadoEm)`) whose object never arrived →
  delete the doc (or self-heal to `'finalized'` if the object IS present).
  **Unreferenced sweep** (`sweepUnreferencedArquivos`, the **backstop** for what the
  eager mark missed): owner media (`produtos|tabMedi`) and mensagem media
  (`whatsapp/<contaId>` / `chat`) past the grace window with no live reference → delete
  (then `onArquivoDeleted` frees the object + cascades any derivatives). **Round-robin
  paging (#234)**: candidates come
  from `fetchArquivoPage`, a **classic** `orderBy(FieldPath.documentId())` query
  riding the declared `arquivos(__name__ ASC)` index, paginated with
  `startAfter(lastKey)` — no pipeline, no server-side age/ownership filter. The
  grace-window (`criadoEm<cutoff`) and owner-media (`parseOwnedMediaDir`) scoping
  happen on the fetched page, in code. The last key reached is persisted to
  `arquivoOrphanSweepState/cursor` (admin-only, not in `ALL_DOMAINS`); the next tick's
  page starts right after it, and a page shorter than `BATCH_LIMIT` (end of the
  collection in key order) wraps the cursor back to `null`. This guarantees every
  arquivo is examined within `ceil(total / BATCH_LIMIT)` ticks regardless of orphan
  density — fixing the old oldest-`criadoEm`-first scan's liveness gap (a large head
  of long-lived referenced photos could starve newer orphans out of the window
  forever). The reference check is still an **owner-document lookup**, NOT a
  collection scan: a product arquivo encodes its owner `produtoId` in its storage
  path, so `resolveReferencedArquivoIds` reads ONLY the produtos owning the candidate
  batch (one batched `getAll`, field-masked to `fotos`/`videos`/`anexos`) —
  O(distinct produtos), never O(all produtos). Both the page fetch and the owner
  lookup are **seams** (`fetchPage` / `resolveReferenced`) the emulator suite can
  override, though neither needs a pipeline anymore. Mensagem candidates use the six
  canonical field indexes plus `whatsappVinculos/*/mensagens.arquivoId`, with bounded
  concurrency; both final queries + the arquivo-doc delete are repeated inside an Admin
  transaction. Canonical mensagem and pending-contact writers read the same arquivo
  anchor in their own transaction, closing both delete/create race orders. Grace is
  `ARQUIVO_ORPHAN_GRACE_HOURS` (0 in tests); `criadoEm` is
  microseconds-since-epoch (schema default `nowMicros()`).
  ⚠️ **Index requirement**: this Enterprise edition creates NO index automatically
  — the three arquivo sweep indexes (`arquivos(uploadState, criadoEm)`,
  `arquivos(markedForDeletionAt)` and the key index `arquivos(__name__ ASC)`), the
  six single-field `mensagem` collection-group indexes and `mensagens.arquivoId` are
  declared in `firestore.indexes.json` and must be deployed manually; verify them live
  with `scripts/check-sweep-indexes.mjs`, which explains each query's pipeline PROXY
  (Enterprise refuses classic `explain()`). ⚠️ **The round-robin page needs its index
  too (#1874)** — "document-key ordering is native, no index needed" is Firestore
  STANDARD. Enterprise has no implicit key index, and the page does not fail without
  one: it walks a dense arquivos index end to end, cuts the cursor residually and
  sorts in memory, so every 48h tick reads the whole collection for 100 rows. The
  emulator cannot show this (Standard edition); the diagnostic's page section and
  `src/arquivos/arquivoOrphanSweep.indexes.test.ts` are the guards.

- **`onProdutoDeleted`** (`onDocumentDeleted('produtos/{produtoId}')`) — the
  authoritative produto delete cascade (#226/#136/#199), core
  `cascadeProdutoDeletion(db, produtoId)` (exported for the emulator suite). On a
  produto delete (parent OR variation child) it does two things: **(1) #136** —
  one `deleteDocumentSubtree` over the produto's OWN document ref, deleting the
  (already-gone) doc **plus its entire descendant subtree** — all 14
  subcollections Firestore would orphan (`estoques` + the nested
  `historicoEstoque`, `imposto`, `extraData`, `historicoDePrecos`,
  `historicoDeCusto`, `historicoDeModificacoes`, and the seven marketplace links
  `produtoMercadoLivre` / `variacaoMercadoLivre` / `prodshopee` / `variashopee` /
  `produtoMagalu2` / `prodAmazon` / `produtolojaintegrada`), no name enumeration,
  new subcollections swept automatically; **(2) #199** — variation children are
  SIBLING top-level docs (`produtos where paiId == id`), not descendants, so a
  per-child subtree walk deletes each child + its subtree directly. The child
  delete re-fires this trigger; the trigger passes the deleted doc's own `paiId`
  (already in the event, no extra read) so that re-entry **skips the children
  query** — variations are one level deep, so it could never find anything. The
  client `deleteProdutoCascade` now deletes ONLY the parent doc (the
  inbound-reference guard stays client-side); this trigger is the sole cascade,
  with no dependency on the client/e2e cleanup. Idempotent — Eventarc delivers
  at least once, so never assume a first run.
- **`onEstoqueDeleted`** (`onDocumentDeleted('produtos/{produtoId}/estoques/{estoqueId}')`)
  — sweeps a single estoque's `historicoEstoque`, core `cascadeEstoqueDeletion`
  (exported for the emulator suite — the test used to re-implement the sweep
  inline and import nothing, so it asserted nothing about shipped code).
  Covers a standalone estoque delete; the produto-wide cascade already deletes
  history directly, so its re-fires of this trigger are idempotent no-ops.
- **`onOperacaoDeleted`** (`onDocumentDeleted('operacao/{operacaoId}')`) — sweeps
  an operação's `regras` subcollection, core `cascadeOperacaoDeletion` (exported
  for the emulator suite). Retires the client-side batched cascade
  `deleteOperacaoCascade` used to run from `apps/web/lib/operacoes/clientPort.ts`
  (#354); the two `/operacoes` pages now `deleteDoc` the parent only.
- **`onCategoriaDeleted`** (`onDocumentDeleted('categorias/{categoriaId}')`) —
  sweeps a categoria's `imposto` subcollection (the legacy Dart getter was named
  `impostocategoria`; the Firestore collection id is `imposto`), core
  `cascadeCategoriaDeletion` (exported for the emulator suite). Categoria had NO
  client-side cascade at all before this (#354) — a plain `deleteDoc` left
  `imposto` permanently orphaned.
- **`onBalancoDeleted`** (`onDocumentDeleted('balanco/{balancoId}')`) — sweeps a
  balanço's `movimentos` + `relatorios` subcollections, core
  `cascadeBalancoDeletion` (exported for the emulator suite). Unlike the other
  cascades this one is not merely a convenience: `relatorioBalancoMeta` is
  `serverOwned`, so the client is *denied* the writes its own delete cascade
  would need — deleting a balanço from the UI can only remove the parent doc, and
  without this trigger every finalize report would be orphaned permanently.
- **`onIntegracaoDeleted`** / **`onIntFreteDeleted`** / **`onMetodoPagamentoDeleted`**
  (`onDocumentDeleted`) — three credential-store cascades built from ONE factory,
  `defineCascadeCaroGenerico` (`src/lib/cascadeCaroGenerico.ts`), registered in
  `src/cascades/caroGenericoTriggers.ts`. Core `cascadeCaroGenerico(db, path, id)`
  (exported for the emulator suite) is a single `deleteDocumentSubtree` call.
  Before these, deleting a channel account / freight integration / payment method
  left a live OAuth `refresh_token` readable behind it — `metodo_pgto/{id}/credenciais`
  is default-deny for clients, so nothing but a trigger could ever reclaim it.
  **"Caro" is the warning label, not a joke**: the walk calls `listCollections()`
  on every document it reaches, leaves included, so the toll scales with subtree
  SIZE. It is noise on a two-document credential subtree deleted a few times a
  month, and the wrong tool on a **hot delete path** — width alone is not
  disqualifying (see `onConversaDeleted`), delete FLOW is. The walk is
  discovery-driven on purpose: it reclaims `integracao/{id}/brandshopee`, which
  `integracaoMeta.cascade` never declared.
- **`onConversaDeleted`** (`onDocumentDeleted('chat/{docId}')`) — the fourth
  cascade off the same factory, and the only **budgeted** one (#980). A conversa's
  `mensagem` subcollection was the largest of the six declared-but-unenforced
  cascades: every deleted conversa orphaned its entire message history,
  permanently and invisibly. #980 proposed a targeted kinded sweep instead,
  because `mensagem` docs are LEAVES and each one costs a `listCollections()` that
  returns nothing; **owner call was to use the factory anyway** — an operator
  deletes a conversa by hand and almost never, so the toll is paid once, and the
  discovery walk keeps reclaiming whatever the legacy corpus left under a conversa
  that this repo never modeled.
  ⚠️ **It is the one cascade that can outlast an invocation**, so it is the one
  with a defined truncation contract: `budgetMs: 400_000` under
  `timeoutSeconds: 540` (`BUDGET_MS_PADRAO` / `TIMEOUT_SECONDS_PADRAO`, sized like
  `ORCAMENTO_MS` in `aplicarBalanco.ts`). At the budget the walk stops CLEANLY,
  `deleteDocumentSubtree` closes its BulkWriter so everything reached is
  committed, and the handler throws `CascadeTruncatedError` — which is why this
  trigger alone is defined `retry: true`. The redelivered event re-walks a
  strictly smaller subtree, so progress is monotone. Without the budget the
  runtime would just kill the walk mid-flight: queued deletes never flushed,
  nothing logged, remainder orphaned exactly as if no cascade existed.
  ⚠️ `retry` is **derived from `budgetMs`**, never passed separately — the other
  three stay at `retry: false`, where a redelivery could only reproduce a
  permanent failure the BulkWriter already exhausted. A `failedDeletes` report
  never throws under either mode.
- ⚠️ **`pedidos` and `clientes` declare a cascade and deliberately have NO
  trigger** (owner call, 2026-08) — both carry fiscal data an emitted NF-e still
  depends on (`pedidos/{id}/nfev4`; and a cliente's endereço, which the NF-e
  orchestrator reads LIVE by ref rather than from a snapshot). They orphan on
  purpose; the reasoning is recorded at each `cascade:` declaration in
  `packages/schemas`. (`chat/{conversaId}/mensagem` used to be listed here; it is
  enforced as of #980 — see `onConversaDeleted` above.)
- ⚠️ **`filiais` deliberately has NO delete-cascade trigger either** (#1626).
  Its live subtree is broader than the original #517 inventory:
  `enviNfe` (signed SEFAZ request/response records), `inutilizacao` (signed
  requests + protocols), `nfeconfig`, admin-only `certificadoSecreto`, and
  `simplesnacional/default/apuracoes`. The stored A1 is also resolved directly
  by `filialId` for later NF-e operations. A cascade would destroy fiscal data;
  a parent-only delete would orphan it. The chosen root policy is therefore no
  client hard delete: `filialMeta.permissions.delete = null`, emitted as
  `allow delete: if false` with no `su` bypass. This root guard does not make
  descendants immutable — their metas own their direct update/delete policy —
  and #1626 adds no in-product retirement/deactivation path. Do not add
  `onFilialDeleted` to the caro-generico list.
- ⚠️ **None of the ten cascades may use `db.recursiveDelete` (#728).** It
  issues a kindless all-descendants query — `COLLECTION_GROUP * SELECT __name__
  LIMIT 5000` — which this Enterprise edition cannot index and cannot be *given*
  an index for: there is no wildcard index and no field predicate to seek on, so
  the console's "create index" button opens a blank form. It full-scans silently
  (nothing throws) and Enterprise bills data scanned: **~6,184 documents per
  call, 9,234 calls in 7 days = 93% of the staging project's read volume**, at
  the same price whether the produto had fifty subcollection docs or none. The
  replacement is `deleteDocumentSubtree` from `@delfrance/data/admin`, which
  asks `listCollections()` (~5 read units) and then runs one kinded, key-bounded
  keys-only query per subcollection that actually exists. **Do not swap it back
  for a schema-derived name list either** — Flutter writes subcollections
  `ALL_DOMAINS` does not register (`variacoesml` is the one the emulator suite
  pins), so a registry walk orphans them silently. Verify live with
  `scripts/check-delete-cost.mjs`.
- **`onProdutoChanged` is `retry: true`** (and 512 MiB): an instance killed for memory
  drops every event it holds, with no error anywhere, and variations silently kept old
  prices. So each step must survive a repeated, late (up to `LIMITE_DE_REENTREGA_MS`)
  or out-of-order delivery: write from the STORED state, never from `event.after`.
  The price copy reads parent + children in the transaction that writes them.
- **`onProdutoChanged`'s kit sweep** (`reapontarKitsQueReferenciam`,
  `src/produtos/onProdutoChanged.ts`) — repoints inbound KIT REFERENCES when a produto's `filhoUnicoId` moves (#1398):
  one `componentesKitKeys array-contains` query per moved id, then a rule-7
  **tier 1** write per referencing kit. It exists because the #1402 migration
  deliberately skips produtos that sell on ML — publish's `'adotar'` arm converts
  one later, and a kit naming it then reads 0 and the sweep pushes that 0 to ML.
  ⚠️ **Inline, not a queue, because of frequency.** It fires on a pointer MOVE,
  which happens about once per produto ever, so its `O(kits containing the
  component)` fan-out — ADR 0014 measured **~2 000** for the printed-shirt
  catalogue, where every kit shares the same blank shirt + print — is paid
  almost never. It is also why `cleanupInboundKitReferences`' unguarded 400-doc
  batch is not the precedent it looks like (that sweep almost always matches
  zero rows, because the client BLOCKS deleting a referenced produto). Capped at
  200 kits, above which it writes nothing and defers to
  `migrate:produto-sem-variacoes --target kits`; read the census's worst-fan-out
  line before raising the cap, and if the corpus is near ADR 0014's ~2 000 the
  answer is a queued, paged worker over the
  `produtos(componentesKitKeys CONTAINS, __name__ ASC)` index, not a bigger cap.
  ⚠️ **There is no kit weight/box rollup any more (#2358).** A kit's
  `pesoBrutoKg`/`pesoLiquidoKg`/`alturaCm`/`larguraCm`/`profundidadeCm` are
  computed ON DEMAND from its components at send/quote time
  (`dimensoesEfetivas`, `packages/schemas/src/produto/pureLogic/dimensoesKit.ts`),
  and no send/quote path reads a kit's stored values (only a kit with no
  components still answers with its own), so a component edit fans out to
  nothing. The `recalcularDimensoesKit` queue worker that kept those stored values
  current was deleted with its `KIT_ROLLUP_TASKS_*` env — do not bring back a
  trigger that writes them: a stored copy is exactly what went stale before.
  Stored values on existing kits were left untouched (no migration).
- **`onPedidoChanged`** (`onDocumentWrittenWithAuthContext('pedidos/{pedidoId}')`)
  — the SOLE writer of BOTH pedido audit trails: the order state
  (`pedidos/{pedidoId}/historicoEstadoPedido`) and the freight state
  (`pedidos/{pedidoId}/historicoFtIni`, tracking the EMBEDDED
  `freteInicial.estado` — no separate document to observe, which is exactly why
  it rides this trigger instead of its own). Replaces three hand-written
  appends at the call sites (the web editor, the client pagamento reconcile, the
  Mercado Pago admin reconcile) which together covered only 3 of the ~12 paths
  that change `estado` — every Mercado Livre writer and every creation path wrote
  no row at all. Observing the document instead of the call site makes coverage
  total: any writer, from anywhere, now produces a row, and
  `historicoEstadoPedidoMeta.serverOwned` denies client writes so the trail cannot
  be forged or erased (no `su` bypass). Records the opening `estado` on create and
  one row per transition after that — **per trail**, so ONE pedido write records up
  to TWO rows, one for each estado that actually moved (a Frete tab save typically
  moves only the freight one). A pedido with no `freteInicial` block never produces
  a frete row at all, and a delete or a write that left BOTH estados alone exits on
  the fast path with no reads/writes. Idempotent: each row's doc id IS
  `event.id`, so an at-least-once redelivery **overwrites its own row** instead
  of appending a duplicate — the two rows of one event share that id harmlessly,
  they live in different subcollections. `data` comes from `event.time` (never
  `Date.now()`) so the rewrite is normally content-identical too; the one
  exception is the `nowMillis()` fallback for an unparseable `event.time`, which
  can re-date a retried row but still cannot double-write it. ⚠️ The trails do NOT share a
  time unit: `data` is microseconds on `historicoEstadoPedido` and **milliseconds**
  on `historicoFtIni` (the unit the legacy Flutter ODM writes — `maybeDateTimeToJson`
  is `millisecondsSinceEpoch`), so a row-builder copied across is off by 1000×.
  **The repo's first `WithAuthContext`
  trigger** — `resolveUsuarioOuterRef` maps `event.authId` to
  `documents/usuarios/<uid>`, but only when it is uid-shaped: `authType` has no
  `user` literal (client-SDK writes arrive as `api_key`, console writes as
  `unknown` carrying an EMAIL), so anything not uid-shaped stores `null` rather
  than a wrong actor. Admin-SDK writes (webhooks, ML import) correctly record
  `null`. ⚠️ The actor CANNOT be verified in the emulator — it hardcodes `authId`
  to `fake-auth-id@gmail.com` (firebase-tools#7609, closed as not-planned); the
  emulator suite covers the write/idempotency and the resolver is unit-tested.
  No self-retrigger (the write lands in a subcollection). Targets the named
  `default` database (gotcha #8).
  It also opens and closes the `entregaComProblema` avisos
  (`pedidos/avisoEntregaComProblema.ts`): a Melhor Envio freight entering or leaving
  `falhaNaEntrega` / `suspenso`. Here and not in `apps/melhor-envio` because an
  operator's own edit has to close the row too.
- **`onPagamentoChanged`** / **`onIncidenteChanged`**
  (`onDocumentWrittenWithAuthContext`, both built from
  `makeModificationHistoryTrigger`) — the two covered subcollections of the
  pedido modification history. The pedido DOCUMENT's own entry rides
  `onPedidoChanged` above rather than getting a fourth trigger: that
  function already observes every pedido write, so a separate one would double
  the event cost to record the same thing.
  ⚠️ **All three write ONE collection**, `pedidos/{id}/historicoDeModificacoes`,
  with child rows tagged `subcolecao: 'pagamentos' | 'incidentes'` — the same
  shape produto uses for `extraData`/`imposto`. That is what makes a pedido's
  edit history one chronological feed, and it supersedes the legacy Flutter
  `histpgto` (which recorded only `status_pagamento`, and only on saves made
  through one Dart method).
  ⚠️ **A pedido DELETE writes a tombstone, where produto returns early.** The
  difference is caused, not chosen: `onProdutoDeleted` sweeps a produto's
  subtree so the row would be swept or orphaned anyway, while `pedidos`
  deliberately has NO delete trigger — nothing sweeps here, so the row survives
  and is then the only record that the order existed and who removed it. For the
  same reason `requireParentExists` is left **OFF** on both subdoc sources: it
  would drop a pagamento delete arriving after its pedido is gone, i.e. exactly
  the event that most needs auditing.
  ⚠️ `PEDIDO_HISTORY_IGNORE_FIELDS` **imports** `CAMPOS_ESTOQUE_SYNC` rather
  than retyping it — `sincronizarEstoquePedido` writes those three fields back
  seconds after the save that caused them and does not stamp
  `ultimaModificacao`, so omitting any of them means every stock-moving save
  leaves a second, "Sistema"-attributed phantom row (#972's failure, one trail
  later).
  **Retention is a Firestore TTL policy** (#651) on a SEPARATE field, `expiraEm`
  — a real `Timestamp` (`ttlExpiry()` in `@delfrance/schemas`), because the
  policy ignores the int `timestamp`. `recordModification` stamps it from each
  root's REQUIRED `retencao` (`historyRoots.ts`): produto 365 days, pedido and
  operação six years; `delete` rows and produto `precos`/`custo` rows get NO stamp and live
  forever. The policy itself sits in `firestore.indexes.json` (`TTL_POLICIES`).
- **`onOperacaoChanged`** / **`onRegraImpostoChanged`** (both from
  `makeModificationHistoryTrigger`, #650) — `operacao/{id}/historicoDeModificacoes`,
  regras tagged `subcolecao: 'regras'`. `requireParentExists` is **ON** for both,
  as in produto: `onOperacaoDeleted` sweeps the subtree, so an operação delete
  records nothing. ⚠️ `clientes` has NO history on purpose: the rows would copy
  CPF, phone and address (LGPD). Decide the fields and the retention first.
- ⚠️ **The whole modification-history family uses
  `onDocumentWrittenWithAuthContext`**, including the three produto triggers,
  which were plain `onDocumentWritten` before. `resolveUsuarioOuterRef`
  (`src/lib/authContext.ts`) is shared by it and the pedido estado trails. That
  variant registers a **different Eventarc event type**
  (`…document.v1.written.withAuthContext`), so a redeploy of an existing
  function may need a delete + redeploy — see gotcha #7 — with a short window in
  which those writes record no history.
- ⚠️⚠️ **`onPedidoEstadoChanged` was RENAMED to `onPedidoChanged`** (the file is
  now `pedidos/registrarHistoricoPedido.ts`) because it stopped being an
  estado-only recorder — it writes all three pedido trails. The export key IS the
  deployed function name, so this is a NEW function to Firebase and the old one
  is **not** replaced by the deploy. It must be deleted explicitly, or it lingers
  and keeps writing the estado/frete trails from its stale code:
  ```bash
  firebase functions:delete onPedidoEstadoChanged --region <FUNCTIONS_REGION> --project <id> --force
  ```
  Both rows are keyed on `event.id`, so while both exist the duplicate estado /
  frete writes are content-identical and harmless — the zombie is a cost and
  clarity problem, not a correctness one. Deleting cloud functions is a
  destructive shared-infra action: **ask the user to run it.**
- **`aplicarEstoque`** (`onCall` — the repo's FIRST HTTPS callable) — server-owned
  estoque write path for the web client (replaces the direct client `writeBatch`
  from PR #217). Enforces auth + `PERM.estoque.write` itself (the `su` super-user
  claim short-circuits, like the rules) since the Admin SDK bypasses Firestore
  rules; the ruleset stays OPEN on `estoques` (ADR 0010). ⚠️ That was justified by
  a dual run which does not exist (root `CLAUDE.md` rule 8) — tightening it to
  `serverOwned` is an open question, not a settled design. Split per op into
  the exported (no-auth) `aplicarLocalizacao` / `aplicarMovimento` cores the
  emulator suite drives directly. **Movements** (#387, the old Flutter backend's
  transform design): ONE atomic **read-free WriteBatch** — the merge-set is the
  getOrCreate, entrada/saída deltas are server-side `FieldValue.increment`s,
  `quantidadeReservada` is floored at 0 by a follow-up `FieldValue.maximum(0)`
  write on the SAME doc (a batch's writes apply in order), `ultimaModificacao` is
  monotonic via `maximum(now)`, and `dataCriacao` uses `minimum(now)` (set-if-
  missing); balanço writes the absolute counted values with the reservada clamped
  in code. Server-owned arithmetic also self-heals stored non-numbers (transforms
  SET the operand). ⚠️ `FieldValue.maximum`/`minimum` exist only on firebase-admin
  14 / `@google-cloud/firestore` ≥ 8.6.0 (absent in v7) — one more reason this
  package stays on admin 14. `aplicarMovimento` reuses `planMovimentacao`
  (`@delfrance/data/produto`); `aplicarLocalizacao` keeps its small read-transaction
  and updates ONLY `localizacao` on an existing estoque (quantities are
  movement-owned; no `ultimaModificacao` bump on an existing doc — but the
  first-touch create still initializes `ultimaModificacao: now` like every other
  create path). ⚠️ On the app's critical path: the staging estoque tab + the estoque
  Playwright e2e only work once this is DEPLOYED — see the Deploying section in `apps/functions/CLAUDE.md`.
- **`ignorarProblemasAnuncio`** (`onCall`) — "Ignorar"/"Reabrir" on
  `/produtos/problemas` (`problemasAnuncio` is `serverOwned`). `PERM.produto.write`
  or `su`. Each row is written only while it still holds the problem the operator
  saw; the others are reported, not failed.
- **`reconciliarPagamentoPedido`** (`onCall`) — server-owned pedido `estado`
  reconcile for the web client (#308). The client SDK can't read a query inside
  `runTransaction`, so summing a pedido's pagamentos client-side before the tx
  let two concurrent reconciles (different tabs/sessions) settle on a stale
  estado. Delegates to the Admin-SDK `reconcilePedidoEstado`
  (`@delfrance/data/admin`), which reads the pedido AND every pagamento in ONE
  transaction. Same auth model as `aplicarEstoque`: `PERM.pedido.write` (or
  `su`), Zod-validated `{ pedidoId }`. ⚠️ On the app's critical path: the
  Pagamentos tab's `reconcileEstado()` calls this callable, so the pedido
  estado auto-transition only works once this is DEPLOYED — see the Deploying section in `apps/functions/CLAUDE.md`.
  The pedido editor calls it too, after a save that moved `valorCobrado` (or,
  #367, the troca devolução credit counted beside the payments), with
  `aposAlterarTotal: true` (#703) — the server then reconciles only while
  the estado IT reads still lets the total move (so a Mercado Livre pedido
  promoted to `emProcessamento` in the gap is left alone) AND the pedido's
  integração `tipo` is not a marketplace (whose ladder owns the estado —
  otherwise an ML pedido still in `carrinho` with an `aprovado` pagamento
  would jump to `pago` past #791's prerequisites). ⚠️ Deploy this BEFORE
  the web that sends the flag: an older deploy strips the unknown key and
  reconciles unguarded. The web retries transient failures (≤3 attempts) —
  safe only because the reconcile is idempotent. The estado rule now counts the
  troca devolução credit (minus crédito loja pagamentos) as paid — see
  `coberturaDoPedido` in `packages/schemas/src/pedido/pureLogic/cobertura.ts`.
  The credit can settle a pedido to `pago`, but only money paid beyond the
  returned value makes it partially paid (#367 OD4), so a credit-only partial
  troca stays in its estado with the items editable.
- **`finalizarBalanco`** (`onCall`) + **`processarBalanco`** (`onTaskDispatched`)
  — the server-owned stock-apply half of the balanço feature (#458), replacing a
  legacy Flutter finalize that wrote client-supplied quantities straight to
  `estoques` with no server validation. The payload is only
  `{ balancoId, zerarNaoContados }`: **every** quantity, plus `motivo`, `tipo`
  and `usuarioOuterRef`, is derived server-side from the balanço's own
  `movimentos` and its server-owned fields. The callable enforces
  `PERM.estoque.write` (with the `su` short-circuit) and takes the workflow lock
  in ONE transaction — the lock is unforgeable because both fields it tests
  (`estado`, `dataFinalizado`) are in `balancoMeta.serverOwnedFields`, so a
  double-finalize fails `failed-precondition` rather than re-applying. The worker
  then runs two phases: (A) aggregate the movimentos into deterministic
  `relatorios` shards, (B) apply each shard in 100-produto transactions. ⚠️ It is
  **resumable, not atomic** — Cloud Tasks redelivery and the 540s timeout are
  both normal, so idempotency is per-produto via a deterministic
  `historicoEstoque` doc id (`balanco-<balancoId>`): a produto whose marker
  already exists is skipped, which is what stops a retry recomputing
  `contado − atual` against a value the first run already moved. Reuses
  `planMovimentacao` + `movimentoEstoqueWrite` (both exported from
  `aplicarEstoque.ts`) so the balanço and manual-editor paths cannot drift on the
  reservada clamp or the `maximum(now)` stamp. ⚠️ The phase-A aggregate is a
  **Pipelines** query gated on `FIRESTORE_EMULATOR_HOST`, not on a caught error:
  the emulator is Standard edition and rejects pipelines while still exposing
  `db.pipeline()`, so probing for support answers yes and then fails at
  execution. ⚠️ `processarBalanco`'s export name **is** its Cloud Tasks queue name
  (`BALANCO_QUEUE` in `balancoTasks.ts`) — rename both together, and note the
  queue is NEW infrastructure the deploy has to create.
- ⚠️ Every trigger and callable above is a **second writer** on a document the
  web client, another handler, or a retry of this very trigger may be writing at
  the same instant — pick a tier from root `CLAUDE.md` Critical rule 7 and record
  which one at the call site (ADR 0011). `aplicarEstoque` is the tier-0
  reference (commutative/monotonic transforms, nothing to compare);
  `reconcilePedidoFromPagamento` is the tier-2 one (watermark compare inside the
  transaction).
- ⚠️ Every trigger and callable above targets the NAMED `default` database
  (gotcha #8). `@delfrance/auth` is a build-time dep (esbuild-bundled, like
  data/schemas) for `hasPerm`/`PERM`.

- The entry (`src/index.ts`) is **esbuild-bundled into a single ESM file**.
  Only `firebase-admin`, `firebase-functions`, `@google-cloud/firestore` (the
  balanço aggregate imports builders from `@google-cloud/firestore/pipelines`),
  and `sharp` are `external`; everything else (incl. `@delfrance/data`,
  `@delfrance/schemas`, `@delfrance/ai` and its `@google/genai`) is inlined.
  ⚠️ `build.mjs` prepends a `createRequire` banner because some inlined CommonJS
  (`google-auth-library`) calls `require('child_process')`, which esbuild's ESM
  output cannot serve: without it the bundle dies at LOAD with `Dynamic require of
  "child_process" is not supported`, taking every function of the codebase with
  it. `node -e "import(...)"` hides this; check with `node --input-type=module`.
- The function **region is inlined at build time** (`build.mjs`, esbuild
  `define`), and REQUIRED — there is no default, so an unset value stops the
  build. It must equal the Storage bucket region, which the gen2
  trigger must match. It is **never** read from `.env.local` (secrets). Override
  for another env via the `FUNCTIONS_REGION` env var only.

## Access administration (`src/access/`)

The cargo/usuario authorization coordinator (#559; design:
`apps/functions/src/access/ACCESS_OPERATIONS.md`). Every transaction lives in
`@delfrance/data/admin/cargo-claims`; these files never name the transaction API
(`firestore-transaction-inventory.test.js`).

- **Async half** (`processAccessOperation.ts`): `onAccessOperationCreated`
  (create of `accessOperations/{id}`, `retry: true`) enqueues the operation;
  `processarOperacaoAcesso` (`onTaskDispatched`, export name = queue name, one
  dispatch at a time, `timeoutSeconds` = `WORKER_TIMEOUT_SECONDS`, 5 attempts)
  runs one validation/application slice and enqueues the next while the operation
  is in progress and no other delivery holds its lease;
  `recoverAccessOperations` (every 5 min) re-enqueues the operation that
  `accessControl/current` names when it is not `failed`, its lease has expired and
  it has made no progress for a minute. No enqueue under `FIRESTORE_EMULATOR_HOST`
  (the lanes drive the worker core themselves). One of `DEPLOY.md`'s three Cloud
  Tasks targets: same `TASKS_INVOKER_SA` treatment.
- **Sync half** (`accessApi.ts`, #2264): three `onCall`s, ported from the `/api/admin/*`
  routes of the deleted `apps/integrations`. The un-wrapped `*Handler`s are exported
  for tests.
  - `lerAcesso` `{ tipo: 'cargo' | 'usuario' | 'operacao', id }` → `{ value, version }`
    (needs `configuracoes.read`), or the `AccessOperation` (its own actor, or
    `configuracoes.read`).
  - `comandarAcesso`, on `tipo`:
    `editar` `{ action, targetId, operationId, expectedVersion, cargo, usuario }`
    (`action` ∈ createCargo / updateCargo / deleteCargo / updateUser; `targetId` is
    null exactly for createCargo, which targets `operationId`) →
    `{ operationId, targetId }`; `recalcularClaims` `{ uid, operationId }` →
    `{ uid, operationId, targetId }`; `retomar` `{ operationId }` →
    `{ operationId, targetId }`.
  - `criarUsuarioAcesso` (`timeoutSeconds: 120`), the creation body
    `{ operationId, email, nome, senha, cargos, colaborador, isSuperUser }` →
    `{ uid, operationId, targetId }`, uid `access-<sha256(actor:operationId)>`.
    `senha` goes only to `auth.createUser`: never log `request.data`. The client SDK
    gives up at 70 s by default, so call it with `{ timeout: 130_000 }` (a margin past
    the 120 s); otherwise a slow creation surfaces as `deadline-exceeded`, with no
    `operationId`, while the server keeps provisioning.
  - ⚠️ **Transport.** The callable SDK sends an `undefined` value as `null` (the old
    `JSON.stringify` body dropped it), and a `.default()` fills only `undefined`. The
    client must therefore omit undefined keys, in the creation body and in `editar`'s
    `cargo`/`usuario`, or a call the HTTP API accepted fails `INVALID_INPUT`.
  - ⚠️ **Auth.** `onCall`'s own token check skips revocation, so each handler
    re-verifies `request.auth.rawToken` with `verifyIdToken(token, true)` and reads
    the bits ONLY from that result's `permissions`. There is **no `su` short-circuit**,
    unlike the callables above: the coordinator intersects the mask with the actor's
    current authorization. Do not "align" it.
  - **Errors.** `HttpsError` with `details: { status, code, operationId }`: the old
    HTTP status (400 invalid-argument, 401 unauthenticated, 403 permission-denied, 404
    not-found, 409 aborted, 422 failed-precondition, 502/503 unavailable, anything
    else internal) and the coordinator's code. Unclassified errors propagate.
    ⚠️ `details` exists only on what `accessCall` maps. The framework's own
    refusals carry none: an invalid or EXPIRED token (`onCall` checks it before
    the handler, so only a revoked or disabled one reaches the detailed 401), a
    malformed request (`invalid-argument`), and anything unclassified (`internal`).
    Without `details`, the web client maps `internal` / `unavailable` /
    `deadline-exceeded` to `AdminClientNetworkError` (the screen keeps its operation
    id for a resend), and any other code to `AdminClientHttpError` with the status
    derived from the code (else 500), `code` = the SDK's `functions/…` code and
    `operationId` null. That mapping is shared with the assistant's client
    (`apps/web/lib/firebase/callable.ts`), which also strips the ` [409]` the SDK
    appends to a mapped error's message, so the operator reads the server's
    sentence.
  - **CORS.** `cors: ADMIN_ORIGINS` (`src/lib/adminOrigins.ts`, the one list the
    assistant callables below also use) = the CSV `ALLOWED_ADMIN_ORIGINS`, exact
    origins only (an entry with `*`, a path, a trailing slash or uppercase is dropped
    with a warning, because `cors` reads a lone `*` as any origin), plus
    `http://localhost:3000` only when `FUNCTIONS_EMULATOR === 'true'`, which just keeps
    the list non-empty: the emulator's `enableCors` debug feature reflects ANY origin
    for a non-empty list, so no emulator run tests the allow-list. Unset in a
    deployed function ⇒ every browser origin is refused (the installed
    firebase-functions turns `[]` into "no CORS headers"; `accessApi.test.ts` drives
    a preflight through it). Read at module load, so a change needs a redeploy; how it
    reaches the runtime: `DEPLOY.md`.

## Product registration assistant (`src/produtos/assistente/`)

Ported from the `/api/produtos/assistente` routes of the deleted `apps/integrations`
(#2264). Three `onCall`s, named by `PRODUTO_ASSISTENTE_CALLABLE` in
`@delfrance/schemas` (the export name IS the deployed name the browser calls);
client: `apps/web/lib/produtos/assistente/client.ts`. Both paid callables read
`configIa/<CONFIG_IA_PRODUTO_DOC_ID>` (`ativo`, `provedor: 'vertex'`), call Vertex AI with the
runtime service account's Application Default Credentials, and write nothing.

- `sugerirProdutoAssistente` — reviews the draft (photos included) and returns
  proposals to stage; `memory: '512MiB'`, `concurrency: 4` (measured in the file).
- `pesquisarProdutoAssistente` — sends ONLY the operator's query to Google Search
  grounding and returns the answer with its Search Suggestions for display.
- `modelosProdutoAssistente` — the settings page's model list and effective model.
- **Auth** = the old routes' `verifyCaller`: `produto.read | produto.write` for the
  two paid ones, `integracao.read` for `modelos`, from the verified token's
  `permissions`; no `su` short-circuit, no revocation re-check (nothing is written).
- **Errors** keep the routes' codes and Portuguese messages: `HttpsError` with
  `details: { status, code }`, code by meaning (400/413 invalid-argument, 409
  failed-precondition, `AI_JA_EM_ANDAMENTO` aborted, 502/503 unavailable, 504
  deadline-exceeded). Unclassified errors propagate.
- **Limits** (9 MiB / 2048 bytes) are measured on `rawRequest.rawBody` before any
  work. The callable body parser accepts far more (deployed: 1024mb; emulator:
  32mb), so the check here is the limit; above 32 MiB Cloud Run itself refuses.
- **Time**: the provider call aborts at 45 s or when the client disconnects
  (`CallableResponse.signal`); `timeoutSeconds: 60`; the web waits 70 s. A browser
  callable cannot be cancelled, so a screen that gives up ignores the late answer
  while the server finishes it (and holds that operator's single-flight slot).
- **Single flight** is per operator AND per callable
  (`produto-assistente:<callable>:<uid>`), per instance. ⚠️ The routes shared one
  key across review and search inside one Next process; deployed, each callable is
  its own Cloud Run service, so a shared key could only hold in a test — a search
  no longer waits for that operator's review.
- **Never log `request.data`**: it carries the operator's prompt, draft and photos.
- **Deploy**: the Vertex AI API enabled and `roles/aiplatform.user` on the
  Functions runtime service account; optionally `PRODUTO_ASSISTENTE_AI_MODEL`, a
  FALLBACK used only while `configIa` names no `modelo` (a model chosen on the
  settings page wins) — `DEPLOY.md`.

## Testing

- **CI**: `ci-storage.yml` runs the emulator suite (`firebase.functions.json`,
  Storage+Firestore emulators on 8080/9199) via `firebase emulators:exec … "pnpm
  --filter @delfrance/functions test:storage"`. This is the authority — it does
  **not** hit a real Firebase project.
- **Local**: `pnpm --filter @delfrance/functions test` (unit; `guards.ts` is pure
  and exhaustively tested) and `typecheck`.

## Deploying (manual & coordinated)

**Production** deploys run from CI once it is switched on: a push to `production`
runs `.github/workflows/deploy-functions-production.yml` (`tools/deploy-env/CI-DEPLOY.md`),
which never passes `--force`. The command below is for staging and for what CI refuses;
never run it against production while a CI deploy is in progress.

One command, from the checkout that carries `firebase.functions.deploy.json`, ASK USER FOR PERMISSION BEFORE RUNNING IT:

```bash
firebase deploy --only functions:storage \
  --config firebase.functions.deploy.json --project <project-id> --force
```

The `predeploy` hook regenerates the deploy artifact at **`<repo-root>/.deploy/functions`**
via `scripts/prepare-deploy.mjs`; `source` points there. **Do NOT deploy the
`apps/functions` directory directly** (see gotcha #3). Full lane + the 5-step
post-deploy photo verification live in `DEPLOY.md`.

## Deploy gotchas (hard-won — first successful deploy 2026-06-17)

Every one of these blocked the first real deploy. Read before touching the
deploy config or `prepare-deploy.mjs`.

1. **`dist/index.js does not exist`** — the bundle is git-ignored, so it only
   exists after a build. Fix: the `predeploy` hook builds the artifact every
   time; the build can't be skipped.

2. **Never read `.env.local` during deploy** (it holds secrets). The only
   build-time value is the region, a non-secret constant — `build.mjs` defaults
   it REQUIRED, with no default. Do not reintroduce a `dotenv -e .env.local`
   predeploy, and do not reintroduce a default region.

3. **Cloud `npm install` cannot resolve pnpm `workspace:*`**
   (`EUNSUPPORTEDPROTOCOL: Unsupported URL Type "workspace:"`). The gen2
   buildpack's install also **parses `devDependencies` specs even with
   `--omit=dev`** — verified — so merely moving the workspace deps to
   `devDependencies` does NOT help, and an `.npmrc` `omit=dev` would not either.
   Fix: deploy a **generated, minimal `package.json`** carrying only the 4 real
   runtime `dependencies` (firebase-admin / firebase-functions /
   @google-cloud/firestore / sharp) — no `devDependencies`, no `workspace:*`, no
   build script. esbuild already bundled data/schemas, so the cloud needs
   nothing else. This is why `source` is a generated folder, not `apps/functions`.
   ⚠️ **That artifact carries a committed lockfile**
   (`tools/deploy-env/locks/storage/package-lock.json`, copied in by
   `copyDeployLock`), so the cloud `npm ci` installs that exact tree. It used to
   carry none: the install resolved each spec fresh and a `^` range installed
   whatever was newest *at deploy time* — `firebase-functions@7.3.2` moved
   `express` 4→5 in a **patch** release, which under the old `^7.3.0` ran
   Express 5 in production against CI on Express 4. `firebase-admin` +
   `firebase-functions` stay pinned **exact** (`14.7.0` / `7.4.1`), because the
   lockfile is generated from these specs. Bump them together with
   `pnpm-workspace.yaml`'s catalog and the eight nested artifact manifests —
   `packages/config-eslint/rules/runtime-deps-pinned.test.js` fails on drift.
   **Any change to `dependencies` needs `pnpm functions:lock`** and the refreshed
   lockfile in the same commit, or `prepare-deploy.mjs` refuses to build the
   artifact (`tools/deploy-env/CI-DEPLOY.md` → "Locked dependencies").
   (`@google-cloud/firestore` and `sharp` keep `^` ranges; the lockfile holds
   them, and they move only on a refresh.)
   ⚠️ Since `firebase-functions@7.4.1` a function that declares no `secrets:`
   deploys with its secret bindings **cleared** (upstream #1968: the omitted
   option is the SDK's `RESET_VALUE`, JSON `null`). Bind a secret only through
   `secrets:` in code, never by hand in the console or with `gcloud`: the next
   deploy of that codebase removes a hand-made binding.

4. **`Failed to find location of Firebase Functions SDK`** — firebase-tools'
   *local* trigger analysis locates AND spawns the SDK from
   `<source>/node_modules/.bin/firebase-functions` and **does not walk up** to a
   parent `node_modules` (see `findFunctionsBinary` in firebase-tools
   `…/runtimes/node/index.js`, which checks only 4 fixed dirs). Fix:
   `prepare-deploy.mjs` junctions the workspace's `node_modules` into the
   artifact; `ignore: ["node_modules"]` keeps the junction OUT of the upload, so
   the cloud still reinstalls just the 4 deps.

5. **The junction's directory depth matters** — pnpm's symlinks inside
   `node_modules` are **relative**. The artifact MUST sit at the **same depth as
   `apps/functions`**, which is why it is `<repo-root>/.deploy/functions` and NOT
   `apps/functions/.deploy`. One level too deep makes the relative symlinks
   overshoot → `Cannot find module …/firebase-functions/lib/bin/firebase-functions.js`
   when the spawned SDK loads. (`.deploy` is not matched by the `pnpm-workspace`
   globs, so it is never treated as a workspace package.)

6. **Norton TLS interception (local machine only)** — running `firebase`/`npm`
   from a shell that does not trust Norton's MITM root fails with
   `UNABLE_TO_VERIFY_LEAF_SIGNATURE` / `Failed to make request to
   cloudresourcemanager.googleapis.com`. Fix: prefix the command with
   `NODE_EXTRA_CA_CERTS=<path>/norton-root.pem` (the user's own terminal already
   trusts it). This is also why the artifact uses a `node_modules` **junction**
   rather than a fresh `npm install` — a local registry install hits the same
   Norton TLS wall.

7. **`Changing from an HTTPS function to a background triggered function is not
   allowed`** — if a function with the same name already exists with a different
   trigger type (e.g. a leftover HTTPS stub from an earlier attempt), Firebase
   won't switch it in place. Delete it first, then redeploy:
   `firebase functions:delete resizeProductImage --region <FUNCTIONS_REGION> --project <id> --force`.
   (Deleting deployed cloud functions is a destructive shared-infra action — the
   agent is correctly blocked from doing it; ask the user to run the delete.)

8. **gRPC `5 NOT_FOUND` at runtime on a Firestore `.get()`/write** — this project family uses the
   **named `default`** Firestore database (Firestore *Enterprise* edition: the database is
   literally named `default`, NOT `(default)`). `getDb()` (`src/lib/admin.ts`) defaults the id to
   `'default'`, overridable via `FIREBASE_DATABASE_ID` — never call `getFirestore()` without the
   id, or it targets the non-existent `(default)` database and every operation fails with
   `5 NOT_FOUND`. The emulator suite must read the same id (see the storage test's `getDb`). The
   convention is repo-wide (apps/web, apps/nfe, tools/test-fixtures,
   `.env.example`).

## Build notes

- `build.mjs` exports `bundle(outfile)` and resolves paths from `import.meta.url`,
  so it runs from any cwd. Running it directly (`node build.mjs` /
  `pnpm --filter @delfrance/functions build`) writes `dist/index.js` for **local
  inspection only** — the deploy uses `.deploy/functions`, not `dist/`.
- Keep `firebase.functions.json` (the emulator config) separate from
  `firebase.functions.deploy.json` (the deploy config) — the former must never be
  pointed at `firebase deploy`.
