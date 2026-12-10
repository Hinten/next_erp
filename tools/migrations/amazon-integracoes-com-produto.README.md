# `amazon-integracoes-com-produto`: the Amazon anchor and link census (W11)

Reads every Amazon link (`prodAmazon`) and every produto, and answers: which
produtos lack an Amazon conta in `integracoesComProduto`, which links a person has
to repair, and which SKUs are linked per conta. **Dry run by default.** `--apply`
adds the missing Amazon contas and writes nothing else; every other repair is made
by hand. Agents never run this (root `CLAUDE.md` rule 8).

A Firestore import fires no trigger, so nothing derives the array for the migrated
link docs, and Enviar estoque and Enviar preços on `/produtos` skip Amazon for a
produto whose array lacks the conta. The census does not ask Amazon anything: W8's
stock dry run says which SKUs are gone, fulfilled by Amazon or under another ASIN.

## The commands

PowerShell, at the repo root. **Paste one block at a time, and stop where a block
says stop**: a pasted block runs on after a line that failed.

```powershell
# 1. Both walks ride their key index. Each must print 0. Anything else: stop.
$env:FIREBASE_SERVICE_ACCOUNT_PATH = 'C:\<folder>\<key>.json'      # wins over .env.local
Push-Location tools\migrations
node --env-file=../../.env.local scripts/check-key-walks.mjs --project <project-id> --only prodAmazon; $LASTEXITCODE
node --env-file=../../.env.local scripts/check-key-walks.mjs --project <project-id> --only produtos; $LASTEXITCODE
Pop-Location
```

1 means a page would scan the whole collection, or the command is wrong. 2 means an
empty collection: the wrong project, or the import has not run.

```powershell
# 2. The dry run; writes nothing. Must end with exit=0. NAO-AVALIADO or exit=1: stop.
$t = Measure-Command { pnpm --filter @delfrance/migrations migrate:amazon-integracoes-com-produto --project <project-id> | Out-Default }
"exit=$LASTEXITCODE segundos=$($t.TotalSeconds)"
```

```powershell
# 3. The rows, in a window that sorts and filters. An "aborted" line in the first table: stop.
$arquivo = Get-ChildItem tools\migrations\out\*-amazon-integracoes-com-produto-dryrun.jsonl | Sort-Object LastWriteTime | Select-Object -Last 1
$linhas = Get-Content $arquivo.FullName -Encoding UTF8 | ForEach-Object { $_ | ConvertFrom-Json }
$linhas | Group-Object kind, reason -NoElement | Format-Table -AutoSize
$linhas | Where-Object { $_.value.produto } | Select-Object reason, path -ExpandProperty value | Out-GridView
```

