# `problemas-anuncio`: the first fill of the listing problems page

Fills `problemasAnuncio` (the page **Problemas de anúncios**, `/produtos/problemas`)
from the Mercado Livre and Shopee links the ERP already has, then closes the open
`anuncioComViolacao` avisos the page replaces. **Dry run by default.** It calls no
marketplace and changes no link. Agents never run this (root `CLAUDE.md` rule 8).

It exists because the link triggers only see a CHANGE: a listing that was already
stopped when they shipped stays unknown until the marketplace says something new.
Amazon is not here; its daily stock reconcile fills its own rows.

## Before

1. The `problemasAnuncio` indexes are READY and the rules are deployed.
2. The new web is live: it is what shows these rows. The old avisos stay in the bell
   until `--apply` closes them, so no problem is ever out of sight in between.
3. The Mercado Livre and Shopee functions **and** backends of the same release are
   live. Older ones still write the old aviso, and closing it would not last.

## The commands

PowerShell, at the repo root, one block at a time.

```powershell
pnpm --filter @delfrance/migrations migrate:problemas-anuncio --project <project-id>
```

One line per channel, effect and result. `aberto` is a row it would create, and
`avisos antigos abertos` is how many old avisos it would close. `removido` can be the
largest group; the page opens on the other effects.

```powershell
pnpm --filter @delfrance/migrations migrate:problemas-anuncio --project <project-id> --apply
```

Then run the first command again: every line must say `inalterado`, and
`avisos antigos abertos` must be 0.

## What to expect

- Every row says it was detected at the time of this run; the real date is unknown.
- A listing whose reason was never read shows "motivo não lido" until someone
  presses **Reverificar**.
- A row a person already ignored stays ignored. Running it again is safe, and so is
  running it while the ERP is in use: each link is read again before its row is written.
- `anuncio-em-dois-vinculos` in the JSONL is one listing linked to two produtos.
  Only the first gets the row; fix the extra link by hand.

## Rollback

The links are untouched, so there is nothing to restore. Rows can be ignored on the
page. The closed avisos stay closed (`resolucaoMotivo:
substituido-por-problemas-anuncio`), and the 90-day sweep removes them.
