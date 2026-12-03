# Migration: legacy access model (`user` + `cargo`) → `usuarios` + `cargos`

**Status: TOOLING BUILT, NOT YET EXECUTED.** Script:
`src/2026-12-acesso-legado/`. `transform.ts` holds the decisions, `tabelaLegado.ts`
holds the legacy code → `PERM` domain table, and `migrate.ts` does the I/O. This is
step 1 of #173. Step 2 is [`claims-remint.README.md`](claims-remint.README.md).

## Why

The generated Firestore and Storage rules gate on the per-domain `d_*` claims
that this repo mints from `usuarios/<uid>.cargos` → `cargos/<id>.permissoes` (a
decimal bitmask). The imported production corpus has neither collection. It has
the legacy Flutter model instead:

|             | legacy (`.old/`)                                                   | this repo                                     |
| ----------- | ------------------------------------------------------------------ | --------------------------------------------- |
| users       | `user/<uid>`                                                       | `usuarios/<uid>`                              |
| roles       | `cargo/<id>`, listed on the user as `cargo/<id>` paths             | `cargos/<id>`, listed as bare ids             |
| grants      | `permissoes_base: ['<code>__<verb>', …]` on the cargo **and** user | `permissoes: '<decimal bitmask>'`, cargo only |
| verbs       | read / write / update / delete (1/2/4/8, compared with `>=`)       | read / write / delete, a true bit test        |
| field-level | `permissoes_fields`                                                | not modeled                                   |

The re-mint alone would read empty collections and give every imported
account zero permissions. That is the exact failure #173 exists to prevent.

## What it writes

It only **creates** documents. Any target that already exists is logged as
`ja-existe` and left untouched, so a re-run never overwrites an edit made after
the first run (for example the #1234 grant on a cargo).

- `cargo/<id>` → `cargos/<id>`. Its `permissoes_base` becomes a bitmask through
  `LEGACY_PERM_CODES`. `nome` is kept and `descricao` is `null`.
- `user/<uid>` → `usuarios/<uid>`. This covers every legacy user, including the
  sem-auth chat contacts (`externalId`), because the new app resolves those
  contacts in `usuarios`. Fields:
  - `cargos`: the `cargo/` prefix is stripped. Ids with no legacy cargo
    document are dropped (`cargo-ausente`); the legacy minter read them as no
    grants.
  - `colaborador`, `isSuperUser` and `externalId` are copied as they are.
  - `jaFoi*` are set to `true` when the account is a colaborador or superuser
    today.
  - `ativo: true`. Legacy had no such flag; `colaborador: false` was the off
    switch, and it still is.
  - `email` comes from the Auth record, because the legacy document never
    stored it.
  - `timestamp` comes from `data_cadastro`.
  - `apelido` and `urlAvatar` are **not** carried, because `usuarioSchema` does
    not model them.
- A user's own `permissoes_base` (direct grants) becomes one synthesized
  `cargos/legado-diretas-<hash>`, named `Permissões diretas (legado) · <hash>`.
  It is added to that user's `cargos`. Users with the same set share one cargo,
  and its id is a hash of the canonical set, so a re-run mints the same id.

## The translation (decided by Lucas, 2026-12-02)

- Legacy `write` **or** `update` → the new `write` bit, which covers create and
  update.
- A code that holds any higher verb but no `read` **also gets `read`**. Legacy's
  `>=` check let such a cargo read without anyone ticking it, and the cutover
  keeps what works today. Each such grant is logged as
  `leitura-implicita-concedida`. ⚠️ Do **not** loosen the rules' `p()` back
  toward `>=`; the grant is explicit, and the bit test stays strict (#156).
- `delete` → the domain's `delete` bit. `configuracoes` has no delete bit, so
  there it maps to `write`, which is what `cargos`, `usuarios` and `filiais`
  gate delete with.
- 70 legacy codes fold into 22 domains, so the translation **widens** by
  construction: `p9__write` (order-state history) becomes `pedido.write`. Each
  row is the domain the generated ruleset gates that same collection with.
  `tabelaLegado.test.ts` pins every row whose collection is still registered.
  The rows it cannot pin carry a `nota`.
- Codes with no counterpart (`w1` webchat, `g0`/`g2` grupo econômico, `et0`
  etiquetas, `wa4`/`wa5` publicações) grant nothing and are logged as
  `codigo-sem-dominio`. A code the legacy ruleset never used is logged as
  `codigo-desconhecido`, and a malformed string as `perm-invalida`. The legacy
  minter **threw** on a malformed string, which left that user's claims stale;
  here the user's other grants still translate.
- `p3`/`p4` (incidents) map to `pedido`, **never** to `incidenteResolucao`. Who
  may refund is #1234's decision.

## When — and why not earlier

Phase 2a of #1208, **after** the #902 Auth import (it reads emails from Auth)
and **before** `migrate:claims-remint`. Running it earlier is wrong for two
reasons:

- The legacy app is the sole live writer of `user`/`cargo` until the window
  switches it off. Any grant changed after an early run would be missing,
  because this script only creates documents and never updates them.
- The target is the freshly imported project, where `usuarios`/`cargos` are
  still empty.

No trigger listens on either collection, so the run fires no Cloud Function.

Before the window: the `user` key walk needs its `__name__` index
(`firestore.indexes.json`, row in `key-walks.json`), which deploys with the
other indexes in Phase 1. Afterwards it is migration-only (#1896).

## Commands

```bash
pnpm --filter @delfrance/migrations migrate:acesso-legado --project <id>           # dry-run
pnpm --filter @delfrance/migrations migrate:acesso-legado --project <id> --apply   # write
pnpm --filter @delfrance/migrations migrate:acesso-legado --project <id>           # must show 0 changes
```

## Verify

- Run the dry-run first and read the skip counts in `out/*-acesso-legado-dryrun.jsonl`
  before any `--apply`:
  - `codigo-desconhecido` and `perm-invalida` should be zero, or understood.
  - The `leitura-implicita-concedida` lines are the cargos that were living on
    the `>=` bleed. #156's third audit bucket is exactly this list.
  - `cargo-ausente` lists users who pointed at deleted cargos.
- After `--apply`, a second dry-run reports **0** changes (only `ja-existe`).
- The `cargos` count equals the legacy `cargo` count plus the number of
  `legado-diretas-*` cargos. The `usuarios` count equals the `user` count.
- Spot-check one operator in the new cargo editor: their cargo shows the
  checkboxes their legacy cargo had (plus `Ler` wherever a higher verb implied
  it).

## Then

1. The #1234 decision: grant `incidenteResolucao` on the chosen `cargos`.
2. [`claims-remint`](claims-remint.README.md).
