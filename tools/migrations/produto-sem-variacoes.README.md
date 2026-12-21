# Produtos that hold their own stock — the legacy "Produto Simples" (#1402)

**Two scripts, one folder, one runbook.**

| script                        | writes?                                     | command                         |
| ----------------------------- | ------------------------------------------- | ------------------------------- |
| `audit.ts` — the census       | ⛔ never, rejects `--apply` by construction | `audit:produto-sem-variacoes`   |
| `migrate.ts` — the conversion | only with `--apply`; dry-run otherwise      | `migrate:produto-sem-variacoes` |

Run the census **first**. Its counts are what tell you whether the conversion
has anything to do, how many families that already exist still hold units on the
parent (`--target residuais`), and how wide the worst kit fan-out is.

## Why

#1398 settles the shape of a produto with no variations:

> **A produto never holds available stock. The sellable unit is always a child.**

New produtos are born as a family, and the Mercado Livre importer already writes
that shape — `import.ts:371-374` skips the parent's stock entirely when the
produto owns children.

The legacy Flutter corpus does not. It has a first-class, separately-rendered
concept for the other shape — `.old/lib/produtos/pages/entradaEstoque.dart:81-86`:

```dart
if (widget.produto!.paiId != null) {
  futuroProdutoPai = Produto.documents.doc(widget.produto!.paiId!);
} else {
  // Produto Simples (Sem variações)
  futuroProdutoPai = Future.value(widget.produto!);
}
```

and `.old/packages/produtos/lib/src/models.dart:2137-2156` (`criarEstoques`)
saves each estoque row `parent: this` — for a Produto Simples, the root produto.

So every legacy Produto Simples arrives holding stock that, after #1398, **no ERP
surface reads**. This counts them.

### ⚠️ Why it is wider than `census:up-single`

`apps/mercado-livre/scripts/census-up-single.ts` asks a related question and
answers it for a different population: its universe is `produtoMercadoLivre`
links carrying `isUserProductModel`. A Produto Simples that was never sold on
Mercado Livre is **invisible** to that script and squarely in scope here.

Run both. They are not substitutes.

### ⚠️ Why a zero-quantity estoque row proves nothing

**Every** legacy root produto has an `estoques` subcollection, variations or not.
Flutter's `criarEstoques` fires unconditionally on produto create _and_ update
(`produtoTableProvider.dart:423,447`), one zero row per depósito, and a Cloud
Function did the same (`tasks.dart:84-92`).

So "has an `estoques` subcollection" is not a discriminator — the question has to
be asked of the quantities, and `temEstoque` is keyed on
`quantidade !== 0 || quantidadeReservada !== 0`, matching `EstoqueManager`'s own
`residualEstoquePai` rule.

## Run it

```bash
pnpm --filter @delfrance/migrations audit:produto-sem-variacoes --project <project-id>
```

`--project` is required and never inferred; it is matched against the service
account, so a credential naming a different project is refused. `--apply` is
**rejected**, not ignored.

Four optional passes:

```bash
pnpm --filter @delfrance/migrations audit:produto-sem-variacoes \
  --project <project-id> --target pedidos,balancos,residuais
```

| `--target`          | Adds                                                                          | Costs                                                            |
| ------------------- | ----------------------------------------------------------------------------- | ---------------------------------------------------------------- |
| `pedidos`           | how many pedidos hold an open reservation against each produto                | a full `pedidos` scan                                            |
| `balancos`          | whether a produto sits in a depósito with an **open** balanço                 | a full `balanco` scan                                            |
| `residuais`         | estoque rows on produtos that **already** have children — the risk-2 residual | one subcollection read per existing family                       |
| `familia-de-muitos` | which kit components name a family of several children, by who owns the kit   | no extra scan: one `estoques` read per distinct component listed |

⚠️ Their columns read `null` — _not measured_ — when they do not run. That is
deliberate: "no open pedido reserves against this" and "we did not look" must
never be the same value in a report someone sizes a migration from.

⚠️ **`--target pedidos` reads two sources, and it has to.** `estoqueAplicado` is
the authoritative answer, but it is server-owned and written **only** by
`sincronizarEstoquePedido` — and a Firestore import fires no Cloud Functions
triggers (root `CLAUDE.md` rule 8). So on the freshly imported corpus this census
exists to measure, **no** pedido carries a snapshot, and keying on it alone would
report a confident `0` for every produto. A pedido with no snapshot therefore
falls back to the legacy marker: `dataIndisponivelEstoque` set with
`dataRemocaoEstoque` still null, whose reserved produtos are its `itens` keys.
The run prints how many pedidos each source answered. A snapshot that exists and
reserves nothing is a **measured** zero, and the fallback does not override it.

⚠️ **`--target residuais` only ever ADDS a line.** The conversion totals — the
available and reserved units on the produtos that become a sole child, the
anomaly counts — are scoped to roots with no children, always. The conversion
never touches a produto that already has children, so that produto's stock is
reported on its own `RESÍDUO (fora da conversão)` line instead of widening the
headline number.

## What it reports

