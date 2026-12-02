# Migration: prune the legacy OAuth token history (`2026-12-token-historico-legado`)

Deletes the superseded OAuth token documents the import carried into the new
project, and keeps exactly what a reader in this repo can still select
([#2248](https://github.com/Hinten/next_erp/issues/2248)).

Every OAuth refresh in the legacy Flutter app **appended** a document to the
conta's token subcollection and never deleted the old one. A dry-run of the
throwaway-project scrub (2026-11-30) counted the history on a copy of
production: about 110k `tokenDuravel` documents alone, nearly all under one
conta. They are expired access tokens and refresh tokens that the provider has
already rotated away: credential-shaped data with no reader.

## ⚠️ Why this runs only AFTER the cutover

- **Before:** the legacy app is the only live writer of the source project and
  keeps appending a document per refresh until the window switches it off. An
  earlier run is superseded by its own later writes (root `CLAUDE.md` rule 8).
- **During:** nothing needs it. The readers seek the newest token through an
  index (`tokenDuravel (expires_in DESC)`), so the history is never scanned, and
  running the prune inside the window only adds downtime.
- **After:** this app is the only writer. It writes the Mercado Livre credential
  to a fixed `current` id and overwrites it, so no new history accumulates and
  the prune sticks.

It is tracked by #2248 itself (label `post-migration`), not by a
`needs-migration-window` issue. Never point it at the legacy project.

## What it decides

| Subcollection                  | Reader in this repo                                                                                  | Kept                                               |
| ------------------------------ | ---------------------------------------------------------------------------------------------------- | -------------------------------------------------- |
| `integracao/*/tokenDuravel`    | ML token store, `orderBy('expires_in', 'desc').limit(1)` (`apps/mercado-livre/…/core/tokenStore.ts`) | the reader's pick **and** `current`; the rest goes |
| `integracao/*/token6h`         | none (`token6h` has no consumer here)                                                                | nothing                                            |
| `integracao/*/tokenMagalu`     | none (Magalu is not ported)                                                                          | nothing                                            |
| `integracao/*/actokshopee`     | none (Shopee reads `credenciais/current`)                                                            | nothing                                            |
| `metodo_pgto/*/token6hmp`      | none (Mercado Pago reads `credenciais/current`)                                                      | nothing                                            |
| `metodo_pgto/*/tokenDuravelmp` | none (Mercado Pago reads `credenciais/current`)                                                      | nothing                                            |

- **`tokenoaut` is not here.** Window item W3
  ([`amazon-tokenoaut-legado.README.md`](amazon-tokenoaut-legado.README.md))
  deletes all of it inside the window. `--target tokenoaut` is refused and names
  that pass.
- **What "the reader's pick" means for `tokenDuravel`.** The rule is decided in
  `transform.ts` from `expires_in` (absolute epoch ms) and nothing else:
  - every document tied at the highest **finite number** stays. The highest
    `expires_in` decides, never the highest id: auto-ids are random, so the
    newest token can sit anywhere in key order;
  - `current` always stays. It is the only id this app writes, so a refresh
    that lands while the pass runs is harmless;
  - a document whose `expires_in` is present but not a finite number (a stored
    null, a string, a Timestamp, NaN) stays and is reported. Firestore's
    cross-type order could make it the reader's pick, so it is never deleted on
    a guess. Flutter writes ints only, so none is expected;
  - a document with **no** `expires_in` goes: the reader's `orderBy` never
    returns it.
- **Proven against the live reader before anything goes.** For every
  `tokenDuravel` parent the pass also runs the reader's own query. The document
  Firestore answers must be one the plan keeps. Every parent is decided first,
  so a single disagreement (`LeitorDivergenteError`) aborts the run before its
  first delete, in a dry run too.
- **Once `current` wins, every legacy auto-id goes.** The issue first proposed
  keeping "`current` and the newest auto-id"; the newest auto-id is dead the
  moment `current` outranks it, so it is not kept.
- **Exact names only.** The script never enumerates a parent's subcollections.
  `credenciais`, `oauthState`, `usuariosTeste`, `tokenoaut` and every other
  sibling are never touched, nor is the parent document.
- **Orphans are found.** `listDocuments()` also returns parents whose document
  no longer exists but which still hold subcollections, and an import fires no
  cascade that could reclaim them.

**Race** (root `CLAUDE.md` rule 7): the deletes are blind deletes of named
documents, but which ones is derived from a read. A later write cannot make a
deleted document the reader's pick: after the cutover the only writer of these
subcollections is this app, it writes only `tokenDuravel/current`, and `current`
is always kept. Anything unexpected is caught by the post-apply check below,
never trusted to the decision. No trigger watches a token document, so a delete
fires nothing.

## Nothing a token document holds is read, logged or printed

- The key walk projects `expires_in` for `tokenDuravel` and **nothing**
  (`select()`) for every other subcollection. The parent is read through a field
  mask of `tipo` alone.
- A JSONL row names the document path, its subcollection and its parent's
  `tipo`; a kept document gets a `skip` row with its reason:

```json
{ "kind": "change", "path": "integracao/<conta-id>/tokenDuravel/<doc-id>", "field": "documento", "from": { "subcolecao": "tokenDuravel", "tipo": 1 }, "to": "apagado" }
{ "kind": "skip", "path": "integracao/<conta-id>/tokenDuravel/current", "field": "documento", "value": { "subcolecao": "tokenDuravel", "tipo": 1 }, "reason": "escolhido-pelo-leitor" }
```

`transform.test.ts` pins this against a fake whose token documents throw on any
field read outside the projection, with a sentinel credential value that must
appear in no row, census line or error.

## Prerequisite: the six key indexes

Each parent's subcollection is walked by document key, and Firestore Enterprise
has no implicit key index (#1874, #1895). `tokenDuravel` alone holds ~110k
documents under one parent, so the walks ride six declared, **migration-only**
COLLECTION-scope `__name__ ASC` indexes, paired with their rows in
[`key-walks.json`](key-walks.json):

`tokenDuravel`, `token6h`, `tokenMagalu`, `actokshopee`, `token6hmp`,
`tokenDuravelmp`.

They deploy with every other index. Confirm all six show **READY** in the
project's index list before step 2. `scripts/check-key-walks.mjs` cannot prove
a per-parent walk: it prints these rows as `NOT PROBED` (see the W3 runbook).

⚠️ #1896 deletes the migration-only indexes after the cutover. These six serve a
script that runs **after** the cutover, so they go only once this run is done.

## Running it

`--project` is required, never inferred, and matched against the service
account. Dry-run by default. Every command below is run by a person, in order;
agents never run it against a real project. `--target tokenDuravel`
(comma-separated) limits any step to the named subcollections.

1. **Census.** Writes nothing and logs no per-document rows.

   ```bash
   pnpm --filter @delfrance/migrations migrate:token-historico-legado --project <new-project-id> --report-only
   ```

   One line per subcollection: contas, orphans, documents, and the
   collection-group total counted without the listing. The documents should
   match #2248's table, give or take the legacy app's last writes. A
   `DIVERGÊNCIA` line means token documents sit where the parent listing does
   not reach: stop, `--apply` would fail on them (step 3).

2. **Dry run.** Writes nothing; walks every parent, decides, checks the live
   reader, and logs one row per document to a timestamped `-dryrun` JSONL under
   `tools/migrations/out/`.

   ```bash
   pnpm --filter @delfrance/migrations migrate:token-historico-legado --project <new-project-id>
   ```

   Read the `PLANO` lines: per subcollection, contas, documents kept and
   documents to delete. Expect about one or two kept per `tokenDuravel` conta
   and none anywhere else. A `⚠️ … não numérico` note means a document was kept
   because its `expires_in` is not a number: look at it before applying.

3. **Apply.** Deletes each parent's planned documents in batches of 300 (each
   row written after its batch commits), then checks every touched parent with
   a names-only walk and the reader's query, and every subcollection's group
   count.

   ```bash
   pnpm --filter @delfrance/migrations migrate:token-historico-legado --project <new-project-id> --apply
   ```

   The `APAGADOS` line counts the deletes. The runner's own summary reports
   `0 writes`: its counter covers the shared `BatchWriter`, which has no delete.
   It fails, without losing anything, in three cases:
   - `LeitorDivergenteError`: before any delete. The reader picks a document
     the plan would delete. Investigate that subcollection's `expires_in`.
   - `TokenRemanescenteError`: a parent still holds a document outside what it
     may keep (the plan, plus `current` for `tokenDuravel`). Something still
     writes there or a delete did not land. A re-run is the fix.
   - `TokenForaDaListagemError`: the group count differs from what the listed
     parents keep. Those documents sit under a parent the listing did not
     return. Investigate before re-running.

4. **Idempotence check.** A second `--apply` must report `APAGADOS: 0` and log
   only `skip` rows.

## Verification

- **Counts.** The census matches #2248's table before, and after step 3 the
  `tokenDuravel` group holds one or two documents per conta while the other five
  groups read 0.
- **Every parent keeps exactly what its reader selects.** The post-apply check
  asserts it; a spot-check in the console shows `tokenDuravel` with `current`
  (and the legacy pick, if `current` was not yet the newest).
- **Each connected channel still resolves a token.** `/canais/mercado-livre`
  shows the conta as connected, and a stock sweep or webhook succeeds. Shopee,
  Mercado Pago and Amazon read `credenciais/current`, which this pass never
  touches.

## If the ML credential moves first

The planned move of the ML credential to the encrypted `credenciais` store
(`apps/mercado-livre/CLAUDE.md` → Env) would leave `tokenDuravel` with no
reader. If that lands before this run, flip the `tokenDuravel` row in
`SUBCOLECOES` to `semLeitor`, and the pass deletes the whole subcollection.
