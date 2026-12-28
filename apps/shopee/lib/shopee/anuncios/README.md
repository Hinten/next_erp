# `lib/shopee/anuncios/` — publish and the listing lifecycle (step 11, #1519)

The design notes for the step that makes this app the first **WRITER** of a
Shopee listing. `apps/shopee/CLAUDE.md` keeps only the rules a reader must not
break and points here for the reasoning; this file is where the detail lives, in
the root `CLAUDE.md`'s sense of "detail lives where it is cheaper". The
reconciled design, the sandbox WRITE probe of 2026-09-17 and the wave reports
that produced this folder are in the step-11 review directory named by the PR
that closed #1519.

Everything here is **offline-verified only**. The probe measured the wire
through the package's own operations against the **SG sandbox** shop; no module
in this folder has ever run against a BR shop, staging or production.

## The thirty modules, in five families

The families are the seam, not a filing convention.

- **The seam and the pure half** — `errosPublicacao.ts` (the two error classes,
  the `MOTIVO_PUBLICACAO_BLOQUEADA` vocabulary — step 11's 22 members plus step
  19's native-kit members and #1911's blocked members, whose count
  `errosPublicacao.test.ts` pins —,
  `ETAPA_PUBLICACAO` and `limitarMensagemProblema`), `constantesAnuncio.ts` (the ten app-level
  constants; every WIRE bound stays in `@delfrance/integrations-shopee`),
  `montagemAnuncio.ts` (the `add_item` / `update_item` bodies and nineteen
  pre-write refusals), `criacaoIncerta.ts`'s CLASSIFIER half (#1911: whether a
  FAILED create's `add_item` may have created the listing — the closed table of
  documented refusals, everything else `incerto` — plus `skuDaBuscaShopee`,
  the 202's sentence, ENSURE's problema builders and — #1911 P5b — the first
  create's (`problemasDoAnuncioExistente`); its IO half is under "The IO
  sequences"), `taxInfoPublicacao.ts` (the ten-member BR `tax_info`
  block), `tabelaMedidasPublicacao.ts` (step 18's `size_chart_info` decision),
  `logisticaPublicacao.ts` (`logistic_info`), `problemasPublicacao.ts`
  (Shopee's own rejection codes → a `problema` on a field),
  `statusAnuncio.ts` (the `estadoAnuncio` fold), `violacoesAnuncio.ts` (the ONE
  violation-detail builder) and `planoPublicacao.ts` (the plan as DATA, plus
  `ContextoPublicacao` and the step list). No clock, no network, no Firestore —
  which is what lets the CLI's dry run print what a live run would send.
- **The tier/model reconciler** — `tiersPublicacao.ts` (the inverse tier
  authoring, the live-option union, `mesmoModelo`) and `modelosPublicacao.ts`
  (the five model-leg calls and the three child-link passes).
- **The IO sequences** — `publicarAnuncio.ts` (`preparar` → `planejar` →
  `aplicar`, both write-backs, the re-list dance and the failure stamp),
  `reservaRascunho.ts` (#1911: a DRAFT's publish lock — the reservation and its
  second-listing scan, the pre-send re-read, the per-leg send gate, the
  write-back #1 claim and the token-guarded release), `criacaoIncerta.ts`'s
  `localizarAnuncioIncerto` (#1911 P5: ENSURE, reads only — `get_item_list`
  narrowed by `update_time_from`, one `get_item_base_info` batch through
  `../kits/componentesKit.ts`'s `lerBaseInfoDosItens`, and one
  `resolverLinkPorItemId` per surviving row; called only from
  `reservaRascunho.ts`, under the lock) and `verificarAnuncioExistenteShopee`
  (#1911 P5b: a `livre` draft's FIRST create looks for a listing the conta
  already holds with that SKU — `../kits/localizarKitPorSku.ts`'s same-SKU scan
  in its ordinary mode; called only from `aplicarPublicacao`, under the lock;
  both look-ups ride that file's ONE `get_item_list` walk), `rascunho.ts` (#1911:
  the draft route's create / edit / discard — the one `prodshopee` delete),
  `canaisDoRascunho.ts` (#1911 P15: the `canais` route's read — one produto read
  by id, one UNCACHED `get_channel_list`, and the publisher's own per-channel
  verdict, `avaliarCanaisDaLojaShopee`; it writes nothing),
  `fotosPublicacao.ts` (the photo up-direction), `lerImpostoDoProduto.ts` (the
  memoised imposto reader over the promoted NF-e cascade),
  `lerTabelaMedidasDoProduto.ts` (step 18: the produto's `tabMedi`, one read,
  this conta's entries and the first photo) and `linkAnuncio.ts` (the link
  readers and the ONE child-link sync).
- **The lifecycle** — `pausarAnuncio.ts` (pause / re-list over a selection) and
  `reverificarAnuncio.ts` (what the listing really is, right now).
- **The push arm and the surfaces** — `pushAnuncio.ts` (the codes-16/27
  handlers), `avisoAnuncio.ts` (the `anuncioComViolacao` producer and its
  resolver), `corpoPublicacao.ts` (the three routes' body readers),
  `publicarShopee.ts` (step 19, PR 7: the ONE entry point the publish route and
  the CLI call — the dispatcher, then step 11's `publicarAnuncioShopee` or the
  kit arms, plus `ensaiarPublicacaoShopee`, the dry run's half, so the dry run
  and `--live` address ONE listing), `publicarAnuncioCli.ts` (the rehearsal
  CLI's allow-list renderer, the item AND the kit summaries),
  `reverificarAnuncioCli.ts` (step 19, PR 6: `reverificar:anuncio`'s pure half)
  and `integracoesComProdutoShopee.ts` (the link trigger's Shopee bindings of
  the promoted `integracoesComProduto` core).

## The design, clause by clause

### One graph, read once, handed DOWN

`prepararPublicacao` assembles a `ContextoPublicacao` **once** — the produto and
its children, the grupos, the stored parent link and every child link, step 10's
item bands and attribute projection, the leaf verdict, the resolved marca, the
shop's logistics channels, the imposto reading and the photo resolver — and
every pure mapper downstream reads only that record. Nothing under `anuncios/`
issues a second opinion on any of it, and `deps.nowMs` / `deps.esperar` arrive
as parameters because the functions bundle reaches this folder.
`avisos/autorizacao.test.ts` reads every `.ts` file here as RAW TEXT — comments
included, since naming a converter in a comment sends a reader looking for a
site that does not exist — and asserts that none of them reads the ambient clock
or names either microsecond converter. ⚠️ **The timer is NOT covered by that
test**: there is no timer here because `esperar` is a parameter, which is
structural rather than asserted — and the same holds for the absence of the Next
server entrypoint, which only the wave gate's own grep checks.

The attribute tree is read only for a LEAF category — `get_attribute_tree`
answers nothing usable otherwise and `montarAnuncio` refuses a non-leaf with
`categoria-invalida` regardless — while the shop-wide item bands are read
either way, because that read is documented rather than degraded.
`get_channel_list` is paid ONCE per publish and is deliberately **uncached**
(`preparar` is where it lives; step 10's caches are for taxonomy reads). The
`canais` route reads it uncached too, once per request (#1911 P15).

### `preparar` → `planejar` → `aplicar`, and the split is structural

`prepararPublicacao` writes **nothing**: proved by a FakeDb that throws on every
write verb, not by a comment (`publicarAnuncio.test.ts`). `planejarPublicacao`
is pure and never throws — a refusal is a `problemas[]` entry on the plan, not
an exception. `aplicarPublicacao(deps, plano)` takes the plan and **no second
context**: everything the applier needs is on the plan, which is the point of
"the plan as data", and dropping the parameter makes that a compile-time fact.

⚠️ **The photos are resolved BEFORE the plan**, not at apply time.
`montarAnuncio` cannot build a body without the real `image_id[]` (an empty list
IS the `sem-fotos` refusal), and the `arquivos.externalIds` cache is read inside
the resolver's async call, so nothing pure can know the reuse/upload split.
Consequence, stated in `planoPublicacao.ts`'s header and in the CLI's caveats: a
**dry run uploads its pictures**. That cost is paid ONCE, because every
`image_id` lands in `arquivos.externalIds` and the next pass reuses it.

### The eleven steps, and why each write-back lands immediately

`aplicar` runs ONE order, asserted over the double's op log in
`publicarAnuncio.test.ts`:

1. `upload_image` ×N through the resolver (`fotosPublicacao.ts`); then, on an
   update with variations, the **check before the first write**: one
   `get_model_list`, and every refusal it causes (below, "A depth change")
2. `add_item` | `update_item` (+ the one-shot tax retry)
3. **parent write-back #1**, the instant Shopee confirms
4. `esperar(ESPERA_APOS_ADD_ITEM_MS)` — **5 000 ms, create-with-children only**
5. the FRESH `get_model_list` (update path), checked again → the pause when a
   sold-out variation goes out → `init_tier_variation` | `update_tier_variation`
6. `add_model`, then `update_model`
7. the reconciliation `get_model_list`
8. the child links and the vanished-model MARK
   (`sincronizarLinksDeVariacao`); past 50 variations, 5–8 go in parts (below);
   then the sold-out variations' real stock (`update_stock`)
9. the re-list — a create's, or after a pause of this very publish
10. the read-back through `lerAnuncioShopee`
11. **parent write-back #2**, from the read-back alone

Write-back #1 stores what was **SENT** (`item_id`, `category_id`, `item_name`,
`description`, `condition`, `attributes`, `logistic_info` with its provenance
stamp `logisticaGravadaEm` in the same spread — no list sent, neither key —,
`brand_id`, `taxInfoOmitido`, `publicadoEm` on the first success,
`ultimaPublicacao`); write-back #2 stores what was **READ** (`item_status`,
`estadoAnuncio`, `deboost`, `original_brand_name`, the refreshed
`logistic_info`), plus two values that are not a reading of Shopee: the list's
stamp `logisticaGravadaEm` and `falhaPublicacao: null`. Both go through
`aplicarLinkDaListagem` (merge/add — a first publish must CREATE the link). The
stamp is what lets a later publish re-send the list — "Logistics", below.

**Landing each write-back the instant its call confirms is what makes a
half-failed publish RESUME.** A link document holding an `item_id` and no models
makes the next publish an UPDATE that runs the tier leg; a failure at step ≥ 2
stamps `falhaPublicacao {em, etapa, erro, mensagem, problemas}` and **rethrows**.
A DRAFT's create — and since #1911 P5 every LIVE create, because one with no
link first mints its draft (`nomearCriacaoSemVinculo`) — leaves through the
"every way out" table of "A draft's first create runs under a LOCK" below:
`nao-criado` is stamped on the draft in the token-guarded release, then
rethrown; `incerto` is not stamped (lock kept, `criacaoIncertaDesde` recorded,
the 202); the token step is released unstamped. So a failed first create always
leaves a draft document behind, and no LIVE entry reaches `add_item` without a
link document — the stamp's "no link, nothing to stamp" branch is a defensive
guard reached only by calling `aplicarPublicacao` directly. The `etapa` is refined from the error's own `path` for the model
leg alone, because that leg owns seven calls and answers one result.

⚠️ **The read-back degrades, never fails the publish.** Step 10 narrows only
`ShopeeImportBlockedError`; `leituraDeVolta: false` says write-back #2 did not
happen and `avisoShopee` names the mechanism. Turning a landed publish into a
failure because the confirmation read refused would be the worse lie.

### The create sequence, and why the parent's price and stock are throwaway

A produto with children is created `item_status: 'UNLIST'`, because
`init_tier_variation` needs an item to attach to and a listing with one model
and no tiers is visible to buyers. The parent's `original_price` and
`seller_stock` on that create are the first child's values and are **replaced
inside the same sequence** — once models exist, Shopee ignores the item-level
pair entirely.

⚠️ **A child's price is its PARENT's when the parent propagates (D-9, #1521).**
Every model's `original_price` — and therefore that throwaway item price — comes
from `precoDoFilhoNaTabela` (`@delfrance/schemas`), Mercado Livre's rule and the
ONE copy step 13's price sync calls too: unless the PARENT's
`propagatePriceToChildren` is a stored literal `false`, every child is priced
from the parent's `precos` and the child's own map is never read, not even as a
fallback; a non-propagating parent leaves each child its own price and is never
read. The produto trigger copies the parent's map into the children only when
the parent's prices CHANGE, so a child created later, or imported by step 9,
can hold no price of its own under a priced family. A `null` on either arm is
still `filho-sem-preco`, on an update too.

⚠️ **O3 (probe-measured).** The throwaway stock cannot be the design's `0`:
the sandbox shop answered `Stock should be within 2-1000000 for model`, so its
`stock_limit.min_limit` is **2**. The item-level value is therefore
`max(stock_limit.min_limit, the first child's available stock)`, and a produto
whose available stock sits **below** the band is refused before any write with
the blocked motivo `estoque-abaixo-do-minimo`, naming the band. Mercado Livre
accepts `0` here; Shopee does not, and that asymmetry is measured rather than
assumed. Pinned in `montagemAnuncio.test.ts`; that refusal is CREATE-only,
because `seller_stock` is absent from `update_item`'s table. An update sends
stock for a NEW model alone: a sold-out variation added to a listing on sale is
refused with the same motivo, and one the listing already has is not looked at
(`tiersPublicacao.ts`, `adiarEstoqueMinimo`). A re-creation is the third case,
under "A depth change" below.

The quantity itself comes from `quantidadeParaPublicarShopee`, which CLAMPS DOWN
at `stockLimit.max` and **never UP** to `min` — clamping up would publish a
number the ERP does not have.

⚠️ **An ERP kit is an ordinary Shopee listing, and it publishes.** `ehKit` means
"assembled from `componentesKit`, availability derived from the components"; the
ERP holds thousands of them and the legacy app published them to Shopee as plain
listings. All `ehKit` does here is send the component-derived quantity. What
`produto-e-kit` refuses is a **native Shopee kit** (`add_kit_item`, step 19),
decided by `kitNativoDoAnuncio` in `montagemAnuncio.ts`: on a republish the
stored link's `kitNativo` — what Shopee itself reported about the live listing
(`tag.kit`) — and on a first publish the produto's `ehKitVirtual`, the ERP's own
statement that the marketplace resolves the composition. A DRAFT link takes the
first-publish arm (#1911 — see **A draft is never live** below). `false`, `null` and an
absent key all publish: a native kit's link carries the LITERAL `true` from the
link write that follows `add_kit_item` on (`../kits/vinculosKit.ts`), and no
native kit existed in this catalogue before step 19 created the first ones, so
an unstamped link is an ORDINARY listing.
The same predicate is called by BOTH producers of the refusal (the mapper and
`publicarAnuncio.ts`'s pre-write throw), which is what stops the two drifting.

⚠️ **Since step 19 (#1527, PR 7) `produto-e-kit` is a DEFENSIVE assertion,
never an answer.** The route and `publicar:anuncio` reach this folder only
through the dispatcher (`escolherArmaDePublicacao`, `../kits/armaDePublicacao.ts`,
called by `publicarShopee.ts`), which sends every native-kit link
(`kitNativo === true`) and every `ehKitVirtualEfetivo` produto with no live link
to the kit arms (`../kits/`) — and refuses `ehKitVirtual` without `ehKit`
(`kit-virtual-sem-kit`), since nothing in the stored data enforces
`ehKit === false ⇒ ehKitVirtual === false`. So this item planner never meets a
kit it should build; reaching the refusal means a kit slipped past the
dispatcher, and its sentence says it is a defect of the ERP. Two live ORDINARY
links still take step 11's lexically-first pick (`escolherLink`, L10(3)). ⚠️ One
exception (OP-27, PR #1869): `lerVinculosDaConta` matches the conta by
`idDoRef(contaProdutoShopeeOuterRef)`, so a legacy BARE-encoded link
(`integracao/<id>`) is now visible to publish, for a non-kit produto too — it
republishes onto that listing where step 11 created a second one. The pick's
ORDER did not change; the `item_id` lookups still compare exactly.

### Unsent ERP edits of a PUBLISHED listing (#2164)

Lucas, 2026-11-17: a published listing is edited in the ERP the legacy way —
the edit is SAVED to its `prodshopee` link only, and the next «Republicar»
sends it (`montagemAnuncio.ts` lets the link's content win over the produto).
An edit stamps `edicaoErpRevisao` (+1) and `edicaoErpPendenteEm` (ms) on the
link; read them ONLY through `revisaoDeEdicaoErpShopee` /
`edicaoErpPendenteShopee` (`@delfrance/schemas`), and the editable predicate
through `anuncioShopeeEditavel` (a positive safe-integer `item_id`, live, not
superseded, not a native kit).

The content keys are `CAMPOS_DE_EDICAO_ERP_SHOPEE`. Every OTHER writer of them
goes through `../produtos/links.ts`'s GUARDED arm (`merge-guardado`, rule 7
tier 1 — a fresh read, a re-decision, `update(…, {lastUpdateTime})`):

- the product import writes them only while nothing is pending (and counts
  `edicoesPreservadas` in the mass job);
- write-back #1 only while the revision equals the one its body was built from
  — then it clears the flag, this publish sent the edit; otherwise the edit
  survives and the flag is set;
- write-back #2 only while the revision equals AND nothing is pending (it also
  stores the read-back's `attribute_list`).

After three lost preconditions a write-back falls back to a non-content merge
(flagging only a link that HAS an edit); the import rethrows. The kit arm keeps
its plain merge but never re-spreads the two stamps.

`POST …/anuncio/descartar-edicoes` (`descartarEdicoes.ts`) reloads Shopee's
content into the link and clears the flag — it never bumps the revision, and
its Shopee read sits after the gate's snapshot, so a write-back landing during
that read makes the write lose and re-read. The edit route that stamps an edit
is `atualizarRascunhoShopee` (`rascunho.ts`) with body `alvo: 'anuncio'`
(default `'rascunho'`, `ALVO_EDICAO_SHOPEE`):

- **Gate.** The link must pass `anuncioShopeeEditavel` — otherwise 409
  `ANUNCIO_NAO_EDITAVEL` (also a superseded link, `substituidoPorLinkDocId`
  non-empty). The draft lock checks apply to drafts only.
- **Refusals (422 `ANUNCIO_EDICAO_INVALIDA`).** A null brand, a null
  logistics list, a logistics edit over a list the ERP never wrote
  (`logisticaDoAnuncioEditavelShopee` — legacy or absent: the save would stamp
  it, and «Republicar» would then send offs the channel editor pre-filled for
  every size/fee channel it could not vouch for; the remedy is importing the
  listing, with nothing pending, which stamps Shopee's own list), and emptying
  an attribute list the link already stores non-empty — including a category
  change that would clear it and an explicit `attributes: null`. A published
  listing never loses content to an edit.
- **Stamps.** A successful edit writes `edicaoErpRevisao` + 1 and
  `edicaoErpPendenteEm` = now, in the same write as the content.
- **Logistics merge.** The ONE literal writes `logistic_info` through
  `mesclarLogisticaGravadaShopee` plus `logisticaGravadaEm`. A stored
  `size_id` / `shipping_fee` is carried ONLY from a TRUSTED list (stamped by
  this app); a distrusted legacy list contributes bare triples, so stamping the
  edit never promotes a legacy value to "trusted" (#2015: such a list is never
  re-sent without an import). On a published edit EVERY trusted stored channel
  the edit omits is appended `enabled: false` — an ON one because the edit
  dropped it, an OFF one because it may be an earlier edit's off not yet sent
  (re-sending an applied off is idempotent; see the residuals above).

The `canais` route takes an optional `linkDocId` for the same editor: the
link's stored list feeds each verdict only when
`logisticaArmazenadaConfiavelShopee` trusts it, so the editor never predicts a
channel the publish would withhold.

### A draft is never live (#1911, P1, D3)

A **draft** is a `prodshopee` document the ERP intends to publish and Shopee
never answered for: `ehRascunhoShopee` in `@delfrance/schemas`
(`shopeeLinkLeitura.ts`) — `item_id` null or ABSENT, and not `kitNativo: true`.
It is THE one predicate; no reader here tests `item_id == null` on its own
(#1369). ⚠️ Two near-misses are NOT drafts and keep their old reading: a CORRUPT
id (`item_id: 0`, `'123'` — neither vivo nor draft, a recorded residual) and an
item-less `kitNativo: true` link (a native-kit residue, the dispatcher's X).

**A draft is reachable only by a named `linkDocId`.** Before #1911 every reader
that picks a link on its own counted it as a listing, so a draft whose doc id
sorted first won the lexical pick over the LIVE listing: an unnamed publish sent
`add_item` (a second listing) instead of updating the live one, and a bulk pause
answered `pulado` for a produto whose listing was selling. Now:

- **The dispatcher** (`../kits/armaDePublicacao.ts`) classes it **R**, outside
  O ∪ RO, so the unnamed pick never sees it. An unnamed publish whose conta holds
  ONLY drafts refuses `rascunho-nao-nomeado` rather than handing step 11 `null`
  (`resolverLinkPorProduto` would then pick the draft lexically); a named draft
  on an `ehKitVirtualEfetivo` produto refuses `rascunho-em-kit-virtual`. Depth:
  `../kits/README.md`.
- **The tiered resolver** (`resolverLinkVivoPorProduto`, `linkAnuncio.ts`, for
  re-verify and pause) puts drafts in a fourth tier, last; a drafts-only produto
  still resolves (pause `sem-item-id`, re-verify 409), never a 404.
- **The stock and price planners** (`../estoque/planoEstoque.ts`,
  `../precos/planoPreco.ts`) drop drafts: no row beside a live link, `sem-link`
  for a drafts-only produto that reaches them (the denorm usually keeps it out
  of discovery already).
- **Step 11 itself, as defence in depth.** `linkListagemLido` stamps
  `LinkListagemLido.ehRascunho` from the RAW document — never from the projected
  `item_id`, which is already folded (`0` reads `null`) and would pass a corrupt
  link for a draft. `kitNativoDoAnuncio` then sends a draft to the FIRST-PUBLISH
  arm (`ehKitVirtual`): Shopee never answered for it, so nothing on it is a
  reading of a listing. A caller that bypassed the dispatcher with a draft on a
  kit-virtual produto therefore hears `produto-e-kit` ("defeito do ERP",
  `campo: 'ehKitVirtual'`) instead of sending the kit out as an ordinary
  `add_item`. `vinculoDecideKitNativo` is the one branch both producers read, so
  the `campo` label follows the arm the predicate took.

Unchanged on purpose: `anuncioShopeeVivo` and the `integracoesComProduto` denorm
(they already exclude drafts); `resolverLinkPorProduto` (the dispatcher hands it
the id it chose); every `item_id`-keyed lookup (a draft has no `item_id` to
match); the kit component reads (`ehKitNativoAtivo` needs an `item_id`); the web
readers (#1911's web PRs, P8–P11, which tell a draft apart through the same
`ehRascunhoShopee`). Publishing a NAMED draft is step 11's first publish,
as before — it is the only way a draft is ever published. The proof is
`publicarShopee.test.ts`'s #1911 block: an unnamed publish beside a draft that
sorts first sends exactly ONE `update_item`, for the live item, zero `add_item`,
and leaves the draft byte-unchanged. No write, no schema shape, no index, no
ruleset regeneration.

### A draft's first create runs under a LOCK (#1911, P3, D4 + D15)

`add_item` is not idempotent, so a draft published twice at once — two tabs, two
operators, the CLI beside the tab, a request the platform froze and later woke —
is two listings. The lock (`publicacaoEmCurso: {desde, expiraEm, token}` on the
draft, ms, server-stamped; read ONLY through `estadoPublicacaoRascunhoShopee` in
`@delfrance/schemas`, `shopeeRascunho.ts`) makes "both send" impossible.
`reservaRascunho.ts` is the mechanism; `publicarAnuncioShopee` decides which way
out a failure is. A republish of a listing takes no lock and is byte-for-byte
step 11's; a LIVE create with no link mints a draft first and is then this
section's (P5, K1-5 — below), while its dry run mints nothing and locks
nothing.

1. **Reserve BEFORE `preparar`** reads what will be sent, so no edit can change
   it underneath. Rule 7 tier 1: `update({publicacaoEmCurso}, {lastUpdateTime})`
   against the snapshot that decided, ≤ 3 re-derives (a lost precondition
   re-reads and re-DECIDES, never re-applies). The reading decides: a live lock
   — or a STAMPED one (step 3) inside its **post-expiry grace**, from
   `expiraEm` until `AGUARDAR_ANUNCIO_INCERTO_SHOPEE_MS` (240 s) later — ⇒ 409
   `EM_ANDAMENTO` with `aguardarMs`; past the grace, an unreadable lock or a
   recorded `criacaoIncertaDesde` ⇒ 409 `CRIACAO_INCERTA` in P3, the ENSURE
   scan since P5; no longer a draft ⇒ 409
   `JA_PUBLICADO`; a third loss ⇒ 409 `CONTENCAO`. The token is a fresh
   `newDocId` (no IO, no clock).
   ⚠️ **An expired lock its run never STAMPED, on a draft with no
   `criacaoIncertaDesde`, reads `livre` the instant it expires** (batch-A
   review, Lucas 2026-10-28): the stamp is written before every `add_item`
   leg, so that run died before the send — the same-SKU walk ran past the
   request ceiling, the instance went away — and nothing was sent under it. It
   is simply replaced: NO record, NO ENSURE, and the publish is a FIRST
   create, whose same-SKU look-up walks the WHOLE shop. Read as an uncertain
   create (the rule before), ENSURE's window — "updated since the attempt" —
   never saw an OLD unlinked same-SKU listing, and the first-create check was
   skipped for the SKU ENSURE had searched: a duplicate `add_item`. A STAMPED
   lock keeps the grace and then `incerta` (its run passed the first-create
   check before stamping, so ENSURE's window covers what that check could not
   have seen), and so does ANY lock on a draft with a record — a takeover that
   died unstamped never erases an earlier REAL attempt. ONE rule
   (`estadoPublicacaoRascunhoShopee` + `janelaDaCriacaoIncertaShopee`), read
   by the reservation, the draft routes, the import and the web. It holds
   because batch A deploys as ONE: the lock (P3) never ships without the stamp
   (P6).
2. **Lock-THEN-scan (D15 at publish, K1-4).** With our lock written, the
   produto's other links of the conta are read (`lerVinculosDaConta`, one
   subcollection read, no index). Any of them not `livre` ⇒ release ours, 409
   `EM_ANDAMENTO {aguardarMs?, vinculos}` — even with the confirmation;
   `vinculosQueExigemConfirmacaoShopee` non-empty and no
   `confirmarSegundoAnuncio` ⇒ release ours, 409 `CONTA_JA_TEM_ANUNCIO` with
   `vinculos`. Each reservation WRITES before it READS, so of two concurrent
   ones the later scanner sees the earlier lock: they can both abort, never both
   pass. The web does not open a draft's «Publicar» that this scan would only
   refuse (#1911 P11 review round 3): another STORED draft of the produto on
   the conta whose document records an attempt that may have created a
   listing (a record, a stamped lock or an unreadable one) holds the button
   with the impediment `irmao-incerto` (`apps/web/lib/shopee/rascunho.ts`,
   `rascunhosIrmaosIncertosShopee`). A sibling whose lock was never stamped
   reads `livre` there, so while that lock lives the web may still open a
   «Publicar» this 409 answers.
3. **The pre-send re-read** (in `aplicarPublicacao`, right before `add_item`):
   the stored token must still be ours, else 409 `PUBLICACAO_EXPIRADA`, nothing
   sent, the foreign lock untouched. Since the batch-A review it also WRITES —
   one token-guarded update stamping the folded SKU the body sends on the lock
   (`publicacaoEmCurso.sku`), so an uncertain create is later looked up by what
   it SENT (P5's section); a third lost precondition is 409 `CONTENCAO`. That
   stamp is the ONLY writer of `sku` (the takeover writes a fresh lock without
   it, the `incerto` re-arm carries it), always a string (`''` for a SKU-less
   body) — which is what lets step 1 read an unstamped expired lock as "never
   sent".
   `aplicarPublicacao` also refuses (409 `CONTENCAO`) a create onto a draft it
   holds no lock of: a draft's `add_item` is sent only under its lock.
   **Both look-ups run under the gate's deadline** (batch-A review): ENSURE
   (step 1) and the first create's same-SKU scan (P5b, below) ask
   `dentroDoPrazoDeEnvio` — the gate's ONE condition (step 4), handed to the
   walks as a `podeContinuar` closure (`buscaNoPrazoDoEnvio`), so
   `criacaoIncerta.ts` and `kits/` stay clock-free — before EACH
   `get_item_list` page and EACH `get_item_base_info` chunk. A `false` stops
   the walk with NO decision on what it read (a definite hit in a finished
   chunk included) and answers 409 `PUBLICACAO_EXPIRADA` ("a busca não coube no
   tempo desta requisição — pelo CLI, que tem o tempo da trava, ela pode
   caber"), nothing sent, the lock handed back (ENSURE's record kept). Lucas's
   largest conta holds 2 000–10 000 listings: a walk the platform cut at 180 s
   used to leave the lock UNSTAMPED with its run gone.
4. **The per-leg send gate (K1-2).** Synchronously before EACH `client.addItem`
   — the C13 fiscal retry's second leg included: send only while
   `agora() + MARGEM_ENVIO_SHOPEE_MS < min(expiraEm, prazoDaRequisicao)`. `agora` is the
   route's clock read LIVE on every call (`deps.aoVivo.agora`, REQUIRED, no
   fallback to `deps.nowMs` — a constant would make the gate vacuous, K1-3);
   `prazoDaRequisicao` is the route's `nowMs + TETO_ROTA_SHOPEE_MS` (=
   `apphosting.yaml`'s `timeoutSeconds`, pinned by `publicar/route.test.ts`;
   `nowMs` is the handler's FIRST statement, before the token check and the
   body parse), `null` from the CLI. **Each leg first WARMS the credential**
   (`deps.aoVivo.aquecerCredencial`, REQUIRED — the context's own
   `getAccessToken`, the function the client signs with; the token never
   reaches `anuncios/`). `client.addItem` asks for the token before it builds
   the request, and a token inside `REFRESH_SKEW_MS` turns that ask into a
   provider refresh with NO deadline; warmed first, the refresh is paid before
   the gate reads the clock, and the ask left between the gate and the request
   is one credential read, which MARGEM covers. So no create's request STARTS
   at or after `expiraEm`, and none the request's own ceiling could cut off
   mid-send — which is what the 240 s grace is measured from (residual (vi)
   below names the one gap).
5. **Write-back #1 is a CLAIM**: still a draft ⇒ one guarded `update` writing
   the item AND `publicacaoEmCurso: null` on the SAME document; already our
   `item_id` ⇒ the plain merge (a replay); another item claimed it, or the draft
   was deleted ⇒ `add` a fresh link — two LINKED listings, never an orphan. The
   claim ignores the token on purpose: the listing exists, and clearing a foreign
   lock makes its holder's pre-send re-read refuse.
6. **Every way out**, tracked on `ReservaDeRascunhoShopee.fase`:

   | what happened                                                                                                                                                                     | lock                     | `falhaPublicacao`                                |
   | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------ | ------------------------------------------------ |
   | a throw before any send (blocked plan, photo/taxonomy read, a look-up cut by the deadline, the credential warm — a Shopee error of its refresh included —, the gate, a lost lock) | released (token-guarded) | none                                             |
   | `add_item` refused for good — `nao-criado` (`criacaoIncerta.ts`)                                                                                                                  | released                 | stamped, in the SAME guarded update              |
   | the client's own token step inside `add_item` (the four credential classes, P5) — `nao-criado`                                                                                    | released                 | none — Shopee was never reached                  |
   | `add_item` `incerto` (network, edge, unparseable 2xx, an UNKNOWN code, a documented "maybe")                                                                                      | **KEPT**, re-armed (P5)  | none — a 202, never "Shopee refused" (P5, below) |
   | any non-Shopee error once a send began, or the claim lost three times                                                                                                             | **KEPT**                 | none                                             |
   | anything after the claim (the model leg, the re-list, the read-back)                                                                                                              | already null             | step 11's stamp, on the claimed link             |

   A guarded write whose stored token is NOT ours writes NOTHING — not the
   release and not the stamp (K1-14): a run never clears or stamps over the run
   that took over. A KEPT lock expires, serves its grace, then reads `incerta`.
   In P3 the next publish was refused with `CRIACAO_INCERTA`; since P5 it runs
   the search instead (ENSURE, **An uncertain first create is re-found, never
   re-sent** below) — at no point of the stack is a draft whose create could
   have happened re-sent unsearched (K1-15).

   ⚠️ **A release never replaces the error the run is reporting.** The three
   ways out that release and then rethrow — the D15 refusal (step 2), a throw
   before any send, and a `nao-criado` refusal with its stamp — release through
   `liberarTravaShopeeSemSubstituirErro`: a gRPC-coded Firestore failure of the
   release (`isGrpcStatusError`) is logged once (ids and the code) and
   swallowed, so the error the run was already reporting is the one that
   surfaces — the 409/422 the operator acts on, or a read failure's own 5xx —
   never the release's. The lock
   then stays and expires — into `incerta` like a KEPT one when it was
   stamped (a `nao-criado` create: its failure stamp is lost with it, the
   accepted residual; a gate refusal after the stamp), into `livre` when its
   run never reached the stamp (the D15 refusal, a throw before the pre-send
   re-read: nothing was sent). Any other error from the
   release (a `TypeError`, a bug) still surfaces. A run with no error to report
   — `preparar` finding nothing to publish (the 404) — releases with the plain
   `liberarTravaShopee`, whose failure is then the answer.

The 409s are `ConflitoDeRascunhoShopeeError` — an APP class, never a
`ShopeeError`, so no stamp is ever written for one; the route maps it with
`instanceof` BEFORE `isShopeeError`, and the CLI recognises it by its `code`
(its class's home holds the collection handles, which the `--help` path must not
load). Every code is `CODIGO_RASCUNHO_SHOPEE`'s, the one vocabulary the web
reads too. The publish body and the CLI gain `confirmarSegundoAnuncio` /
`--confirmar-segundo-anuncio`; the dry run never takes the lock
(`PrepararPublicacaoDeps` omits `aoVivo`).

`marca-nao-escolhida` (D10) refuses a draft whose `brand_id` is not a safe
non-negative integer (`null`, absent, `-1`, `'77'`, `1.5`… — fail-closed since
P5, `rascunhoSemMarcaShopee`) — "Sem marca" is the explicit `0`. `linkListagemLido` stamps
`LinkListagemLido.marcaNaoEscolhida` from the RAW document through
`rascunhoSemMarcaShopee`, because the projected `brand_id` already folds absent
and `null` together and an imported listing's `null` must never refuse.

Cost: every NAMED publish now reads its link once more (the reservation's first
read decides whether it is a draft at all), and a draft's publish reads the
produto's link subcollection once more (the scan) plus the pre-send re-read,
and one more credential read per `add_item` leg (the warm; the client's own ask
then reads it again), plus — since the batch-A review — ONE more write before
the first leg (the pre-send re-read stamps the SKU the body sends on the lock).
A publish of an `incerta` draft also pays ENSURE's reads (the narrowed
`get_item_list` pages, one base-info batch, one `resolverLinkPorItemId` per
surviving candidate — "An uncertain first create is re-found" below), and the
FIRST create of a `livre` draft whose body carries a SKU pays the UN-narrowed
same-SKU look-up: ⌈listings/100⌉ pages, ⌈non-kit listings/50⌉ base-info calls
(every ordinary listing is a candidate) and one link read per hit — "A first
create never duplicates a listing the conta holds" below. No
index, no ruleset, no multi-document atomic write — every guard is a single-document
precondition.

**Accepted residuals** (reconcile §5.1, recorded here as asked):

- **(i) A send that STARTED inside the window and whose Shopee processing
  outlives `expiraEm + 240 s`.** The transport has no fetch deadline
  (`apphosting.yaml`, `call.ts`), so a hung `add_item` can land after the grace;
  the claim then either converges (ours) or forks a linked second listing. A
  deadline mapped to `ShopeeNetworkError` (⇒ `incerto`) is #1094's to add — on
  the transport (`shopeeCall`, which the token refresh rides too, residual
  (vi)), not on `add_item` alone.
- **(ii) CLI clock skew (K1-10, deferred).** The CLI's own gate is skew-free
  (its `expiraEm` and `agora` share the laptop clock), but a laptop BEHIND the
  server by _d_ erodes the server-side grace by _d_ — absorbed while _d_ ≤ 30 s.
  Checking `writeTime` against `agora()` would need the shared FakeDb double to
  grow a wall clock; out of proportion for an operator-only tool.
- **(iii) Two concurrent reservations of one produto may BOTH abort** (liveness
  only — the operator retries).
- **(iv) An import's Shopee truth over a draft edited during `incerta`** (#1911's
  P5 adopts only with attempt evidence).
- **(v) A corrupt `item_id: 0` link stays neither vivo nor draft**: no lock, and a
  publish onto it is step 11's create-then-merge.
- **(vi) A warmed token that crosses its refresh skew before the client asks**
  (batch-A review). The warm makes the client's own token ask a fast path, but
  if the token's remaining life crosses `REFRESH_SKEW_MS` (60 s) in the
  instants between the warm and that ask — the synchronous gate plus
  `addItem`'s prelude, against a ~4 h token — the ask refreshes after the gate,
  with no deadline, exactly the send-starts-late case the warm exists to
  remove. A deadline on `add_item` alone would not bound it: #1094's deadline
  must sit on the transport (`shopeeCall`), which the refresh also rides.
- **(vii) ENSURE's window only WIDENS** (batch-A review). It opens at the
  attempt and stays there while the record stands; a refused look-up keeps the
  record. A late re-publish on a busy shop can hit the 20-page ceiling (2 000
  rows) — or Shopee's undocumented offset cap (`error_param` "get items offset
  over limit", which throws and hands the lock back) — on EVERY try, and waiting
  never helps. A window walk that does not fit the request's time stops at the
  deadline checkpoint instead (step 3 above): 409 `PUBLICACAO_EXPIRADA`, the
  record kept, so the next try walks the same window again — the CLI, which has
  the lock's time rather than the request's, may finish it. Nothing is
  duplicated; the draft is stranded, and while it reads
  `incerta` every other draft of the produto on the conta hears 409
  `EM_ANDAMENTO` with no `aguardarMs`. The exit, when Seller Centre holds no such
  listing: discard the draft with the attestation — the tab's «Descartar» and
  its Seller-Centre dialog (#1911 P10), or `rascunho/descartar` +
  `confirmarCriacaoIncerta` — and create a new one; the tab's copy for
  `busca-de-anuncio-incompleta` (P11) says exactly that. K1-11 stands: the
  attestation is NOT honoured for `busca-de-anuncio-incompleta`. What fills the window is
  every create and every `update_item` since the attempt — never a stock or
  price write, which does not move `update_time` (register 94). The new draft is
  still guarded: its first create runs the full same-SKU walk (P5b), so the
  manual exit cannot duplicate an older listing either. Follow-up #2061: fall
  back to that walk in the same run when the window walk hits its ceiling.
  `search_item` by SKU alone is no substitute (its index freshness after a
  create is unmeasured); #2064 pairs it with a recency walk for the first create.
- **(viii) `retomandoCriacao` lives in the adopting run's memory only.** ENSURE's
  adoption is written BEFORE the plan runs, so an adopting run that then fails,
  or an adoption by the product IMPORT (which never publishes), leaves a
  has-model listing the lost attempt created UNLIST — `pausado`, recoverable with
  re-activate — and the next publish is a plain update, which never lists. The
  durable fix (a `relistagemPendente` marker the plan reads) waits on Lucas.
- **(ix) A minted draft counts as a Shopee link for the produto delete guard**
  (`deleteProdutoCascade` in `packages/data`, and `findProdutoReferences` for a
  variation's child delete in `apps/web`: "vinculado(a) a anúncio(s): Shopee")
  until it is published (`--link`, or its block's «Publicar», #1911 P11) or
  discarded — «Descartar» in its block on the produto's Shopee tab (P10; both
  guards' docblocks point there, the deleted-conta case included), or
  `POST …/rascunho/descartar` with `{integracaoId, produtoId, linkDocId, base}`
  (`base` required). Until P10 is in the `apps/web` deployed on the project
  you run against (staging: batch B's first staging web deploy; production:
  #1998 step 4's web rebuild), the route is the only discard: do not run a
  no-link `publicar:anuncio --live` there before it.
- **(x) A padded or shared SKU** (`' X'`, or two produtos with `'X'`) declines
  the import's SKU rung, which then MINTS a produto for the attempt's listing.
  ENSURE no longer ignores that link (it refuses `-ja-vinculada`, naming the
  other produto). Lucas decided the first-create half on 2026-10-26 (P5b): a
  FIRST create refuses when the conta already HOLDS a listing with the SKU —
  unlinked (`anuncio-existente-sem-vinculo`, "importe-o") or another
  produto's (`anuncio-existente-de-outro-produto`) — the kit arm's same-SKU
  SCAN mirrored, NOT its Firestore phase-A rows. What stays open: a padded or
  shared SKU with NO listing on the conta yet still publishes (the kit's
  `kit-sku-com-espacos` / `kit-sku-repetido` read `produtos` and are not
  mirrored), so an uncertain create's recovery import can still mint — which
  ENSURE then reports as `-ja-vinculada`; and the refusal's own "importe-o"
  binds to THIS produto only when its stored SKU is exact and unique, which
  the sentence says.
- **(xi) The first create's look-up is the WHOLE catalogue** (P5b). The kit
  scan's base-info batch covers the shop's few kits; the ordinary one covers
  every non-kit listing — ⌈n/100⌉ `get_item_list` pages + ⌈n/50⌉
  `get_item_base_info` calls, one after the other, on every first create with
  a SKU, and Lucas's largest conta holds 2 000–10 000 listings (register
  **313**). Since the batch-A review the walk asks the deadline checkpoint
  before each page and each base-info chunk (step 3 above), so a route walk
  that does not fit what is left of the request (its 180 s ceiling less the
  30 s margin, after `preparar` and the photos) STOPS: 409
  `PUBLICACAO_EXPIRADA`, nothing sent, the lock handed back unstamped, no
  record. ⚠️ On a conta whose walk never fits, EVERY retry re-walks from the
  start and expires the same way — retrying does not help. The exits:
  `publicar:anuncio --live`, which has no request ceiling, only the lock's
  `expiraEm` (300 s) — the server sentence names it, so the tab hides it as
  terminal text and shows its own copy (nothing created, no promise that a
  retry helps, and the Seller-Centre exit: create the listing there with the
  produto's SKU, import it, discard the draft — #1911 P11); or follow-up
  #2064 (a narrower walk: `search_item` by SKU plus a recency walk). A walk
  the platform still cuts (one Shopee call hanging past the ceiling — the
  transport has no fetch deadline, residual (i)) leaves the lock UNSTAMPED:
  the draft reads `em-andamento` until `expiraEm`, then `livre` at once
  (step 1), and the retry is a first create with the full look-up again, so
  this path never skips the 10-26 check. A shop past the kit's 100 pages
  (10 000 listings) answers `busca-de-anuncio-existente-incompleta` on EVERY
  first create — the kit arm's own limit, and no flag overrides it; Shopee's
  undocumented offset cap (`error_param` "get items offset over limit", seen
  by the mass import) may bite first, and then the publish fails with that
  error — a 502 the tab words with the same Seller-Centre exit — nothing sent
  (register **311**). And a listed row Shopee leaves out of
  `get_item_base_info` refuses `busca-de-anuncio-existente-incompleta`
  naming the ids (register **312**).
- **(xii) An `incerta` draft's retry runs ENSURE and NOT the first create's
  look-up** (Lucas: ENSURE already scans) — for the SKU fold ENSURE searched
  only: a body that sends any other fold (the SKU renamed between the
  reservation and `preparar`, or set on an attested SKU-less produto) runs the
  look-up on the body (batch-A review). ENSURE's window ignores a listing
  created before the attempt, so one that was unlinked between the first
  attempt's look-up and the retry is not seen; the first attempt of every
  draft since P5b ran the full look-up — and only an attempt that PASSED it
  is an attempt at all: ENSURE runs on a record or a STAMPED lock, and the
  stamp follows the look-up, so a run that died during it (the walk past the
  request ceiling) leaves an unstamped lock that reads `livre`, and the retry
  is a first create with the full look-up again (batch-A review, Lucas
  2026-10-28). And the dry run runs neither: both
  live under the lock, which only `--live` takes — its summary says so.

### An uncertain first create is re-found, never re-sent (#1911, P5, D5 + D15)

P3 split a failed create's `add_item` into `nao-criado` (the closed table of
documented refusals) and `incerto` (everything else), kept the lock on
`incerto` and refused every later publish of that draft. P5 replaces the
refusal with an answer and a search. The one rule behind all of it: **a second
`add_item` is sent only after Shopee's own listings prove the first created
nothing.**

**The `incerto` answer is a 202.** No `falhaPublicacao` (nothing was refused);
one token-guarded update RE-ARMS the lock for the wait —
`expiraEm = agora() + AGUARDAR_ANUNCIO_INCERTO_SHOPEE_MS` (240 s, the kit's one
copy) — and stamps `criacaoIncertaDesde: stored ?? lock.desde` (ms,
server-stamped, `shopeeLink.ts`): the START of the earliest attempt whose
outcome is unknown, so a second uncertain attempt never moves the window
forward past the first. The publish answers **202**
`respostaItemIncertoShopeeSchema` (`@delfrance/schemas`, `shopeeRascunho.ts`):
`{arma: 'item', desfecho: 'incerto', linkDocId, aguardarMs, reenvioVerificaSku,
recusa: {codigo, fraseShopee} | null}`, plus a `mensagem` for the CLI that the
schema never declares (the kit's precedent). `recusa` is Shopee's code and
sentence when Shopee answered one, so a deterministic refusal the closed table
does not hold is VISIBLE, never looped. `reenvioVerificaSku` is `false` when the
SKU the attempt SENT folds blank: the re-send cannot look the listing up and will
be refused `criacao-incerta-sem-sku`, whose sentence (and the 202's) never sends
the operator to `importar:anuncio` ALONE — the import binds a SKU-less listing to
a NEW produto (its SKU rung is the only one that reaches an existing produto),
so the listing first gets, in Seller Centre, the SKU the produto gets in the
ERP; then the import normally binds it to this produto and adopts the draft (it
links the listing apart on two adoptable drafts, an unknown `create_time` or the
SKU on two produtos, and both sentences name the discard for that). Because the
lock stays LIVE, every tab,
operator and the CLI hear 409 `EM_ANDAMENTO {aguardarMs}` until it lapses — the
server enforces the wait, the web's countdown is a nicety.

**ENSURE runs inside the reservation, under our lock, before `preparar`.** A
draft whose reading is `incerta` (a STAMPED lock past the grace, an unreadable
lock, or a recorded `criacaoIncertaDesde`) is reserved like any other — and the
window is read from the document (`janelaDaCriacaoIncertaShopee`:
`criacaoIncertaDesde`, else the old STAMPED lock's `desde` — an expired lock
never stamped is `livre`, no window, no ENSURE — and, from the SAME source, the SKU that attempt
sent: `criacaoIncertaSku`, else the old lock's `sku`) BEFORE our lock replaces
the old one, and written into the same update, so a released lock can never take
the record with it. No
window at all in `incerta` refuses; `null` never means "proceed". Then
`localizarAnuncioIncerto` (`criacaoIncerta.ts`):

1. **The SKU looked up is the one the attempt SENT** (batch-A review), never
   the produto's at re-publish time: the pre-send re-read stamps the body's
   folded `item_sku` on the lock (`publicacaoEmCurso.sku`, `''` = none) before
   the first `add_item` leg, so even a crash after the send leaves it there, and
   the `incerto` re-arm and a takeover carry it into `criacaoIncertaSku`. A SKU
   set, cleared or renamed between the attempt and the re-publish would
   otherwise skip the attempt's listing and create a second. Both sides go
   through the import's fold (`skuDoItemShopee`, `../produtos/resolveProduto.ts`,
   shared, trim-only, case KEPT: `' SKU-1 '` ≡ `'SKU-1'`, `'sku-1'` ≠ `'SKU-1'`;
   the file's `equivalence-fold-inventory.test.js` entry pins both). Recorded and
   ≠ the produto's current fold ⇒ `criacao-incerta-ambigua`, never scanned and
   NOT attestable (restore the sent SKU, or put one SKU on listing and produto
   and import). Recorded UNKNOWN (a lock that never stamped it, or two attempts
   that sent two SKUs) ⇒ the current fold is looked up and a REPORTED blank SKU
   is a doubt. A blank SKU to look up is refused `criacao-incerta-sem-sku` with
   ZERO `get_item_list` calls — a blank SKU would "hit" every SKU-less listing.
2. **`get_item_list`** (NORMAL / UNLIST / REVIEWING / BANNED) narrowed to what
   the attempt could have created: `update_time_from` =
   `inicioDaJanelaDaCriacaoShopeeS(desde)` (⌊desde/1000⌋ −
   `FOLGA_JANELA_CRIACAO_SHOPEE_S`, 300 s, floored at 1) and **no
   `update_time_to`**: a bound read off our clock at scan time sits above every
   write already made, so it could drop only a listing whose `update_time`
   Shopee stamps AFTER that reading — a Shopee clock ahead of ours, or a write
   racing the call — the fail-open direction; without it ENSURE reads no clock
   at all. (A stock or price write does NOT move `update_time` — register 94,
   probe P5, 2026-09-21, and `../precos/README.md` — so neither is a reason
   either way.) The trade-off is accepted: an unfrozen offset walk over more
   than one page can skip a row a write moves mid-walk (a frozen `[from, to]`
   would not help — its set shrinks as rows leave — and would bring back the
   drop above), and the window only widens (residual (vii)). Typically ONE page
   for a re-publish soon after the 202, where the kit's un-narrowed walk takes up
   to 100; whether Shopee honours a lone `update_time_from` at all is register
   **310**. A 20-page ceiling (`MAX_PAGINAS_BUSCA_ANUNCIO`) and the kit's cursor
   rules (a null or non-advancing `next_offset` stops the walk); a walk that
   stops early is `busca-de-anuncio-incompleta`.
3. **One base-info batch for the candidates, classified FAIL-CLOSED (K1-7)** by
   `criadoNaJanelaShopee(create_time, desde)` — `dentro` / `fora` /
   `desconhecido` (a `null`, `0` or unreadable `create_time` is `desconhecido`,
   never `fora`). `fora` and another REPORTED SKU are ignored — a REPORTED blank
   one (`''`) included when the attempt is known to have sent a non-blank SKU.
   Every other row is SKU-equal or a DOUBT (an UNREPORTED SKU — `null`, absent,
   no base-info row — or a reported blank one while the sent SKU is unknown).
   An UNLINKED row is a DEFINITE hit when its SKU is equal and it is `dentro`.
   A SKU-equal row ALREADY LINKED in the conta — to this produto, or (batch-A
   review) to ANOTHER, since the import matches more narrowly than this fold
   and may have minted a produto for the attempt's listing — is
   `criacao-incerta-ja-vinculada`, naming each link's produto (an older linked
   listing is excluded, as before). Everything else — a doubt, linked or not
   (an own-linked listing whose SKU Shopee did not report is never ignored), or
   SKU-equal unlinked `desconhecido` — is UNDECIDABLE.

The verdicts are decided in this order: ambiguity first (never overridable),
then an own linked listing (unless attested), then the adoption.

| what the scan proved                             | answer                                                                                                                                                                                                                                                                                                                                                                                           |
| ------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| exactly one definite hit, nothing undecidable    | **ADOPT** — token-guarded update `{item_id, conta ref, publicacaoEmCurso: null, criacaoIncertaDesde: null, criacaoIncertaSku: null, falhaPublicacao: null}`; the run continues as an UPDATE with `retomandoCriacao` (a has-model listing the lost attempt left UNLIST is re-listed — by THIS run only, residual (viii)), and edits made during `incerta` reach Shopee through that `update_item` |
| the SKU moved since the attempt                  | `criacao-incerta-ambigua` (no scan, no `acao`; never attestable)                                                                                                                                                                                                                                                                                                                                 |
| two or more definite, or anything undecidable    | `criacao-incerta-ambigua` (`acao` `importar{itemIds, vinculados}`)                                                                                                                                                                                                                                                                                                                               |
| a SKU-equal linked listing inside the window     | `criacao-incerta-ja-vinculada` (`acao` `importar{itemIds, vinculados}`, each with its produto); if it IS the attempt's listing, the exit is discarding THIS draft with the attestation — never publishing it again                                                                                                                                                                               |
| the walk stopped early                           | `busca-de-anuncio-incompleta` (repeating helps only a bad cursor — residual (vii))                                                                                                                                                                                                                                                                                                               |
| the request deadline cut the walk (batch-A)      | 409 `PUBLICACAO_EXPIRADA` — asked before every page and every base-info chunk; NO verdict on what was read (a definite hit included), the lock handed back, the record KEPT                                                                                                                                                                                                                      |
| the SKU sent folds blank                         | `criacao-incerta-sem-sku` (no scan)                                                                                                                                                                                                                                                                                                                                                              |
| the attestation's expectation is not met         | `criacao-incerta-ja-vinculada` built over THIS scan's classes (`acao` `importar{itemIds, vinculados}` when it found a candidate, none when it found nothing) — `criacao-incerta-sem-sku` when there was no scan; nothing sent, nothing adopted (`criacaoIncertaAdota`, below)                                                                                                                    |
| an expectation, the draft reads `livre`          | `criacao-incerta-encerrada` (no `acao`) — the reservation, on any read BEFORE its lock: no look-up, nothing written or sent                                                                                                                                                                                                                                                                      |
| an expectation, the link is no longer a draft    | 409 `JA_PUBLICADO` (§I4) — the item arm's reservation on whichever read finds it, the kit arms at the publish entry (a link the dispatcher refuses outright answers its 422 first): nothing written or sent                                                                                                                                                                                      |
| a COMPLETE walk, zero definite, zero undecidable | token-guarded clear of `criacaoIncertaDesde` and `criacaoIncertaSku`, then `add_item`                                                                                                                                                                                                                                                                                                            |

Every refusal row but the two 409s is a `ShopeePublishBlockedError` (a 422):
nothing was sent, and its motivo — ENSURE's four, and the reservation's
`criacao-incerta-encerrada` — is built ONLY in `criacaoIncerta.ts`, through
`MOTIVO_PUBLICACAO_BLOQUEADA` (`errosPublicacao.test.ts` and
`montagemAnuncio.test.ts` pin the file and the spelling;
`readmeAnuncios.test.ts` pins that this README names every motivo that file
builds).
**`confirmarCriacaoIncerta`** (publish body; CLI
`--confirmar-criacao-incerta`) is the operator's attestation that Seller Centre
holds no listing this draft must become, and it is honoured for EXACTLY two verdicts —
`criacao-incerta-sem-sku` and `criacao-incerta-ja-vinculada` (a deliberate
second listing created minutes before sits inside the −300 s window) — ignored
everywhere else, and it never skips the scan on a produto that has a SKU
(K1-11). On a SKU-less produto the attested run proceeds WITHOUT a scan and
KEEPS `criacaoIncertaDesde` (no scan proved anything): only the write-back #1
claim clears it. A complete zero-hit scan's clear MUST land before `add_item`
— a lost one is 409 `CONTENCAO` / `PUBLICACAO_EXPIRADA`, lock released, nothing
sent. ⚠️ The dry run does NOT run the scan yet: it takes no lock, so it prints
the plan only (a read-only ENSURE in the dry run is a follow-up).

**`criacaoIncertaAdota` — what the attestation expects** (publish body only;
#1911 batch-B review, Lucas §I1–§I4). It is read off the refusal the operator
acted on: `[L]` = adopt the unlinked listing `L`, `[]` = a deliberate create.
The web's draft «Publicar» always sends it beside the flag; the CLI never does,
and an ABSENT key keeps the bare flag's meaning above. `corpoPublicacao.ts`
answers 400 at the parse — before the conta context loads, nothing read or
written — when it comes without `confirmarCriacaoIncerta: true`, without a
`linkDocId` (the draft it attests: unnamed, the publisher would mint a fresh
draft that the reservation then refuses, and that draft would stay behind), as
an explicit `null` (never read as absent: a client that serialised a forgotten
expectation as `null` would otherwise publish unguarded), or as anything but a
list of positive safe integers. Present, it is a guard, never a hint:

- **ENSURE proceeds only when its FRESH verdict is exactly that** (`decidir`,
  `atestacaoConfere`): `[L]` ⇒ only `adotar L`, `[]` ⇒ only `prosseguir`.
  Anything else — `L` linked since the refusal, a listing freed, one appearing
  in or leaving the window — is the 422 `criacao-incerta-ja-vinculada` built
  over THIS scan's classes, so the exits are re-derived from the present,
  never from the stale refusal; nothing is sent and nothing adopted. On a
  SKU-less produto (no scan: the attested verdict is a create) anything but
  `[]` is `criacao-incerta-sem-sku`. An ambiguous scan and an incomplete walk
  still refuse first, whatever was expected.
- **A draft that no longer reads `incerta`** on any read of the reservation's
  attempt loop before its lock write — the first, or the re-read after a lost
  precondition (the record went after the refusal: another run's complete
  look-up cleared it, and that run created nothing) — runs no ENSURE, and the
  first create that would follow is not what was attested: 422
  `criacao-incerta-encerrada` (no `acao`), decided BEFORE the lock — no
  look-up, nothing written, nothing sent. A live lock still answers
  `EM_ANDAMENTO` first, as for any publish.
- **A named link that is no longer a draft** (§I4, Lucas 2026-11-03: another
  run, or the import, adopted or claimed it since the refusal) is 409
  `JA_PUBLICADO`, never the update the bare flag would run — the item arm on
  whichever of the reservation's reads finds it; the kit arms (a native kit's
  `kit-atualizar` / `kit-recriar`, a live listing's `kit-converter`) at the
  publish entry (`publicarShopee.ts`, `recusarAtestacaoNumBracoDeKit`), on the
  dispatcher's read of the links, before any Shopee call, upload or write. Its
  sentence (`conflitoDeRascunhoJaPublicado`) says only that the link RECORDS a
  listing. A link the DISPATCHER refuses outright never reaches either guard
  and answers the dispatcher's 422 instead — a superseded link
  (`vinculo-substituido`), a dead native kit without `recriar`
  (`listagem-removida`), or any other refusal of `armaDePublicacao.ts`; zero
  Shopee calls, nothing sent either way.

Rule 7: the last two write nothing; the first takes and hands back the lock
like every ENSURE refusal (the token-guarded writes above), and keeps the record.

**D15 runs BEFORE ENSURE.** The reservation's lock-then-scan of the conta's
other links happens first, so a sibling's create in flight is a 409, never a
listing this draft adopts. The consequence: re-publishing an `incerta` draft on
a conta that already holds another listing or draft of the produto needs
`confirmarSegundoAnuncio` again, exactly as the first attempt did.

**The token step is `nao-criado` and unstamped.** The app's four credential
classes (`ShopeeRefreshEmAndamentoError`, `ShopeeSemCredencialError`,
`ShopeeContaSemShopIdError`, `ShopeeCredencialInvalidaError`) are thrown by the
client BEFORE any request, so `add_item` never reached Shopee: the lock is
released and no `falhaPublicacao` is written — nothing was refused. Since the
batch-A review the token step normally happens EARLIER, in the per-leg
credential warm (step 4 above), where ANY error — those four classes, or a
Shopee error of the refresh itself — leaves the lock `travada`, so it is
released unstamped before the classifier is ever asked.

**A no-link live create MINTS a draft first (K1-5).** A live item-arm create
with no `linkDocId` — reachable only when the conta holds no link of the
produto — first `create()`s a draft through `rascunho.ts` at
`produtoShopeeLinkCollection.newDocId` (tier 0) carrying
`{brand_id: 0, original_brand_name: null}` (the old `?? 0` output, byte for
byte) and continues NAMED: the lock, the uncertainty memory and D15 apply as to
any draft, and the 202's `linkDocId` is never `null`. A refusal before the send
leaves that draft behind; the next unnamed run hears P1's `rascunho-nao-nomeado`
(`acao` `republicar{linkDocId}`) — and the draft counts as a link for the produto
delete guard (residual (ix)). **The mint race (batch-A review):** the dispatcher
hands `linkDocId: null` (flagged `despachoSemVinculo`) only after its read found
no link; the mint's own re-read finding one means another run minted or claimed
a draft, or the import added a link, in between — 409 `CONTENCAO`, nothing
written or sent, never a fall-back to step 11's lexical resolver (which would
pick that run's DRAFT and send `add_item` on it unlocked: two listings, and the
other run's lock stranded on a live link for ever). And `aplicarPublicacao`
refuses any create onto a draft it holds no lock of, so a draft's `add_item` is
sent ONLY under its lock.

**The import adopts a draft only on evidence (K1-8)** — the other reader of the
same window, through the SAME two functions in `@delfrance/schemas`
(`janelaDaCriacaoIncertaShopee`, `criadoNaJanelaShopee`), placed there so
`../produtos/` never imports this folder. A draft is adopted only with an
attempt window AND `create_time` `dentro`; its adoption clears
`publicacaoEmCurso`, `criacaoIncertaDesde` (with `criacaoIncertaSku`) and
`falhaPublicacao` with the `item_id` (`CAMPOS_LIMPOS_NA_ADOCAO_SHOPEE`), so the listing
never reads `em-andamento` / `incerta` afterwards. A draft without evidence —
every legacy draft, every never-sent one — is never touched. Detail:
`../produtos/README.md`.

**`error_repeated_mtsku` (D15)** — "A similar product has already been
uploaded", on `add_item` and `update_item` — is a row of
`problemasPublicacao.ts`: `item_sku`, wire-only `anuncio-semelhante-existente`,
matched by the CODE alone in the table's SECOND slot, so whatever sentence rides
with it the code decides. The create classifier reads the same code, alone, as
`nao-criado`, and a test holds the two readings of one error together. The
problema carries Shopee's prose; our sentence (import it if it is this
produto's; a second listing must differ, or Shopee may treat it as spam) is the
CLI's (`FRASE_ANUNCIO_SEMELHANTE`), and the web's (#1911 P11,
`TEXTO_MOTIVO_ANUNCIO_SHOPEE`) says only that Shopee may treat it as a
duplicate — check Seller Centre before trying again; both keyed on the motivo.

Rule 7, the new writes: the pre-send SKU stamp, the `incerto` rewrite, the
zero-hit clear and the ENSURE adoption are token-guarded updates on the draft
(tier 1 — a foreign lock is never touched, a lost adoption re-derives); the mint
is a `create()` at a fresh id (tier 0); the import's adoption is
`update(…, {lastUpdateTime})` with no `...existente` spread (tier 1 — claimed
meanwhile ⇒ converge or fork, never a lost `item_id`). Still no multi-document
atomic write and no NEW index: the scan reads Shopee plus one
`resolverLinkPorItemId` per candidate that survives the SKU, window and
own-link filters — the `prodshopee (item_id, contaProdutoShopeeOuterRef)`
collection-group composite already declared in `firestore.indexes.json` — and
the import reads the produto's own link subcollection.

Three settle-live rows (never run by an agent; register **307**, **308** and
**310** below), none gating the build. **307 is a residual, not a fail-closed
case**: a listing Shopee's `get_item_list` shows only AFTER the 240 s wait is
invisible to the scan, which then reads "zero hits" and re-sends — the wait is
one constant, grown if the first BR measurement says so. **308 fails closed**: a
`create_time` Shopee does not populate reads `desconhecido` ⇒
`criacao-incerta-ambigua`, never a re-send.

### A first create never duplicates a listing the conta holds (#1911, P5b — Lucas, 2026-10-26)

Review finding F6 asked whether a FIRST create should refuse a padded or shared
SKU the way the kit arm does; Lucas answered **refuse + import**. So before a
`livre` draft's first `add_item` — still under its lock, after D15, after the
plan, immediately before the send (`aplicarPublicacao`) — the publish looks for
a listing of the conta with the SKU the planned body SENDS
(`criacaoIncerta.ts`, `verificarAnuncioExistenteShopee`):

- **The kit arm's scan, mirrored — ONE walk.** `../kits/localizarKitPorSku.ts`
  now hosts `localizarItensPorSku({kit})`: the kit scan is `kit: true`, this one
  `kit: false`; the walk underneath (`varrerListaDeItensShopee`) is the same one
  ENSURE rides. Un-narrowed `get_item_list` (NORMAL / UNLIST / REVIEWING /
  BANNED), the kit's 100-page ceiling, Shopee's own cursor; every row not
  EXPLICITLY tagged a kit is a candidate (a `null` tag is decided by its base
  row); one base-info batch; a hit is an ORDINARY listing
  (`ehKitDe(...) === false`, the import's reading) whose SKU folds equal under
  the import's fold (`skuDoItemShopee`: trim only — `' SKU-1 '` ≡ `'SKU-1'`,
  `'sku-1'` ≠ `'SKU-1'`); one `resolverLinkPorItemId` per hit. A native kit
  with the SKU is no hit, exactly as an ordinary listing is no hit for the kit
  scan.
- **The SKU looked up is the one the body sends** (`plano.item.criar.item_sku`,
  folded) — so a produto stored `' CAM-BR '` looks up `'CAM-BR'`, what Shopee
  will hold. A body with no SKU scans nothing (zero calls): there is nothing to
  compare, and a blank fold would hit every SKU-less listing.
- **Only where ENSURE did not already look this SKU up.** The reservation
  reports the fold ENSURE searched (`skuBuscadoNaReserva`, `null` when none
  was), and the publish skips this look-up ONLY when the body sends that very
  fold — an `incerta` draft whose SKU did not move (residual (xii)). A `livre`
  draft, an attested SKU-less one, and a SKU renamed between the reservation
  and `preparar` (which re-reads the produto) are all looked up on the body
  (batch-A review: the loser of that race must not skip the check). A
  republish never scans.

| what the scan found                                                                                                               | answer (a `ShopeePublishBlockedError`: nothing sent, the lock handed back unstamped)                                                                                                                                                                                                                                                                                         |
| --------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| a hit NO link of the conta holds                                                                                                  | `anuncio-existente-sem-vinculo` (`acao` `importar{itemIds}`): import it instead of creating a second one, then discard this draft. The sentence adds that the import binds it to THIS produto only when the stored SKU is exact (no padding) and unique                                                                                                                      |
| a hit linked to ANOTHER produto                                                                                                   | `anuncio-existente-de-outro-produto` (`acao` `importar{itemIds, vinculados}`, each with its produto): two produtos share the SKU — give one of them its own                                                                                                                                                                                                                  |
| a hit linked to THIS produto                                                                                                      | excluded: D15's second listing, which the reservation already refused (`CONTA_JA_TEM_ANUNCIO`) or the operator confirmed                                                                                                                                                                                                                                                     |
| the walk stopped early (100 pages, or a stuck cursor)                                                                             | `busca-de-anuncio-existente-incompleta` (no `acao`) — the kit's `busca-de-kit-incompleta`                                                                                                                                                                                                                                                                                    |
| a LISTED candidate came back with NO base row (left out of the batch, the batch "none exists" verdict, or gone between the reads) | `busca-de-anuncio-existente-incompleta` (no `acao`), naming the ids: "a Shopee não devolveu os dados de N anúncio(s) listado(s) … tente de novo; se persistir, confira esses anúncios no Seller Centre". Never "not a hit": without its base row nothing says it is not this SKU (batch-A review — the kit scan skipped it since step 19; the ONE loop now refuses for both) |
| the request deadline cut the walk (batch-A review)                                                                                | 409 `PUBLICACAO_EXPIRADA` (`ConflitoDeRascunhoShopeeError`, not a blocked refusal) — asked before every page and every base-info chunk; NO verdict on what was read (a hit included), the lock handed back, no record written. The kit arm has no such checkpoint                                                                                                            |
| a Shopee or Firestore failure                                                                                                     | propagates untouched (rule 6) — the kit arm's answer: never classified as an `add_item` outcome, never stamped                                                                                                                                                                                                                                                               |
| a complete walk, no hit (or only this produto's)                                                                                  | `add_item`                                                                                                                                                                                                                                                                                                                                                                   |

Both kinds of hit are reported at once, one problema per kind (the kit's
aggregated refusal). **None is attestable**: neither `confirmarSegundoAnuncio`
nor `confirmarCriacaoIncerta` overrides them — the exit is the import, or a SKU
of its own. The three motivos are produced ONLY in `criacaoIncerta.ts`, through
`MOTIVO_PUBLICACAO_BLOQUEADA` (`errosPublicacao.test.ts` and
`montagemAnuncio.test.ts` pin the file and the spelling); the web's copy is
P11's (`TEXTO_MOTIVO_ANUNCIO_SHOPEE`). The scan's calls count into
`chamadasShopee`. Writes: none — rule 7 has nothing to add. Cost and limits:
residual (xi).

### A draft is created, edited and discarded through the draft route (#1911, P4, D1/D2/D18)

The browser never writes `prodshopee` (D1): three POST routes —
`rascunho`, `rascunho/atualizar`, `rascunho/descartar` (CORS admits only
`GET, POST, OPTIONS`, hence sub-paths, the `importar-todos/{cancelar,status}`
shape) — all `PERM.integracao.write`, write a draft through ONE module,
`rascunho.ts`. **Zero Shopee calls** on every path: the leaf gate, the bands and
the brand are publish's (`montagemAnuncio.ts`), never the draft's. A fourth
route, `GET canais` (#1911 P15), is NOT a draft route: `PERM.integracao.read`,
one Shopee call and no write — the read the draft editor's logistics choice is
made from ("The `canais` route", under Logistics below). "Zero Shopee calls"
stays true of the three POST routes.

**The route owns four things and decides nothing else**: the caller check, the
JSON parse, the STRICT body parse (`corpo{Criar,Atualizar,Descartar}RascunhoShopeeSchema`
in `@delfrance/schemas`, `shopeeRascunho.ts` — an unknown key, `item_id`
included, is a 400, never dropped, so a web deployed before this app fails
loudly) and the CLOCK — one clock read per request, in the route, handed to
`rascunho.ts` as `nowMs`. No module in this folder reads a clock (the raw-text pin in
`statusAnuncio.test.ts`). Every answer body is built BY NAME, and its codes are
`CODIGO_RASCUNHO_SHOPEE`'s, the one vocabulary the web reads.

**Every value goes through `@delfrance/schemas`' ONE projection and its TWO
compares** (#1369): `camposDoRascunhoShopee` (absent ≡ `null`, verbatim — a
legacy `''` stays `''`); `mesmoValorDoRascunhoShopee`, the CONFLICT question
asked of a `base` (`undefined` ≡ `null`; `'Camiseta'` ≠ `'Camiseta '`, brand `0`
≠ `null`, `''` ≠ `null`; a brand pair by `brand_id` alone — the name follows the
id); and `mesmoValorGravadoDoRascunhoShopee`, the WRITE question asked by the
edit's "nothing to write" and the create retry — the same fold except that a
brand is its PAIR (`77`/`null` ≠ `77`/`'Acme'`), because every legacy draft
stores the id alone and re-picking the brand is how its name gets stored. The
web builds the `base` it sends from the same projection. A `base`
is parsed by the TOLERANT `baseRascunhoShopeeSchema` (what the operator SAW,
never normalised); only `patch` / `conteudo` go through the write whitelist.

`attributes` (P6, D9) is read through a DECODER: the projection
passes a stored list through `atributosShopee.ts`'s `lerAtributosArmazenadosShopee`
into the REQUEST shape (the import's READ shape and the legacy no-`value_id`
value read as the values publish sends; not a list ⇒ `null`; nothing usable ⇒
`[]`), and the compare is `valuesEqual` (`@delfrance/core/equality`): key order
EQUAL; a reordered list, `value_unit` absent vs `''`, `[]` vs `null` DISTINCT.
The write schema refuses the READ shape (a 400) and normalises to exactly what
the decoder reads back, so an identical second save writes nothing — and a
stored legacy list that reads EQUAL is never rewritten (D9: no migration).

`logistic_info` (#1911 P15) — the channel choice, `null` = «Automática» — is
read through the publisher's ONE stored-list reader, `lerLogisticaArmazenadaShopee`
(`@delfrance/schemas`, `shopeeLinkLeitura.ts`), and projected only when the
list is STAMPED (`logisticaGravadaPeloErpShopee`): each readable entry as
`{logistic_id, enabled, is_free}` (`enabled` is `false` only for a boolean
`false`; `is_free` a boolean, else `null`), stable-sorted by `logistic_id`,
duplicates kept. An unstamped list — every migrated one — projects `null`,
«Automática», which is what a publish does with it (the full pass, below);
a stamped non-list projects `null` and a stamped `[]` projects `[]`. The
compare is `valuesEqual`: keys in another order EQUAL, and through the
projection the same channels stored in another order, `'90003'` vs `90003`
and an unstamped list vs `null`; `enabled`, `is_free` (`true` / `false` /
`null`), one channel more and `[]` vs `null` DISTINCT, and a `base` sent in
another order is a conflict — only the projection sorts. The write whitelist
takes a STRICT list (`{logistic_id: a positive integer, enabled: a boolean,
is_free: a boolean}`, at most `MAX_CANAIS_LOGISTICA_RASCUNHO_SHOPEE` = 50
entries, unique ids, at least ONE `enabled: true`) and returns it sorted, or
`null`; `[]` and an all-off list answer the one sentence
`MSG_LOGISTICA_SEM_CANAL_LIGADO_RASCUNHO_SHOPEE`, a repeated id
`MSG_LOGISTICA_CANAL_REPETIDO_RASCUNHO_SHOPEE`.

- **create** — tier 0, `create()` at the CLIENT-generated 20-character id.
  404 when the conta is absent or not Shopee, or the produto is absent · 422
  `PRODUTO_INVALIDO {motivo}` for a variation child or a virtual kit
  (`MOTIVO_RASCUNHO_INVALIDO_SHOPEE` — deliberately not the dispatcher's
  persisted slugs) · 409 `CONTA_JA_TEM_ANUNCIO {vinculos}` (D15: a live listing
  or another draft of the conta, `vinculosQueExigemConfirmacaoShopee`, without
  `confirmarSegundoAnuncio: true`; a `removido` one is no reason; the draft's
  own id never counts) · on `ALREADY_EXISTS` the stored document decides: the
  same conta's draft holding exactly what THIS create would write ⇒ **200**
  `criado: false` (a double click, a lost first answer); other content ⇒ 409
  `CONFLITO {conflitos}` (K1-9); anything else ⇒ 409 `ID_EM_USO`. "Exactly" is
  every projected field of the would-be document, so a key the retry OMITS is
  the `null` (or, for the title, the produto's `nome`) it would write — never a
  wildcard: a retry that drops a brand the lost first create stored is a 409,
  not a 200 over a brand the tab believes cleared. (Rev. 2 §3 P4 said "the
  retry's `conteudo` keys"; this tightens it in K1-9's direction.) Logistics
  are never part of a create (D-13, #1911 P15): a `conteudo` naming
  `logistic_info` — a list or `null` — is a 400, and the create writes the link
  schema's `null` with NO stamp. So a retry over a list another tab has chosen
  since (stamped) is a 409 `CONFLITO` on `logistic_info`, while an unstamped
  legacy list, which projects `null` too, is still the same draft.
- **edit** — tier 3 + 1: the baseline compare, then `update(…, {lastUpdateTime})`,
  ≤ 3 re-derives. 404 `INEXISTENTE` (absent, or another conta's) · 409
  `JA_PUBLICADO` · 409 `EM_ANDAMENTO {aguardarMs}` (a live lock, its post-expiry
  grace included) · 409 `CATEGORIA_TRAVADA` (a patch that NAMES `category_id`
  while the reading is `incerta` — even with the stored value, and nothing
  beside it is written: the uncertain create may have used the stored one;
  DA-4 keys the lock on the patch, never on a value change) · 409
  `CONFLITO {conflitos}` (the stored projection ≠ `base` on a field
  `camposDaBaseDoRascunhoShopee` names — the PATCHED ones, plus `attributes`
  on a category change, or `category_id` beside an attributes-only patch,
  below; a third lost precondition answers `conflitos: []`). A patch naming
  `logistic_info` (#1911 P15) writes the list AND `logisticaGravadaEm` (the
  route's `nowMs`) in ONE object literal of that ONE update, a `null`
  («Automática») included — the fifth writer of the Logistics table below; a
  list equal to the stored projection (the same channels stored in another
  order included) writes neither. In `incerta` a logistics-only patch is
  written: only `category_id` locks.
- **discard** — tier 3 + 1: the baseline compare over the six form fields;
  an ABSENT `base.logistic_info` reads as `null` — «Automática», what every
  screen before the logistics editor showed (#1911 P16, D-LOG-10) — so a stale
  tab's five-key base is a 409 `CONFLITO` over a draft whose channels were
  chosen meanwhile, never a silent delete, and still discards an «Automática»
  one — then `delete({lastUpdateTime})`, ≤ 3 re-derives. 404 · 409
  `JA_PUBLICADO` · 409 `EM_ANDAMENTO` · 409 `CONFLITO` (stored ≠ `base`, K1-13: an edit made
  meanwhile is never discarded unseen) · 409 `CRIACAO_INCERTA` (`incerta`
  without `confirmarCriacaoIncerta: true`, K1-6: the draft is the only record
  of that attempt). Its sentence gives the three Seller-Centre cases the tab's
  «Descartar» dialog asks (P10): no listing, or one already linked in the ERP
  ⇒ confirm; one with NO link ⇒ keep the draft, give the listing the
  produto's SKU and import it, which normally adopts the draft — if it links
  the listing apart instead, confirm then (a SKU-less import makes another
  produto). The tab maps the code and never shows the sentence.

Answers: create **201** `{linkDocId, criado: true}` / **200** `{linkDocId,
criado: false}`; edit 200 `{linkDocId, gravados}` (`[]` = equal, NOTHING
written); discard 200 `{linkDocId, descartado: true, criacaoIncerta}`. A
refusal is `rascunho.ts`'s `RecusaDeRascunhoShopeeError` (an APP class, mapped
with `instanceof` BEFORE `isShopeeError`), its body built by
`corpoDaRecusaDeRascunhoShopee`: `error`, `code`, `linkDocId` and only the
detail key the code names — an absent key is "not applicable". The conta check
of a create throws `ShopeeContaNotConfiguredError` instead, so its 404 is
`shopeeErrorResponse`'s, like every conta-scoped route's. The 400 is the
route's own — Zod's rendering of the issues, paths and the schema's sentences,
never a value of the body — plus one of the module's: a create whose produto
has no usable name and no `item_name`.

Six rules a change must keep:

- **An edit never writes the lock.** An `incerta` lock survives every edit; only
  publish takes, claims and releases it (above).
- **The compare is over the fields the write touches** — the PATCHED ones, plus
  the `attributes` a category change clears — and, beside an attributes-only
  patch, the `category_id` the list was chosen in, which is compared and never
  written (#1911 P13 Q1, below); a field someone else edited that this request
  does not touch is not a conflict. On a discard it is over every field the
  `base` names (the six form fields, an absent `logistic_info` read as
  `null`), because a discard throws all of them away.
- **`marca` is ONE field over two stored keys**: written whole (`brand_id` +
  `original_brand_name`; `null` ⇒ both `null`; `0` ⇒ the name `null`), compared
  by `brand_id` only for a CONFLICT (a `base`), and as the PAIR for a WRITE (the
  patch, the create retry) — the same brand re-picked with its name over a
  stored id-only brand writes the name.
- **A `category_id` write clears a stored `attributes`** in the same update
  (they belong to the old category) and reports `attributes` in `gravados` —
  unless the patch NAMES `attributes` itself (the operator chose them for the
  new category; an unchanged list is then kept, never wiped). ⚠️ **Only what
  the operator SAW is cleared (K1-12, P6):** beside such a patch the body
  REQUIRES `base.attributes` (else 400
  `MSG_BASE_SEM_ATRIBUTOS_NA_TROCA_DE_CATEGORIA_RASCUNHO_SHOPEE`) and the
  baseline compares it first, so an attribute save another operator landed
  meanwhile answers 409 `CONFLITO` naming `attributes` with nothing written.
  ⚠️ **And the mirror (#1911 P14b, P13 Q1): a list lands only on the category
  it was chosen in.** A patch naming `attributes` without `category_id` REQUIRES
  `base.category_id` (else 400
  `MSG_BASE_SEM_CATEGORIA_NOS_ATRIBUTOS_RASCUNHO_SHOPEE`), and the baseline
  compares it, so a category another operator moved meanwhile answers 409
  `CONFLITO` naming `category_id`, nothing written; the category is never
  written by that patch, and the `incerta` lock keys on the patch, so this compare
  is no category write. The two extras never meet: a patch naming both fields
  needs neither. Deploy `apps/shopee` BEFORE `apps/web`, and roll them back
  together: this route answers a tab older than the rule with that 400 on every
  attribute save, and an older route answers a newer tab (whose base names the
  category) with the generic `MSG_BASE_DIFERENTE_DO_PATCH_RASCUNHO_SHOPEE` 400 —
  loud, and the typed list stays in the tab.
- **The list and its stamp ride ONE literal of ONE update, under the patch's
  own condition (#1911 P15).** `escritaDoCampo`'s `logistic_info` arm returns
  `{logistic_info, logisticaGravadaEm}` together, and it runs only when the
  list is written, so a title-only edit writes neither key and no edit writes
  one without the other. `logisticaProveniencia.test.ts` reads that shape off
  the syntax tree: a stamp spread in by the caller, a shorthand, a later
  assignment or a computed key reds it.
- **The discard is this app's ONE `prodshopee` delete**, of a draft only, so
  `../produtos/links.ts`'s "never delete" gains exactly this exception. A publish
  whose create lands after the discard does not resurrect the draft: its
  write-back #1 `add`s a fresh link (the claim, above).

`rascunho.firestore.test.ts` runs the three real preconditions — `create()`'s
`ALREADY_EXISTS`, a stale `update(…, {lastUpdateTime})` and a stale
`delete({lastUpdateTime})` — on the emulator in `CI gate (shopee)`, so the
FakeDb double is never their only witness. It seeds DRAFTS only (the link
trigger's fast path answers zero reads and zero writes for a non-vivo
transition) on its own contas, `int-rasc-1` and `int-rasc-2` (never the round
trips' `int-1`…`int-4`), and never writes `integracao/{id}` (the create's conta
read is injected); every vivo case stays on FakeDb. `ID_EM_USO` is proved with
ANOTHER CONTA's draft at the id — a draft id is per produto subcollection, so
the same id under another produto is a different document and creates (201).

### `attribute_list`: ONE decoder and ONE validator, shared with the draft (#1911, P6, D9)

`atributosParaPublicar` decides nothing about attributes: it composes
`@delfrance/schemas`' `atributosShopee.ts` — `lerAtributosArmazenadosShopee` →
`atributosParaEnvioShopee` for the list, and the `obrigatorio-ausente` rows
of `validarAtributosShopee` for the missing names — the same module the draft
route projects with and the web's draft editor renders with (#1369). A
raw-text pin in `montagemAnuncio.test.ts` reds if `montagemAnuncio.ts` reads an
attribute value itself, names the legacy origin or converts a date itself. Its
signature is unchanged, because `publicarAnuncioCli.ts`'s dry run calls it too.

- **Three stored shapes, one request shape.** Write-back #1's REQUEST shape
  (`publicarAnuncio.ts` stores the `attribute_list` AS SENT, whenever a
  non-empty one is sent; the read-back, write-back #2, never touches
  `attributes`), the product import's READ shape and the legacy value with no
  `value_id` all decode to the request shape — `attribute_id` plus an
  `attribute_value_list` of `{value_id, original_value_name?, value_unit?}` —
  in stored order; the first entry of a repeated id that carries a usable value
  wins. An entry with no usable value is dropped, never sent empty (Shopee
  reads an empty list as a deletion).
- ⚠️ **A legacy custom value stored WITHOUT `value_id` is SENT** as
  `{value_id: 0, original_value_name}` (Lucas, #1911 Round 3 Q1 — the legacy app
  sent it too); a blank name is still dropped. Before #1911 it was dropped in
  silence, which on a mandatory attribute read only as "missing". A refusal of
  it is named by Shopee and routable to the attribute editor.
- **The mandatory check walks the tree by the values CHOSEN.** A root is named
  `name ?? '#<id>'` as before; new in #1911, a mandatory CHILD that a chosen
  value unlocks is checked too, named `"<filho> (em <pai>: <valor>)"` and listed
  right after its root. The child of an unchosen value is invisible and never
  missing; a mandatory root repeated in the tree is named once.
- **Every other finding of the validator reaches Shopee** — a custom value on a
  list-only attribute, a value outside the list, too many values, a unit, a
  value type, an orphan or another category's attribute: the editor shows them,
  publish refuses none of them and SENDS what is stored (a read-form date
  converted, below). ⚠️ **Q-DB3 stays as it was (#1911 batch C, D-7): the
  publisher still refuses only `obrigatorio-ausente`, and the editor never
  AUTHORS a value the validator flags** — it CARRIES a stored one untouched and
  shows the finding on its row; Shopee names a refusal of it, and the refusal
  routes back to the draft's «Atributos» section. Dropping invisible attributes
  (an unchosen parent's child, another category's) is the web draft EDITOR's
  job (below). The draft route (`rascunho.ts`) makes zero Shopee calls and has
  no tree, so it writes the patch's request-shape list as received, and
  publish sends what is stored.
- **The editor's save rule (#1911 P13).** The draft form's «Atributos» section
  renders the tree of the category the draft is EDITED to; its pure model is
  `apps/web/lib/shopee/atributosRascunho.ts`, and every edit becomes the list
  the draft saves through the existing P4/P6 routes:
  - **The visible filter, by id.** It keeps exactly the attribute ids
    `atributosParaGravarShopee` answers for the candidate list, with the
    operator's OWN value objects — the decoder trims, so re-encoding on every
    keystroke would eat the space being typed; the write schema trims when the
    save is planned. A changed parent value therefore drops the now-hidden
    children's values, and a stored orphan goes with the first attribute edit;
    on a `truncated` tree the hidden stored attributes are kept — except an
    `attribute_id` no write accepts (not a positive integer): no cut explains
    it, so the validator lists it `fora-da-categoria` there too and the save
    drops it.
  - **Base-relative order.** Attributes the held draft stores keep its order,
    and new ones follow in walk order; inside an attribute, values the held
    draft stores keep their slot (a list value by `value_id`, a custom one by
    the decoder's reading: the name trimmed, the unit exact) and new ones follow
    in edit order. So pick → unpick → re-pick, or remove → re-add, comes back
    byte-equal and reads clean; the dirty question stays the positional WRITE
    question. A re-picked list value reuses the STORED object, so an import's
    `{value_id, value_unit}` survives.
  - **Staged removal** (`apps/web` rule 7). Opening a draft removes nothing:
    stored attributes the walk hides are LISTED («Gravados, mas sem lugar nesta
    categoria», with «Marcar para remover»); on a `truncated` tree they are
    kept and not listed (only an id no write accepts is). Every attribute of
    the held draft that the edited list lacks, and every stored value a
    MULTIPLE attribute dropped, is listed «Serão removidos ao salvar». A single
    attribute's replaced value is an edit its row shows, not a removal.
    «Desfazer alterações» undoes the list. Nothing leaves the store before
    «Salvar rascunho» — a category change included: its save names the list
    filled for the new category (below), so the route never clears it.
  - **Decimals with a comma.** A typed decimal (`input_validation_type` 3) is
    shown and typed with a comma and stored with a dot, through
    `decimalShopeeDaTela` / `decimalShopeeParaTela` (`@delfrance/schemas`) —
    lexical, every digit kept: `1,50` stores `1.50`, never `1.5` (#1372). A dot,
    a thousands separator or a unit in the text is a BLOCKING typing in a
    single-value input (`texto`, `lista-ou-texto`'s «Outro valor»): a pt-BR
    `1.500` is fifteen hundred, D-9. So is any typed value the validator would
    flag on that attribute. «Salvar rascunho» stays closed and the stored value
    stands. A multi-value composer (`textos-multiplos`,
    `lista-multipla-ou-texto`) REFUSES the same value instead: «Adicionar» stays
    disabled and nothing is added. Its un-added text is not work, so it never
    holds the save.
  - **A forced, verbatim unit.** On a `format_type` 2 attribute the unit is
    picked from that attribute's own `attribute_unit_list`, in Shopee's order and
    case (`ML` and `ml` are two units, D-10), and never defaulted: a typed
    number with no unit blocks a single-value input and disables a composer's
    «Adicionar» («Escolha a unidade.»). A stored unit outside the list shows as
    `unidade-invalida` on its row, never case-folded.
  - **The category carries the list.** A category change empties the edited
    list and its typings (they belong to the old category), and putting the
    HELD category back restores the stored list. Over stored attributes the
    patch then carries `attributes: null` beside `category_id`, and its `base`
    names both (K1-12). A list filled again for the new category ALWAYS goes in
    that patch, even one equal to the stored list — left out, the route's K1-12
    clear would write `null` over it. The tie runs both ways: a list belongs to
    the category whose tree built it. The same tab drops an edit computed on
    another category's tree, and a save of an edited list proves the category
    it was built on: when another writer moved the category, the tab sends
    nothing and opens the conflict modal with «Categoria». Since #1911 P14b
    (P13 Q1) the route refuses it too, because an attributes-only patch's `base`
    names the category (above): a category write that lands between the tab's
    last snapshot and its request — which the tab cannot see — is a 409
    `CONFLITO` naming `category_id`, nothing written. The tab's own check stays:
    it spares a request the route would refuse with the same row.
  - **The conflict path is the P4/P6 one:** tier 3 (the `base` the operator
    loaded) plus tier 1 (`update(…, {lastUpdateTime})`). A concurrent attribute
    save is a 409 `rascunhoConflito` row `attributes`, and «Salvar mesmo assim»
    rebases it. The rebase never reads `attributes` as untouched while the
    operator's category change survives it or a blocking typing is held, so it
    never takes another tab's list unseen — nor `category_id` while the list is
    edited, so it never moves the list onto another writer's category unseen.
    A create retry compares the stored list against what the create SENT, and
    shows a «Categoria» row only when the stored category is no longer the one
    it sent (the re-send would then write it): an attributes-only re-send only
    compares the category (#1911 P14b).
  - **«Publicar» waits on the tree.** A valid category whose tree is not read
    yet (or failed) holds «Publicar» (`atributos-desconhecidos`), since a
    missing mandatory attribute would otherwise be invisible to the gate. A
    MANDATORY attribute the ERP cannot edit (a date, a search-only list, a list
    Shopee sent no values for) blocks through the existing `atributo-obrigatorio`
    pendência while it holds no value (`obrigatorio-ausente`), and then its row
    names the Seller-Centre exit; a stored value is carried and published
    (D-7). An OPTIONAL one does not block (D-8). Registers 314–316 below are
    this editor's open questions.
- ⚠️ **A DATE stored in the READ form goes out in the WRITE form.** Guide 209
  §2.3 documents the write as a Unix timestamp in `original_value_name` and the
  read as `MM/YYYY` / `DD/MM/YYYY`; the product import stores the read
  verbatim, so an imported listing would otherwise send `06/2021` on every
  republish. `atributosParaEnvioShopee` converts a custom value whose tree node
  (anywhere in the tree) has `inputValidationType` 4 and whose name reads as a
  real read-form date, through `timestampDeDataShopee`. A timestamp is never
  re-encoded; an attribute the tree does not hold, another validation type and
  a text that is no real date (`31/06/2021`) go out as stored. The INSTANT —
  12:00 UTC, in SECONDS — is UNVERIFIED until the BR captures 1–3 (Q-DB2) and
  lives in ONE place in the shared module (`HORA_UTC_DA_DATA_SHOPEE` and the two
  functions beside it), so a capture amends one constant, not a caller.
  Write-back #1 stores what was sent, so the converted form reaches storage.

### The update sequence: full lists, and `item_status` is never sent

`update_item` is a **field-wise merge and a list-wise replace**, so every list
goes out whole: `attribute_list`, `image.image_id_list`, `logistic_info`. The
update body carries **no** `item_status`, `original_price`, `seller_stock` or
`pre_order` — status is the lifecycle's business (and comes from a read, never
from a request), price and stock are steps 13 and 12.

Keys whose value is unknown are **ABSENT**, never `''` and never `null`. That is
why `gtin_code` is omitted rather than sent as `'00'`: `update_item` is
field-wise, so a placeholder would OVERWRITE a GTIN the operator set in Seller
Centre. `sem-gtin` still fires when the category's
`gtin_limit.gtin_validation_rule` is `Mandatory`. Same rule for `brand`,
`dimension`, `item_sku`, `attribute_list` and `tax_info` — `'tax_info' in body`
is `false` under the omit arm, pinned by a test, because a key present holding
`undefined` is invisible to a structural comparison.

### `model_list` is built from a FRESH read; a model with no ERP child is KEPT

Every `update_tier_variation.model_list` is derived from a `get_model_list` read
taken **inside** `aplicar` — never from the stored child links and never from
the plan. The plan's own `modelos` field is reconciled against `viva: null` and
is therefore PROVISIONAL; `aplicarModelos` re-runs both pure mappers from
`plano.modelosEntrada` against its own fresh tree, and a test pins that it reads
`plano.modelos` nowhere. An omitted model is a DELETED model at Shopee (the #831
shape one channel over), so a model whose `model_id` binds no ERP child is
carried in `modelosSemFilho` and kept in the list, and its tier option keeps its
position in the union. **No link document is deleted on any publish path** —
the one `prodshopee` delete in this app is a DRAFT's discard (above).

A live model whose `model_id` is `0` is in neither counter and in no list: `0` is
Shopee's "this item has no variation" sentinel and a link carrying it would bind
any line of any listing. It is counted in `ignorados` and logged.

⚠️ **O2 (probe-measured, up to 21).** Both tier pages carry BOTH bounds for
options per tier, 20 and 50. A raw signed `update_tier_variation` with **21
options in one tier was ACCEPTED**, so the 20 is stale. `SHOPEE_TIER_MAX_OPTIONS`
is **100** since 2026-12-23, from Shopee's Malaysian seller page and NOT from a
measurement: at 50, a one-axis listing of 51 to 100 variations was refused by its
options whatever the model bound said. `opcoes-demais` fires above it. Two tests
pin the literal (`tiersPublicacao.test.ts` and the package's own bound guard).

### More than 50 variations: 50 per CALL, 100 per ITEM

Two bounds, and until 2026-12-23 one constant held both, so every publish and
every update of a listing past 50 was refused before the first call.

- **Per call: 50, DOCUMENTED** on `init_tier_variation`, `add_model` and
  `update_model` (`SHOPEE_MODEL_MAX_PER_CALL`).
- **Per item: 100, NOT documented for BR** (`SHOPEE_MODEL_MAX_PER_ITEM`). The API
  docs say 50; Shopee's own seller pages for Malaysia (article 695) and Singapore
  (article 14234) say 100, and live BR listings hold 75 to 100. Register 334.

`emPartesDeModelos` is the ONE cut, read by the plan's step list and by the leg:

| arm                       | calls                                                                                                                                                                                                    |
| ------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| create, or a depth change | `init_tier_variation` with ALL the options and 50 models → `get_model_list` + links → `add_model` with the rest → `get_model_list` + links                                                               |
| update                    | `update_tier_variation` with the FULL list (never cut: a part would drop the others) → `add_model` per 50 new, a `get_model_list` + links between two → `update_model` per 50 → `get_model_list` + links |

Between two parts the leg binds what Shopee just confirmed: it re-points and
mints, and does NOT sync, because that reading is half a listing and a sync would
mark the other half absent. So a failure between two calls leaves the first 50
bound (etapa `add_model`), and the next publish is an update that finds them live
and creates only the missing ones. ⚠️ A CREATE that failed there stays UNLIST
(`pausado`), and the resume is a plain update, which never lists: the operator
re-activates it. ⚠️ On a depth change of a LIVE listing the init has already
dropped every old model, so until the resume the listing sells only the first 50.

A listing keeps the live models no child binds, so OUR children alone do not give
the total. `problemaDoTetoDeModelos` counts both against the fresh reading and
refuses past 100 before any tier write — otherwise the first part would land and
the second would be refused.

`mesmoModelo`'s three rungs are HIT tests, not vetoes — a stored non-zero
`model_id` that does not match the live one still falls through to the sku and
the tier-index rungs, which is what recovers a child whose id an earlier
`init_tier_variation` invalidated. Its PAIR and NEAR-MISS are named in the test
titles and in the docblock (rung 1 dominates; rung 2 is exact, empty-skip and
order-sensitive).

### A grupo's tier: its binding entry, or a CUSTOM tier (#1911, D12)

Which `linksVariacoesShopee` element is a grupo's entry for the pair (conta,
LEAF category) is decided in ONE place: `resolverEntradaShopeeDoGrupo` and its
predicate `ehEntradaShopeeDaChave`, in `@delfrance/schemas`
(`produto/collection/shopeeLinkVariacoes.ts`). The import's merge
(`../produtos/taxonomiaShopeeCore.ts`) reads the same key, and so does the
binding editor: bindings are authored on `/variacoes/[id]`, tab Shopee (#1911
P14). Before #1911 the two
spelled it twice and disagreed (the #1369 shape): the publisher folded the
stored conta to its last path segment while the import compared it byte-exact,
so a stored `documents/integracao/<id>` bound for the publisher and was twinned
by the import. The key folds only the STORED conta, through `idDoRef`:
`documents/integracao/int-1` ≡ `int-1`, `int-12` ≠ `int-1` in both directions,
and the category is compared exactly.

The resolver has three answers, and `montarTiers` authors one tier from each:

- `armazenada` — the FIRST element that parses and names the pair. The tier is
  built from it, as before #1911. An unreadable element BEFORE it does not hide
  it.
- `ilegivel` — no element naming the pair parses, but one the strict schema
  refuses names it on its raw fields. That is the operator's binding, stored
  broken. It refuses `variacao-sem-vinculo` ("existe mas não pôde ser lido —
  corrija-o em Variações") and NEVER falls back to a custom tier, which would
  silently swap a STANDARD variation for a custom one.
- `personalizada-implicita` — nothing names the pair. The tier is CUSTOM:
  `variation_id: 0`, `variation_name` = `grupo.nome`, and one option per used
  variante, `{0, variante.nome}` — both names through the NAME fold below. The
  50-option cap (O2, above) is unchanged.
  Outside Fashion every Shopee tier is custom, so this is the common case.
  Before #1911 it refused `variacao-sem-vinculo`, which is why the order test in
  `planoPublicacao.test.ts` was inverted ON PURPOSE.

⚠️ **Settle-live (Q3, register 309 below).** Whether Shopee BR accepts a custom
tier in a standardised (Fashion) leaf has not been measured. A refusal arrives
as a Shopee rejection, read by `problemasPublicacao.ts` like any other; the fix
is a STANDARD binding authored on `/variacoes` (#1911's binding editor).

**The NAME fold (#1911 batch-A).** Every tier and option name `montarTiers`
SENDS (`variation_name`, `variation_option_name` — the create, the init and the
update) and both sides of every name it PAIRS go through `nomeDeTierShopee`
(defined in `@delfrance/schemas`, `produto/collection/shopeeLinkVariacoes.ts`,
since #1911 P14b, and re-exported by `../produtos/taxonomiaShopeeCore.ts`), the
same fold `tiersDoItem` reads the live tree with: the ENDS trimmed (an NBSP too),
nothing else. So the string
sent, read back and compared is one. EQUAL: `'Cor '` ≡ `' Cor'` ≡ `'Cor'`,
`'Azul '` ≡ `'Azul'`. DISTINCT: case (`'Cor'` ≠ `'cor'`) and inner whitespace
(`'Azul Claro'` ≠ `'Azul  Claro'`). Before it, the reader trimmed while the
publisher sent and compared `grupo.nome` / `variante.nome` verbatim: a grupo
`'Cor '` was refused on every update of the listing its own create had made,
and a variante `'Azul '` never re-paired with the option it had created — the
live option was kept as a model-less orphan and a twin appended, on every
republish. The fold runs in the pure module, not the publisher's projection,
because `GrupoParaTier` is built by the plan, the model leg and the tests alike.
The option duplicate check keys on the folded name, so `'Azul'` and `'Azul '` in
one grupo refuse `combinacao-duplicada`. The import tries exact ERP names first,
then trims the stored names when matching grupos and variantes, including the
variante spelling swaps (#2046). The custom option merge also tries an exact
name first, then compares usable names after trimming both. It keeps the stored
spelling. The binding editor uses the same function (#1911 P14b) to store a new
custom option row («Personalizada: «{variante}»») with the name this module sends.
A standard name is stored as Shopee's tree gives it.

**The name BANDS (#1911 batch-A).** `get_item_limit`'s
`tier_variation_name_length_limit` / `tier_variation_option_length_limit`
reach `montarTiers` (`bandaNomeDoTier` / `bandaNomeDaOpcao`). Every name the
publish AUTHORS — a custom `variation_name` no live tier holds, a custom option
name no live option of its tier holds — is checked with `textoNaFaixaShopee`
(the `item_name` check's function), measured AS SENT, and refused
`opcoes-demais` (the motivo Shopee's own `error_tier_*_too_long` maps to),
never truncated. On a CREATE the plan runs this, so the publish stops at
`[fotos]` BEFORE `add_item` — Shopee's own refusal arrives only at
`init_tier_variation`, after the listing exists, leaving it linked, UNLIST and
model-less. On an UPDATE the plan withholds the two bands (it holds no live
tree, so it cannot tell a name the listing already has from a new one) and the
model leg checks the new names against the fresh reading. A name the listing
already holds is never checked: Shopee accepted it, and refusing would block
every republish. A blank name is refused on both paths and whatever the band,
since our client's `assertTextoNaoVazio` would refuse it only after the create.
A `null` band checks no length — the behaviour before the review.

**The re-code refusal (Q2, #2043).** A custom tier has no identity but its NAME.
On an update it pairs with a live CUSTOM tier only when the names are equal
through the NAME fold above. A STANDARD live tier is claimed only
by a stored entry carrying its `variation_id`. An unpaired grupo used to be
rebuilt from the ERP alone while every live model kept its old `tier_index`, so
each model silently pointed at ANOTHER option, with the wrong stock and price
per variant and nothing to detect it afterwards. Now, when the model leg will
rewrite the tiers IN PLACE, ANY grupo that pairs with no live tier is refused
`variacao-sem-vinculo`, whatever its `variation_id`. "In place" is
`reconciliarModelos`'s own predicate, shared and not copied
(`reconstroiAEstrutura`): some live model has a `model_id > 0` and the live
depth equals ours. It fires on the first live reading, before `update_item`, and
is stamped. Neither of these is refused: a depth change
(1→2, 2→1), and a listing with no addressable model. Both are
`init_tier_variation`, which re-creates every model, so nothing can be re-coded;
an unpaired grupo's live options are replaced there, because the tier is
re-authored from the ERP. The refusal carries one of THREE sentences, each naming
only the exit that works (#1911 P14b: P14 Q3(a), P14a open point 5 and Q5).
`fraseDoTierSemPar` picks it by the grupo's ENTRY first, then by the readable
live tiers no grupo claimed:

- **S1** — a CUSTOM grupo (the implicit fallback, or a STORED `variation_id: 0`
  entry) while a live CUSTOM tier is left unclaimed and no unclaimed STANDARD tier
  is named like the grupo, or while no live tier is readable at all: "O tier "{G}" não casa pelo nome com nenhum tier do anúncio
  (grupo renomeado, ou anúncio exportado pelo app antigo) — republicar
  reescreveria as opções. Ajuste o nome do grupo em Variações, ou o do tier no
  Seller Centre, para que os dois fiquem iguais." Only a rename exits (the
  grupo's, or the tier's in Seller Centre): the pairing reads `grupo.nome` and the
  live name, and an import changes neither, because its grupo patch never names
  `nome` and an existing child's `variacoesUid` is fill-only, so `lerGrupos` keeps
  reading the same grupo. So S1 never says «Importe». The import writes stored
  `0` entries, and the legacy export named its custom tiers by `tipo` (`Cor`,
  `Tamanho`), so a migrated listing whose grupo is named otherwise hits S1 on its
  first republish and exits only by a rename. In a MIX of unclaimed custom and
  standard live tiers, a grupo already named like an unclaimed STANDARD tier
  (through `nomeDeTierShopee`: the ends trimmed, case and inner whitespace kept)
  gets S2 naming that tier's variation, because its name already matches and only
  a binding pairs it; every other unpaired custom grupo gets S1. S1 can never make
  a grupo claim a standard tier, but it does not name the tier to match, so a
  rename toward the wrong unclaimed custom tier is still possible.
- **S2** — a CUSTOM grupo while EVERY readable live tier no grupo claimed is
  STANDARD (and there is at least one): "Para esta conta e a categoria
  {categoria}, o grupo "{G}" não tem vínculo com a variação padronizada {ids}, que
  o anúncio usa — republicar reescreveria as opções. Vincule o grupo a essa
  variação nessa categoria em Variações (aba Shopee), ou importe o anúncio."
  (`{ids}` = those variations, once each, joined by « ou »). No rename can make a
  custom grupo claim a standard tier, so the first exit is a binding with that
  variation for THIS conta and category. This is what a grupo gets once the
  binding editor removed its standard entry (P14 Q3(a)), and the sentence names the
  conta and the category because the grupo may hold that variation for another
  category. The editor warns when such a removal is staged and no entry of the same
  key with the same variation remains (P14 Q3(b): «Um anúncio publicado nesta
  categoria que use a variação {id} será recusado ao republicar até que este
  vínculo seja recriado.»). The second exit, the import, heals a stored `0` or an
  absent entry, but only when its grupo cascade lands on this grupo (with a
  `shopee-<id>` grupo in the memo it lands there, and this grupo stays refused)
  and the used variantes are named like the live options: otherwise it mints `shopee-<id>`
  variantes in the grupo, and the next republish refuses the child's own variante
  instead (the per-variante sentence below). Pinned in `tiersPublicacao.test.ts`
  (Q2, and the P14b describes).
- **S3** — a STANDARD grupo (#2043): a stored entry whose non-zero
  `variation_id` no live tier carries, or whose tier another grupo storing the
  same id already claimed (a live tier pairs with ONE grupo, the first in
  `grupos`; a second one is refused, and there the sentence's «nenhum tier» reads
  false, which is accepted because it fails closed and the text is the spec's):
  "O vínculo do grupo "{G}" usa a variação padronizada {id}, que nenhum tier do
  anúncio tem — republicar reescreveria as opções. Corrija o vínculo em Variações
  (aba Shopee): troque-o pela variação que o anúncio usa ou remova-o." The ENTRY
  decides, never the live tier: a standard entry gets S3 whatever the live tiers
  are. Never "Importe": the import's merge never overwrites a non-zero stored
  `variation_id` (`../produtos/taxonomiaShopeeCore.ts`,
  `fundirLinksVariacoesShopee`) and, beside another stored variation, appends
  nothing to it (#2108 point 8), so a re-import cannot clear it. Such an entry is
  import-written (the live tier was later recreated in Seller Centre under
  another standard variation, or as a custom tier with another name),
  legacy-authored (the Flutter form wrote this array in the migrated corpus and
  let the operator pick the standard `variation_id`), or re-bound on purpose in
  the binding editor. The two exits are that editor's, on `/variacoes/[id]`, tab
  Shopee. SWAP, when the listing's tier is a STANDARD variation the editor offers
  (one whose tree has options): remove the entry and add one for the same conta
  and category with that variation, in one save (it never changes a stored
  entry's variation in place). Or REMOVE it, after which the next republish
  answers S1 or S2 by the live tier. The editor authors standard entries only, so
  a live CUSTOM tier or an option-less standard variation has no entry it can
  add. Facing a live CUSTOM tier this refusal fires only when the names already
  differ (a custom live tier pairs by name whatever the grupo stores): remove the
  entry AND make the names match, by renaming the grupo or the tier in Seller
  Centre. Removing it alone turns this refusal into S1, and renaming while keeping
  the standard entry pairs the grupo by name and still sends the stored standard
  `variation_id` over a custom tier. Facing an option-less standard tier, remove
  the entry: the grupo then gets S2, and of S2's two exits only the import applies,
  since the editor cannot add that variation. A tier another grupo already claimed
  is fixed on whichever grupo holds the wrong binding.

Until then each refusal fails closed, stamped, before `update_item`. Without it,
the rebuild authored only the options a child uses, so a live model with no child
kept a `tier_index` that now named another option (or pointed past the list), a
child with no stored `model_id` and no SKU bound by its NEW coordinate (the
synthetic pass) and could take over another variant's model, and in a two-level
listing the unpaired tier was appended LAST, reading every child-less model
across swapped axes.

**The per-variante refusal names its exits (#1911 P14b, Lucas §5-7).** A grupo
whose STANDARD entry binds no option to a variante a child uses is refused
`variacao-sem-vinculo` on `standardise_tier_variation`: "A variante "{v}" do grupo
"{g}" não está vinculada a nenhuma opção da variação padronizada {id}. Corrija o
vínculo em Variações (aba Shopee): vincule a variante a uma opção dessa variação,
troque o vínculo por outra variação ou remova-o." `montarTiers` decides it, and the
plan runs `montarTiers` with no live tree, so a create and every republish meet it
before any listing write. Since the import stopped appending another variation's
rows (#2108 point 8, below), it is the first refusal a grupo bound to one
variation meets on a listing of another. The three exits are the binding
editor's. On a republish only one of them gets past the model leg too, and the
listing's variation decides which: when the listing's tier IS the bound variation
(a new variante added in the ERP), only binding the variante works, while a swap
or a removal passes the plan and is refused on the live reading, before `update_item`
(S3 or S2; the editor's Q3(b) warning fires on both when staged); when the listing
uses another variation, only the swap works. On a create all three work. A
listing whose live tier is CUSTOM and pairs with the grupo by name (the Q1 bullet
below) is neither: there binding works only for a variante named exactly like its
live option, one named otherwise meets the Q1 refusal once bound, and a swap
keeps the entry standard, so it meets this refusal or Q1 again. Only a removal
gets past: the grupo then reads as an implicit custom entry, and the append moves
a child's model unrefused (P14a open point 6's class). Pinned in
`tiersPublicacao.test.ts`'s #2043 describe.

- A grupo `'Cor '` facing a live `'Cor'` PAIRS (the NAME fold); `'cor'` or
  `'C or'` does not, and is refused like any renamed grupo. The batch-A review
  inverted the old `'Cor '` ≠ `'Cor'` near-miss on purpose: the reader trims, so
  a byte-exact pairing could never match a padded name.
- Addressable live models with NO readable tier (both trees absent, every tier
  nameless and dropped by `tiersDoItem`, or only `standardise_tier_variation`
  present, since `tiersDoItem` iterates `tier_variation`) leave nothing to pair
  with. The live depth still comes from the models' `tier_index` (from the tree
  length only when every `tier_index` is empty). At OUR depth, or when no depth can
  be read at all, the leg would update in place and ANY grupo is refused, custom or
  standard; at any other depth it is `init_tier_variation`, so nothing is refused.
  No committed capture shows these shapes, or trees of different lengths
  (`types.ts` tolerates every combination). Every committed body with models carries
  both trees at equal length. In the standard-tree-only and length-mismatch shapes
  a stored standard grupo gets S3 although its id may be live on the wire: it
  fails closed, but the sentence can be inaccurate. In the length-mismatch shape a
  stored standard grupo NAMED like the tier pairs with it instead (every tier
  reads custom there), and each append gets the Q1 refusal (below), whose «tier
  personalizado» can be inaccurate the same way; it fails closed too (the
  «comprimentos diferentes» pin of «formas sem medida na fiação»).
- A grupo whose STORED entry is STANDARD and does not pair is refused like a
  custom one (#2043, the batch-A review's known item 2): stored 88 against a
  live 77 at the same depth with addressable models is refused with no tier and
  no model (`tiersPublicacao.test.ts` (2c-bis), and end to end in
  `tiersPublicacao.republicar.test.ts`: before `update_item`, stamped, with
  nothing sent); 77 against 77 pairs; 88 with a depth change or with
  no addressable model is `init`.
- ⚠️ Not covered (flagged, not probed): a live CUSTOM tier is claimed by NAME
  alone, whatever the grupo's entry says, so a grupo with a stored STANDARD
  entry pairs with a live custom tier of the same name and is sent in place
  under that standard `variation_id`, over live options that all have id `0`.
  Positions are kept only for the variantes named exactly like their live option
  (through `nomeDeTierShopee`), or bound to it by an id-`0` row of the entry; the
  local outcome is pinned in (2c-bis), and Shopee's acceptance of that body stays
  unmeasured. The inverse (a stored custom entry against a live standard tier) is
  refused and pinned. Since #2108 point 8 the import no longer appends that live
  custom tier's rows to the stored standard entry (below), so the grupo's used
  variantes need rows of their own there: each one without is refused per
  variante (above), at the plan.
- **Refused: every APPEND into that pairing (#1911 P14b, Q1 — Lucas,
  2026-11-11).** A used variante that holds a row of the standard entry but that
  no live option claims — named otherwise than its live option (tied to it by the
  import's rung 3, a gender-vowel or space/hyphen swap, or renamed in the ERP
  after the import), or left behind by a Seller Centre rename of the custom option
  that made a stored id-`0` row's name stale (P14a open point 6, below), whether
  the row's id is non-zero or an id-`0` row named like no live option — would be
  APPENDED inside the custom tier under the row's id, and `reconciliarModelos`
  would move its child's model onto the appended option, leaving the old one with
  no model (before #2108 point 8 the import's id-`0` rows held the live
  position). When the model leg rewrites in place, each such
  variante is refused `variacao-sem-vinculo` on `standardise_tier_variation`, one
  problema per variante, and never appended: "A variante "{v}" do grupo "{g}" não
  casa pelo nome com nenhuma opção do tier personalizado "{tier}" do anúncio, e o
  vínculo do grupo usa a variação padronizada {id} — republicar acrescentaria uma
  opção e moveria o modelo. Renomeie a variante em Variações para o nome da opção
  do anúncio, ou mova as variações deste anúncio para outro grupo." `{tier}` is
  the live tier's name as read (already through `nomeDeTierShopee`); `{v}` and
  `{g}` are the ERP names as stored, like every sibling sentence. The exits:
  rename the variante to its live option's name (the name fold then claims it and
  the position is kept), or move the listing's children to another grupo. Each
  has a precondition the sentence does not state (pinned `⚠️ PERGUNTA (Lucas):`
  in the Q1 describe). The RENAME works only when no other variante of the grupo
  already claims that option: an id-`0` row binding the option to another
  variante (the row's first used variante, else its first), or an EARLIER
  variante of the same name (the name rung takes the first homonym in grupo
  order, used or not, and grupos are shared across produtos). Then the refusal
  repeats with `{v}` equal to the option's name, so «não casa pelo nome» reads
  false, and the way out is that row or that homonym, which the sentence does not
  name — unless the variante's own row would append that very option (an id-`0`
  row whose SENT name is the option's: its own name, or — stored blank — the
  renamed variante's; one row binding both, say), when `combinacao-duplicada`
  answers instead (Q-B, next). The MOVE leaves this pairing only into a grupo
  named like the live tier (else S1); there, under a custom entry (a stored `0`
  or none), every used variante must be claimed by its live option (named like
  it, or bound by an id-`0` row named like it), or the custom-entry append moves
  the child's model UNREFUSED (P14a open point 6's class); under another standard
  entry it meets this refusal again. **Q1 yields to the option duplicate check
  (Q-B — Lucas, 2026-11-11):** when that check would refuse the very option a
  variante would append — an EARLIER option of another variante, itself
  unrefused, already took its key: the same non-zero option id or, at id `0`, the
  same name SENT (one id-`0` row binding two used variantes, the second named
  either way, before or after the rename; or the renamed variante's own name sent
  through a row stored blank) — the option is pushed and the check refuses it
  `combinacao-duplicada` with its own sentence, exactly as under a custom entry.
  The yield ASKS the check (`opcoesDuplicadas`, one scan, also run by the check
  itself), and its verdict on an option depends only on the options before it, so
  a yielded option is always refused, never appended unrefused. The id arm is
  reachable only through a live CUSTOM option that carries a non-zero
  standardise option id (`tiersDoItem` reads one), a wire shape not yet measured.
  A key no earlier unrefused option took keeps Q1: a non-zero row two unclaimed
  variantes share (the first is refused and never pushed, so both get Q1), a name
  carried only by a live option no variante claims, a non-zero id beside a live
  custom option of the same name (`{11, «Azul»}` is not `{0, «Azul»}`), a name
  that differs in case or in inner whitespace, and a key that only an option the
  check refuses on its variante key would have taken (one variante claiming two
  live options: a refused option takes no key). Pinned by
  `⚠️ RECUSA (#1911 P14b, Q-B)` and the `⛔ QUASE (Q-B, …)`, `⚠️ RECUSA (Q-B, …)`
  and `⚠️ PAR (Q-B, …)` tests after it. When every tier is authored the child of
  a Q1-refused variante also gets the model-leg "não tem posição" refusal, as
  under §5-7 (a sibling grupo refused as a whole — S1/S2/S3, an unreadable entry
  or position — suppresses every model line). A yielded variante's child gets no
  "não tem posição" line for THIS grupo: its option is pushed and places it, so
  it meets the remaining model checks like any placed child, exactly as under a
  custom entry — another grupo's position, price, stock, the model-combination
  duplicate. The Q1 refusal lands before `update_item`, stamped (the plan has no
  live tree, so a dry run never shows it; it can still show `combinacao-duplicada`
  for the same rows, since with no live tree one id-`0` row binding two used
  variantes appends both). A create, the `init` arm (every model re-created,
  so nothing moves), a live STANDARD tier and a custom entry append as before,
  and a variante with no row stays on the per-variante refusal above. The
  sentence is capped at 500 like every problema: its fixed text is 324
  characters, so a 60-character variante with a grupo and tier at Shopee's
  30-character band and a six-digit id fits whole (450), while a grupo and tier
  of 60 each lose the end of «outro grupo.». Pinned in `tiersPublicacao.test.ts`
  (`⚠️ RECUSA (#1911 P14b, Q1)` and the Q1 describe of (2c-bis)) and, end to end,
  in `tiersPublicacao.republicar.test.ts`. ⚠️ Open for Lucas: a child the
  reconciler would bind to NO live model — a BRAND-NEW variante (its child has no
  model on the listing), or an unlinked child whose live model's SKU differs (a
  model would be ADDED, none moved) — bound to a standard row is an append in the
  same pairing and is refused too, although no model moves and the listing may
  have no option to rename it to (`⚠️ PERGUNTA (Lucas):`, pinned for the
  brand-new variante). A brand-new variante gets there by following the
  per-variante refusal's own first exit, binding it. `montarTiers` holds each
  child's stored link fields (`linkModelId`, `tierIndexArmazenado`, `sku`), but
  which live model a child binds is `reconciliarModelos`' decision (stored id →
  sku → coordinate, plus a synthetic candidate per child), so telling the two
  apart there would re-derive that binding, a second copy. Where the same grupo
  and entry also serve a listing of that standard variation in the same conta and
  category, the exits are binding the missing variantes to options of that
  variation (only for a variante named exactly like its live custom option; one
  named otherwise is then refused on the custom listing, as above), or moving the
  custom listing's children to another grupo; removing the entry would refuse the
  standard listing instead (S2).
- **The import merges rows only into an entry of the SAME variation (#2108 point
  8).** `fundirLinksVariacoesShopee` appends our option rows, unions their
  variantes and fills a blank row name only in a stored entry whose `variation_id`
  is `0` (healed with ours, which then takes our group and our rows too) or equals
  ours. Beside ANOTHER stored variation the entry's rows stay byte-identical, no
  twin entry is appended, and only a blank entry `name` (the category's label) is
  filled: the publisher authors an option from ANY row that binds a variante
  (`opcaoDaVariante`), so a foreign row would reach the wire under the stored id on
  a create, an `init` or an appended option. Our `0` (a custom live tier, a kit) is
  a value, never a wildcard, so its rows never enter a stored standard entry
  either. The stored 88 against a live 77 therefore keeps its 88 AND its rows, and
  a re-import leaves S3 standing. Staging grupos the old merge wrote keep their
  foreign rows (re-seed staging if they get in the way; the binding editor flags
  only the non-zero rows outside the entry's own variation tree,
  `opcao-fora-da-arvore`). Pinned in `../produtos/taxonomiaShopeeCore.test.ts` and,
  through the real merge, in `tiersPublicacao.test.ts`'s #2043 describe.
- ⚠️ Not covered either (flagged, not probed): a paired STANDARD tier is sent with
  the STORED `variation_group_list`, not the live group. One entry holds one group
  per (grupo, conta, leaf) and the import never overwrites a non-zero one, so a
  listing in another group of the same variation re-sends its live option ids under
  the stored group whenever the model leg sends. A stored `0` omits the key, and a
  re-import heals only that case. Shopee's reaction is unmeasured.

**The ERP never renames a LIVE option it keeps (#1911 P14a, M1; Lucas, Q1 = A).**
Whenever the model leg sends `update_tier_variation`, every live option of a tier
that PAIRS goes under its OWN current name (`nomeDeTierShopee(viva.nome)`), never
the paired variante's; a republish whose leg plans `acao: 'nenhuma'` sends no tier
body at all, because `reconciliarModelos` never compares option names. It DOES
compare the tier-1 option IMAGES (`imagensDeOpcaoDivergem`): a complete image set
of ours that differs from the live one plans `update` on its own, with the live
`model_list` re-sent unchanged — before that, a republish that only swapped the
variation covers sent nothing and the new images never reached Shopee. An
incomplete set (all-or-none failed) never triggers it. ⚠️ Whether a re-read option
`image_id` is byte-equal to the id `upload_image` minted is unmeasured (the BR
capture redacts it); if not, each republish of a photo-bearing family sends one
extra `update_tier_variation` — an extra call, nothing moved. Only a
nameless live option — possible only beside a non-zero option id, which
`tiersDoItem` keeps — falls back to its stored row's `shopee_option_name`, then to
the variante's name. The row's name counts even when its variante has left the
grupo (the position then pairs no variante); with no name anywhere the blank is
sent as it stands, beside the non-zero id, exactly as main does, and what Shopee
does with it is unmeasured. On a create (and for any option the live tree lacks,
and for every option of an unpaired tier on the `init` arm) an option bound by a
stored row sends that row's name; an unbound custom option sends the variante's. So
a listing created with a standard «Azul Turquesa» bound to an ERP variante named
otherwise keeps «Azul Turquesa» on every republish (before, any such send carried
the variante's name instead).

A row stored BLANK counts as no name (#1911 P14b, P14a open point 7): when the
stored `shopee_option_name` folds to `''` (empty, spaces, an NBSP), the variante's
folded name is sent instead, for a standard row and a custom one alike, in every
arm above that authors an option the live tree lacks: the create, the `init` arm
and an option appended on an update. Blank is decided AFTER the fold, so `'.'` or
a zero-width space is a name and goes as stored. That is the rule a custom entry
with no row already followed, and ONE helper serves both it and the nameless live
option's fallback (`nomeDaLinhaOuDaVariante`, `tiersPublicacao.ts`). Only when the
variante has no name either is the blank kept: a custom option is then refused
(«… não tem nome, e uma opção personalizada leva o nome da variante — dê um nome a
ela em Variações.», now true whenever it fires), and a standard one goes beside its
id, unrefused, as before. Beside a STANDARD row's non-zero id this sends an ERP
string where the row held none, and Shopee's answer is unmeasured (register 318).
After a create that sent the variante's name for a blank CUSTOM row, the next
import appends a row because the blank row has no usable name to match.

Why the echo: a standard option's name is Shopee's catalogue string, and Shopee's
reaction to an ERP string beside a non-zero option id is unmeasured: it may ignore
the string, refuse after `update_item` or rename the standardised value. The echo
changes nothing under any of those, because it re-sends what Shopee already holds.
Whether Shopee accepts the echo itself is also unmeasured (register 317):
announcement 873 forbids any name beside a non-zero VARIATION id, and if the option
level mirrors it, this leg is refused as it was before P14a. Also, a custom option's
name IS the identity the next pairing finds it by: the publisher and the import's
variante rung 1 find its stored id-`0` row through ONE function, by that same fold
(`linhaDaOpcaoNaEntrada`, `../produtos/taxonomiaShopeeCore.ts`). So removing a
custom entry whose row binds a live option to a variante of ANOTHER name makes the
next publish append the variante's option and move the model onto it; the binding
editor warns when that removal is staged (#1911 P14b, P14 Q2: «Ao remover este
vínculo, a próxima publicação acrescenta a opção «{variante}» e move o modelo para
ela; «{opção}» fica sem modelo.»).

A row may bind several variantes, and a live option then stands for the first of
them, in grupo order, that a child of THIS publish uses, else the first in grupo
order. So a family whose children each use one variante of the row republishes;
two children on two variantes of one row still fall on one option and are refused
(`combinacao-duplicada`).

Renaming an option is a Seller Centre act, and the two kinds behave differently. A
renamed STANDARD option pairs by id: the next update echoes the new name and moves
nothing, and the import leaves the old text on the stored row (the merge only fills
a BLANK name). A renamed CUSTOM option matches no stored row, so unless an ERP
variante already has exactly the new name, the import mints `n-<slug>` and appends a
row beside the old one, and the child stays on the old variante (`variacoesUid` only
fills a blank). The next update then keeps the new option at its index, re-appends
the OLD name for that child's variante and moves the model there, which leaves the
new option with no model. The same happens with no import at all, and whether Shopee
accepts that body is unmeasured. To keep a custom rename, rename the ERP variante to
the same name BEFORE importing: the live option then pairs by the variante's name
and nothing moves. Once a twin exists that no longer works, and the child has to
move to the twin. Under a CUSTOM entry no refusal guards this, on purpose (#1911
P14b, P14a open point 6, Lucas: not built): from stored data it cannot be told
apart from an operator who renamed the ERP variante and re-picked «Personalizada»
in the binding editor (an append-and-move like the one that editor's removal
warning announces and allows), and after any import of the listing it cannot be
detected at all, since the import mints a variante named after the new option.
⚠️ Under a STANDARD entry paired by name with the live custom tier the same
rename IS refused since Q1 (above): by the Q1 sentence when the variante holds a
row of the entry (the stale id-`0` row counts), by the per-variante §5-7 sentence
when it holds none. Two of Lucas's decisions meet there (open point 6 «not built»
and Q1 «refuse every append in that pairing»), and the Q1 sentence's rename exit
is this paragraph's own advice. Pinned by `⚠️ PAR (#1911 P14b, Q1): a MESMA
renomeação na Seller Centre…` in `tiersPublicacao.test.ts`.

Two consequences for the option duplicate check, whose custom key is the name SENT.
(1) A second variante named like a live custom option that a stored row already
gives to another variante now collides (`combinacao-duplicada`) instead of renaming
the live option and appending a twin. (2) Two live custom options bound to ONE
variante no longer collide by name, because each keeps its own. They are refused by
variante instead (`combinacao-duplicada`, a second key on the variante id, custom
options only): without that refusal a full grid would fail loudly (the client's
repeated-`tier_index` guard, a `ShopeeConfigError` after `update_item`), and only a
free coordinate would reach Shopee, moving a model onto another option. Two variantes
of the SAME name with their OWN rows are not a collision: the key is the id. Pinned
in `tiersPublicacao.test.ts` (2d-bis).

### A depth change invalidates every `model_id` — rewrite in place, never delete

`init_tier_variation` on an existing item replaces the whole tier structure and
**every `model_id` with it**. Reconciling by `model_id` after that would mark
every child as missing and then mint a SECOND link document beside it, so
`aplicarModelos` RE-POINTS each existing child link (merge, in place) on the
`init` arm **before** the sync runs. ⚠️ And on every OTHER arm it re-points a
child's link whose model is gone: when a call or a reading fails after the `init`,
the resume is an update (or sends nothing) and finds the dead ids. A model deleted
at Seller Centre and created again here takes the same path. A live model another
stored link already holds is never taken. That is not a second sync:
`sincronizarLinksDeVariacao` is imported from `linkAnuncio.ts`, called exactly
once, and a raw-text test asserts no local `sincronizar*` exists in this folder
(C10 — the function has one home).

**It is never run on a click alone** (`recriarVariacoes.ts`). Every price and
stock in the listing is replaced with it, so an update that would re-create live
models:

- **asks first.** `RecriacaoNaoConfirmadaError` (the route's 409,
  `respostaRecriarVariacoesShopeeSchema`) carries each variation now → after. It
  runs only when `confirmarRecriarVariacoes` brings that summary's `assinatura`
  back; the signature covers the live models, their prices, the new options and
  the new prices, never stock. It is checked before the first write and again on
  the leg's own reading. The CLI has no flag for it: confirm on the screen.
- **obeys the price send's rule**: a rise is free, a drop needs `baixarPreco`, the
  change cap (`SHOPEE_PRECO_MAX_QUEDA_PCT`) holds even with it.
- **never guesses who replaces whom.** Stored link, then a SKU held once on each
  side; with a variation left over on BOTH sides it refuses
  (`variacao-sem-vinculo`: import the listing first), because an old price would
  otherwise hide behind a "new" row.
- **pauses for a sold-out variation.** Shopee takes no model under the shop's
  minimum, so it goes out AT the minimum: `unlist_item` → re-create → bind the
  links → `update_stock` with the real number → re-list. Any failure in between
  leaves the listing paused, and a Shopee one says so (`anuncio-pausado`); any
  other error (Firestore) only logs it. A pause with no answer (network, unreadable
  body, Shopee's own server error) counts as paused and the message says «PODE ter
  ficado»: the next republish would read it as the operator's own and never re-list.
  A listing that was already paused stays paused. ⚠️ Once the variations were
  re-created, the next republish finds them in place and sends no stock: "Enviar
  estoque" has to run before the listing is reactivated, which is what that
  message says.

⚠️ The stock is the one read at `preparar`: a sale during the publish can leave it
behind by that sale, so send the stock again after a re-creation. ⚠️ Not probed:
how Shopee answers `init_tier_variation` on a listing inside a promotion, and
whether it accepts `update_stock` of `0` on a model seconds old.

### Logistics: a stored list is re-sent only when THIS app wrote it, `get_channel_list` otherwise

`construirLogistica` has two passes. The STORED pass re-validates the link's
`logistic_info` entry by entry against the live `get_channel_list`; if at least
ONE entry survives, the stored list wins and the full build never runs. The
FULL pass enables every SELECTABLE channel (`canalSelecionavel`: shop-enabled
or `force_enable`, and not a fulfillment channel) the parcel fits,
`enabled: true`, with `is_free` from the produto's `ofereceFreteGratis` (masked
by `block_seller_cover_shipping_fee`) — and, having no `size_id` or
`shipping_fee` to send, it skips every `SIZE_SELECTION` / `CUSTOM_PRICE`
channel. It runs when there is no trusted list, or when the trusted one
validates to EMPTY. `pulados` always describes the pass that actually produced
`logistic_info`, so the two can never disagree. The stored list is read ONCE,
through the ONE reader the draft projection shares,
`lerLogisticaArmazenadaShopee` (`@delfrance/schemas`, #1911 P15, #1369), and
the stored pass and the import remedies below read those same entries.

⚠️ **A TRUSTED list's explicit off is honoured (#1911 P15, D-12).** An entry
stored with the boolean `enabled: false` is not sent in the stored pass — `pulados` says
`desligado-no-vinculo` — unless the channel is `force_enable`, which wins (the
seller cannot close that channel, so a stored off cannot either). Only a
boolean `false` is an off: `true`, `null`, an absent key, `'false'` and `0`
read ON and go on to the checks below. A switched-off channel is never a lost compulsory one,
and a DISTRUSTED list's off is never honoured, because nothing in this app
vouches for it. Per stored entry the order is: an unreadable `logistic_id`
(the reader drops it) → a channel gone from the live list
(`nao-habilitado-na-loja`) → a stored off (`desligado-no-vinculo`) → enable →
mask → fit → fee. While a stored ON channel still validates, the two
read-back shapes of an off — listed with `enabled: false` (shape A) or
omitted (shape B) — send the SAME wire list. `enabled: false` reaches the
wire ONLY on an item-arm UPDATE (E-4, `enviarDesligados`): the trusted
list's `desligados` are appended as `{ logistic_id, enabled: false }`. A
create, a kit and a distrusted list never send one, and on a draft the
operator's chosen list decides what the CREATE enables.

**A fulfillment channel is never sent (#1911 P15, D-LOG-1).** A channel whose
`mask_channel_id` is set and non-zero hangs off a checkout channel; both passes
skip it as `canal-de-fulfillment`, checked right after the shop-level enable
and BEFORE the fit, so it never reads as a channel the parcel does not fit.
An absent mask — `null` from the package's parse, `undefined` on a channel that
never went through it — is selectable. A COMPULSORY fulfillment channel is a
lost compulsory channel with `logistica-sem-canal`'s sentence, never an import
remedy. On the BR shop every channel answers `mask_channel_id: 0` and no
stored list holds an off, so both rules are behaviour-neutral there
(`logisticaPublicacao.capturasBr.test.ts`).

**The fallback never switches an off back on (#1911 P15, D-11).** When the
trusted list validates to EMPTY, the full pass runs MINUS that list's explicit
offs, each reported `desligado-no-vinculo` again. When nothing is left and a
trusted off was among the channels left out, the `logistica-sem-canal`
sentence is (3b): «Nenhum canal ligado neste vínculo aceita este item (os
desligados nele não são usados): confira peso, dimensões e os canais
habilitados no Seller Centre — num rascunho, também os canais escolhidos na aba
Shopee do produto.» Otherwise it is (3), word for word: «Nenhum canal de
logística da loja aceita este item: confira peso, dimensões e os canais
habilitados no Seller Centre.» (3b) and the two import remedies below never
meet: (3b) needs a TRUSTED list, `remedioPelaImportacao` a DISTRUSTED one. A
trusted list whose every entry is off still leaves the full pass minus those
offs (D-11 read literally; the draft's write whitelist refuses such a list,
and the only all-off bodies Shopee has answered — a deleted kit's — are stored
by no stamped writer, residual below).

⚠️ **The stored pass runs only for a list this app wrote (#2015).** The legacy
exporter rebuilt its list from `get_channel_list` on every save (with a blanket
`is_free: false`), sent THAT, and wrote back only `{item_id, item_status}`
(`exportar.dart`) — so the `logistic_info` a migrated link carries is whatever
the legacy app last stored there, at best its import's reading, and never what
the listing was last given. Re-sending it would put a stale `is_free`, fee or
channel set back on a live listing. So every writer of the list in this app
stamps `logisticaGravadaEm` (MILLISECONDS; only its PRESENCE is ever read) in
the SAME patch and under the SAME condition as the list:

| writer                                                                          | where                                             | when the stamp is written                                                                                                   |
| ------------------------------------------------------------------------------- | ------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------- |
| write-back #1, the draft claim's three branches included                        | `publicarAnuncio.ts` (`dadosDoWriteBack1`)        | inside the list's own conditional spread — a body with no list writes neither key                                           |
| write-back #2                                                                   | `publicarAnuncio.ts` (`escreverWriteBack2`)       | always: the read-back's list is an array or `null`, never absent                                                            |
| the import builder — item, kit and mass import, and the import's draft adoption | `../produtos/mapeamento.ts` (`dadosLinkListagem`) | always, AFTER the `...existente` spread, so a stored `null` stamp never rides forward                                       |
| the kit create                                                                  | `../kits/vinculosKit.ts` (`escreverVinculoDoKit`) | always: the list is required on that body                                                                                   |
| the draft edit (#1911 P15)                                                      | `rascunho.ts` (`atualizarRascunhoShopee`)         | only when the patch names `logistic_info` — the operator's list, or `null` («Automática») — in the same literal as the list |

Trust is ONE predicate, `logisticaGravadaPeloErpShopee` (`@delfrance/schemas`),
over the RAW link: a safe non-negative integer stamp, and nothing else — never
`item_id`, `ehRascunho`, `estadoAnuncio` or `ultimaPublicacao` (Lucas, D1).
ENSURE's ADOPT (its whole patch is in the ENSURE verdict table) turns a legacy DRAFT
into a listing that keeps its legacy list and resumes as an UPDATE, so "it has
an `item_id`" vouches for nothing. The item plan reads the predicate through
the projection — `LinkListagemLido.logisticaConfiavel`, REQUIRED and set only
in `linkListagemLido` — and the kit plan over `ctx.alvo.raw` (the target kit's
link, or the converter's ordinary PREDECESSOR; `../kits/README.md` §5).
`logisticaProveniencia.test.ts` pins that shape on the source: both readers
call the predicate, no file outside a test reads the field raw, and only the
five writers above write it.

Nothing else stamps. The draft create writes `logistic_info: null` with no
stamp on a NEW document (a null list takes the full pass anyway), and a create
body naming `logistic_info` is a 400; a draft edit that does not name
`logistic_info`, every lock and ENSURE write, the failure stamp, pause,
re-verify, stock, price, kit #2 and the superseded pointer are key-scoped
merges or updates that leave
both the list and the stamp alone, and the discard deletes the document. A
DISTRUSTED list still reaches `construirLogistica`, because the refusal below
reads it, but never its stored pass: the full pass runs and only ITS `pulados`
are reported.

⚠️ **No backfill, so the first Republicar of a migrated listing sends the FULL
pass.** The legacy app never wrote the stamp: the migrated corpus arrives
unstamped by construction, and each row heals at its first successful publish
or import (a draft also at the first edit that writes its list). Until then a
publish enables every fitting channel with `is_free` from the produto flag, and a Seller Centre change made after the last legacy
export survives only if the listing is IMPORTED first (whether `update_item`
disables a channel the request omits is UNVERIFIED). A staging link this app
wrote before #2015 carries no stamp either and takes one full pass at its next
item publish.

⚠️ **Deploy `functions:shopee` no later than the apps/shopee App Hosting
rollout.** The web's only import door, the mass import, runs
`dadosLinkListagem` in the nested functions codebase
(`functions/src/processMassImport.ts`). App Hosting rolls out automatically on a
merge into `production`. Until the functions carry #2015, an import writes
Shopee's list WITHOUT the stamp. The next publish still distrusts it, so an
import-remedy refusal (`logistica-nao-confirmada`, or since #1911 P14b (CPY-4)
`logistica-sem-valor-gravado`, below) comes back after the very import it asked
for, and importing before a Republicar protects nothing.
`importar:anuncio --live` from a #2015 checkout does stamp. The other order is
harmless, because a pre-#2015 publisher trusts every stored list. apps/web may
go in any order.

A stored `size_id` that is not a safe positive integer **refuses** rather than
coercing (C32): the package's own `wireInt()` would coerce, and a coerced size
is a parcel dimension nobody chose. An unknown unit answers `null` from `paraCm`
and never a factor of `1`. `canaisHabilitados` is REPORTING — it unions the live
`related_enabled_channels` — and a channel can legitimately appear both there
and in `pulados`: the first says "on anyway", the second says "not sent by us".
Nine `MotivoCanalPulado` members — `nao-habilitado-na-loja`,
`peso-fora-do-limite`, `dimensao-fora-do-limite`, `soma-de-dimensoes-excedida`,
`unidade-desconhecida`, `size-selection-sem-size-id`, `custom-price-sem-tarifa`,
and since #1911 P15 `canal-de-fulfillment` and `desligado-no-vinculo` — all
producible, all pinned in `logisticaPublicacao.test.ts`; they are diagnostic
(logged, printed by the CLI) and never persisted. An empty `logistic_info`, or a
compulsory channel we cannot satisfy, is the blocked motivo `logistica-sem-canal` — with TWO
exceptions, both import remedies (`remedioPelaImportacao`). Each needs a
compulsory `SIZE_SELECTION` / `CUSTOM_PRICE` channel the full pass skipped for its
missing value (so the channel is enabled, is not a fulfillment channel and the
parcel fits), a DISTRUSTED list,
and a listing an import would re-read — `itemIdImportavel`: the link's live
`item_id`, on the kit converter its predecessor's. Campo `logistic_info`, no
`acao`, and the sentence names that `item_id`:

- **`logistica-nao-confirmada`** (#2015) when the distrusted list holds a
  READABLE value for exactly that field (through the same
  `lerLogisticaArmazenadaShopee` entries the stored pass uses — a stored off
  included, since an off is never honoured on a distrusted list): import the
  listing, then publish again. It is decided first, so one readable entry beside an unreadable one is still this refusal.
- **`logistica-sem-valor-gravado`** (#2099, CPY-4) when it holds none — absent,
  unreadable (`''`, `'12.5'`, `'0'`, a fee `'grátis'`), only the OTHER field, only
  another channel's, or no list at all: «O canal obrigatório {canal} precisa de um
  tamanho ou de uma tarifa de frete que este vínculo não tem gravados, e o ERP não
  tem registro de ter gravado a lista de logística dele. Se o valor já está no
  Seller Centre, importe o anúncio {item} e publique de novo; se não está,
  defina-o no Seller Centre antes.» Here alone the channel is named
  `«{nome}» ({id})`, with the shop's `logistics_channel_name` (Lucas §5-3; Seller
  Centre lists channels by name), read through `textoUtilizavelShopee` — trimmed,
  and the id alone when the name is missing or blank (`canalNomeado`).
  `logistica-nao-confirmada` and `logistica-sem-canal` keep the bare id.

A draft, a `removido` link, kit-criar, a trusted list, a parcel that does not
fit, a channel the shop has not enabled and a fulfillment channel keep
`logistica-sem-canal`'s sentence word for word.

The two shop-wide sentences (no compulsory channel enabled; no channel at all)
stay `logistica-sem-canal`, with ONE exception: when EVERY lost compulsory
channel took one of the two import remedies, neither is added. Each of those
channels is enabled, is not a fulfillment channel and fits, so the import (and,
for CPY-4, the value set in Seller Centre) is the whole remedy, and the produto's weight cannot fix it.
Either sentence would put weight advice, and the web's weight button on a
`logistica-sem-canal` row, beside it; the web shows no weight button on an
import-remedy row either (`superficieDoCampoShopee` in
`apps/web/lib/shopee/rascunho.ts`). The import-remedy rows alone still block. One
lost compulsory channel that kept the old sentence (one too heavy for it, say)
keeps both, and the button rides on those rows.

The web words each import remedy with its own copy and ends both with ONE shared
recipe, `FRASE_COMO_IMPORTAR_ANUNCIO_VINCULADO_SHOPEE`
(`apps/web/lib/shopee/anuncioProduto.ts`), which points at the one web door that
re-reads a LINKED listing: the mass import, with «Atualizar anúncios já
cadastrados» ticked, the listing's current status ticked in «Status dos
anúncios» («Banidos» and «Em revisão» start unticked), an empty «Janela de
atualização (opcional)», and «Sobrescrever preço existente» UNticked. That run
re-reads every listing of the conta in those statuses, and at the dialog's
default it replaces the ERP price of every childless linked produto and every
child with Shopee's (a parent with children keeps its own)
(`planejarPreco` in `../produtos/mapeamento.ts` reads `sobrescreverPreco` alone
on an update). Since #1911 P14b (traps b/c of #2099's review) the recipe also says the two other things that run
does: it imports every UNLINKED listing in those statuses too (bound to the one
produto with the same SKU, else a new produto), and with «Importar fotos» ticked
(the default) it APPENDS the listings' photos — it never removes or replaces one,
but a photo removed from a produto comes back while the listing still has it,
because the dedup (`idsDeImagemJaImportados`, `../produtos/fotosShopee.ts`) reads
only the arquivos the produto's CURRENT `fotos` references. And since #1911 P14b (trap a of #2099's review) a
greyed-out «Sobrescrever …» box is not sent: the dialog sends each one ANDed with
the box it depends on (`importarPreco && sobrescreverPreco`, the same for estoque,
and `atualizarProdutoPai && sobrescreverDadosProduto`), as `false` and never
omitted (an omitted key would take the server default, `sobrescreverPreco: true`).
The quoted labels are the dialog's own constants
(`apps/web/lib/shopee/rotulosImportacaoShopee.ts`).

⚠️ `update_item`'s request table omits `logistic_info` while every code sample,
its own error list and `announcement 1395` carry it. It is sent, and write-back
#1 stores it **as sent**; channel state is never read back from a write echo.

Residuals of the off rule (#1911 P15), each accepted:

- **Shape B (main's, D-LOG-4).** An off that a read-back OMITS cannot be told
  from "never decided", so when every stored ON channel stops validating the
  fallback can send it. A draft's first publish (a create) sends only the ON
  entries, so after it the draft's explicit offs are gone; a published
  listing's channels are then edited save-only through the edit route (Lucas
  reversed D8 on 2026-11-17 — «Unsent ERP edits of a PUBLISHED listing»), and
  the residual stands only for offs made in Seller Centre. Which shape a LIVE listing's
  read-back takes is register 319. The committed SG deleted-kit bodies
  (`get_item_base_info.sg-kit-apagado.json`, `get_kit_item_info.sg-apagado.json`)
  list every channel `enabled: false`, so shape A exists at least on deleted
  listings — and no stamped writer stores such a body (the mass import drops
  deleted rows; the kit's write #2 stores no list).
- **`related_enabled_channels`.** A SENT channel's related set can switch on a
  channel the vínculo marks off: Shopee enables it, and `canaisHabilitados`
  reports it "on anyway". An UPDATE does send the trusted off (E-4), but a
  create never does, so a create cannot stop that. Unreachable on BR, where
  every relation set is `[]`.
- **A published edit that omits a trusted ON channel records it OFF (E-4).**
  The edit route (`alvo: 'anuncio'`) merges the edited list with
  `mesclarLogisticaGravadaShopee(…, { desligarOmitidos: true })`: a channel
  the TRUSTED stored list holds ON and the edit left out is kept as
  `enabled: false`, so the next republish switches it off at Shopee instead
  of leaving it ON while the ERP lost it. A distrusted list carries nothing
  and appends nothing. Shopee's answer to such an off is register 321.
- **A duplicate id with mixed on/off** in a trusted list sends the ON copy and
  records a `desligado-no-vinculo` for the same id — diagnostic only, and
  unreachable from a draft (its whitelist refuses a repeated id).

#### The `canais` route (#1911 P15)

`GET /api/marketplace/shopee/canais?integracaoId=&produtoId=` answers the
shop's channels for ONE produto, each with the verdict a publish of that
produto would give it — the read the draft editor's Logística section (P16) is
built from. `lerCanaisDoRascunhoShopee` (`canaisDoRascunho.ts`) reads the
produto by id FIRST (absent ⇒ 404 `Produto {id} não encontrado.`, zero Shopee
calls), takes its parcel through the publisher's own readers
(`produtoParaPublicar`, `pesoParaPublicar`, `dimensaoParaPublicar`), so the fit
is the SAVED produto's and an unsaved weight edit is not reflected. ⚠️ A kit's
parcel is COMPUTED from its components (#2358, `dimensoesAnuncio.ts`), with the
very overlay a publish applies (`carregarDimensoesDoAnuncio` +
`aplicarDimensoesShopee`) — never the kit's stored copy. Then ONE
uncached `get_channel_list`, and maps `avaliarCanaisDaLojaShopee` (the full
pass's own per-channel decision, with no stored value) onto
`respostaCanaisShopeeSchema` (`@delfrance/schemas`, `logisticaShopeeDto.ts`,
the ONE envelope `apps/web` parses with), rows in `get_channel_list` order:

- `logisticsChannelId`, and `nome`: the shop's `logistics_channel_name`, joined
  by id from `get_channel_list` and never read from a stored `logistic_name`,
  through `textoUtilizavelShopee` (trimmed, blank ⇒ `null`) — the reader
  CPY-4's `canalNomeado` uses;
- `selecionavel` = `canalSelecionavel`; `obrigatorio` = `canalInescapavel`
  (compulsory, or `force_enable`); `bloqueiaFreteGratisDoVendedor` =
  `block_seller_cover_shipping_fee === true`;
- `indisponivel`, the publisher's motivo folded to three words:
  `peso-fora-do-limite`, `dimensao-fora-do-limite` and
  `soma-de-dimensoes-excedida` ⇒ `nao-cabe`; `unidade-desconhecida` ⇒
  `limite-ilegivel`; `size-selection-sem-size-id` and `custom-price-sem-tarifa`
  ⇒ `exige-valor-do-seller-centre`; `nao-habilitado-na-loja` and
  `canal-de-fulfillment` ⇒ `null` (`selecionavel: false` already says it);
  `desligado-no-vinculo` ⇒ `null` (unreachable: there is no stored list here);
- `automatica`: the full pass's own entry as `{isFree}` (`is_free` already
  masked by the block flag), or `null` when the full pass would skip the
  channel;
- and on the envelope `medidasCompletas`: a weight AND all three dimensions, by
  the readers publish refuses `sem-peso` / `sem-dimensoes` with.

No size, fee or `logistics_description` field (Lucas, 2026-11-04): the editor
offers no size picker and no fee input. `PERM.integracao.read`,
`Cache-Control: no-store` on EVERY answer (errors included), no read cache,
zero writes; a conta error answers through `shopeeErrorResponse` before the
produto read, and a Shopee failure is a 502 with its `kind`. The answer is a
verdict, never a decision: publish re-reads `get_channel_list` uncached and
recomputes every verdict, so a stale answer can mislead a screen but never a
send.

### `tax_info` is whole or nothing

The block is derived from the produto's **operação fiscal**, never hardcoded.
`criarLeitorDeImpostoShopee` resolves it through the five-tier NF-e cascade
promoted to `@delfrance/data/admin/imposto`, memoising the bundle as a PROMISE
(so two concurrent reads share one read, pinned by a test); `montarTaxInfo` is
pure and answers `{ taxInfo, omitido }` — a value XOR a reason, never both.
ONE leitor per publish, built at the composition root.

The emitted set is exactly **TEN keys**, every value a string: `ncm`, `cest`,
`origin`, `csosn` **XOR** `icms_cst` (by the operação's CRT — the seller is
Simples Nacional, so the ICMS side is normally a `csosn`), `pis`, `cofins`,
`pis_cofins_cst`, `same_state_cfop`, `diff_state_cfop` and `measure_unit`
(`'UN'`, `announcement 1260`). Anything else is **absent from the TYPE**, so
adding a field is a compile error rather than a forgotten rule.

⚠️ **The three seller constants are NOT sent** — `operation_type`,
`export_cfop` and `federal_state_taxes` — and no code path can emit them. They
belong to the operação's cadastro, not to a hardcoded literal, and that work is
tracked as **#1610**. A test reads this module as raw text to prove no code path
spells any of the three.

**The operação is the conta's `operacaoOuterRef`, and that is the RIGHT one**
(register 89, closed). It is documented as the PEDIDO operação, which reads like
a mismatch until you follow it: the NF-e this shop will issue for an order from
this very listing resolves through exactly that operação, so Shopee's
informational copy agreeing with the nota is the desirable property, not an
accident. A dedicated publish operação is a new `integracao` field and step 21's.

**The all-or-nothing rule and the ONE-SHOT retry.** Shopee refuses a partial BR
block with `error_param: all BR tax field should be empty or be filled at same
time`. On exactly that refusal the publisher retries the SAME
`add_item`/`update_item` **once**, with the whole `tax_info` key removed, and
records `taxInfoOmitido: 'recusado-incompleto'`. The bound is **structural, not
a counter**: the retry body has no `tax_info` key, so the same refusal cannot
recur. `FRASE_TAX_INFO_INCOMPLETO` is the one spelling of that sentence in the
app. Eleven `MotivoTaxInfoOmitido` members, and the reader and the mapper answer
the SAME vocabulary on purpose, so the link document carries ONE field
(`taxInfoOmitido = motivo ?? omitido`) and no caller branches on which half
refused. `imposto-incompleto` deliberately LEFT the blocked vocabulary (C14):
under the omit arm nothing can produce it.

⚠️ **What the probe could NOT settle (registers 67/68).** The SG sandbox
accepted the ten-member block AND the same block minus `cofins`, and the
read-back carried no `tax_info` at all — so that shop does **not** validate the
BR set. Which fields the validator counts, and whether the three unsent
constants count toward it, are still open; the one-shot retry is what makes that
survivable rather than blocking (register 69 is closed as "this shop does not
exercise it").

**Three legacy traps, each measured at `exportar.dart:1059-1079` and none
re-applied.** The legacy `pis` was DYNAMIC — `vAliqProd`, a per-unit VALUE where
the wire wants a percentage; `cofins` was **always null**, so the legacy shipped
a permanently partial block and apparently published; and `operation_type '1'`
(retailer) contradicts `export_cfop '7101'` (self-produced). The percentage
formatter here rounds through the shared money helper and pads to a fixed width,
with a PAIR (`1.65` ≡ `1.6500001`) and a NEAR-MISS (`1.654` ≠ `1.655`) pinning
that the rounding did not move; `cstConcordante` refuses a PIS/COFINS CST pair
that disagrees (`'01'` vs `'02'`) instead of picking one.

### `size_chart_info` (step 18): the template first, else the tabela's first photo

Lucas, 2026-10-05 — the legacy order, re-verified in `.old/` (`exportar.dart`).
`add_item` AND `update_item` carry `size_chart_info` with EXACTLY one key: the
produto's tabela has an entry for THIS conta and the listing's RESOLVED category
⇒ `{ size_chart_id }` (the template WINS and the photo is never uploaded); else
the tabela's FIRST photo ⇒ `{ size_chart: <image_id> }`; else the KEY IS ABSENT —
never `size_chart_id: 0` nor `size_chart: ''`, Shopee's DETACH sentinels, so a
chart set in Seller Centre survives an update where nothing matched. ⚠️ Once
something matches, EVERY republish puts the ERP's pick back over a Seller-Centre
change (Q3); removing the entry in `/medidas` does NOT detach the live chart.

- **Read, decide, upload, build — in the existing split.** `preparar` reads the
  tabela (`lerTabelaMedidasDoProduto`, one `tabMedi` get, none without a ref);
  `tabelaMedidasPublicacao.ts` decides; the photo pass in
  `resolverFotosDaPublicacao` uploads the first photo through the SAME resolver
  (`resolver([foto], { cap: 1 })`, its allow-list and its `externalIds` cache —
  the dry run uploads it too); `montarAnuncio` builds both bodies.
- ⚠️ **ONE category resolution.** The photo pass decides BEFORE `montarAnuncio`
  runs, so both call `categoriaDoAnuncio` (`montagemAnuncio.ts`) — the stored
  link's `category_id`, else the request's — and `preparar` does too. A second
  copy of that cascade would upload against one category and build the body
  against another (a link in 200 with an entry only for the request's 100
  attaches NO TEMPLATE — the tabela's first photo when it has one, else nothing).
- **`size_chart_limit` is advice**, with ONE vetoable exception: an explicit
  `support_image_size_chart: false` withholds the photo. A matched template goes
  out even under `support_template_size_chart: false`; a mandatory category with
  nothing to send is a summary warning, never a refusal.
- **Refusals are 422s on `size_chart_info`, never retried without the key, and
  every one carries OUR sentence.** A stale template (`tabela-de-medidas-recusada`,
  "…escolha outra em /medidas") is a wire rejection at `add_item`/`update_item`,
  never falls back to the photo, and stamps an existing link's `falhaPublicacao`
  like any wire rejection. It is decided by the size-chart routes' OWN classifier
  (`classificarRecusaTabelaMedidas`, imported — the refusal table's FIRST row, a
  predicate over the error rather than a phrase), so publish and the routes call
  the same answers stale. The image validator's sentence and a failed upload of
  that photo are `tabela-de-medidas-foto-recusada` — the failed upload decided by
  the PLAN (`recusaTabelaDeMedidas`, `passos` stopping at the photo step) and
  thrown as a `ShopeePublishRejectedError` at etapa `fotos` BEFORE the link read
  and any listing write, so it stamps nothing. Its sentence and its headline
  follow ONE predicate, `fotoDaTabelaRecusadaPelaShopee`: Shopee's own
  `upload-recusado` reads "recusada pela Shopee — troque a primeira foto…";
  anything Shopee never judged (a download, a network blip, a skipped file, no
  `image_id`) reads "não foi possível enviar … — tente de novo" under the headline
  "Publicação interrompida em fotos". Both motivos are problema-only: the blocked
  vocabulary stays at 22. The C13 retry removes `tax_info` alone and keeps
  `size_chart_info`.
- **The echo is a diagnostic.** `ResultadoPublicacao.tabelaDeMedidas` carries
  the read-back's raw `size_chart_id` and whether a `size_chart` URL came back
  (never the URL; `http(s)://…` after a trim, so a `-` placeholder reads `false`)
  — the log line and the CLI print them; the route body carries the decision
  only.

The depth, the refusal table and register rows 262–269 are
`../tabelaMedidas/README.md` §6–§7.

### Photos up: the `externalIds` cache is the same one the import writes

`criarResolvedorDeImagens` reads `arquivos.externalIds` — the field step 9's
import already writes on a dedup hit and the field ML's own importer reads — and
calls `upload_image` only on a miss. **ONE resolver per publish**, carried on
the context, because the memo has to span the item pass AND every option pass
(and step 18's size-chart photo, a third pass at `cap: 1`); building a second
one pays for the same picture twice.

`image_id_list` is rendered POSITIONALLY by Shopee, so the list is never
re-ordered and never sliced by a caller. The download is guarded by an anchored
host allow-list and `redirect: 'manual'` (a fake fetch cannot show a redirect
being followed, so the test asserts the OPTION); every log line carries the HOST
and the `image_id` and never the URL. Ten `MotivoFotoPublicacao` members, none
persisted; a picture-level problem is SKIPPED and counted — except on the
tabela de medidas' photo, whose failure REFUSES the publish (Q1c; see
`size_chart_info` above) — while a rate limit, a reauth, any other Shopee error
and every Firestore error propagate and fail the publish. An empty `imageIds`
is **not** a throw here — it is the `sem-fotos` refusal one level up.

The option pass is **ALL-OR-NONE**: if any tier-1 option has no picture, no
option image is sent at all, and `montarTiers` re-applies that defensively.
⚠️ On a REPUBLISH the tier-1 grupo is chosen from the CREATE order, because
`preparar` reads no live tree; if the live tree puts another grupo first the
uploaded ids go unused. The cost is one upload, paid once.

⚠️ **O6 / O8 (probe-measured).** An **undocumented minimum image size** exists:
a 16×16 PNG was refused as `product.error_param: image is invalid or not
supported` under BOTH signing modes, while a 600×600 PNG was accepted. ERP
product photos are far above it, and the `upload-recusado` skip covers it either
way — no code changed. That case is also the evidence for O8: an image-CONTENT
refusal (kind `other`, stripped code `error_param` or `error_image*`) is a
**per-picture skip**, and every other code propagates. The same run settled the
transport: `upload_image` is **Public**-signed with the multipart field `image`
and answers the id at `response.image_info.image_id` (registers 70/71 closed),
so `SHOPEE_UPLOAD_IMAGE_SIGNING` is the one literal that would flip it and
production passes no per-call override.

### A refusal is thrown BEFORE any listing write; a rejection is a problema on a field

Two classes, two moments, and both **PERSIST**.

`ShopeePublishBlockedError` is OUR refusal: step 11's 22 motivos (60 today —
steps 19, #1911 and #2015 added theirs; `errosPublicacao.test.ts` pins the count,
`readmeAnuncios.test.ts` this sentence),
raised before any Shopee LISTING write for the produto (the model-leg
exception is below), carrying `problemas` that is
**non-empty by TYPE** — the guard
`temProblemaDeBloqueio` is what turns a collected array into that argument, so
no path can construct the class with a fallback member nothing legitimately
produces. `ShopeePublishRejectedError` is SHOPEE's: an `etapa`, the provider
`shopeeCode` **verbatim (module prefix and all)** and the classifier's problemas,
which may be empty. ⚠️ ONE producer builds it with no Shopee answer to quote:
step 18's size-chart photo that did not upload (etapa `fotos`, `shopeeCode: ''`,
one `size_chart_info` problema naming the resolver's closed motivo) — Lucas's
Q1c makes that a refusal of the publish, and it lands before any listing write.
Its headline (`cabecalhoDaRecusa`, shared with the CLI) drops the empty `()` and,
when Shopee never judged the photo (`recusadaPelaShopee: false`), says
"Publicação interrompida em fotos" instead of "recusada pela Shopee".

⚠️ **The model-leg exception: a blocked refusal AFTER `update_item`.**
The plan has no live tree, so what a live tree refuses is decided by
`decidirModelos` + `conferirDecisao` (`recriarVariacoes.ts`) on the UPDATE path,
twice: `conferirAntesDeEscrever` before `update_item`, where a refusal has sent
nothing, and `aplicarModelos` (`modelosPublicacao.ts`) on its own FRESH
`get_model_list` — a create's leg sees `viva: null`, exactly what the plan saw.
Only a listing that changed at Shopee between the two readings is refused with
the item already written. What they refuse: a live option position that cannot be read back
(`variacao-sem-vinculo`), a tier's option union with the live options past the
wire cap, an option name it now sends outside its band, or the live models no
child binds plus the new ones past the item's 100 (`opcoes-demais` — the tier
count is the plan's own, so it cannot newly fail here), and #1911 P7's re-code
refusal
(`variacao-sem-vinculo`: an unpaired tier that `update_tier_variation` would
rewrite IN PLACE — a custom grupo gets S1, "…Ajuste o nome do grupo em Variações,
ou o do tier no Seller Centre…", or S2, "…Vincule o grupo a essa variação nessa
categoria em Variações (aba Shopee), ou importe o anúncio."; a standard one,
since #2043, S3, "…Corrija o vínculo em Variações (aba Shopee): troque-o pela
variação que o anúncio usa ou remova-o.", `tiersPublicacao.ts`; the three are
under "A grupo's tier" above). The listing exists, so the next publish resumes as an
update and runs the leg again; the CLI's `LINHAS_DO_BLOQUEIO` already warns
that a `--live` refusal can follow the `update_item`. In this folder every
other blocked refusal precedes the listing write (a draft's lock, mint and SKU
stamp are Firestore writes, not listing writes).

`problemaDeErroShopee` strips ONE leading `<module>.` before lookup and never
rewrites the error's own code; the strip is a SECOND lookup, and it is
load-bearing rather than decorative — the probe measured `product.error_param`
on the live wire. An unmatched code is `{ campo: null, motivo: 'desconhecido' }`
with Shopee's prose, never a guess. A `ShopeeRateLimitError` is deliberately NOT
converted: it has its own mapping, and a 422 telling the operator to fix a
healthy listing would be a lie. Every `mensagem` is capped at 500 characters by
construction, at the builder. `error_repeated_mtsku` (#1911, P5, D15) is the
table's second row, code-only — `item_sku`, `anuncio-semelhante-existente`,
Shopee's prose (see **An uncertain first create is re-found** above).

`errosPublicacao.test.ts` carries the producer grep (ruling O7): every one of the
blocked motivos has a producer OUTSIDE the declaring file, and every one of
the eleven `tax_info` motivos is written through its companion constant
somewhere under `anuncios/` or in the three routes. ⚠️ **A wave that adds or
renames a route file must update that test's route list**, and adding a motivo
with no producer reds CI by design.

### The status fold, and what `UNLIST` cannot tell you

`estadoDoAnuncio(leitura, agoraMs)` folds a reading into one
`EstadoAnuncioShopee` plus a `deboost` boolean. Its PAIR and NEAR-MISS are named
in the test titles (two readings that must fold the same; row 10's deboost, and
`>` vs `>=` on the schedule bound), and `deboostDeWire` has its own (`"FALSE"`
is false; `"0"`, `1` and `"sim"` are not the same answer).

⚠️ **A seller pause and a Shopee pre-launch UNLIST are indistinguishable on the
wire.** There is no field that tells them apart, which is why `pausadoPeloErp`
is a link FIELD the caller writes rather than a fold parameter: a parameter no
arm can read would be a false promise, and its near-miss test would be vacuous
(C19). The pre-2024 `DELETED` spelling folds to `removido`, because a migrated
document may still hold it.

⚠️ **O5 (probe-measured): never read listing state from a write echo.** The
probe sent `update_item {item_status: 'NORMAL'}`; the ECHO answered `UNLIST`
while the read-back one call later answered `NORMAL`. That was already the rule
(`announcement 1394` warns about it); it is now a measurement. The only thing
this folder ever takes from a write echo is `add_item`'s `item_id`, because that
is an identifier — and it is validated as a positive safe integer, a violation
being a provider anomaly rather than a publish refusal.

### Five writers of `item_status`, and why the overlap is safe

`item_status` / `estadoAnuncio` are written by FIVE writers, grouped the way
`shopeeLink.ts`'s own docblock enumerates them: step 9's product import, the
publisher's read-back, pause / re-list + `reverificarAnuncio` (`pausarAnuncio`,
`reverificarAnuncio`), the push handlers, and — since step 19 (#1527) — the
native-kit arms' write-back #2 (`kits/vinculosKit.ts`). `deboost` rides the same
reads for every writer but step 9's import, which never writes it. There is no ordering guard beyond "last
read wins", and that is deliberate — **all five write only what they just READ**,
so the field converges on the listing's real state instead of on whichever
request arrived last. The kit arms' reads: `get_item_base_info` of a kit they
just created, completed or republished; a linked kit a create-arm run reads GONE
(a batched status outside the live set, or no row) folds to `estadoAnuncio:
'removido'` alone, `item_status` untouched — the reverify's not-found shape; and
the recriar's read-back of the OLD kit after its `delete_item` (`SELLER_DELETE`
⇒ `removido`). ⚠️ One guard the other four do not have: kit #2 never moves a
link OUT of `removido` (a tier-1 `lastUpdateTime` precondition, R1-RT7-05), so
a slow republish read cannot revive the old kit a recriar just deleted.
`shopeeLink.ts`'s docblock names all five (it said TWO before step 11, FOUR
before step 19) so the count cannot silently rot.

What is NOT shared: `pausadoPeloErp` is the lifecycle's alone,
`ultimaPublicacao` the publisher's alone, `falhaPublicacao` the publisher's plus
the import's adoption of a draft (#1911), which only clears it to `null`, and
`violacoesLidasEm` means "when the stored violation reading last MOVED" — the
re-verify stamps it only with a CHANGED list, because stamping it on every
healthy button press makes `ignorado-sem-mudanca` unreachable and turns a
read-only diagnostic into a write.

### Two write mechanisms: `merge` for publish, `mergeIfExists` (FLAT) for lifecycle

The publish path writes through `aplicarLinkDaListagem` (merge/add), because a
first publish must CREATE the link document. ⚠️ A DRAFT's create (#1911) is the
one exception: its lock, its pre-send SKU stamp, its write-back #1 claim, its
release — and P5's `incerto` re-arm, zero-hit clear and ENSURE adoption — are
guarded `update(…, {lastUpdateTime})` writes ("Rule 7, the new writes" above
lists them; the no-link mint is a tier-0 `create()` through `rascunho.ts`) — `update()`
REPLACES a nested map such as `ultimaPublicacao` or `falhaPublicacao` whole, which
is what those complete values want. Every lifecycle path — pause,
re-list, re-verify, the push handlers, the child-link sync — writes through the
handle's `mergeIfExists` with a **FLAT** patch, so a listing that vanished is
never resurrected by a status write.

⚠️ The two are **not interchangeable**: `mergeIfExists` rejects a nested object,
so adding `ultimaPublicacao` or `falhaPublicacao` to a lifecycle patch is a
runtime TypeError, not a silent success. A test in each suite pins the shape.

### A done publish ticks the produto's `publicado` (2026-11-17)

The publish writes the LINK documents, never the produto — with ONE exception:
`publicarShopee` calls `marcarProdutoPublicado` (`@delfrance/data/admin/produtos`)
once a run comes back DONE (the item arm's result, a kit's `criado` /
`retomado` / `atualizado`), so the ERP catalogue shows the produto as
**Publicado**. Paused listings count; an uncertain outcome (`item-incerto`, a
kit's `incerto`) never does, and the dry run writes nothing. The helper writes
`publicado` alone (no `ultimaModificacao`), skips a produto already `true`,
and rides the read's `updateTime` (rule 7 tier 1): an operator edit in between
wins and nothing is written. Writing the flag is not gating on it — no Shopee
path reads `publicado`. Pinned in `publicarShopee.test.ts` (`publicado (2026-11-17)`).

### The link trigger: the zero-read fast path and why the survivor scan needs no index

`onProdutoShopeeLinkChanged` (`functions/src/`) is the **first Firestore trigger
in this functions codebase** and the tenth function: `onDocumentWritten` on
`produtos/{produtoId}/prodshopee/{linkId}`, `retry: true`, **no secrets**, it
enqueues nothing, and its `database` is the literal **`default`** inlined at
build time — never the `(default)` sentinel, which would fail every operation
with `5 NOT_FOUND`. It declares no per-function region: it inherits the
codebase's global options, like the nine functions before it.

`planejarMudancaDeLinkShopee(antes, depois)` is pure and answers
`{ add: [], check: [] }` on the **overwhelming majority** of invocations — a
status-only merge changes no affiliation, so the handler never opens a database
handle at all. A test pins that zero-read path directly, because it is what
keeps a trigger on every link write affordable.

⚠️ **The survivor scan is UNFILTERED on purpose.** When a link stops being live,
`sobrevivemAnunciosDoProduto` reads the produto's WHOLE `prodshopee`
subcollection and filters the conta and the liveness **in memory**. A `where`
would need a sixth Shopee composite; on Enterprise an undeclared index does not
throw, it silently full-scans and bills the scan, so the honest trade is the
in-memory filter over a subcollection that holds one document per conta. Step 11
therefore declares **no index at all** and `firestore.indexes.json` is
byte-unchanged. Adding a `where` reds three tests, and the reason is that file,
not style. Since #1910 the scan lives in `@delfrance/data/admin/produtos`
(`sobreviventesShopee.ts`, re-exported by `integracoesComProdutoShopee.ts`), so
the `tools/migrations` anchor census reads the survivors through the same copy
the trigger's remove binds; its tests moved with it.

`anuncioShopeeVivo(raw)` — in `@delfrance/schemas`'s `shopeeLinkLeitura.ts`
since step 21, re-exported here by `statusAnuncio.ts` — is total and
non-throwing, and reads an ABSENT `estadoAnuncio` as VIVO — the safe direction:
a link step 9 imported whose `estadoAnuncio` was never folded must not
un-badge a produto (a #1911 DRAFT — `item_id: null` — is not vivo at all).
`contaDoLinkShopee` — in the same `shopeeLinkLeitura.ts`, re-exported here by
`integracoesComProdutoShopee.ts` — reads `contaProdutoShopeeOuterRef` (⚠️
**not** ML's `contaOuterRef`), with near-miss tests proving a
`contaOuterRef`-shaped document resolves to `null`.

⚠️ **Register 81 is open and is MIGRATION-WINDOW work** (root `CLAUDE.md` rule
8): whether a gen-2 Firestore trigger on this project needs Eventarc/Pub-Sub
enablement that no existing Shopee function needed. It is recorded in
`functions/DEPLOY.md`'s Cutover section, settled by the first deploy, never by
an agent.

⚠️ **A Firestore import fires no trigger.** A `prodshopee` document that arrives
in the cutover import — the legacy corpus carries them — therefore leaves its
produto's `integracoesComProduto` untouched until something WRITES that link
again. Surfaced here, not acted on and not a TODO: since the step-22 flip
(#1530) that array decides which Shopee contas the produtos table's pushes call
(`apps/web/lib/marketplace/push/run.ts`); its completeness on the imported
corpus is a migration-window question (#1910), never an agent's run.

### The push arm: codes 16 and 27

Step 3 parked both codes for this step; they now route to the **seventh**
`DestinoPush`, `anuncio`, and both `MOTIVO_PARADO` rows are deleted.
`tratarPushDeAnuncio` is reached through a **dynamic** import, deliberately: a
static one would drag `@delfrance/schemas` and the Admin collection handles into
the receiver route's own bundle, and a test bans it.

The handler re-reads `get_item_base_info` and **never writes a status from the
push body** — the body is a POINTER. Call budget: code 16 spends 2 calls (1 with
no link, 1 when the listing is gone), code 27 spends 1. `violacao` WINS over
`deboost` when a delivery carries both, because the motivo picks the operator's
REMEDY and labelling a takedown "rebaixamento na busca" sends them to the wrong
screen. An unmapped shop **DEFERS** (C25) with the shared unprefixed
`sem-conta` template — never an ack, because acking a delivery for a shop we
cannot resolve discards it; `ignorado-sem-vinculo` PARKS, naming the item.

`violacoesDeDetalhes` lives in its own pure module and is read by BOTH the
re-verify and the push handler, so the two can never drift (ruling O9). It reads
the deboost rows under **either** documented spelling, copies only the eight
modelled keys — an unenumerated prose key Shopee adds would otherwise reach
Firestore and every log line — and returns `{ violacoes, descartadas }` so the
discard count cannot be recovered wrongly later. `fix_deadline_time` and
`update_time` come out in MILLISECONDS, already floored at 2020-01-01.

The aviso `anuncioComViolacao` has ONE producer and FOUR resolvers (the code-16
handler, the re-verify, the publish read-back, and the `removido` arm), all
computing the same key through `chaveAnuncioComViolacao`. `params` never carries
`violation_reason` or `suggestion` — both are in `redact.ts`'s denylist, with
`violation_type` and `fail_error` the safe fields — and `params.prazo` is
OMITTED because the deadline rides the microsecond FIELD instead. The resolver
answers a TRANSITION, which is what an `avisoResolvido` counter counts.

⚠️ **O4 (probe-measured).** `get_item_violation_info`'s live SUCCESS body has
**no `error` key** at all, so a strict envelope parse failed the whole call
(register 73 closed: real). The transport gained a per-operation tolerance for
that ONE op, and every caller stays best-effort — a violation pull that refuses
keeps the STORED rows and says so through `violacoesLidas: false`, rather than
emptying them.

### The lifecycle surfaces

`pausarAnuncio` takes a SELECTION and makes **one** `unlist_item` call, answering
200 even when every entry was refused — a per-listing refusal is DATA. It
reconciles the response **by `item_id`, never by position**, writes nothing for
an accepted id absent from the read-back, classifies all three promotion-lock
spellings plus a `product.`-prefixed code, and orders its two doors from the one
literal `RELIST_PRIMEIRO` (so neither arm is dead code). Shopee's DAILY quota
comes back as `pausadoAte` — the next 00:00 UTC+8, pure arithmetic on
`deps.nowMs`, never an ambient timezone — while a BURST limit propagates.
⚠️ The bound and the single-produto rule are refused by the ROUTE, because the
orchestrator's assertion is a `ShopeeConfigError` and that class maps to 500.
A requested variation child is resolved to its anchor first
(`core/anchors.ts`), so pausing a child pauses the family's listing;
`produtosSemAnuncio` names the requested id.

`reverificarAnuncio` answers what the listing really is: it keeps the stored
`violations` when the pull refuses, marks a vanished model and never deletes one,
and writes an **empty patch (no write at all)** on an identical reading. Its
patch key set is exported as one list so a route or a test compares against a
single source.

⚠️ **Register 83 is only half closed.** The probe measured `unlist_item
{unlist: false}` re-listing a **seller-created** UNLIST item, so
`RELIST_PRIMEIRO = 'unlist'` stands. The Shopee **pre-launch** UNLIST — the
`error_set_normal_unlisted_item` case — is not reachable on that shop, and the
`update_item {item_status: 'NORMAL'}` fallback door exists for exactly it. The
caps row's `implementado` flipped at step 22 regardless; register 83 stays open
until a BR shop re-lists a pre-launch UNLIST.

## Out of scope, on purpose

So nobody reads a gap as a bug:

- **Stock (step 12) and price (step 13).** `update_model` cannot carry either
  anyway. `quantidadeParaPublicarShopee` and step 12's sender must agree **on
  the fold** — both run the shared core's kit arithmetic through Shopee's two
  bindings in `estoque/quantidadeEstoque.ts`, never a second copy (the #1087
  lesson) — and deliberately NOT on every number. The kit own-stock knob
  `SHOPEE_STOCK_KIT_INCLUI_PROPRIO` is SYNC-only: `opcoesPublicacaoShopee` pins
  it off at create, so with it ON the sender adds a kit's own stock on top of
  the number the listing was created with. (The category band's maximum is the
  other parameter the two do not share: publish clamps down to it, and the
  sync reads no band.)
- **Authoring a size chart, and detaching one.** Templates are authored in
  Seller Centre (no API), and the publish never sends a detach sentinel, so a
  `/medidas` entry that is removed leaves the live chart where it is.
  ⚠️ `size_chart` is an image id on write and a URL on read — never round-trip
  it (step 18 reads the URL's presence only).
- **Building a NATIVE kit — `../kits/`, never this folder (step 19).** The
  route and `publicar:anuncio` reach it through the dispatcher: a live
  native-kit link ⇒ `kit-atualizar` (or `--recriar` / `--converter-em-kit`), an
  `ehKitVirtualEfetivo` produto with no live link ⇒ `kit-criar`. The item
  planner here never builds a kit body; `produto-e-kit` is its defensive
  assertion (above). An ordinary ERP `ehKit` produto publishes like any other.
  The design is `../kits/README.md`.
- **`apps/web` (step 21; #1911 P8–P11)** — the produto tab (since #1911 also a
  draft's editor, «Descartar» and «Publicar»), the `anuncioStatus` provider row
  and the registry rows. The routes (step 11's three, #1911's three draft
  routes and its `canais` read) and the CLI land HERE.
- **`batch_add_item`**, and authoring `scheduled_publish_time` (it is READ, for
  the fold and for code 27).
- **`wholesale[]`** from the conta's `tabelasAtacado` — a recorded gap, and at
  Shopee mutually exclusive with per-model prices.
- **`description_type: 'extended'`, description images, `promotion_images` and
  video.** `description_type` is `'normal'` on both bodies.
- **`boost_item`**, `search_item`-based manual linking (an import IS the link),
  and `get_recommend_attribute` / `get_weight_recommendation` (not built by
  step 21; an open decision of listing authoring, #1911).
- **`delete_item` and `delete_model` have NO caller here.** Both exist in the
  package — `delete_item` for the probe's own cleanup, `delete_model` because
  `update_tier_variation` deletes by omission and a model is never deleted by
  this step. Recorded so a later reader does not read the absence as an
  oversight (registers 75 / 75's twin). Since step 19 `delete_item` has ONE
  production caller, outside this folder: the recriar's "ensure the old kit is
  gone" step (`../kits/recriarKit.ts`), sent only to an old KIT that reads live.
- **A dead-picture self-heal.** Shopee reports no parseable per-id message for a
  purged `image_id`; `error_param: Image not exist.` classifies to `sem-fotos`
  and the operator re-uploads. Recorded gap.
- **`brandshopee`.** Step 11 does not read the operator-curated shortlist: the
  marca cascade is `brand_id 0` ⇒ "No Brand", else the link's
  `original_brand_name`, else a BOUNDED `get_brand_list` paging loop, else
  `marca-sem-nome` on a create and `brand` omitted on an update. Since #1911
  P9/P10 the shortlist is typed (`marcaShopee.ts` in `@delfrance/schemas`) and
  read by `apps/web` only — the draft editor's brand picker stores the picked
  `brand_id` + `original_brand_name` pair on the link, which is what this
  cascade reads.
- **No ruleset regeneration, no new env var, no new index, no
  tasks-invoker entry.** Every schema addition is on a bare const, so both
  generated rulesets and both snapshots stay byte-identical.

## What is UNVERIFIED and what settles it

The step-11 continuation of the master plan's settle-live register. ✅ = closed
by the 2026-09-17 sandbox probe; ⏳ = open, with what would settle it.

⚠️ **Correction (step 12, 2026-09-21).** The step-11 `produto-e-kit` refusal
keyed on `ehKit` alone and blocked the legacy kit catalogue from ever being
re-published; it is narrowed to the native-kit predicate (`kitNativoDoAnuncio`),
at both producers. The first republish after that change can create listings for
produtos that were previously unpublishable — it is a deliberate correction, not
a regression.

| #   | item                                                                                                                                                                                                                                                           | state                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| --- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 67  | which fields Shopee's BR all-or-nothing validator actually counts                                                                                                                                                                                              | ⏳ the SG shop accepted the block AND the block minus `cofins` — one `update_item` from a BR shop                                                                                                                                                                                                                                                                                                                                                                                                     |
| 68  | whether `csosn` / `icms_cst` are alternatives, and whether the three unsent constants count toward the set                                                                                                                                                     | ⏳ same call. The one-shot retry is what makes this survivable                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| 69  | whether the SG sandbox exercises the BR `tax_info` path at all                                                                                                                                                                                                 | ✅ **no** — it ignores the block entirely and the read-back carries none                                                                                                                                                                                                                                                                                                                                                                                                                              |
| 70  | `upload_image`'s signing mode                                                                                                                                                                                                                                  | ✅ **Public**, accepted on a 600×600 PNG                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| 71  | the multipart field name (`image` vs `file`)                                                                                                                                                                                                                   | ✅ **`image`**, id at `response.image_info.image_id`                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| 72  | options per tier: 20, 50 or 100                                                                                                                                                                                                                                | ✅ not 20 — 21 options in one tier were accepted. ⏳ 100 since 2026-12-23, from Shopee's MY seller page; not measured on BR (row 334's publish answers it when it has one axis)                                                                                                                                                                                                                                                                                                                       |
| 73  | whether `get_item_violation_info`'s live body carries `error`                                                                                                                                                                                                  | ✅ **it does not** — hence the per-operation tolerance (O4)                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| 74  | `brandshopee` is untyped (`passthrough`), has no handle and no reader                                                                                                                                                                                          | ✅ **closed by #1911 P9** — typed legacy-tolerant in `@delfrance/schemas` (`marcaShopee.ts`, ONE reader `marcasDaContaShopee`; the rules surface stays `passthrough`), handle `apps/web/lib/data/marcaShopeeCollection.ts`, edited in the conta's Marcas section (`/canais/shopee/[id]`). Publish still never reads it                                                                                                                                                                                |
| 75  | `delete_model` / `delete_item` ship with no step-11 caller                                                                                                                                                                                                     | ⏳ nothing. Recorded so the absence is not read as an oversight                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| 76  | step 9's CLI prints `tax_info` KEYS only; this one prints keys AND values (C34)                                                                                                                                                                                | ⏳ a one-line docblock decision in a follow-up; step 9's file is untouched here                                                                                                                                                                                                                                                                                                                                                                                                                       |
| 77  | `ACAO_STATUS_ANUNCIO` lives in `mercadoLivreLink.ts` and is now read by a Shopee route                                                                                                                                                                         | ⏳ a mechanical move later; the VALUE must not fork                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| 78  | the promoted `trailingSegment` and `operacaoIdFromImpostoRef` are the same fold twice                                                                                                                                                                          | ⏳ a follow-up; collapsing them here would be a cascade change dressed as a cleanup                                                                                                                                                                                                                                                                                                                                                                                                                   |
| 79  | `ex_tipi` is not sent, so the emitted key set is CONSTANT                                                                                                                                                                                                      | ⏳ the day a BR shop refuses a block without it                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| 80  | no automated guard stops `packages/data` gaining an NF-e package dependency                                                                                                                                                                                    | ⏳ a PR-checklist clause; a boundary lint rule is out of scope here                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| 81  | Eventarc/Pub-Sub enablement for this codebase's first Firestore trigger                                                                                                                                                                                        | ⏳ **migration window** — `DEPLOY.md`'s Cutover, the first deploy, never an agent                                                                                                                                                                                                                                                                                                                                                                                                                     |
| 82  | what `item_status` / `scheduled_publish_time` hold after a failed scheduled publish, and WHY it failed                                                                                                                                                         | ⏳ **nothing settles it** — push 27 carries three fields, none a reason, and there is no success push. The handler writes what it reads and the aviso says the cause is unknown                                                                                                                                                                                                                                                                                                                       |
| 83  | whether `unlist_item {unlist: false}` really re-lists                                                                                                                                                                                                          | ⏳ **half open** — it re-listed a SELLER-created UNLIST. The Shopee pre-launch case is unmeasurable on that shop and the `update_item` door exists for it                                                                                                                                                                                                                                                                                                                                             |
| 84  | whether `attribute_list` / `image_id_list` replace wholesale on `update_item`                                                                                                                                                                                  | ⏳ the full lists are always sent, which is correct under either reading                                                                                                                                                                                                                                                                                                                                                                                                                              |
| 85  | whether an `image_id` expires or is reusable across items/shops, and whether `image_id_list[i]` ↔ `image_url_list[i]` is positional                                                                                                                            | ⏳ the per-integração `externalIds` scoping is the conservatism                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| 86  | whether a purged `image_id` is reported with a parseable per-id message                                                                                                                                                                                        | ⏳ recorded as a gap; no self-heal is built                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| 87  | whether a Storage-emulator host can ever appear in `arquivo.url`                                                                                                                                                                                               | ⏳ the allow-list's emulator entry is INERT today — a seeded emulator corpus                                                                                                                                                                                                                                                                                                                                                                                                                          |
| 88  | whether a PUSH envelope may enter `fixtures/__wire__/` (which holds RESPONSE bodies)                                                                                                                                                                           | ✅ sidestepped — the push-16 body stays inline in its test, and no new fixture was committed                                                                                                                                                                                                                                                                                                                                                                                                          |
| 89  | whether the conta's `operacaoOuterRef` is the right operação for a publish `tax_info`                                                                                                                                                                          | ✅ **yes** — the nota for an order from this listing resolves through that same operação                                                                                                                                                                                                                                                                                                                                                                                                              |
| 262 | `size_chart_info.size_chart_id` is accepted as a JSON NUMBER on add / update (announcement 1404 types it string)                                                                                                                                               | ⏳ the first BR publish with a matched template — the CLI's `lido de volta` line (step 18's register, home `../tabelaMedidas/README.md` §7)                                                                                                                                                                                                                                                                                                                                                           |
| 263 | `update_item` WITHOUT `size_chart_info` keeps a Seller-Centre chart                                                                                                                                                                                            | ⏳ sandbox / BR — the reason nothing here ever sends a detach                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| 264 | add / update answer a stale template id with the detail page's sentence; how a template of ANOTHER category is refused                                                                                                                                         | ⏳ BR — an unmatched sentence still surfaces as `desconhecido` with Shopee's prose                                                                                                                                                                                                                                                                                                                                                                                                                    |
| 265 | `get_item_base_info.size_chart_id` echoes the sent id; its value with no template (`0` / absent / `null`)                                                                                                                                                      | ⏳ sandbox — `lidaDeVolta` reads it raw                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| 267 | `size_chart` accepts an `upload_image` id from the default scene                                                                                                                                                                                               | ⏳ BR shop: one photo-only publish                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| 268 | the image validator's exact sentence, per photo or per call                                                                                                                                                                                                    | ⏳ BR shop: one refused photo                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| 269 | whether `support_image_size_chart: false` is ever answered for a BR apparel leaf, and honoured                                                                                                                                                                 | ⏳ BR shop: `get_item_limit` + one publish — the explicit-`false` withhold is the vetoable ruling                                                                                                                                                                                                                                                                                                                                                                                                     |
| 307 | a freshly created item appears in `get_item_list` (`update_time_from` inside the window) before the 240 s wait ends (#1911 P5)                                                                                                                                 | ⏳ BR shop: one create, then the scan at +240 s. A longer index lag is a RESIDUAL (the scan misses it and re-sends) — `AGUARDAR_ANUNCIO_INCERTO_SHOPEE_MS` grows                                                                                                                                                                                                                                                                                                                                      |
| 308 | `create_time` is populated on a just-created item's `get_item_base_info` (#1911 P5)                                                                                                                                                                            | ⏳ BR shop: same call. Non-gating — a `null` reads `desconhecido` and ENSURE refuses `criacao-incerta-ambigua` (fails closed)                                                                                                                                                                                                                                                                                                                                                                         |
| 309 | a CUSTOM tier (`variation_id: 0`, the D12 fallback) is accepted in a BR standardised (Fashion) leaf (#1911 P7, Q3)                                                                                                                                             | ⏳ BR shop: the first varied publish on a Fashion leaf with no binding entry. A refusal is a Shopee rejection; the fix is a STANDARD binding on `/variacoes`                                                                                                                                                                                                                                                                                                                                          |
| 310 | `get_item_list` honours `update_time_from` with NO `update_time_to` (filters — neither refused nor ignored), and the widest window it takes (#1911 P5)                                                                                                         | ⏳ BR shop: the 307 probe, plus one from-only call compared with an unwindowed walk. Refused ⇒ ENSURE throws on every re-run (lock released, record kept); ignored ⇒ a shop past 2 000 live listings answers `busca-de-anuncio-incompleta` every time. Both fail closed. Overlaps register 58 (inclusivity, maximum window)                                                                                                                                                                           |
| 311 | where Shopee's `get_item_list` offset cap ("get items offset over limit", `error_param`) sits for an UN-narrowed walk, against the 100-page / 10 000-row ceiling the kit scan and the first create's look-up share (#1911 P5b)                                 | ⏳ BR shop: one un-narrowed walk to the end. A cap below 10 000 ⇒ every first create (and every kit create) on a shop past it throws that `error_param` — nothing sent, the lock released (fail closed); the fix would be a narrowed walk, the mass import's documented mitigation (follow-up #2064)                                                                                                                                                                                                  |
| 312 | `get_item_base_info` returns every item `get_item_list` lists under `STATUS_BUSCA_KIT` (incl. `BANNED`, `REVIEWING`) (#1911 P6)                                                                                                                                | ⏳ BR shop: one page plus its base-info batch, compare the id sets. A systematic omission ⇒ every first create (and every kit create) on that conta refuses `busca-de-anuncio-existente-incompleta` / `busca-de-kit-incompleta` — fail closed; the fix would be to narrow the statuses. The kit arm's SECOND base-info read (a resumed `--recriar` / `--converter-em-kit`) is #2065's (PR #2073)                                                                                                      |
| 313 | a full first-create same-SKU walk (⌈n/100⌉ `get_item_list` + ⌈n/50⌉ `get_item_base_info`) of the largest conta (2 000–10 000 listings, Lucas) fits the route's 180 s less the 30 s margin (#1911 P6)                                                           | ⏳ BR shop: time one read-only walk (`--dry-run` walks nothing). Too slow ⇒ every route first create there answers 409 `PUBLICACAO_EXPIRADA` on every retry — nothing sent, the lock released — and the CLI (the lock's 300 s) is the path; the tab names the Seller-Centre exit instead (#1911 P11); follow-up #2064 would narrow the walk                                                                                                                                                           |
| 314 | a typed DECIMAL attribute value is accepted in the dot form the editor sends (`1.5`), and whether it reads back with a dot or a comma (#1911 P13)                                                                                                              | ⏳ BR shop: the first publish with a typed decimal. A comma read-back ⇒ the product import stores `1,5` verbatim and every republish of that listing sends it as stored (the publisher converts only read-form dates and refuses only `obrigatorio-ausente`): settle whether Shopee's WRITE accepts the comma too. The editor never shows it, because an imported listing is no draft. Only a draft holding such a value shows `tipo-de-valor` on its row (display only).                             |
| 315 | Shopee accepts a typed (custom) value for the search-sourced mandatory child 101237 «Fabricante» (#1911 P13)                                                                                                                                                   | ⏳ BR shop: the first publish with «Sem fio (…)» chosen on 100408 «Tipo de Conexão». Refused ⇒ that attribute needs `search_attribute_value_list`, which the ERP does not call (out of #1911; a yes from Lucas first); the editor offers a text input with a note that the search exists                                                                                                                                                                                                              |
| 316 | a typed value on a unit attribute (`format_type` 2) sent WITHOUT a unit: refused or stored (#1911 P13)                                                                                                                                                         | ⏳ non-gating. The editor forces a unit (fail-closed), so only an imported or legacy value can lack one; a draft holding one shows `unidade-invalida` («nenhuma»), and it is sent as stored, so its first republish settles it                                                                                                                                                                                                                                                                        |
| 317 | Shopee's answer to a `variation_option_name` beside a non-zero `variation_option_id` on `update_tier_variation`, when the name is the live option's own (#1911 P14a, R2)                                                                                       | ⏳ BR shop: the first republish of a listing with a standard option. A refusal arrives after `update_item`, in the model leg, as a provider failure naming no cause                                                                                                                                                                                                                                                                                                                                   |
| 318 | Shopee's answer to a variante's ERP name as `variation_option_name` beside a non-zero `variation_option_id` (`init_tier_variation` / `update_tier_variation`) for a STANDARD row stored blank (#1911 P14b, P14a open point 7)                                  | ⏳ BR shop: the first publish that authors an option from a standard binding row stored blank. Before P14b the blank itself went beside the id, unrefused and just as unmeasured. A refusal arrives as a Shopee rejection at the tier call: after `add_item` on a create (the listing then linked, UNLIST and model-less), after `update_item` on an update                                                                                                                                           |
| 319 | the read-back of a channel switched off in Seller Centre on a LIVE listing: listed `enabled: false` (shape A) or omitted (shape B) (#1911 P15)                                                                                                                 | ⏳ open, non-gating. BR shop: switch one channel off on a live listing, then one `get_item_base_info`. Shape B ⇒ the residual stands (an omitted off cannot be told from "never decided", and the fallback can send it once every stored ON channel stops validating); shape A ⇒ a trusted list carries the off and P15 honours it. The committed SG deleted-kit bodies already list every channel `enabled: false`: shape A exists, at least on deleted listings                                     |
| 320 | the read-back of `is_free: true` sent on a channel the editor ticked, and of an explicit `enabled: false` the editor wrote, after a draft's first publish (#1911 P16)                                                                                          | ⏳ open, non-gating. BR shop: publish one draft whose channels were chosen — one ticked «Frete grátis…», one switched off — then read write-back #2. The off one is never sent on this CREATE (`desligado-no-vinculo`; only an UPDATE sends an off, E-4); write-back #2 stores the read-back, stamped, so a ticked channel read back `is_free: false` is what a republish's stored pass sends, and whether the off one comes back listed `enabled: false` or omitted is register 319's shape question |
| 321 | Shopee's answer to `update_item` with `{ logistic_id, enabled: false }` on a LIVE listing — the E-4 off an item-arm update now sends — including a refusal that names `related_dependent_block_channels` (the channels whose disabling others depend on) (PR2) | ⏳ open, non-gating, **Lucas runs it before production**. Sandbox / BR shop: on a live listing, republish with one trusted-off channel; read the `update_item` answer and one `get_item_base_info`. Accepted ⇒ the channel reads off; a `related_dependent_block_channels` refusal ⇒ decide whether the update retries without that off or surfaces the sentence                                                                                                                                      |
| 334 | how many models a BR item may hold: guide 219 and the tier pages say 50, two Shopee SELLER pages (MY, SG) say 100, live BR listings hold 75 to 100 (2026-12-23)                                                                                                | ⏳ open, non-gating. The first BR publish of more than 50 variations answers it: accepted ⇒ 100 stands; `error_model_count_over_limit` or the «combinations … under 50» `error_param` (both read `opcoes-demais`) ⇒ give the CREATE a tighter bound of its own. ⚠️ Never lower `SHOPEE_MODEL_MAX_PER_ITEM` for it: republish and the price sync read it, and live listings already hold 100                                                                                                           |
| 335 | whether `add_model` is accepted right after `init_tier_variation`, onto positions the init declared and left empty (faq 164 and 188 say so in words)                                                                                                           | ⏳ open, non-gating. The same first publish: `add_model` in the step list, then the closing `get_model_list` with every model. A refusal leaves the first 50 bound and the listing UNLIST; republishing resumes                                                                                                                                                                                                                                                                                       |
| 336 | whether `update_tier_variation` takes more than 50 rows in `model_list` — its table states no length                                                                                                                                                           | ⏳ open, non-gating. The first Republicar of a live listing of more than 50 variations. ⚠️ Never split it: a part of the list drops the models of the others                                                                                                                                                                                                                                                                                                                                          |

Also unmeasured, and not a register line: nothing in this folder has met a BR
shop. The `esperar` of 5 000 ms, the re-list door order, the daily-quota reset
instant and the four `failed_reason` families are doc-and-probe facts, and the
first real listing is the first time any of them is observed in production.