Five verdicts. Only the first is conversion work; the rest are reported so the
totals add up and a surprising distribution is visible rather than rounded away.

| Verdict               | Meaning                                                                                          |
| --------------------- | ------------------------------------------------------------------------------------------------ |
| `simples-com-estoque` | Root produto, no children, holds non-zero stock. **The work.**                                   |
| `simples-sem-estoque` | Root produto, no children, every row zero. Needs a child; nothing moves.                         |
| `ja-familia`          | Root produto that already owns children. Nothing to do.                                          |
| `filho`               | Carries a `paiId` naming a produto that exists.                                                  |
| `orfao`               | Carries a `paiId` naming a produto that is **not in the corpus**. A real defect, found for free. |

The JSONL under `out/` carries a row for `simples-com-estoque`,
`simples-sem-estoque` and `orfao` — plus, under `--target residuais`, any
`ja-familia` still holding stock on the parent. `filho` and clean `ja-familia`
are **counted only**; the run says so on stdout rather than leaving you to infer
it from a row count.

The stdout summary is the part to read first:

- **`unidades disponíveis nos produtos que viram filho único (ficam onde estão
— a conversão não move estoque)`** — the available units on the produtos the
  conversion turns into a sole child. Scoped to roots with no children, whatever
  `--target` was passed. ⚠️ Nothing moves: the produto keeps them.
- **`unidades reservadas nesses produtos`** — the open-pedido reservations on
  the same produtos. They stay valid on the same id; nothing is left for a human.
- **`RESÍDUO (fora da conversão)`** — only under `--target residuais`: units
  still sitting on the parent of a family that ALREADY exists. Never folded into
  the lines above. This one IS manual work (see the pointer arm below).
- **`composições de kit que nomeiam um produto a converter`** — references that
  stay valid: the conversion repoints none of them (the 2026-12-03 rehearsal
  corpus: 30,480). **`pior fan-out`** sizes the trigger's repoint for a family
  that already exists.
- **`produtos com linha de estoque não canônica`** / **`com depositoOuterRef
irreconhecível`** — row anomalies, reported; the conversion does not touch
  estoque rows, so they no longer block anything.

