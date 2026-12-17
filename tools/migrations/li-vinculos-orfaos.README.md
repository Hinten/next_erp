# Cleanup: Loja Integrada links whose produto no longer exists

**Status: one-time, re-runnable. Dry-run by default; `--apply` deletes link documents.**

## Why

A Loja Integrada link is `produtos/{produtoId}/produtolojaintegrada/{linkId}`. The
legacy app deleted produtos without deleting this subcollection, and the cutover
import copied the subcollections as they were. So some link documents sit under a
`produtos/{produtoId}` that does not exist — **orphans**.

The Loja Integrada stock reconcile reads every link, so each orphan becomes an
operator alert:

- `ausente` — the link points to an ERP produto that no longer exists;
- `duplicado` — the orphan and a live link name the same store product, so the
  store product is held as linked to two ERP produtos and nothing is sent for it.

This app's own produto delete cascades its subcollections (`onProdutoDeleted`), so
it does not create new orphans; the set is closed. Deleting an orphan loses
nothing: its produto is gone, and a link is only ever written by the produto's own
writer (the product import, the publish flow).

## What it does

1. Walks every `produtolojaintegrada` document by document key (the permanent
   group key index the nightly reconcile already uses), projected to
   `contaLojaIntegrada`, `id` and `removido`.
2. Point-reads every produto those links name, masked to one field: only
   existence is used.
3. Classifies each orphan as **covered** (another link of the same conta and store
   product sits under a produto that exists and is not in the trash) or **not
   covered** (no live ERP produto names that store product, so once the orphan
   goes, that store product is unmanaged). Prints counts per conta.
4. With `--apply`, deletes each orphan in a transaction of its own that re-reads
   the produto and the link first: a produto re-created since the walk keeps its
   link, a link already gone is skipped.

`--somente-cobertos` limits the run to covered orphans and keeps the others (a
`sem-outro-vinculo-mantido` row each), for when the operator wants to fix the
not-covered store products first.

`--apply` refuses to delete more than 200 documents in one run: a count far above
what the dry run showed means the run is reading the wrong thing.

## What a delete fires

`onProdutoLojaIntegradaLinkChanged` (the `integracoesComProduto` anchor trigger)
sees each delete and checks the produto's anchor; the produto is missing, the
guarded remove narrows `NOT_FOUND`, and nothing is written. Nothing calls Loja
Integrada: the store is untouched.

After the cleanup, a store product that was held as `duplicado` has a single link
again, so the stock sync treats it like any other linked product (subject to the
stock valve and canary in force).

## Run

PowerShell, from the repo root, with the project's service account in
`.env.local` as for every migration:

```powershell
pnpm --filter @delfrance/migrations migrate:li-vinculos-orfaos --project <project-id>
```

Read the per-conta lines and the JSONL in `tools/migrations/out/`. Then:

```powershell
pnpm --filter @delfrance/migrations migrate:li-vinculos-orfaos --project <project-id> --apply
```

## Verify

Run the dry run again: it must report `0 órfão(s)` (or, after
`--somente-cobertos`, only the not-covered ones). The next stock reconcile must
not raise the `ausente` alert again, and the `duplicado` alerts it raised for a
live link plus an orphan disappear.

## Measured

Production census, 2026-12-16 (read-only): 8,243 links, 75 orphans (72 and 3 on
the two contas), all created by the cutover import on 2026-12-11. 46 are covered;
29 are not.
