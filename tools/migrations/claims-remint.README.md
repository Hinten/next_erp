# Migration: bulk claims re-mint for every Auth account (#173)

**Status: TOOLING BUILT, NOT YET EXECUTED.** Script:
`src/2026-12-claims-remint/`. `transform.ts` is the pure half, and `migrate.ts`
does the I/O. This is step 2 of #173. Step 1 is
[`acesso-legado.README.md`](acesso-legado.README.md).

## Why

Constraint 2 of #1208: once the #902 Auth import has run, accounts can sign in.
But the generated Firestore and Storage rules test `d_*` claims, and nothing has
minted those yet. So every non-superuser is authenticated and then denied
everything until their claims are re-minted.

## What it does

It walks **every Firebase Auth account** with `listUsers`. Walking Auth rather
than `usuarios` means the sem-auth chat contacts are skipped by construction.
For each account:

1. Read `usuarios/<uid>` (`usuarioAccessSchema`) and the `cargos` it lists.
2. Derive the claims with **`prepareClaims`** from
   `@delfrance/data/admin/cargo-claims`. This is the same derivation the cargo
   editor's access operations mint with, so a re-minted account and one later
   touched by a cargo edit cannot disagree. The ceiling is `SUPERUSER_MASK`,
   because this pass acts as the system, not as an operator.
3. Drop the imported legacy per-code claims (`p8: 3`, `1hp: 1`, …). Nothing
   reads them, and they count against the 1000-byte claims limit. Only the
   exact legacy code set is dropped; any other key (a tenant claim, a future
   one) is kept.
4. Write with `setCustomUserClaims` only when the result differs from what the
   account carries.

Outcomes worth reading in the JSONL:

| line                                  | meaning                                                                           |
| ------------------------------------- | --------------------------------------------------------------------------------- |
| `change` `auth/<uid>`                 | claims written (from → to)                                                        |
| `sem-documento-usuarios`              | an Auth account with no `usuarios` doc: its `permissions`/`su`/`d_*` are cleared  |
| `usuario-invalido`                    | its `usuarios` doc fails the access schema. **Left untouched**; fix it and re-run |
| `cargo-ausente`                       | a listed cargo id resolves to no `cargos` doc (it contributes nothing)            |
| `claims-recusadas`                    | `prepareClaims` refused (e.g. `CLAIMS_TOO_LARGE`). **Left untouched**             |
| `claims-legadas-removidas`            | the legacy per-code keys removed from that account                                |
| `nenhum-cargo-com-incidenteResolucao` | #1234 not applied yet (see below)                                                 |

Accounts that are disabled, inactive, not `colaborador`, or have an
`externalId` get `permissions: '0'` and no `d_*` claims. This is
`effectiveUsuarioPermissoes`, unchanged.

## Refusals

- **`usuarios` or `cargos` is empty**: the run stops. Re-minting now would strip
  every account to zero, so run `migrate:acesso-legado --apply` first.
- **An access operation is active** (`accessControl/current.activeId`): the cargo
  editor's fan-out is the only other claims writer. The run refuses to start
  while one is active. If one starts mid-run, the run fails at the end. Either
  way: wait, then re-run.

## #1234 — the ordering gate

#1234 decides which cargos get `PERM.incidenteResolucao`, and the grant must be
**applied to `cargos` before this run**. Otherwise this run grants the bits to
nobody, and only superusers (whose `SUPERUSER_MASK` already covers them) see the
Mercado Livre claim panel. The run does not refuse over it. It prints a warning
and logs `nenhum-cargo-com-incidenteResolucao`, because a later cargo edit in the
cargo editor propagates on its own. But if the decision exists by the window,
apply it first.

## When — and why not earlier

Phase 2a of #1208, in this order:

1. #902 Auth import.
2. `migrate:acesso-legado --apply`.
3. The #1234 grant.
4. **This run.**
5. Only then do the generated rules gate real traffic.

Running it before the Auth import finds no accounts. Running it before
`acesso-legado` is refused.

New claims reach a signed-in client at its next ID-token refresh (at most 1 h).
Inside the window nobody is signed in to the new project yet, so the next
sign-in picks them up immediately.

## Commands

```bash
pnpm --filter @delfrance/migrations migrate:claims-remint --project <id>           # dry-run
pnpm --filter @delfrance/migrations migrate:claims-remint --project <id> --apply   # write
pnpm --filter @delfrance/migrations migrate:claims-remint --project <id>           # must show 0 changes
```

## Verify

- After `--apply`, a second dry-run reports **0** changes.
- #1208's Auth-step check: a known operator signs in, `getIdTokenResult()` shows
  the expected `permissions` and `d_*` claims, and a rules-gated read succeeds
  (for example their `/pedidos` list loads).
- A known non-colaborador signs in and is denied.
- `usuario-invalido` and `claims-recusadas` are zero, or each one is understood.