Per produto the JSONL also carries `nKitsQueReferenciam` (how many other produtos
name it in `componentesKitKeys`) and `semUltimaModificacao` — an **absent**
`ultimaModificacao` key, which makes the produto invisible in `/produtos`
altogether (#1213), separate from a stored `null`, which is fine.

## Kit components that name a family of several children

`migrate:produto-sem-variacoes` warns about them and changes none (4,005 on the
2026-12-07 rehearsal). Whether one is a problem depends on the produto that
**owns** the composition, not on the component:

```bash
pnpm --filter @delfrance/migrations audit:produto-sem-variacoes --project <project-id> --target familia-de-muitos
```

| Role              | Owner of the composition                | Verdict                                                                                |
| ----------------- | --------------------------------------- | -------------------------------------------------------------------------------------- |
| `raiz-de-muitos`  | kit root with two or more children      | Expected. Counted, not listed. One exception below.                                    |
| `raiz-de-um`      | kit root with exactly one child         | **Review.** Pedido lines use this map; its child's twin is what most channels publish. |
| `raiz-sem-filhos` | kit root with no children               | **Review.** Published and sold from this map.                                          |
| `filho`           | a kit that is itself a child            | **Review.** Published and sold from this map.                                          |
| `nao-kit`         | neither `ehKit` nor `ehKitVirtual` true | Inert while it is not a kit. Counted, not listed.                                      |

**Why `raiz-de-muitos` is expected.** `generateKitForVariacoes`
(`packages/schemas/src/produto/pureLogic/kitVariacoes.ts`, ported from
`.old/lib/produtos/providers/produtoTableProvider.dart`) reads the root's map as a
template: it names component parents, and each kit child gets its own map naming
component children. No channel normally publishes the root's own quantity:

- Mercado Livre: `buildSendTasks` (`bulkEstoquePlan.ts`) uses the anchor's quantity
  only when `row.children.length === 0`.
- Loja Integrada: `planoEstoqueLi` sends child links only.
- Amazon: a unit that has variations is refused (`unidadeComVariacoesListingAmazon`).
- Shopee: `montarTarefasDeEstoqueShopee` sends the models' children.

⚠️ The exception is anything bound to the root itself: a pedido line where the
operator picked the kit root (`PrincipalTab.tsx` never resolves a kit), an imported
line matched by the root's SKU (`unidadeVendavelDaRaiz`), or a Shopee listing with
no models linked to a kit root. Those use the template's component parents.

**Why the other three matter.** Every stock path uses the component id as stored,
with no hop to a variation:

- Published quantity: `quantidadeParaEnvioCore`
  (`packages/data/src/admin/estoque/quantidades.ts`, all four channels) takes the
  minimum over the components' own `estoques` rows. A missing row counts as 0.
- Sale: `calcularAlteracoesEstoque` (`packages/data/src/pedido/estoquePlan.ts`)
  reserves and removes on the component parent's row, and creates it below zero
  when it is absent.
- Web badge: `useEstoqueDisponivel` resolves a family of one only, so it reads the
  same parent row.
- Checkout: `checkoutEngine.ts` matches a scan by component id, so scanning the
  variation's code does not tick the kit's component.
- Cost, weight and box come from the component parent (`custoDoKit`, `dimensoesDoKit`).

The legacy app did the same (`.old/packages/produtos/lib/src/estoques.dart`,
`.old/packages/pedido/lib/src/tasks.dart`), so these rows are old data, not something
the conversion or the port introduced.

**Reading the JSONL.** One `kit-com-familia-de-muitos` row per component to review:

- `papel`, `kitId`, `kitNome`, `kitSku`, `kitPublicado`, then the same for the
  component, with `quantidade` and how many children it has (`componenteFilhos`).
- `disponivelNoPaiDoComponente`: available units on the component parent itself,
  summed over depósitos (`estoqueDoPaiDoComponente` has each one; a channel reads
  only its own depósito). **Above 0**, the kit sells those units. **0**, the kit
  publishes 0 whatever its variations hold, and a sale drives the parent negative.
- `limitarEstoque: false`: today that component neither bounds the kit nor is
  removed on a sale. It is still listed because #1835 makes every component bound.
- `kitEhFilhoUnico: true`: the sole child of a kit, normally the twin of a
  `raiz-de-um` row. It is one repair, made on the parent.

To open the list as a spreadsheet, from `tools/migrations` (replace `<file>`):

```powershell
Get-Content out/<file>.jsonl -Encoding utf8 | ConvertFrom-Json | Where-Object field -eq 'kit-com-familia-de-muitos' | ForEach-Object { $_.to } | Select-Object * -ExcludeProperty estoqueDoPaiDoComponente | Export-Csv out/kits.csv -NoTypeInformation -Encoding utf8
```

**Before or after `--apply`.** The migration prints its split as the corpus stands
after the conversion, on a dry run too: a converted childless kit counts as `filho`
and its new parent as `raiz-de-um`. A census run after `--apply` gives the same
numbers. One run before it shows those kits once, as `raiz-sem-filhos`, so its total
is lower by the new parents' copies.

**Repair is a human choice.** Nothing here picks a variation. For a `filho` row,
run "Gerar Variações" on the kit root or edit that child's composition; for the
other two, choose the variation in the produto's Kit tab. If the units really belong
on the variations, move them from the component's Estoque tab as well.

## ⚠️ Estoque doc ids are not derivable on this corpus

`upSoleMember.ts:53-60`:

> the migrated corpus also holds rows at auto-ids that are matched by
> `depositoOuterRef` instead — so re-deriving the id here would patch a document
> that does not exist and leave the real row untouched, **silently doubling the
> stock**.

`.old/packages/produtos/lib/src/tasks.dart:92` makes it concrete: that Cloud
Function calls `makeEstoqueUid(depositoId, produtoId)` with the arguments
**transposed** relative to every other call site, minting
`est-<depositoId>-<produtoId>`. Those are presumably the non-canonical rows
`aplicarBalanco.ts:251` already counts as `estoquesExtras`.

The census therefore **enumerates** rows and uses `makeEstoqueUid` only as a
comparison that produces a count. It also matches both depósito encodings,
`documents/depositos/<id>` and `depositos/<id>`, because readers tolerate the
bare form (`aplicarBalanco.ts:228-233`). The conversion writes no estoque row at
all, so it never has to derive one.

## Cost

⚠️ A full key-order walk of `produtos`, plus one `estoques` subcollection read per
candidate. Firestore **Enterprise** bills data scanned.

Every census walk is a `.select()` projection of the few fields the census reads
(`CAMPOS_PRODUTO_CENSO`, `CAMPOS_PEDIDO_RESERVA`, `CAMPOS_BALANCO`, `CAMPOS_ESTOQUE`
in `audit.ts`). `pedidos` still ships its whole `itens` map, because its keys are the
answer. The per-candidate `estoques` reads run 32 at a time (`CONCORRENCIA_ESTOQUE`),
in windows of 1024 produtos; each window is then classified and logged in corpus
order, so the JSONL and every total are identical to a serial run.

`--target familia-de-muitos` rides the same `produtos` walk, with the kit map added
to the projection, and reads `estoques` once per distinct component parent it lists:
never more than the number of families with several children (4,232 on the
2026-12-07 corpus). ⚠️ Check that the `estoques` **collection**-scope `__name__`
index (#2320) is READY first. Without it, each of those reads scans the whole
`estoques` collection group.

The key index is the only index this needs, and no filter index should be added.
Every walk is `orderBy(documentId())` with the tests done in memory, riding the
**declared** key indexes `produtos(__name__ ASC)`, `pedidos(__name__ ASC)` and
`balanco(__name__ ASC)` (#1895, listed in `key-walks.json`). Enterprise has no
implicit key index: without one every page re-scans the whole collection (#1895
measured 1,665 index rows read per page of 300 on `pedidos`).
`where('paiId','==',null)` looks cheaper
and is a trap: on Enterprise an undeclared filter never throws
`FAILED_PRECONDITION`, it silently full-scans and bills it — and it would not help
anyway, because "has children" is only knowable by observing some _other_
document's `paiId`, so every produto has to be read regardless.

That is also why this is one pass rather than the per-candidate
`where('paiId','==',<id>).limit(1)` that `census-up-single.ts:136` uses. That
shape is right for a handful of Mercado Livre links and wrong for a whole
catalogue.

⚠️ The pass buffers a compact record per produto — roughly 200 bytes each, so a
500k-produto catalogue is ~100MB of heap. The buffered count is printed, and the
run warns above 200k.

## Meaningless before the import

Staging is disposable and re-seedable from `tools/test-fixtures`, so a run there
measures fixtures rather than the corpus. The number that matters is a run
against the **new** project after the Phase 2 import — which is where #1402
places it.

## Verify the census

- Exit 0, and `simples-com-estoque` = 0 ⇒ nothing to convert and the step is done.
- `orfao` > 0 is worth resolving on its own, whatever the rest says.
- Record the counts in #1402.

---

# The conversion — `migrate:produto-sem-variacoes`

Turns each legacy Produto Simples into a **family of one**: the EXISTING document
**becomes the sole child**, and a NEW parent is minted around it with
`filhoUnicoId` pointing at it. Then it repoints every kit's `componentesKit` that
names a family which ALREADY existed at the produto holding the stock.

```bash
pnpm --filter @delfrance/migrations migrate:produto-sem-variacoes --project <id>
```

```bash
pnpm --filter @delfrance/migrations migrate:produto-sem-variacoes --project <id> --apply
```

Dry-run is the default and writes a JSONL to `out/` suffixed `-dryrun`. `--project`
is required and is matched against the service account, so a run cannot land on
the wrong database by omission.

## ⭐ Why the existing document becomes the CHILD

The first version kept the id on the parent, minted a child at `sha256(parentId)`
and moved the available units onto it. That made the conversion responsible for
every reference to the old id, and the 2026-12-03 rehearsal (`migracacao-teste`:
39,232 produtos, 27 `simples-com-estoque`, 36 `simples-sem-estoque`) put a number
on it: **30,480 kit composition references**, one print produto alone a component
of 12,192 kits. On top of that it left a reserved remainder on the parent for a
human, an estoque ledger on a document nobody sells any more, and units booked
after the conversion swept by nothing.

Inverted, every one of those references is already right. The existing document
keeps its **id, estoque rows and their `historicoEstoque` ledger, reservations,
`imposto`/`extraData` subdocs, channel link subcollections, SKU, media `arquivos`**,
and every kit map, pedido line and `estoqueAplicado` key that names it. It gains
`paiId` and nothing else. Nothing moves, so nothing can be lost between two
commits, and a reservation is released from the row it was taken on.

⚠️ **The one documented exception to "a produto never changes its parent"**
(owner, 2026-11-27, #2243). This script sets `paiId` on an existing document —
Admin-only, only ever on a childless ROOT, and only in the same atomic batch that
creates the parent it names. #2243's `paiId`-writer inventory must list
`2026-09-produto-sem-variacoes/migrate.ts` as an **exception**, not as
create-shaped.

### What the new parent carries

`/produtos` lists roots only (`paiId == null`, ordered by `ultimaModificacao`), so
the parent is what an operator sees and edits. It is built by
`montarPaiDoMembroUnico` (`transform.ts`):

- **The member mirror** — `espelhoArmazenadoDoMembro(existing)`: nome, codPai,
  gtin, publicado, ehUsado, the four kit fields, categoria, the five dimensions
  and the trimmed sku. Built from the member's own stored projection, so
  `onProdutoChanged.sincronizarMembroUnico`'s three-way merge starts **in sync**
  and the first edit of nome, a dimension, the categoria or the kit propagates.
- **`sku`: the same bare code on both documents.** That is the legacy
  verbatim-mirror shape every reader already folds: the order resolver's root rung
  hops the parent to its member, the Balanço collapses the pair, and
  `ehMembroUnicoImplicito` accepts `sku === raiz.sku`. A parent with no sku would
  push the order resolver to its unscoped rung; renaming the member to `-UN` would
  change the identity channels sell under. ⚠️ Stated cost: the mirror derives
  `<sku>-UN`, so a later sku edit on the parent does not propagate to the member —
  the safe direction, since the member's sku is the channel identity.
- **`precos`, `custo`, `propagatePriceToChildren` — an exact copy.** A child's price
  reads the parent's entry while the parent propagates (`precoDoFilhoNaTabela`),
  and the parent's create fires `onProdutoChanged`'s propagation, which writes
  only on a `samePrecos` difference — the exact copy makes it a no-op.
- **`fotos`/`videos`/`anexos`/`fotosArquivosIds` — copied references.** The
  `arquivos` stay owned by the existing document (ownership is the storage path,
  and both orphan sweeps re-verify against that owner only), so the child keeps
  its own references; the parent's copy is a second one, never the only one.
- **`integracoesComProduto`** — root-enumerated sweeps expect a root to list its
  family's contas.
- **Catalogue fields** (`codFornecedor`, `tabelaDeMedidasModaUid`,
  `ofereceFreteGratis`, `permiteVendaSemEstoque`, `crossdocking`), `paiId: null`
  (explicit, or `where paiId == null` misses it), `timestamp` from the existing
  document, a numeric `ultimaModificacao`, no variation taxonomy.

⚠️ **Not copied: the `imposto` and `extraData` subdocs.** The NF-e cascade reads
`produtos/{line produto}/imposto`, and every pedido line names the existing
document, so fiscal resolution is unchanged. But the parent's own editor tabs
for those two start empty. Tracked as a follow-up, not done here.

## `--concorrencia <n>` — phase 1's roots in flight (default 8)

```bash
pnpm --filter @delfrance/migrations migrate:produto-sem-variacoes --project <id> --apply --concorrencia 8
```

Phase 1 processes up to `n` roots at once (integer, 1–64; anything else is
refused). A childless root's five reads — its Mercado Livre, Shopee and Loja
Integrada links, the fresh child re-check and its full document — go out
together, and its conversion commits in a `WriteBatch` of its own. Phase 2 stays
sequential and starts only after phase 1 settled.

- **The write sets of two roots are disjoint** — each parent id is derived from
  its own child, and kit maps are phase 2's.
- **The JSONL stays in key order.** Roots run in blocks of 500 and each block's
  lines are written in key order once the block settles. On a failure, every
  in-flight sibling settles first, the block's intents are logged, and only then
  does the run rethrow.
- ⚠️ **Concurrency raises the TRIGGER burst rate.** Each conversion fires
  `onProdutoChanged` twice — the parent's create (a history row, a no-op price
  propagation, a `reapontarKitsQueReferenciam` query that finds no kit naming a
  brand-new id) and the child's update (a history row). No estoque row is written,
  so no estoque trigger fires, and `onProdutoMediaChanged` does not fire on a
  create. **Pick the flag from the rehearsal's measured function backlog** — the
  script finishing early does not end the freeze while the functions fleet is
  still draining.

## Two phases

```bash
# both phases, in order — this is what the window runs
pnpm --filter @delfrance/migrations migrate:produto-sem-variacoes --project <id> --apply
```

| `--target`  | what it does                                                                    |
| ----------- | ------------------------------------------------------------------------------- |
| _(omitted)_ | **both**, `conversao` then `kits`. The default, and what the window should use. |
| `conversao` | mint the new parents, stamp the pointers on families that already exist.        |
| `kits`      | repoint every `componentesKit` at the produto that holds the stock.             |

A conversion leaves **no** kit to repoint: the converted produto keeps its id, so
`--target conversao` alone is a complete run and exits 0. (The first version had
to refuse that: it moved the stock off the produto every kit named.) The `kits`
phase still has work for the families that ALREADY existed — see below — so the
default runs both.

⚠️ An unknown `--target` **throws**. `runner.ts` accepts any string, so a typo
like `--target kit` would otherwise select neither phase, write nothing, and exit
**0** reporting success.

`--target kits` alone is the re-runnable half: it resolves from the live child
sets and is idempotent, so it is the right thing to run after a later conversion
(publish's `'adotar'` arm converts an ML-linked produto long after this script
skipped it) or after a human clears a residual.

## Phase 1 also stamps the pointer on families that ALREADY exist

Not just the ones it converts. **Nothing else ever backfills `filhoUnicoId`** —
its four writers (ML publish, the ML importer, `VariationManager`, produto
creation) all fire on a _write_, and `apps/functions` only reads it. So a family
publish created before #1398 keeps a null pointer for ever: `unidadeVendavel`
resolves it to the parent, whose available stock publish already moved to the
child, and every kit naming it reads 0. That is #1398's opening symptom, and
without this arm it survives its own migration untouched.

The rules, all reported:

| outcome                     | meaning                                                                                                    |
| --------------------------- | ---------------------------------------------------------------------------------------------------------- |
| stamped                     | exactly one live child, and the stored pointer was absent or wrong.                                        |
| `ja-correto`                | already right. The common case on a re-run, and it costs no write.                                         |
| `muitos-filhos`             | more than one child — there is no single sellable unit, so no script may pick one.                         |
| `sem-filhos`                | the fresh re-read found none after all (the opening walk was stale).                                       |
| `filho-e-o-proprio-pai`     | ⛔ corrupt: the only child names this produto as its own parent.                                           |
| `residuo-disponivel-no-pai` | ⛔ a stamp was due, but some kit names this produto and its parent still holds AVAILABLE units. See below. |
| `ponteiro-conflito`         | the produto changed mid-write, twice. Nothing was overwritten — **re-run**.                                |

⚠️ **It moves no stock.** Units already sitting on such a parent stay there; that
is the `--target residuais` follow-up the census sizes, unchanged.

### ⛔ ...so a stamp can repoint kits it must not — and does not any more

The stamp is not inert. Under `--apply` it fires
`onProdutoChanged.reapontarKitsQueReferenciam`, which answers a pointer move
(null/wrong → child) by repointing **every kit that names the parent** (up to 200)
at the child, with **no stock check**: its docblock assumes the parent's stock has
just moved, which holds for publish's `'adotar'` arm but not for this arm. On a family whose parent still holds available units, that is
exactly the broken kit phase 2's residue guard exists to prevent — and phase 2 runs
too late to stop it, and only ever stopped the script's _own_ rewrite.

So the decision is taken **before** the stamp (`planejarPonteiro`): when a stamp is
due and some kit names the produto, the parent's estoque is read, and available
units (`moveriaTotal > 0`) mean **no pointer at all** — reported as
`residuo-disponivel-no-pai`, with a stdout warning. No pointer move, no trigger
fan-out, and the dry run now reports what `--apply` will do (a dry run fires no
triggers, so before this it showed the skip while `--apply` did the opposite).

- A reserved-only remainder still stamps — available, not "any stock".
- A residue no kit names still stamps — the trigger has nothing to repoint, and
  the read is not paid.
- `ja-correto` families pay no read here; phase 2's guard still covers them.
- Once the residue is moved (the produto's Estoque tab), a re-run stamps the
  pointer and the trigger repoints the kits correctly. Size the affected set
  before the window with the census's `--target residuais` and `kits` lines.

**What this changes in what is written:** those families no longer get
`filhoUnicoId` in this run (they used to, followed by a trigger repoint of their
kits). Everything else is written exactly as before.

⚠️ **Cost.** One extra `where('paiId','==',id).limit(2)` per produto that already
has children, plus one parent read for each one that actually needs the write.
On a corpus that is mostly families that is this run's dominant new read cost. It
rides the existing `produtos(paiId ASC, nome ASC)` index on its prefix.

⚠️ The write carries the parent's `lastUpdateTime` (rule 7 tier 1) and a lost
precondition **re-runs the whole derivation**, not just the write — the value
comes from a child QUERY and no precondition covers a query, so re-deriving is
what sees the sibling that invalidated it. Copied from the ML importer's
`aplicarPonteiroMembroUnico`, which documents the same reasoning.

## Phase 2 — every kit map names the produto that holds the stock

The opening walk already projects `componentesKit`, and it now keeps
`filhoUnicoId` and `componentesKitKeys` alongside — so finding the kits costs
**no extra reads**, which is why this lives here rather than in a second script
that would have to walk `produtos` again.

A produto this run converts **never reaches this phase**: it keeps its id and is
the sellable unit, so it resolves to itself and every kit naming it is left as it
is — expect **≈ 0 rewrites for converted produtos** in the rehearsal. What phase
2 repoints is a kit naming the PARENT of a family that already existed, and the
parents this run mints when a converted kit's (copied) map names such a family.

⛔ **"Family of one" is NOT "the child holds the stock".** `estamparPonteiro`
stamps the pointer on families that already existed and deliberately moves
nothing, so repointing one of those whose available units are still on the
parent turns a **working** kit into a broken one — the two paths that matter
have no fallback:

- `bulkEstoquePlan`'s component join is `estoques.parentId equalAny componentesKitKeys`,
  so the child's missing row scores 0 and the sweep **pushes** that 0 to ML;
- `calcularAlteracoesEstoque` keys the delta on the raw map key, so the sale
  creates the child's row at `0 − qty` while the parent's units sit untouched.

(`useEstoqueDisponivel`'s family fallback covers only the web badge.)

So a family must prove the invariant already holds before its kits move: **the
parent must hold no available units.** That costs one `estoques` read per produto
some kit actually names — bounded by the component set, not the corpus — and a
converted produto pays none. A family that fails the proof is left alone and
**reported**: move its residual from the produto's Estoque tab, then re-run
`--target kits`.

Phase 1 already took this decision for every family whose pointer it would have
_moved_ (above). This guard still matters for the families phase 1 wrote nothing
for — pointer already correct, stamped earlier by `VariationManager`, publish or
the importer — and for every family under `--target kits` alone.

⚠️ The proof is on **available** units, not on "any stock at all". A parent
holding only a RESERVED remainder already satisfies the invariant
(_"no **available** stock on the parent"_), and guarding on any stock would freeze
families whose only remainder is an open pedido's reserve.

Per produto carrying a composition — a root, a sole member, or a kit-variation
child, all of which own one — `componentesKit` and `componentesKitKeys` are
rewritten **together**, in one `update`.

⚠️ **Each rewrite is rule-7 tier 1, because this run creates its own concurrent
writer.** Every pointer stamp phase 1 makes fires `onProdutoChanged`, which
rewrites the kits naming that parent with its own guarded update — while phase 2
holds a map read minutes earlier. So the rewrite carries the version the opening
walk read the kit at (`lastUpdateTime`; a projected snapshot still carries it).
A lost precondition re-reads the kit and **re-derives** the map with the same
resolver — never re-sends the stale one — and retries once:

| outcome             | meaning                                                                                  |
| ------------------- | ---------------------------------------------------------------------------------------- |
| rewritten           | the guarded update landed.                                                               |
| `kit-ja-reapontado` | the fresh map already resolves — the trigger got there first. Nothing written. Expected. |
| `kit-conflito`      | lost twice, or the kit vanished. Nothing overwritten — **re-run `--target kits`**.       |

A parent this run minted was never read, and a kit this run converted had its
version moved by the conversion, so both are read once before their guarded
write. Cost: sequential, one RPC per rewritten kit plus a read per lost race or
fresh-read kit, instead of one per 400. ⚠️ A kit naming a family whose pointer
phase 1 stamped usually loses its first precondition to the trigger's own repoint
and ends `kit-ja-reapontado` (2 RPCs: failed update + get).

⚠️ **Two components can fold onto one id** — a kit listing a family-of-one parent
_and_ its own sole member, which the picker shows with identical nome and SKU and
no badge. Their `quantidade` is **summed**; keeping one understates what the sale
removes.

⛔ **A mixed collision is refused, not merged.** `limitarEstoque` decides both
halves at once — a `false` component neither caps availability nor is decremented
on sale — and the schema carries one flag per key, so summing removes 7 units
where 2 are due while keeping 2 loses the 5 that the kit's cost and weight,
computed from its components, still count.
Both entries are left exactly as they were and the run reports it: that kit still
names a produto with no available stock and **a human has to choose**.

⚠️ **A component that is a family of MANY is left alone and counted.** No script
picks which variation a kit means. The run splits the count by who owns the
composition, because on a kit root with several children it is the expected shape:
see [Kit components that name a family of several children](#kit-components-that-name-a-family-of-several-children).

⚠️ **Idempotent by construction.** `unidadeVendavel` is a fixpoint, so a second
pass rewrites nothing.

⚠️ **A dry-run's minted parents do not exist yet.** Phase 1 wrote nothing, so a
rewrite logged for a minted parent's map is the _prediction_ of an `--apply`. The
run says so on stdout.

## ⚠️ What phase 2 leaves for a human

`pedido.estoqueAplicado` is **not** rewritten. `planSincronizacaoEstoque` diffs
the target against the snapshot, so an open pedido's next write releases the
reservation on the old id and takes it on the new one — q and r stay conserved,
nothing is lost. But a reserved remainder then becomes **available units on a
parent**, and a fully reserved component can leave the child at a negative
available (the #931 shape).

Those units stay visible: `useEstoqueDisponivel` falls back to the other half of
the family when a component's own row is absent. They still have to be moved by
hand from the produto's Estoque tab — size them with `--target pedidos` and
`--target residuais` **before** the window. This concerns only families that
ALREADY existed: a converted produto keeps every reservation on its own row.

## What it writes, per produto

One **atomic batch of its own** (`writer.commitAtomic`), never the shared
buffered batch, holding exactly **two** writes:

1. `create produtos/<paiId>` — the new parent (above), at
   `paiId = sha256("<existing id>|familia-de-um-pai")`, with `filhoUnicoId` = the
   existing id and a numeric `ultimaModificacao` (the `/produtos` sort key — a
   document missing it is invisible, #159/#861).
2. `update produtos/<existing id>` — `paiId` (plus `filhoUnicoId: null` only when
   a stale pointer was stored), `ultimaModificacao: max(now)`, under the
   `lastUpdateTime` of the read the parent was derived from.

No estoque row, reservation, ledger, link, subdoc or `arquivo` is written.

**Rule 7.** The parent is **tier 0**: a `create` at an id derived from the child's,
so a second writer cannot land it twice (`ALREADY_EXISTS`). The child's update is
**tier 1**: an edit landing between the read and the commit fails the WHOLE batch
`FAILED_PRECONDITION`. Either refusal first re-reads the produto — a commit that
landed and lost only its reply comes back refused by its own result, and a
produto already pointing at this parent is counted as converted. Otherwise a 9
re-derives the whole conversion from fresh reads once; a second loss is
`conversao-conflito`, and a 6 (another document at the parent's id) is
`pai-ja-existe`. Both are reported on stdout and in the JSONL, never overwritten.

## What it SKIPS, and why each skip matters

| motivo                       | meaning                                                                                                                                                                                                                                                                            |
| ---------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `ja-tem-filho`               | already a family, so no parent is minted — but it is **not** a blind skip: the pointer arm above runs for it. Re-read just before the write rather than taken from the opening walk, since a variation created mid-run would otherwise get a parent minted around a family member. |
| `nao-e-raiz`                 | carries a `paiId` — it is a child. **This is how a converted produto reads on a re-run.**                                                                                                                                                                                          |
| `tem-vinculo-mercado-livre`  | ⛔ sells on ML. **Publish owns this one.**                                                                                                                                                                                                                                         |
| `tem-vinculo-shopee`         | ⛔ carries a `prodshopee` link (a draft included). Shopee requires its link on a ROOT.                                                                                                                                                                                             |
| `tem-vinculo-loja-integrada` | ⛔ carries a `produtolojaintegrada` link (hidden or blocked included). Loja Integrada requires its link on a ROOT.                                                                                                                                                                 |
| `sku-com-sufixo-de-membro`   | ⛔ its own sku ends in `-UN`. As a child, the despacho checkout would register a stripped scan alias for it (below).                                                                                                                                                               |

⛔ **The ML skip is not caution, it is a live listing.** Under User Products,
publish's `'adotar'` arm is what seeds the sole member's link with the existing
item id. Give the produto a family here and publish's fan-out runs from a parent
with no link — so it POSTs a _second_ item and `sweepRemovedMembers` then
confirms the original as an orphan and pauses-then-closes it. Under the legacy
model the failure is quieter and just as real: a childless produto publishes as a
simple item, and a family turns its next republish into a `variations[]` payload
for a listing that has none. Those produtos keep the shape they have — which
read-tolerance handles correctly, a childless produto resolves to itself — and
publish converts them when it next runs.

⛔ **The Shopee and Loja Integrada skips strand a link otherwise.** The inversion
puts the link holder UNDER a parent, and both channels look for it on a root:

- **Shopee** — the product import refuses a link whose owner carries a `paiId`
  (`linkSobFilho`, `apps/shopee/lib/shopee/produtos/resolveProduto.ts`), publish
  and the draft flow refuse it, and the stock/price discovery sweeps enumerate
  roots only (`paiId == null`, `descobertaEstoque.ts`) — the new parent, which
  owns no `prodshopee`, would be found and the listing never pushed.
- **Loja Integrada** — the import cascade reads an owner with a `paiId` as
  `forma-ilegivel` and refuses it as `forma-diferente`
  (`apps/loja-integrada/lib/lojaIntegrada/importacao/resolucao.ts`).

Amazon is **not** skipped: its links are a collection group keyed by SKU, the
owner is resolved through `unidadeVendavelDaRaiz`, and the sellable unit keeps its
id and its SKU. Converting Shopee- and Loja Integrada-linked Produto Simples is
a follow-up for each channel's own publish path, not this script.

⛔ **`sku-com-sufixo-de-membro` — a root whose own sku ends in `-UN`.** Once it
carries a `paiId`, the despacho checkout (`buildScanIndex` in
`apps/web/app/(app)/despacho/checkout/_components/resolveScan.ts`) treats that
suffix as DERIVED and registers the stripped code for it: `PARAFUSO` for a
produto really called `PARAFUSO-UN`, whose new parent is also `PARAFUSO-UN`. A
scan of some other produto's `PARAFUSO` would then check this line off and the
wrong item ships. The skip uses the same helper (`skuPaiDoMembroUnico`) and the
same gate, so it stops exactly where the strip stops. Converting these needs the
checkout to compare against the parent's ACTUAL sku first — a follow-up in
`apps/web`, not this script.

## ⚠️ Idempotence is structural, not a flag

There is no "already migrated" marker. After a successful run the existing
document carries `paiId`, so a second pass skips it as `nao-e-raiz`, and the
parent reaches the pointer arm as a family of one whose pointer already matches
(`ja-correto`, no write). The parent's id is derived from the child's, so there is
nothing to look up. No unit was ever moved, so nothing is stranded by that
short-circuit: a unit booked after the conversion lands on the sellable unit like
any other. (The first version's caveat — units booked on the parent after the
conversion were never swept — is gone with the move.)

## Verify the conversion

1. Dry-run. Read the JSONL in `out/`: per converted produto, one `change` on
   `produtos/<paiId>` (`filhoUnicoId`) and one on `produtos/<id>` (`paiId`) — and
   **no estoque line at all**. Check the skip counts against the census — the
   three `tem-vinculo-*` counts in particular should match the produtos you
   expect to sell on each channel.
2. `--apply`. Expect `composições reapontadas` **≈ 0 for converted produtos**:
   the phase-2 count is the families that already existed (and any minted parent
   whose copied map names one), never the 30,480 references the census lists.
3. **Run it again, unchanged.** A clean second pass must convert **0** and write
   **0**: every converted produto is a child now (`nao-e-raiz`), and every minted
   parent reports `ja-correto` (one `limit(2)` read each). That pass is the
   idempotence check, not a formality.
4. Re-run the census: `simples-com-estoque` and `simples-sem-estoque` must be 0
   apart from the produtos skipped for a channel link or `sku-com-sufixo-de-membro`.
5. Spot-check one converted produto in `/produtos`: it shows one variation row
   (the original produto, same id and SKU), its available stock reads the same
   number it did before the run, and its Estoque tab still shows its own ledger.

The closing `scanned N docs` is the number of produtos the opening walk read —
the census's own produto count. `N with changes` counts **operations**
(conversions + pointer stamps + kit rewrites), not distinct documents: one
conversion writes the new parent and the existing document and counts 1.

## Staging is a rehearsal, never a data-preservation goal

Staging is disposable and re-seedable from `tools/test-fixtures`, so a run there
measures fixtures rather than the corpus. Rehearse the sequence — dry-run, apply,
clean second pass — and then re-seed. The authoritative run is the one **inside**
the window: the legacy Flutter app keeps writing the source project until the
window switches it off, so an earlier run is partially superseded by its own
later writes.

⛔ **Agents never run either script.** Root `CLAUDE.md` rule 8 / ADR 0013.
