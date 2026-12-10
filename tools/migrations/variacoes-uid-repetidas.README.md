# Migration: no produto names one variant twice in `produtos.variacoesUid[]`

**Status: TOOLING BUILT, NOT YET EXECUTED.** Script:
`src/2026-12-variacoes-uid-repetidas/`. `transform.ts` holds the decision and the
census, `migrate.ts` the I/O. Window issue: none yet (ask Lucas before opening
one, and before commenting on #1208).

## Why

`migrate:grupo-variacoes-uid --report-only` ([its runbook](grupo-variacoes-uid.README.md))
also censuses the sibling field `variacoesUid[]`. On the production copy
(`migracacao-teste`, 2026-12-10) it printed
`variacoesUid — produtos com variante repetida: 29`: 29 produtos name one variant
twice, usually as two spellings of one path
(`documents/grupoDeVariacoes/G/variacoes/V` next to `grupoDeVariacoes/G/variacoes/V`).
The legacy app's `addVariante` appended without checking, which is how such a
repeat gets in.

The web editor's save (`normalizeVariacoesUid`) already removes repeats, so one
save from the app fixes such a produto. Until someone saves it, the readers below
misbehave. One rewrite of the stored data, not a dual-shape read (root
`CLAUDE.md`: one-time migration, do not migrate gradually).

## What breaks with a repeat

The matcher every importer uses is `sameCombo(stored, combo)`
(`packages/schemas/src/produto/pureLogic/variacoes.ts`). It compares the two
arrays' **raw lengths** first, then checks that every stored entry is in the
combo's set. A repeat breaks it both ways:

- **Miss.** The one-grupo child `[X, X']` has length 2 and its combo `[X]` has
  length 1, so the child is never recognized.
- **False match.** Against a combo of the same length, `[X, X']` matches
  `[X, Y]`, because both of its entries are in `{X, Y}`. This needs a child that
  has the repeat AND lacks another grupo's variant, so it only reaches children
  that are already malformed.

Every non-test reader of `variacoesUid`, checked 2026-12-10:

| reader                                                                                     | with a repeat                                                                                                                                                                                               |
| ------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `apps/mercado-livre/…/importacao/importVariations.ts` (rule 3, `sameCombo`)                | **Miss → a duplicate child** (minted at `sha256(pai\|variationId)`). **False match → the link and import data land on the wrong sibling.** `variacoesUid` is fill-only there, so the import never heals it. |
| `apps/shopee/…/produtos/resolveProduto.ts` (rung 3, `sameCombo`)                           | **Miss → a duplicate child** (`sha256(paiId\|model_id)`). **False match → the wrong sibling is adopted.**                                                                                                   |
| `apps/loja-integrada/…/importacao/resolucao.ts` (step 3, `sameCombo`)                      | **Miss →** `ausente`: no link under "só vincular", sent to `filhoNovo` under "completar". **False match →** linked to the wrong child, with a `sku-diferente` pendência.                                    |
| `apps/loja-integrada/…/importacao/filhoNovo.ts` (the same-combo refusal, `sameCombo`)      | **Miss → the guard does not fire, so the add batch creates a duplicate child.** False match → refused as `variacao-ambigua`.                                                                                |
| `apps/loja-integrada/…/importacao/evidencias.ts`                                           | Fails closed: the repeat counts as two variants, so that family's option learning is dropped. Nothing wrong is written.                                                                                     |
| `apps/web/…/produtos/_components/VariationManager.tsx` "Gerar" (`sameCombo` over raw rows) | Rows are NOT normalized on load. **Miss → Gerar stages a duplicate child** (written on save unless the SKUs collide). **False match → Gerar skips a combination that is missing.**                          |
| `packages/schemas/…/pureLogic/variacoes.ts` `reconcileStagedChildren` (`sameCombo`)        | A deleted child with a repeat never pairs with its blank-SKU recreate, so #117's id reuse is lost. Pairing by SKU is unaffected.                                                                            |
| `apps/mercado-livre/…/anuncios/publishCore.ts` `combinationsFromVariacoes`                 | **Sends the same attribute twice** in `attribute_combinations` / the UP member's `attributes`, which ML rejects. The cross-children check de-dupes keys, so it never warns.                                 |
| `apps/web/lib/pedido-print/model.ts` `resolveVariacoesText`                                | **Prints it twice** on the pedido label (`Cor:Azul/Cor:Azul`).                                                                                                                                              |
| `packages/schemas/…/pureLogic/kitVariacoes.ts` (via `KitVariacoesManager`)                 | Mostly membership checks. The best-overlap fallback counts the repeat twice, which skews a tie toward the repeated variant.                                                                                 |
| `apps/web/…/VariationManager.tsx` parent MultiSelect                                       | A repeat on a PARENT puts one variant id in the select's value twice.                                                                                                                                       |
| `packages/data/src/produto/usecases.ts` `limparParaDuplicar`                               | Copies the array verbatim, so "Duplicar" carries the repeat into the clone.                                                                                                                                 |
| `apps/web/lib/produtos/assistente/rascunho.ts`                                             | The count given to the assistant is one too high.                                                                                                                                                           |

Harmless (a `Set`, `.includes`/`.some`, first match wins, or the value is
normalized first): the Shopee publish (`publicarAnuncio.ts`, `tiersPublicacao.ts`),
`prepararKit.ts`, the ML grupo/photo/size-chart lookups in `publish.ts`,
`fotosVariacao.ts`, `googleMerchantFeed.ts`, `familia.ts`, `fotosLojaIntegrada.ts`,
`preflightAnuncioLojaIntegrada.ts` (de-dupes by parsed pair), `splitFotoSections`
(`PhotoManager`), `topProducts.ts`, `pedido-print/assemble.ts`, the editor's
`deriveOnSave` and every `normalizeVariacoesUid` / `reconstructFromVariacoesUid`
caller. The writers (`importCore.ts`, `mapeamento.ts`, `taxonomiaShopeeCore.ts`,
`familiaNova.ts`) write from taxonomy, never from a stored array.
`apps/amazon` has no reader.

**After this pass every reader is correct.** None of them needs a second form.

## What "the same variant" means

`chaveVariante(entry)` = `remakeFakePath(entry) ?? entry`, which is **`sameCombo`'s
own key**. So the pass removes exactly what that reader counts twice.
`transform.test.ts` checks this directly: across a table of spellings, two
strings share a key exactly when `sameCombo([a], [b])` is true.

| pair                                                                              | same variant?  |
| --------------------------------------------------------------------------------- | -------------- |
| `documents/grupoDeVariacoes/G/variacoes/V` and `grupoDeVariacoes/G/variacoes/V`   | **yes**        |
| … and `/documents/…`, `/grupoDeVariacoes/…`, `documents//…/V/`                    | **yes**        |
| `P` and `P` (a string `parseFakePath` cannot read, stored twice)                  | **yes**        |
| `…/variacoes/V` and `…/variacoes/v`, or `…/variacoes/V ` (case, a trailing space) | no             |
| `…/G/variacoes/V` and `…/G2/variacoes/V` (one variant id under two grupos)        | no             |
| `P` and `/P`; `V` and `…/variacoes/V`                                             | no             |
| two non-strings (`null`, `7`)                                                     | never compared |

⚠️ **One variant id under two grupos is not a repeat.** Every reader keys on the
grupo too, so `G1/variacoes/V` and `G2/variacoes/V` are two variants, and both
stay. It is still odd (a variant id normally belongs to one grupo), so such a
produto is logged `variante-em-dois-grupos` for a person, and nothing is removed.

## What it changes

| collection | field            | write                                                         |
| ---------- | ---------------- | ------------------------------------------------------------- |
| `produtos` | `variacoesUid[]` | the whole array, minus every later repeat of an earlier entry |

- **Order is kept, and the FIRST entry keeps its stored spelling.** The pass
  removes, it never rewrites. Making the spelling canonical is
  `outer-ref-formato`'s job, not this one's.
- **Each removal is logged** (`repeticao-removida`) with the removed entry, the
  entry it repeats, and the whole array before and after.
- **A repeat whose path names another document goes to a person.** The key
  ignores the collection segments, so
  `documents/grupoDeVariacoes/G/variacoes/V` and
  `documents/produtos/G/variacoes/V` share a key. Every reader treats them as
  one variant, but which one the writer meant is not knowable here. When a
  repeat differs from the first entry by more than spelling (`mesmoDocumento`:
  `documents/` and empty segments folded, everything else exact), the whole
  produto is left as stored and logged `repeticao-divergente`.
- Non-strings are never compared, never removed, and keep their place.
- A produto is written only when it has a removable repeat and no divergent
  one.

Writes are rule 7 **tier 1**: `update({ variacoesUid }, { lastUpdateTime })`
with the snapshot's own `updateTime`. If a produto is saved after the walk read
it, the write becomes a `changed-since-read` skip. If the produto was deleted,
it becomes a `deleted` skip. Neither aborts the run, and a re-run picks them up.
Only `variacoesUid` is written. `ultimaModificacao` is not touched, so the order
of `/produtos` does not change.

**Idempotent:** a written array has no repeat, so a second run plans nothing
for it.

## When: the timing matters

**ADR 0013 Phase 2b: after the Firestore import, BEFORE Phase 3 step 1 (the
functions deploy), one at a time with the other `produtos` writers.**

- **Not earlier.** Until the window switches the legacy app off, it is the only
  live writer of the source project, and its `addVariante` can add a new repeat
  at any time. A run before the freeze is a rehearsal. The authoritative run is
  the one inside the window.
- **Not after the functions deploy.** Every produto write fires the
  `produtos/{id}` triggers. `onProdutoChanged` writes **one
  `historicoDeModificacoes` row per written produto**, because `variacoesUid` is
  not in `PRODUTO_HISTORY_IGNORE_FIELDS`. Its sole-member mirror does not carry
  this field (`espelhoDoMembroUnico` sets it to `null`). Before the deploy, the
  writes fire nothing.
- ⚠️ **On `migracacao-teste` the functions ARE deployed.** A rehearsal
  `--apply` there leaves one history row per written produto. With ~29 produtos
  that is negligible.
- **Order against the other passes.** Run it on its own, never at the same time
  as the other `produtos` writers (`grupo-variacoes-uid`, `outer-ref-formato`,
  `produto-ultima-modificacao`, `kit-dimensoes`, `drop-embeddings`). They touch
  other fields, and the guard turns a race into a harmless `changed-since-read`
  skip that a re-run picks up, but there is no reason to race. Its result does
  not depend on whether `outer-ref-formato` ran first. That pass only changes
  spellings, and this pass already treats every spelling as one variant.

## How to run

The walk uses the declared `produtos (__name__ ASC)` key index
(`key-walks.json`). If the index deploy is fresh, prove it first:

```bash
node --env-file=../../.env.local scripts/check-key-walks.mjs --project <id> --only produtos

# 1. Census: counts, plus one row per produto worth reading. No write.
pnpm --filter @delfrance/migrations migrate:variacoes-uid-repetidas --project <id> --report-only

# 2. Dry-run: every intended change and skip, in out/<timestamp>-variacoes-uid-repetidas-dryrun.jsonl.
pnpm --filter @delfrance/migrations migrate:variacoes-uid-repetidas --project <id>

# 3. Write. --escritas is optional (default 96, allowed 1–256).
pnpm --filter @delfrance/migrations migrate:variacoes-uid-repetidas --project <id> --apply

# 4. Verify: a second dry-run plans nothing.
pnpm --filter @delfrance/migrations migrate:variacoes-uid-repetidas --project <id>
```

**Time: not measured yet.** Every produto is read, projected to one field, so a
run costs about one `grupo-variacoes-uid` dry-run. With ~29 writes, `--apply`
takes no longer than its dry-run.

## Reading `out/*.jsonl`

- **`change`** (`field` = `variacoesUid`): `from` is the stored array, `to` is
  the written one. One row per produto whose write landed. On a dry-run, one row
  per planned write.
- **`skip`, `field` = `variacoesUid[<i>]`, `repeticao-removida`**: the entry at
  stored index `i` was removed. `value` = `{ removida, repeteIndice,
repeteValor, de, para }`. Written only once the write landed, right before its
  `change` row.
- **`skip`, `field` = `variacoesUid`**. These describe the STORED value, so
  they are logged on every run, dry or not:
  - `repeticao-divergente`: `value` = `{ de, divergentes, removiveis }`. **Read
    these before `--apply`.** Nothing is written to that produto. A person opens
    the produto, decides which entry is the real variant, and saves it from the
    editor (`normalizeVariacoesUid` then removes the repeat).
  - `variante-em-dois-grupos`: `value` = `{ de, variantes }`. Not a repeat, and
    nothing is removed. A person checks the grupos.
  - `nao-lista`: the value is not an array.
  - `changed-since-read` / `deleted`: the write did not land. `value` is the
    array that was not written. A re-run takes them.
- **`--report-only`**: the same stored-value rows, plus one `censo:removivel`
  row per produto the pass would write (`value` = `{ de, para }`). The console
  prints counts only, including
  `variacoesUid — produtos com variante repetida: N (R removíveis, D para uma pessoa)`.
  That N is the number `grupo-variacoes-uid --report-only` prints, except that
  this one ignores a non-string stored twice, which it prints on its own line.

## Done when

- A second dry-run prints `0 rewritten`, and `--report-only` prints
  `produtos com variante repetida: D (0 removíveis, D para uma pessoa)`.
- Each of the D `repeticao-divergente` produtos was read and fixed by a person,
  or accepted as it is. D is expected to be 0.
- `migrate:grupo-variacoes-uid --report-only` prints
  `variacoesUid — produtos com variante repetida: 0`, apart from the D produtos.
