# Migration: `produtos.grupoDeVariacoesUid[]` holds bare group ids

**Status: TOOLING BUILT, NOT YET EXECUTED.** Script:
`src/2026-12-grupo-variacoes-uid/`. `transform.ts` holds the decision and the
census, `migrate.ts` the I/O. Window issue: #2363 (folded into #1208, Phase 2b).

## Why

This app stores a **bare group doc id** in every `grupoDeVariacoesUid` entry
(`sortGrupoUids` in `@delfrance/schemas`). The imported legacy corpus also holds
**paths** there. `audit:outer-ref` (2026-12-09, on the production copy) counted
23,731 entries `grupoDeVariacoes/<id>` and 8,947 with a leading `/`.

`ProdutoVariacaoLabel` (the pedido editor) hands each entry to
`grupoDeVariacoesCollection.docRef(db, {}, uid)`:

- `grupoDeVariacoes/SIZE` or `/grupoDeVariacoes/SIZE` gives
  `grupoDeVariacoes/grupoDeVariacoes/SIZE`, three segments. The page crashes:
  `Invalid document reference … has 3`.
- `/documents/grupoDeVariacoes/SIZE` gives four segments, a valid reference to
  a document that does not exist. The label shows "…" forever, with no error.

The fix is one rewrite of the stored data, not a dual-shape read (root
`CLAUDE.md`: one-time migration, do not migrate gradually).

## What it changes

| collection | field                   | write                                                   |
| ---------- | ----------------------- | ------------------------------------------------------- |
| `produtos` | `grupoDeVariacoesUid[]` | the whole array, path entries replaced by their bare id |

Per entry (`decidirEntrada`):

| stored entry                                                               | result                   | `out/` row                                                |
| -------------------------------------------------------------------------- | ------------------------ | --------------------------------------------------------- |
| a string with no `/` (`SIZE`)                                              | unchanged, byte for byte | none                                                      |
| `grupoDeVariacoes/<id>`, `documents/…`, `/…`, `/documents/…`, doubled `//` | `idFromRefOrNull(entry)` | in the produto's `change` row                             |
| a non-string                                                               | left as stored           | `skip` `grupoDeVariacoesUid[i]` `nao-texto`               |
| `''`, `/`, an odd segment count, an id `null`/`undefined`                  | left as stored           | `skip` … `sem-id`                                         |
| a path of another collection (`produtos/p1`, `…/variacoes/v`)              | left as stored           | `skip` … `outra-colecao`                                  |
| `<col>/<doc>/grupoDeVariacoes/<id>`                                        | left as stored           | `skip` … `subcolecao`                                     |
| a repeat of an id already earlier in the result                            | **removed**              | `skip` … `duplicata-removida`, only when the write landed |

- **Order is preserved.** An entry left as stored keeps its position.
- **The ids are not folded.** `Size`, `SIZE` and ` SIZE` are three different
  group docs, and all three stay.
- **Repeats are removed, and each removal is logged.** Without this,
  `grupoDeVariacoes/X` next to `/grupoDeVariacoes/X` becomes `X`, `X`.
  `ProdutoVariacaoLabel` would then show the group twice, and React warns about
  a duplicate key. Every other reader already collapses repeats. The app's own
  save path (`sortGrupoUids` in the produto editor) writes the array without
  repeats, so this is the shape the next save would write anyway. An entry left
  as stored is never compared, so it is never removed.
- A produto is written only when it has a path entry or a repeated id. A value
  that is not an array is a `skip` `nao-lista` on the produto (`field` =
  `grupoDeVariacoesUid`). An absent key, a stored `null` and an array with
  nothing to change are counted on the console, not logged.

Writes are rule 7 **tier 1**: `update({ grupoDeVariacoesUid }, { lastUpdateTime })`
with the snapshot's own `updateTime`. If a produto is saved after the walk read
it, the write is a `changed-since-read` skip. If the produto was deleted, it is
a `deleted` skip. Neither aborts the run, and a re-run picks them up. Only
`grupoDeVariacoesUid` is written. `ultimaModificacao` is not touched, so the
order of `/produtos` does not change.

**Idempotent:** a written array has no path and no repeat, so a second run
plans nothing for it.

## The readers: what assumes a bare id

All non-test readers of `produtos.grupoDeVariacoesUid`, checked 2026-12-09:

| reader                                                                                                 | treats an entry as                                                   | correct after this pass |
| ------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------- | ----------------------- |
| `apps/web/app/(app)/pedidos/_components/ProdutoVariacaoLabel.tsx` (`docRef(db, {}, uid)`, `key={uid}`) | **a bare id**: crashes or misses on a path, shows a repeat twice     | yes, this pass fixes it |
| `apps/web/…/produtos/_components/VariationManager.tsx` (`impliedGroupIds`, `sortGrupoUids`)            | `idFromRefOrNull`, then a `Set`                                      | yes (already)           |
| `apps/web/…/produtos/[id]/editar/page.tsx` (`deriveOnSave`)                                            | `idFromRefOrNull`, then a `Set` and `sortGrupoUids`; writes bare ids | yes (already)           |
| `apps/web/…/produtos/_components/shopee/ShopeeEditor.tsx`                                              | `idFromRef`, then a `Set`                                            | yes (already)           |
| `apps/loja-integrada/lib/lojaIntegrada/importacao/filhoNovo.ts`                                        | `idFromRefOrNull`, then a `Set`                                      | yes (already)           |
| `packages/schemas/src/produto/pureLogic/familia.ts` (`temTaxonomia`)                                   | length only                                                          | yes                     |
| `packages/schemas/src/preflightAnuncioLojaIntegrada.ts`                                                | length only                                                          | yes                     |
| `apps/loja-integrada/…/importacao/resolucao.ts`                                                        | a projection, no field reader                                        | yes                     |
| `apps/mercado-livre/…/importacao/importCore.ts`, `apps/shopee/…/produtos/mapeamento.ts`                | an emptiness check before filling; they write bare ids               | yes                     |
| `apps/mercado-livre/…/anuncios/produtoSnapshotDiff.ts`                                                 | listed as volatile, never read                                       | yes                     |

The other hits are field names only (`planoKit.ts`, `rascunho.ts`,
`produtoFields.ts`, `DesfechoAcaoShopee.tsx`) or writers. Every writer writes
bare ids: the ML, Shopee and Loja Integrada importers, the web editor, and the
fixtures.

**After this pass every reader is correct, and none needs a second form.** Only
`ProdutoVariacaoLabel` assumes a bare id today, and the rewrite gives it one.

⚠️ Not this field: `tabelaDeMedidas…grupoDeVariacoesUid` (Mercado Livre size
charts) is a single string in another collection. It is written as
`documents/grupoDeVariacoes/<id>` on purpose (`SizeChartEditorModal.tsx`) and
read through `idFromRefOrNull`. This pass does not touch it.

## The two sibling fields: census only

`audit:outer-ref` also flagged two fields this pass does **not** write:

- `produtos.variacoesUid[]`: 74,800 canonical
  `documents/grupoDeVariacoes/<g>/variacoes/<v>`, 10,234 without `documents/`,
  152 with a leading `/`, and 294 of unknown shape.
- `produtos.fotos[].variantePath`: 15 without `documents/` and 39 of unknown
  shape.

`--report-only` counts both by spelling (`classificarFakePath`) and logs every
value that is not canonical as a `skip` row with `reason` = `censo:<forma>`. It
writes nothing. A `censo:irresolvivel` value has fewer than three segments:
`parseFakePath` returns `null` for it, so it names no variant.

The readers, checked 2026-12-09:

- **Every reader tolerates the form without `documents/` and the leading-slash
  form.** Each one goes through `parseFakePath`, `remakeFakePath`, `sameCombo`
  or `idFromRefOrNull`: the variation helpers, `fotosVariacao`, `kitVariacoes`,
  `googleMerchantFeed`, `lojaIntegradaLinkVariacoes`, the pedido print, the ML,
  Shopee and Loja Integrada publish and import paths, and `PhotoManager`.
  Nothing builds a document reference from the raw string.
  - The two raw comparisons are safe as wired. `editar/page.tsx` compares the
    stored array with itself by position. `productAssistantFormBridge.ts` only
    receives canonical uids.
- **An unresolvable value never crashes.** Each `parseFakePath(…)!` runs on
  input that was already normalized. Otherwise the reader skips the value or
  refuses: a publish issue, `variante-inexistente`, or an "unreadable" Loja
  Integrada child.
- ⚠️ **But the web editor erases them silently.** `normalizeVariacoesUid`
  drops every entry `remakeFakePath` cannot read. The produto editor's save
  (`editar/page.tsx`) and the Variações tab (`VariationManager.tsx`) both call
  it. So the first save of such a produto removes its `censo:irresolvivel`
  entries without telling anyone. Decide what to do with them from the census
  rows, and do not rely on that side effect.
  - The 294 + 39 unknown-shape values are the population to read.
- ⚠️ **A repeat inside one `variacoesUid` would break sibling matching.**
  `sameCombo` compares raw lengths first, so the importers and
  `reconcileStagedChildren` would stop recognizing that child. The census prints
  `variacoesUid — produtos com variante repetida` (one variant named twice after
  `remakeFakePath`, e.g. the canonical and the `documents/`-less spelling side
  by side). If that is not 0, it needs a pass of its own:
  `migrate:variacoes-uid-repetidas`
  ([its runbook](variacoes-uid-repetidas.README.md)). The 2026-12-10 census on
  the production copy found 29.

