# `kit-dimensoes` — backfill every kit's stored weight and box

Writes `pesoBrutoKg`, `pesoLiquidoKg`, `alturaCm`, `larguraCm` and
`profundidadeCm` on every kit (`produtos/{id}` with `ehKit: true` and a
non-empty `componentesKit`), derived from its components. Issue **#1192**,
folded into the **#1208** runbook step "Kit weight and dimensions backfill".

```bash
pnpm --filter @delfrance/migrations migrate:kit-dimensoes --project <project-id>           # dry-run
pnpm --filter @delfrance/migrations migrate:kit-dimensoes --project <project-id> --apply   # write
```

## Why it is needed

`pesoPedido` reads a kit's **stored** `pesoBrutoKg ?? pesoLiquidoKg` and falls
back to **1 kg per unit** when both are absent (legacy parity, #371 / #1093). The
box comes from the same stored fields, with a **10×10×11 cm** default. So a kit
whose stored values are missing or stale quotes freight wrongly, and the carrier
re-bills the difference once a label is bought.

Two populations are wrong today:

1. **Every kit imported from Flutter.** Legacy computes kit weight on read
   (`getPesoBrutoKg()`), so the exported field is typically unset and there is no
   stored box at all.
2. **Kits edited in this app before #1152.** The rollup ran only in the browser
   (`KitManager`); there was no dimension rollup at all.

Since #1152 the `recalcularDimensoesKit` task keeps kits true **when a component
changes**. It never touches a kit nothing has changed, and ⚠️ **a Firestore import
fires no Cloud Functions triggers** — so the imported corpus is stale from its
first second until this script runs.

## What it computes — the trigger's own derivation

Nothing here is computed independently. The value is `dimensoesDoKit`
(`packages/schemas/src/produto/pureLogic/dimensoesKit.ts`), and the rules around
it — reading the raw values (`lerValoresRollup`), the two read waves
(`idsPaisParaResolver`), the composition memo (`chaveComposicao`), the diff
(`patchDimensoes`) and the not-loaded backstop (`componentesCobertos`) — are the
functions `recalcularDimensoesKit` runs, moved into `@delfrance/schemas` for this
script. A backfill that computed differently would make the value flap the next
time a component is edited.

- **Only fields that differ are written** — an already-correct kit gets no write.
- **Never a `null`.** A `null` from `dimensoesDoKit` means "not derivable" and is
  skipped, so a stored value stays.
- **Never `DIMENSOES_PADRAO`.** When no component (and no component's parent) has
  all three dimensions, the box axes are not written at all. A guess would become
  a stored measurement the freight quote trusts.
- **A component produto that does not exist** weighs the legacy per-unit fallback
  (0.3 kg bruto / 0.25 kg líquido, `models.dart:1505`/`:1535`). This is exactly
  what the trigger and the legacy getter do. The kit is still written, and the
  missing ids are logged.
- **Kits that read another kit** are computed after it. A kit can read another
  kit in two ways: by listing it (a nested kit, which #239 forbids but the corpus
  may hold), or because a listed variation has no weight or box of its own and
  its **parent** is a kit. The reader sees the other kit's NEW values, so one pass
  converges. A kit on a cycle, or depending on one, is skipped and logged.

## How it reads (Enterprise bills data scanned)

- **A declared key walk over `produtos`** (`produtos (__name__ ASC)`, in
  `key-walks.json`), projected to the eight fields the plan reads, with the kit
  filter in code. No index can enumerate kits directly:
  `produtos(componentesKitKeys CONTAINS, __name__ ASC)` (#1152) needs the
  component ids up front, there is no `ehKit` index, and a one-time script adds
  none.
- **Each component is read once per run**, using `getAll` with the trigger's
  field mask, in two waves: the components first, then the parents of the
  components that lack their own weight or box. ADR 0014 measured ~2 000 kits
  sharing the same two components. Each distinct composition is computed once.

Prove the walk rides its index (after the index deploy):

```bash
node --env-file=../../.env.local scripts/check-key-walks.mjs --project <project-id> --only produtos
```

## ⚠️ Order — inside the cutover window

1. **After the Firestore import.** A run before the window is a rehearsal only.
   Until the window switches it off, the legacy app is the only live writer on the
   source project, and it exports the same unset weight every time.
2. **After `firebase deploy --only firestore:indexes`.** This includes
   `produtos(componentesKitKeys CONTAINS, __name__ ASC)` from #1152, which the
   trigger's paged query needs, and `produtos (__name__ ASC)`, which this walk
   needs. Without them, both silently full-scan.
3. **After `firebase deploy --only functions:storage`**, which creates the
   `recalcularDimensoesKit` queue. Once the backfill finishes, the trigger is
   already keeping it true. Running the script first is not wrong, only less
   useful: a component edited between the two leaves its kits stale again.

The pass is **idempotent and re-runnable**. The only write is a diff against
what is stored, so a second run over a converged corpus writes nothing.

## What each write fires

Each written kit fires the `produtos/{id}` triggers once:

- **`onProdutoChanged`** (storage codebase) records **no history row**: for a
  kit, the five rollup fields are in the history ignore list. It also enqueues
  **no** rollup fan-out: a kit whose composition did not change is gated out by
  `planejarRollupKit`. For a family-of-one kit root, it mirrors the new values
  onto the sole member. That member is a kit with the same composition, so this
  walk writes it the same values, and whichever write lands second is a
  `changed-since-read` skip or a no-op.
- The other `produtos/{id}` triggers (media reaper, Loja Integrada price,
  Mercado Livre category) gate on fields this script never writes. They exit
  before any read.

## What it changes

| collection | scope                                       | fields                                                                    | value                                 |
| ---------- | ------------------------------------------- | ------------------------------------------------------------------------- | ------------------------------------- |
| `produtos` | `ehKit == true` with a non-empty map (code) | `pesoBrutoKg`, `pesoLiquidoKg`, `alturaCm`, `larguraCm`, `profundidadeCm` | `dimensoesDoKit(...)`, differing only |

Writes are rule-7 **tier 1** (`update(patch, { lastUpdateTime })`), 16 in flight.
A kit written by someone else after the walk read it (an operator, or the task)
is a `changed-since-read` skip, and a deleted kit is a `deleted` skip. Neither
aborts the run; a re-run picks them up.

## Reading `out/*.jsonl` before each `--apply`

`change` rows are one per field written. `skip` rows are for a human to review:

| `reason` starts with         | meaning                                                                                        |
| ---------------------------- | ---------------------------------------------------------------------------------------------- |
| `componente-inexistente`     | listed component ids do not exist. The weight used the legacy fallback.                        |
| `sem-caixa-derivavel`        | no component has three dimensions, so the box was not written. Someone has to measure the kit. |
| `kit-sem-componentes`        | `ehKit` with no components. Nothing was derived, so freight still uses 1 kg per unit.          |
| `componentesKit-invalido`    | the component map does not parse. The kit was not computed.                                    |
| `kit-aninhado-em-ciclo`      | the kit is on, or depends on, a kit cycle (listed or via a parent). It was not computed.       |
| `componentes-nao-carregados` | backstop: a component was never read. The kit was not computed. Investigate.                   |
| `changed-since-read`         | another writer won the race. Re-run.                                                           |
| `deleted`                    | the kit was deleted after the walk.                                                            |

The data-quality skips (`componente-inexistente`, `sem-caixa-derivavel`, and so on)
show up on **every** run, because they describe the data, not a write. A clean
second pass has **zero `change` rows**, not zero rows.

## Runbook

```bash
# 1. STAGING dry-run — writes nothing, logs every intended change to out/*.jsonl
pnpm --filter @delfrance/migrations migrate:kit-dimensoes --project <staging-id>

# 2. STAGING apply
pnpm --filter @delfrance/migrations migrate:kit-dimensoes --project <staging-id> --apply

# 3. STAGING re-run dry — zero `change` rows IS the idempotence check
pnpm --filter @delfrance/migrations migrate:kit-dimensoes --project <staging-id>

# 4. PRODUCTION dry-run — read out/, review the skips with an operator
pnpm --filter @delfrance/migrations migrate:kit-dimensoes --project <prod-id>

# 5. PRODUCTION apply — IN THE CUTOVER WINDOW, after the import, the indexes and functions:storage
pnpm --filter @delfrance/migrations migrate:kit-dimensoes --project <prod-id> --apply
```

Staging does **not** need to migrate. It is disposable and re-seedable from
`tools/test-fixtures`, so steps 1–3 are a rehearsal, not data preservation.

## Verifying it worked

- **Staging:** step 3 reports `0 kit(s) would be written`. A non-zero count
  means the transform is not idempotent: stop and investigate rather than
  re-applying.
- **Production:** a final dry-run also reports zero. Then spot-check end to end:
  1. Open a kit in `/produtos` and confirm the "Dimensões e peso" fields are
     populated and read-only.
  2. Add that kit to a pedido, open the Frete tab, and confirm the seeded Volume
     is **not** 1 kg / 10×10×11 cm.