```powershell
# 4. The linked SKUs against Seller Central's listing report (tab-separated text). Up to half a minute.
# One conta at a time, each with its own report: an `amazon conta=<id>` line of block 2 names the id.
$conta = '<conta-id>'
$nossos = ($linhas | Where-Object { $_.reason -eq 'amazon-skus-vinculados' -and $_.value.conta -ceq $conta }).value.skus
$nossos.Count                                                      # must equal that line's skus-vinculados=. Not equal: stop
$rel = Get-Content 'C:\<folder>\<report>.txt'
$i = [array]::IndexOf($rel[0].Split("`t"), 'seller-sku'); $i       # -1: stop, read $rel[0], use that column's name
$deles = $rel | Select-Object -Skip 1 | ForEach-Object { $_.Split("`t")[$i] } | Where-Object { $_ }
$dif = $null                                                       # an old result must not pass for a new one
$dif = Compare-Object $nossos $deles -CaseSensitive
$dif | Group-Object SideIndicator -NoElement
$dif | Out-GridView                                                # accents wrong? add -Encoding UTF8 to the $rel line
```

`=>` is in the report with no link: the work list. It also holds variation parents,
inactive listings and those Amazon fulfils, if the report has them. `<=` is linked
but not in the report.

```powershell
# 5. Only on the operator's go. Adds the missing contas. Then run block 2 again.
pnpm --filter @delfrance/migrations migrate:amazon-integracoes-com-produto --project <project-id> --apply; "exit=$LASTEXITCODE"
```

At the end, `Remove-Item Env:FIREBASE_SERVICE_ACCOUNT_PATH`. The JSONL holds SKUs,
names and ids: it stays on the machine.

## The window

**On the cutover's path** (Phase 3, right after the Mercado Livre reconcile):

1. Block 1. Then, in the project's Firestore index list, `prodAmazon (__name__ ASC)`
   at **Collection** scope is READY; without it each add reads every link.
2. Blocks 2 and 3. Before the gate, read the first line (`project=<the new project>`)
   and compare `lidos:`, `sem-produto=` and `conta-invalida=` with the rehearsal's.
   **Far off: the import is not finished, or the conta was created again. Stop, and
   delete nothing.** Keep this JSONL: it is the repair list.
3. Only if the gate says `BLOQUEIA`, and on the operator's go: fix the
   `campo-invalido` rows, then block 5.
4. **The clean second dry run** (block 2): `PASSA`, with the same `contas-amazon` and
   `vinculos`. W8's stock `*` and the first per-produto push from `/produtos` wait for
   this line. Read two counts with it: an `ancora-sem-conta` entry with `/` is fixed
   before the first push, and a `ref-fora-do-par` above 0 is decided before the stock
   `*`. No row holds either: step 5 only asks for a look before the stock `*`.

**Beside the path** (`apps/web` live). The operator needs the delete permission on
produtos to unlink, and write on produtos and integrações to link (on an order line,
produtos and pedidos): without them the screens show no button. The first unlink is an
operator write: ADR 0013's point of no return.

5. **Before W8's stock `*`, not holding W5.** Look up the `variacao-com-sku-do-pai` SKUs
   in Seller Central before unlinking anything of those families. Of the rows with
   `donos` 2 or more and an empty `apontado`, unlink first the `vinculo-igual-ao-pai-*`
   ones, then the wrong owners of `sku-com-varios-donos`. Look at every
   `sku-repetido-no-erp` row. Unlink the links confirmed wrong.
6. **Right after W5, not holding W8.** Link the SKUs of the links confirmed wrong, then
   the real SKU of each variation unlinked in step 5. A wrong owner of
   `sku-com-varios-donos` gets no new link for that SKU: the right owner keeps it. Then
   every other row worth repairing.
7. **After each round of unlinks, block 2:** `PASSA`, and `ponteiro-sumido` not above
   step 2's. If it grew, an unlink broke a good link: after W5, unlink that one and
   link it again.

**When to unlink** depends on two columns of the grid. Read `apontado` first:

- **`apontado` filled: not before W5.** The links of those produtos name this one as
  their parent, and the screen checks only the produto's own family. Unlink and link
  those again first, then this one. One exception: when step 5 unlinks all of those links
  anyway (copies of this same SKU), this one may follow them there.
- **`donos` 2 or more: step 5.** Its orders already arrive with no produto.
- **`donos` 1: step 6, unlink and link again in one go.** Its orders find a produto
  today. One exception: a link a person confirmed on the wrong produto goes in step 5
  and is linked in step 6, because an order on the wrong produto is silent and one with
  no produto is not.

**A family of one** (a root with a single child, whose page usually opens the root) is one
produto: never change the child's SKU or name. When both hold the same SKU, the root's
Amazon tab shows it twice under one conta. Unlink the second of the two and keep the
first, the root's: the backends follow it to the unit that sells. Nothing to link again.

**On the screens.** Paste the produto's id in the `/produtos` search, or open
`/produtos/<id>/editar` (a family's only member opens its root, whose Amazon tab lists
both). Unlink in the produto's **Amazon** tab; Amazon is not called. Link in Canais de
venda › Amazon › the conta, "Vincular anúncio a um produto", or on an order line,
"Vincular anúncio Amazon". Linking answers 503 until W5. The conta screen refuses a
SKU with a space at either end; the order line takes it. A produto with more than 50
variations refuses the unlink: delete the link doc by its `path` in the Firebase console.

## The rows

Every slug starts with `amazon-`. `path` is the link doc, `sku` its SKU, `skuErp` the
produto's own. SKUs compare exactly: `ABC` is not `abc`. **By the columns** means the
`apontado` and `donos` rules above.

| Slug                                   | Meaning                                                                                                                                                          | What to do                                                                                                                                                                                                                                                                                                                                 | When                                                 |
| -------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------- |
| `ausente` (**gates**)                  | The array lacks an Amazon conta that a counting link of the produto, or of a root's family, names. A `change` row, not in the grid                               | Nothing by hand: `--apply` adds it                                                                                                                                                                                                                                                                                                         | Step 3                                               |
| `campo-invalido` (**gates**)           | The stored field is neither absent, `null` nor an array; `detalhe` is its value. Expected: none                                                                  | Firebase console: set it to an array of the conta ids the value names. None readable: set `[]`, and run the other channels' censuses again too                                                                                                                                                                                             | Step 3, before block 5                               |
| `vinculo-igual-ao-pai-sku`, `-asin`    | The link has the SKU, or the non-empty ASIN, of the link its parent pointer names (`detalhe`). Stock and price send nothing for it                               | A family of one: its rule above. Otherwise read the variation's `variacao-com-sku-do-pai` row first, if it has one. In one visit to its page: unlink, correct the SKU and name that repeat the parent's, save (until then the link screen shows identical options). After W5 link its real SKU; for `-asin`, usually the one just unlinked | By the columns                                       |
| `sku-com-varios-donos`                 | One conta and SKU linked under two or more existing produtos (`detalhe`: the others). The backends send nothing for it. The copies in the row above are left out | Open each produto and unlink the wrong owners. In a family of one neither is wrong: its rule above                                                                                                                                                                                                                                         | By the columns                                       |
| `variacao-com-sku-do-pai`              | In a family of two or more, a variation (`produto`) whose own SKU is the SKU its root (`detalhe`) is linked with. `path` is the root's link                      | Look the SKU up in Seller Central. A variation parent: correct the variation's SKU and name. A sellable listing: the variation's SKU is right and the root's link is a confirmed wrong one, so unlink the family's copies of it, then the root's link, and after W5 link the SKU to the variation. Never delete the variation              | Step 5, if `apontado` allows; the new link in step 6 |
| `ponteiro-ilegivel`, `ponteiro-sumido` | The parent pointer (`detalhe`) cannot be read, or names a link that does not exist. Stock and price send nothing for it                                          | Unlink and link again only if Seller Central shows the listing active, fulfilled by the seller and not a variation parent. Otherwise leave it: with `donos` 1 its orders still find a produto                                                                                                                                              | By the columns                                       |
| `sku-repetido-no-erp`                  | One owner, but the link's SKU is also the SKU of a produto of another family (`detalhe`). No backend refuses it                                                  | Open both and decide which one the listing sells. The linked one: correct the other's SKU. The other: unlink, and after W5 link it there                                                                                                                                                                                                   | Step 5, every row                                    |
| `sem-produto`                          | The link sits under a produto that has no document, and no other produto holds its SKU                                                                           | Link the SKU to the right produto on the conta screen. Not linkable: delete the doc by its `path` in the Firebase console                                                                                                                                                                                                                  | Step 6                                               |
| `skus-vinculados`                      | One row per conta: the linked SKUs. Not in the grid                                                                                                              | Block 4                                                                                                                                                                                                                                                                                                                                    | Rehearsal, and after step 6                          |

A **counting** link has a SKU, an existing produto and a conta of the Amazon tipo, active
or not. It counts for the produto that holds it and for that produto's root. A root's
link never counts for its children.

## The console lines

```
[amazon-integracoes-com-produto] lidos: prodAmazon=<n> produtos=<n>
amazon-<slug> conta=<id|-> linhas=<n> skus=<m>
amazon conta=<id> skus-vinculados=<n> vinculos=<n> raizes-com-variacoes=<n> sem-asin=<n> sem-situacao=<n> ref-fora-do-par=<n> sobrando=<n>
amazon conta-invalida id=<id|-> motivo=<ilegivel|inexistente|outro-tipo> vinculos=<n>
amazon ancora-sem-conta entrada=<json> produtos=<n>
amazon sem-sku=<n>
GATE amazon: ausente=<n> campo-invalido=<m> contas-amazon=<c> vinculos=<v> sem-produto=<s> conta-invalida=<i> => PASSA|BLOQUEIA
```

A slug with no row prints no line. Exit 0: the run completed, `PASSA` or `BLOQUEIA`.
Exit 1, with nothing written: `GATE amazon: NAO-AVALIADO sem-contas-amazon` or
`sem-vinculos` (the counts above it name a conta id that is gone), no `--project`, a
key of another project, or a flag this script does not take (`--report-only`,
`--escritas`). Exit 1 after `ABORTADO`: an `--apply` that stopped part way. Any other
error exits 1 too, and the runner's `ABORTED` line counts the writes.

| Count                      | Meaning                                                                     | What to do                                                                                                                                                                                                                                                                                                                        |
| -------------------------- | --------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `raizes-com-variacoes`     | Linked roots with two or more children                                      | Nothing: expected. Never unlink from this count, except the sellable listing of `variacao-com-sku-do-pai`. W8's stock dry run may count more `unidade-com-variacoes`: roots with one child that `produto-sem-variacoes` left without a pointer (`residuo-disponivel-no-pai`). Finish those there, then repeat that dry run        |
| `sem-asin`, `sem-situacao` | Links with no ASIN, or with no ASIN and no status                           | Nothing. Never unlink from these                                                                                                                                                                                                                                                                                                  |
| `ref-fora-do-par`          | Links whose stored conta ref is not one of the two forms the backends query | Expected 0 after `outer-ref-formato`. Above 0, those SKUs get no stock and their orders find no produto: decide before W8's stock `*`                                                                                                                                                                                             |
| `sobrando`                 | Arrays with an Amazon conta that no counting link in reach names            | Nothing: one push that finds nothing to send                                                                                                                                                                                                                                                                                      |
| `ancora-sem-conta`         | An array entry that is not the id of any `integracao` doc                   | A deleted conta: nothing (each push says "Integração não encontrada"). **An entry with `/` breaks the `/produtos` push for the whole selection.** Before the first push: a few, fix them in the Firebase console (filter `produtos` by `integracoesComProduto`, `array-contains`, the entry); many, ask for a guard in `apps/web` |
| `conta-invalida`           | Links with a SKU and a produto, whose conta is not an Amazon conta          | Nothing, unless the produto must be deleted (its Amazon tab unlinks them). **Many on one id: the conta was created again. Stop and decide, at step 2**                                                                                                                                                                            |
| `sem-produto=` (gate line) | Every link with a SKU and no produto document, with or without a row        | Far above the rehearsal's: stop, at step 2                                                                                                                                                                                                                                                                                        |
| `sem-sku`                  | Link docs with no SKU; step 11's drafts and family docs are counted here    | Nothing: every flow ignores them                                                                                                                                                                                                                                                                                                  |

## What `--apply` writes

The findings go to the JSONL first. Then, per `ausente` row, the core's guarded add
(`adicionarContaSeViva`), 8 produtos at a time: it reads again the links of the produto
that proved the gap (for a root, the linked child) and adds the one conta only while a
link still counts. It prints nothing until it ends, about one minute per 1,000 adds (an
estimate), with `adicionados=<k> divergentes=<d>`. A `divergente` found the link or the
produto gone. After `ABORTADO` or a Ctrl-C, run block 2, then block 5 again: it is idempotent.

## Order

Import; `produto-sem-variacoes`, `outer-ref-formato` and W12; `functions:amazon` (W9);
the Mercado Livre reconcile; **steps 1 to 4**; `apps/web`; W5; W8.

- **Never while the Mercado Livre reconcile's `--apply` runs** (#2124): it rewrites the
  whole array with no guard. If it runs later, do block 2 again.
- **No unlink before `functions:amazon` is live:** the trigger would never see it, and
  the array entry would stay for good.
- Not at the same time as `kit-dimensoes`, whose guarded writes would lose to an add.
  Any order with the Shopee and Loja Integrada censuses: all three only add.
- Before #1896, which deletes the key indexes.

## The rehearsal

Blocks 1 to 4 on the production copy, and no hand repair: it would be lost with the
copy. Estimate: one to two minutes and about one US cent per dry run. Record outside
GitHub the console text, the time, the two counts of block 4, and which passes the copy
already had (`produto-sem-variacoes`, `outer-ref-formato`, the Mercado Livre reconcile).
Optional after that, on the operator's go: block 5, timed, then block 2 with `ausente=0`.

| Number                                                                   | What it decides                                                                                                                      |
| ------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------ |
| `=>` of block 4                                                          | Is a bulk link job needed? Below about 200: by hand, about 1 minute each. Above about 1,000: the job pays. Between: a person decides |
| `linhas=` of `vinculo-igual-ao-pai-*`, `skus=` of `sku-com-varios-donos` | Do these repairs stay manual? About 2 minutes each                                                                                   |
| `ponteiro-ilegivel`, `ponteiro-sumido` in bulk                           | `ilegivel` with one shape: one more field in `outer-ref-formato`. `sumido`: no format pass helps, so decide before the window        |
| `linhas=` of `sku-repetido-no-erp`                                       | Each needs a look before W8's stock `*`. Many: look at the ERP's SKUs first                                                          |
| `ausente` above about 5,000                                              | Raise `CONCORRENCIA` in `migrate.ts` before the window                                                                               |