## When: the timing matters

**ADR 0013 Phase 2: after the Firestore import, BEFORE Phase 3 step 1 (the
functions deploy).**

- **Not earlier.** Until the window switches the legacy app off, it is the only
  live writer of the source project, and it writes these paths. A run before
  the freeze is overwritten by its later writes. The authoritative run is the
  one inside the window. The pass is idempotent, so rehearsal runs are safe.
- **Not after the functions deploy.** Every produto write fires the
  `produtos/{id}` triggers:
  - `onProdutoChanged` writes **one `historicoDeModificacoes` row per written
    produto**, because `grupoDeVariacoesUid` is not in
    `PRODUTO_HISTORY_IGNORE_FIELDS`. It mirrors nothing onto a sole member:
    `espelhoDoMembroUnico` always sets this field to `null`.
  - Its media step (then the separate `onProdutoMediaChanged`) finds no media change.

  Before the deploy, the writes fire nothing.

- ⚠️ **On `migracacao-teste` the functions ARE deployed.** A rehearsal
  `--apply` there leaves those history rows and runs the triggers once per
  written produto. That is acceptable on a throwaway copy. Time the dry-run and
  the report there, and expect `--apply` to put load on the functions fleet.
- **Order against the other passes.** Run it sequentially with the other
  produto writers (`outer-ref-formato`, `produto-ultima-modificacao`,
  `drop-embeddings`). They touch other fields, and the guard
  turns a race into a `changed-since-read` skip. That skip is harmless, and a
  re-run picks the produto up, but there is no reason to race.

## How to run

The walk uses the declared `produtos (__name__ ASC)` key index
(`key-walks.json`). If the index deploy is fresh, prove it first:

```bash
node --env-file=../../.env.local scripts/check-key-walks.mjs --project <id> --only produtos

# 1. Census: grupoDeVariacoesUid + the two siblings, by spelling. No write.
pnpm --filter @delfrance/migrations migrate:grupo-variacoes-uid --project <id> --report-only

# 2. Dry-run: every intended change and skip, in out/<timestamp>-grupo-variacoes-uid-dryrun.jsonl.
pnpm --filter @delfrance/migrations migrate:grupo-variacoes-uid --project <id>

# 3. Write. --escritas is optional (default 96, allowed 1–256).
pnpm --filter @delfrance/migrations migrate:grupo-variacoes-uid --project <id> --apply [--escritas 96]

# 4. Verify: a second dry-run plans nothing.
pnpm --filter @delfrance/migrations migrate:grupo-variacoes-uid --project <id>
```

**Time: not measured yet.** Lucas measures it on the production copy. Record
the `--report-only` time `T_rep`, the dry-run time `T_dry`, and the dry-run's
`W` (`… rewritten` on the summary line). The `--apply` time is about
`max(T_dry, W × L / escritas)`, where `L` ≈ 0.25–0.3 s is a laptop's guarded
write round trip. Every produto is read. The dry-run projects one field, so it
should be the cheapest whole-`produtos` walk in the window. `--report-only`
also reads `variacoesUid` and `fotos`.

## Reading `out/*.jsonl`

- **`change`** (`field` = `grupoDeVariacoesUid`): `from` is the stored array,
  `to` is the written one. One row per produto whose write landed. On a dry-run,
  every planned write.
- **`skip`, `field` = `grupoDeVariacoesUid[<i>]`**: the entry at stored index
  `i`.
  - `nao-texto`, `sem-id`, `outra-colecao` and `subcolecao` mark an entry left
    as stored. They are logged at plan time, on every run, because they
    describe the stored value. **Read these before `--apply`.** That entry still
    breaks `ProdutoVariacaoLabel` after the pass.
  - `duplicata-removida` is a repeat the landed write removed.
- **`skip`, `field` = `grupoDeVariacoesUid`**: `nao-lista` (the value is not an
  array), `changed-since-read`, or `deleted`. The last two carry the array
  that was not written. A re-run takes them.
- **`--report-only`**: one `skip` row per sibling value that is not canonical
  (`field` = `variacoesUid[<i>]` or `fotos[<i>].variantePath`,
  `reason` = `censo:<forma>`). The console prints counts only.

## Done when

- A second dry-run prints `0 rewritten`.
- `--report-only` shows `grupoDeVariacoesUid — entradas` with only `id`, plus
  whatever `sem-id` / `outra-colecao` / `nao-texto` / `subcolecao` rows were
  reviewed and accepted.
- On the copy, a pedido whose line names a varied produto opens in
  `/pedidos/<id>/editar` and shows the group names.
