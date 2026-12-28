# `lib/shopee/produtos/` — the product import (step 9, #1517)

The design notes for the step that turns a Shopee anúncio into an ERP produto.
`apps/shopee/CLAUDE.md` keeps only the rules a reader must not break and points
here for the reasoning; this file is where the detail lives, in the root
`CLAUDE.md`'s sense of "detail lives where it is cheaper". The reconciled design
and the wave reports that produced this folder are in the step-9 review
directory named by the PR that closed #1517.

## The twenty-two modules, in five families

The families are the seam, not a filing convention.

- **The seam** — `itemLido.ts` (the `ItemLido` record and every `Deps` type, the
  one-read-then-hand-down rule), `eixos.ts` (the ONE package-dimension axis
  map, asserted as a bijection), `produtoIds.ts` (the deterministic
  conta-scoped ids) and `errosImportacao.ts` (`ShopeeImportBlockedError` + the
  persisted `MOTIVO_IMPORT_BLOQUEADO` vocabulary, which is also `respond.ts`'s
  422 arm, and the mass-import scheduler's closed-valve error).
- **The pure half** — `mapeamento.ts` (listing → produto fields, the ML fill
  rule and carve-out verbatim), `taxonomiaShopeeCore.ts` (tiers, options, the
  `tipoDeVariacao` fold and the `linksVariacoesShopee` merge, all as data) and
  `planoImportacao.ts` (the ORDERED write plan). No clock, no Firestore, no wire
  call — which is what lets the CLI's dry run print exactly what a live run
  would write.
- **The IO half** — `resolveProduto.ts` (the import-direction cascade, and
  since #1911 the evidence-only choice of a draft to adopt), `links.ts`
  (resolve-then-write, never delete — the one `prodshopee` delete is a draft's
  discard, in `../anuncios/rascunho.ts`; plus the guarded adoption arm),
  `taxonomiaShopee.ts` (the
  guarded grupo write and the per-dispatch memo), `categoriaShopee.ts` (the
  `shopee-<id>` chain off step 10's cached tree and the category-tree memo),
  `fotosShopee.ts` (the retriable picture unit), `estoquePrecos.ts` (the guarded
  price patch and the stock row), `variacoesShopee.ts` (the children and
  `filhoUnicoId`) and `importarAnuncio.ts` — the orchestrator, `preparar`
  (write-free) → `planejar` (pure) → `aplicar`.
- **The kit arm** — `kitShopee.ts`: `get_kit_item_info` read as a listing, every
  component resolved first, an ERP kit produto or a refusal; and
  `temModelosDosComponentes.ts` (step 19), the ONE batched `has_model` read of
  a kit's component items that decides which model id each component is asked
  for. The two deterministic kit-link ids it writes at come from
  `../kits/idsKit.ts`, shared with the step-19 kit create.
- **The job and its surfaces** — `importacaoMassa.ts` (the resumable
  `importacoesShopee` job: `iniciar` / `processar` / `finalizar` / `cancelar`,
  the scan, the two queues, the dispositions) and `shopeeMassImportTasks.ts`
  (the SECOND Cloud Tasks scheduler in this app, onto `processShopeeMassImport`);
  `corpoImportacao.ts` (the app's first POST bodies), `lerAnuncio.ts` (the
  single-id read that ends on the same `montarItemLido` the job calls) and
  `importarAnuncioCli.ts` + the `scripts/importar-anuncio.ts` it backs.

## The design, clause by clause

The step is the first WRITER of the two link collections `prodshopee` /
`variashopee` — step 5 built them as readers, which is why every Shopee order
line on staging still resolves to no produto. Three callers, one code path: the
`importar` route (one item), the `importar-anuncio.ts` CLI (one item, dry-run by
default) and the resumable `importar-todos` job (the whole catálogo).

**One read, then hand it DOWN.** The importer never issues an item call. It
takes an `ItemLido { base, models | null, taxInfo | null, kit | null, itemId }`
assembled ONCE — by the job in a BATCH (`get_item_base_info` for up to ten ids
per dispatch, reconciled **by `item_id`**, never by position), or by
`lerAnuncio.ts` for a single id, both ending on the same `montarItemLido`. A
`tag.kit` listing asks for `get_kit_item_info` and **never** `get_model_list` —
though the single-item read pays for one `get_item_base_info` first, because
`tag.kit` is read off that row; only the job's `filaKits` drain skips it.
Otherwise `has_model === true` asks for `get_model_list`. What `get_model_list`
answers for a kit is now MEASURED (step 19 probe #1, SG sandbox): the kit's own
models with Shopee's DERIVED stock — and no component, which is why the import
still reads `get_kit_item_info`. Since step 19 a kit read adds ONE batched
`get_item_base_info` over its component items (`temModelosDosComponentes.ts`,
≤ 50 ids per call, no cache) for their `has_model`: a component item with no
variations reads back a NON-ZERO hidden default `component_model_id` that its
own `get_model_list` never shows, and only `has_model === false` says it is
that hidden id rather than a variation.

**`preparar` → `planejar` → `aplicar`, and the split is structural.**
`prepararImportacaoShopee` is write-free — no bucket, no fetch, no writer
anywhere in its call graph, proved by a FakeDb that throws on every write verb,
not by a comment. `planejarImportacaoShopee` is pure, so the CLI's dry run
prints exactly what a live run would write. `aplicarImportacaoShopee` executes
that plan in ONE order: **taxonomia → categorias → the guarded price patch →
produto → extraData → estoque → the parent link → each child → `filhoUnicoId` →
photos.** Two placements are load-bearing rather than tidy. _Taxonomia first_,
because a lost grupo race refuses the whole ITEM and must do so before any
produto exists — proceeding with a partial taxonomy leaves children whose
combinations mismatch next time, and the combination rung then mints DUPLICATE
children, a permanent duplicate bought for a transient conflict. _The price
patch before the produto merge_, because the merge always writes (it carries
`ultimaModificacao`) and so bumps `updateTime`: merging first would make the
price precondition assert a stamp we had just invalidated ourselves, failing
every price-writing import. That precondition is the `updateTime` of the
PREPARO's read of the produto, carried on the plan (`EscritaDePrecos.lastUpdateTime`)
— never a re-read in the writer, which would guard only its own last line and
silently revert an operator's save made during the preparo. Taxonomia and
categorias write no produto, so the stamp goes stale only when someone else
wrote the document, and the item then re-plans once. The guard sees that one
document: a child created in the window without a write to the parent (the
ERP's family-forming writer does stamp the parent's `filhoUnicoId`, and is
seen) lets the parent's price land, and `onProdutoChanged` then propagates it
onto that child unless `propagatePriceToChildren` is `false` — accepted,
documented in `estoquePrecos.ts`.

**Links resolve, then write, and NEVER delete.** The parent cascade is
`prodshopee (item_id, conta)` → `produtos (sku == item_sku, paiId == null)` →
create at the deterministic id; the child cascade is
`variashopee (model_id, conta)` → `produtos (sku == model_sku, paiId == parent)`
→ the combination match → the combination without an axis only ONE side has and
that holds ONE option there (`eixosDeVariacao.ts`: a listing sold by size alone
is the family that also carries its one colour) → create. ⚠️ **Create is for a
variation the ERP lacks, never for a miss**: when the family has variations and
the model fits none because the axes differ, two fit, or its match is linked to
another model of the conta, the whole item is refused (`variacoes-nao-casam`)
before any write. So is a model Shopee sends without readable options, and one
whose options a free variation of an uneven family holds only in part. Minting there put a DUPLICATE beside the real variation, and
the duplicate, not the real one, held the Shopee link and a stock of its own.
A link marked `modeloAusenteEm` claims nothing: a variation deleted and created
again on Shopee has a new `model_id`, and takes this listing's dead row over.
Ordinary listings only: a native kit keeps its own scoped cascade. Every rung reads `limit(2)`, because the
second document is the whole signal: duplicate links are resolved by
lexically-first doc id with one log line, and nothing is ever deleted — a link
we did not write may be the only binding a legacy row has. Two inconsistencies
refuse the item BEFORE any write too: a `prodshopee` found under a CHILD, and a
`variashopee` pointing at another family. `model_id: 0` still creates the child
and just skips the link (counted in `semLink`); a listing with no models writes
no `variashopee` at all. ⚠️ **A native KIT is the one place a link id is
DERIVED** (step 19, #1527): a kit has a second writer the resolve cannot see —
the kit create writes its link right after `add_kit_item` answers, with no
document before it — so a NEW kit listing link (rung 1 missed) is written at
`idDoVinculoDeKit(integracaoId, item_id)` and every NEW kit-model row at
`idDaVariacaoDeKit(linkDocId, model_id)` (`../kits/idsKit.ts`), both through
the existing merge-at-id applier. The create computes the same ids, so an
import that runs before, during or after the create's link write lands on the
SAME documents. A hit keeps the id it was found at, and an ordinary listing
keeps `add`. And the kit's CHILD cascade is scoped to its own listing: the
claim check and the link reuse ignore the rows of ANOTHER listing the children
carry (the old kit of a recriar, a superseded ordinary listing, a removed one),
which would otherwise decline every child and mint duplicates.

⚠️ **The ONE `prodshopee` delete in this app is a DRAFT's discard, and it is
not the import's** (#1911, P4). The draft route's `rascunho/descartar`
(`../anuncios/rascunho.ts`) deletes a document Shopee never answered for
(`ehRascunhoShopee`: no `item_id`, not `kitNativo`) — never a listing link and
never a `variashopee` row (a draft has none). It is rule 7 tiers 3 + 1,
`delete({ lastUpdateTime })` against the snapshot that decided: no publish lock
in progress (nor in its post-expiry grace), the stored projection equal to the
`base` the operator saw, and an `incerta` draft only on the operator's
attestation; a lost precondition re-decides. A publish whose create lands
afterwards `add`s a fresh link (the claim in `../anuncios/reservaRascunho.ts`),
so a discard never orphans a listing. Everything above still holds for every link the import resolves:
merge or add, never delete. `links.ts`'s docblock says the same.

**A DRAFT is adopted only on EVIDENCE (#1911, P5 — D5 / K1-8).** A draft's
first `add_item` may answer nothing usable (a network drop, `error_server`, a
crash after the send) while Shopee created the listing anyway; the publish
then holds an UNCERTAIN create (`criacaoIncertaDesde`, or a lock left behind).
When the import later meets that listing, the SKU rung binds it to the
draft's produto and rung 1 finds no link for it — and without this rule the
import would `add` a SECOND `prodshopee` while the draft stayed `incerta` for
ever. So, on the SKU rung only, for an ordinary listing (never a kit) with NO
link at all (a stale rung-1 row is still its link), `resolveProduto.ts` reads
the produto's whole `prodshopee` subcollection (no `where`, no index) and adopts
a draft only when `veredictoDeAdocaoShopee` answers `adotavel`: a draft of THIS
conta whose attempt window (`janelaDaCriacaoIncertaShopee` — the uncertainty
record, else the lock's `desde`) exists AND holds the listing's `create_time`
(`criadoNaJanelaShopee === 'dentro'`, i.e. no earlier than ⌊desde/1000⌋ − 300 s).
Both predicates are `@delfrance/schemas`'s, the ONE copy the publish's own
look-up (`../anuncios/criacaoIncerta.ts`) decides with. **No legacy draft is
ever adopted** — none carries evidence — so the post-cutover mass import
replaces no draft's content; a never-sent draft, a listing created BEFORE the
window (an older same-SKU listing), an unknown `create_time` (one log line —
fail-closed) and two adoptable drafts (one warn) all keep today's `add`, the
draft byte-for-byte untouched. The plan then writes an ADOPTION, not a merge
(`EscritaDeAdocaoDeRascunho`): the import's fields WITHOUT the `...existente`
spread, `dataCadastro` only when the draft has none, and `publicacaoEmCurso`,
`criacaoIncertaDesde` (with its `criacaoIncertaSku`) and `falhaPublicacao` cleared — a lock left on the link
would read `em-andamento` / `incerta` for ever and block the produto's other
drafts on the conta. `links.ts` applies it as rule 7 tier 1, each pass on a
FRESH read that RE-DERIVES the verdict: still adoptable ⇒
`update(…, {lastUpdateTime})`; `item_id` already ours (the publish's claim got
there first) ⇒ the plain merge, nothing cleared; gone, claimed by another
item or no longer adoptable ⇒ `add` (two linked listings, never a lost
`item_id`); `FAILED_PRECONDITION` ⇒ re-derive, a third loss rethrows. A live
publish lock does not block it — the run that held it refuses to send on its
pre-send re-read, or converges through its claim. Accepted residual: Shopee's
content wins over a draft edited while `incerta` (the operator authored it for
the listing that now exists). The mass import goes through the same resolver,
so `processMassImport` (the functions bundle) carries it.

**`kitNativo` is stamped on every listing link, on both branches.**
`dadosLinkListagem` writes `ehKitDe(base)` — `true` for a native Shopee kit,
`false` for an ordinary listing — unconditionally, so a stored `null` or a
stale value converges on the next import. It is the ONE writer of the flag that
steps 11, 12 and 13 use to refuse a native kit (`kitNativoDoAnuncio`,
`podeEnviarEstoqueShopee`), and it is Shopee's `tag.kit`, never `produto.ehKit`:
an ERP kit is an ordinary Shopee listing and keeps syncing. The kit arm gets
`true` because `anuncioDerivadoDoKit` PINS `tag.kit: true` rather than copying
the caller's tag. ⚠️ Until 2026-09-28 the builder did not write the field at
all, so a link imported before then reads `null` — which SENDS — until that
listing is RE-imported: through the `importar` route, the CLI, or
`importar-todos` with `atualizarCadastrados` on. ⚠️ A default `importar-todos`
run heals nothing — it skips every listing that already has a link
(`idsJaVinculados`), kits included.

**The brand is stamped as a PAIR (#1911, C9).** `dadosLinkListagem` writes
`brand_id` AND `original_brand_name` from the same `base.brand` — Shopee's name
verbatim, both `null` when the read carries no brand — on both branches. Before
#1911 it wrote the id alone, and the `...existente` spread kept the name of the
brand the listing USED to have: a brand changed in Seller Centre and then
re-imported paired the NEW id with the OLD name, which publish's brand cascade
sends unchecked (a stored name skips the `get_brand_list` walk, `resolverMarcaDoAnuncio`
in `../anuncios/publicarAnuncio.ts`). Publish's write-back #2 writes the name
with the same expression, so both writers agree with the read they just made.
Self-healing, no migration: the next import of a listing converges its pair —
with the same caveat as `kitNativo` above, since a default `importar-todos`
skips listings that already have a link. Rung 1 never reaches a DRAFT
(`item_id: null`): it resolves by `item_id`, and a draft's brand is the
operator's pick, refused at publish as `marca-nao-escolhida` while unpicked.
The one way the import writes a draft is the evidence-only ADOPTION above, and
it writes the pair from the read like any other link.

**The grupo write is ADR 0011 tier 1.** `update(patch, { lastUpdateTime })`
naming only `variacoes` / `variacoesIds` / `linksVariacoesShopee` /
`ultimaModificacao`, `create()` for a new grupo. A lost precondition is answered
by re-reading and **RE-PLANNING the whole item exactly once**, against a FRESH
memo — never by re-applying the same patch, which would write the loser's values
over the winner's, the precise thing the precondition exists to stop. A second
loss is `taxonomia-em-conflito`, contained per item, with no PRODUTO written
because taxonomia is first — a grupo this item already created or patched DOES
survive the refusal, which is why the next pass re-plans against a fresh read
rather than assuming a clean slate, and why the CLI prints a different last line
for that one motivo. ⚠️ **The memo absorbs its own writes**: one
`MemoDeGrupos` per dispatch, a single full read of `grupoDeVariacoes` loaded
lazily on the first `has_model` item and updated in place by every grupo this
dispatch creates or patches — so ten items of the same shape do one read, not
ten, and the second item sees the grupo the first one minted instead of
creating a twin or spending its single re-plan against its own sibling.

**The `linksVariacoesShopee` entry is found by the SHARED key (#1911).** Which
stored element is a grupo's entry for (conta, LEAF category) is
`ehEntradaShopeeDaChave` / `resolverEntradaShopeeDoGrupo` in `@delfrance/schemas`,
the same key the publisher's tier builder resolves the pair by
(`../anuncios/README.md`). The merge (`fundirLinksVariacoesShopee`) and rung 1 of
the variante cascade read it; rung 1(b) (`linkDoGrupoCasa`) asks about a conta
in ANY category, so it is not the key, but its conta half is the same `idDoRef`
fold. That fold applies to the STORED conta only: a stored
`documents/integracao/int-1` is merged INTO for `int-1`, never twinned, and
`int-12` stays another conta's entry, untouched. A bare stored id behaves
exactly as before, and the import itself always writes the bare id. An element
the strict schema refuses is still kept VERBATIM. When it is the only element
naming the pair, the import appends its own readable entry after it, and from
then on the publisher binds that entry instead of refusing the unreadable one
(unchanged by #1911).

**Estoque and preços.** Prices are the first BRL `price_info` entry —
`original_price ?? current_price` onto the conta's **normal** table only (a
non-positive `original_price` falls to `current_price`, because Shopee
zero-fills the field). The promotional table is never written: Mercado Livre's
#803 settled that it belongs to promotions the operator authors in the ERP, and
step 9 takes the same stance, so `tabelaPromocionalOuterRef` rides the deps as a
documented no-op. A no-model listing carries the parent's `precos`; a has-model
listing gives each child its own, and when the import FORMS the family — it
CREATES the parent, or the parent is an existing produto with NO children yet —
it decides that parent by **the family rule** (`planejarPrecoDaFamilia` in
`mapeamento.ts`, Lucas 2026-09-28 — the one copy, reached by the listing planner
and the kit arm alike through `mapearProdutoPai`): every model priced and all
the same in reais (`mesmoPrecoEmReais`, `10` ≡ `10.004`, `10.00` ≠ `10.01`) ⇒
the parent takes that price and `propagatePriceToChildren: true`; otherwise
(they differ, or one is unpriced) ⇒ no parent price and `false`; no normal
table or no model priced at all (the SGD sandbox) ⇒ neither. Its premise is that
the children carry Shopee's prices, so it needs the option that prices them:
`importarPreco` on CREATE, and BOTH `importarPreco` and `sobrescreverPreco` on
the childless produto — its parent is overwritten under the second, but every
child is CREATED under the first, and with that one off the children hold no
price, so turning propagation off would leave every model unpriced where the
import before the rule kept pricing them from the parent. Outside the premise
the parent answers what it did before the rule (`opcao-desligada` or
`pai-com-filhos`), no price and no flag. On CREATE both go in the create
document; on the childless produto
they ride the SAME guarded dotted-path patch as any parent price
(`update(…, { lastUpdateTime })`, rule 7 tier 1), so price and flag land
together or not at all — a flag alone (models priced apart) takes the same
guard, and an old price is never deleted. Why: the price sync (step 13) and the
publish (step 11) price a model from the PARENT when it propagates (the schema
default), so a parent created with no price and no flag priced every model
`null`, and a childless produto matched by SKU priced every model at its OLD
price. Neither case has children to overwrite: every child is a model this same
import creates with at most its normal-table price, so a trigger copy of the
parent's map onto them changes no price in reais, and `precoDaFamilia.test.ts`
pins the round trip for both — import, then `precificarItem` and the publish's
`prepararPublicacao`, and every model lands on its own Shopee shelf price (a
model Shopee leaves unpriced stays unpriced). ⚠️ **A
re-import of a parent that ALREADY owns children writes it NEITHER a price NOR
the flag** — the parent reports `pai-com-filhos` (or `opcao-desligada`), exactly
as before the rule (Lucas's second answer, 2026-09-28: "only when creating" —
a produto with no children counts as a family being formed, because none of the
reasons below exists without children). That flag is the operator's and it
governs every ERP child in every tabela, not just this listing's models in the
normal one: turning it on makes the produto trigger replace each child's WHOLE
`precos` map with the parent's (erasing per-variation prices in other tabelas,
and repricing ERP variations absent from the listing), turning it off strands
children that relied on the parent elsewhere. So for a family the round trip is
NOT promised — a propagating parent keeps pricing every model from its own map,
and the children's own prices the re-import writes are read only once the
operator turns propagation off (pinned in the same file). ⚠️ The create-race arm
(`.create()` ⇒ ALREADY_EXISTS ⇒ a merge of the create document) merges NEITHER
field the rule decides on a has-model listing (`camposForaDaCorrida`): the
CREATE decision assumed a new document, and the one already at the
deterministic id is not always a racing twin — a parent an earlier attempt
created and never linked (a blank or ambiguous `item_sku` misses the SKU rung)
lands there too, and may hold an operator's price. The link is written before
any child, so that document is childless unless something attached one since,
and it is then decided like the childless produto it is: the importer asks
whether it has any ERP child (`produtoJaTemFilhos`, one `paiId ==` query with
`limit(1)`, served by the `produtos (paiId, nome)` composite by prefix — no new
index), and with none it applies the rule as for a childless produto (both price
options) through the same guarded patch (`precosPaiNaCorrida`). The preparo
never read that document, so the stamp is the arm's own read of it, taken
before the child query and before the arm's merge (the merge leaves the two
keys alone, so it can go second); with a child it writes nothing more, since
that family's price and flag are the operator's. A no-model listing's race arm
is unchanged. ⚠️ Every other guarded parent patch asserts the stamp of the
PREPARO's read, so a save landing anywhere in the preparo → patch window makes
it lose and re-plan; what no single-document guard sees is a child created in
that window without a write to the parent, whose map the produto trigger then
overwrites when the flag ends up `true` (documented in `estoquePrecos.ts`). Estoque is Σ
`seller_stock[].stock` (never `shopee_stock`) plus `reservaEfetiva`, and it is
**never written on a parent that has children** — gated on the payload's
`has_model` OR the ERP's own `paiJaTemFilho`, because a parent row and child
rows would double-count the same units. A missing `depositoOuterRef` skips the
leg with one log line.

**Photos are last, and retriable.** After the produto and link writes, paired
`image_url_list[i]` ↔ `image_id_list[i]`, skipping ids already cached on this
integração's arquivos; an SSRF host allow-list (`shopee.<tld>` with at most one
extra label, `susercontent.com`, https only — `shopee.com.evil.co` is refused),
non-`image/*` rejected, `sha512(bytes)` as the content address. A picture-level
failure skips and counts; infra propagates. The log carries the host and the
`image_id` and never the URL.

**Two memos a caller must pass, and they fail differently.** `deps.grupos`
absent ⇒ the taxonomy module builds its own (correct, just one read per item
instead of per dispatch). `deps.categorias` absent ⇒ **the categoria leg is
SKIPPED entirely**, with one `console.warn` — no failure, no partial chain. That
asymmetry is deliberate: a category tree is step 10's cached read and an import
must not block on it, but a silently unlinked categoria must still say so once.
The job, the route and the CLI all pass both.

**Deterministic produto ids, scoped to the CONTA.** Parent =
`sha256("shopee|<integracaoId>|<item_id>")`, child =
`sha256("<parentProdutoId>|<model_id>")`. Conta-scoped, not shop-scoped, because
every other Shopee identity here already is — the pedido id digest, both link
documents' `conta*OuterRef`, and the `arquivos.externalIds[].integracaoPath`. A
second integração over the same shop therefore forks consistently instead of
converging one thing while everything around it stays forked. The legacy Flutter
id was `sha256(now µs + 20 random chars)`, non-deterministic, so there is no
preimage to inherit and no reason to try. The two kit LINK ids are the same
idea one collection down (`../kits/idsKit.ts`): `sha256("shopee-kit|<integracaoId>|<item_id>")`
for a native kit's listing link — the `shopee-kit` prefix keeps it from ever
equalling the parent produto id of the same listing — and
`sha256("<linkDocId>|<model_id>")` for each kit-model row.

**Kits (K1).** A `tag.kit` listing reaches `kitShopee.ts` and never
`importarAnuncioShopee`, which refuses it outright rather than minting a simple
produto for something that is not one. The kit page is a DIFFERENT page —
`attributes` / `brand_info` / `pre_order_info` / `tier_variation_list`, a
`category_id` that is an array in the docs and a scalar in the sample — so
`anuncioDerivadoDoKit` translates it ONCE into a listing-shaped record through
the package's own row schema, and everything downstream is the same code an
ordinary import runs. The parent produto is `ehKit: true`, one child per kit
model with its own `componentesKit` keyed by component produto id (duplicates
SUMMED), and **no estoque row** — a kit's stock is its components'. The kit
page carries no currency, so its price is assumed BRL unless a `price_info`
entry declares otherwise (kits exist only for BR sellers, `announcement 1310`).
⚠️ **Chicken and egg, and the refusal is the answer.** Every component is
resolved first, and if ANY of them is not yet linked to an ERP produto the whole
kit is refused with `kit-componente-nao-vinculado` **before a single write** —
so a kit imported into a fresh catálogo fails, and the same command succeeds
once its components have been imported. Run it twice; that is the design, not a
retry loop. Kits are drained LAST by the job (`filaKits`), which is what makes
"twice" usually unnecessary in a full catalogue walk. Creating a kit ON Shopee
is step 19's, and the free availability probe for it is the shipped
`taxonomia/limites/kit` route.

**Kits, step 19 (#1527).** Five more rules, all in `kitShopee.ts`.
_Components:_ a component is asked for by the schemas' ONE default-model rule
(`modeloDoComponenteKit` over the batched `has_model`): a plain item's hidden id
becomes `0` and binds on its listing link, which the import then HOPS to its
sellable unit (`unidadeVendavelDaRaiz`, the SKU rungs' own rule) — a plain
listing's owner is a família-de-um wrapper, and a map keyed on the wrapper
breaks #1450. _The recipe never silently reverts a pending edit (R-t, Lucas
L10(2)):_ per child the import compares Shopee's resolved recipe with the
child's STORED one through the ERP fingerprint `chaveReceitaKitErp` — equal ⇒
proceed; different while ANY of the child's rows on an ACTIVE native kit of the
produto (this listing's or another live one's) carries a stamp that is not the
current fingerprint ⇒ that child's map is KEPT, nothing is stamped, the aviso
stays open and the result reports `receita-divergente`; otherwise Shopee's
recipe wins, as before. A família de um whose member is kept gets no mirror on
the parent either. ⚠️ A família de um ALSO checks K's own stored fingerprint
(`chaveDoPaiDaFamiliaDeUm`, R1-RT7-01): K differing from its member means K
holds an edit the sole-member mirror has not delivered yet, so Shopee counts as
equal only when it folds to K's recipe — the import then completes the mirror
and stamps K's — and otherwise the member is KEPT and `receita-divergente`
reported, whatever the stamps say. A listing whose link is superseded or
removed writes no recipe at all. _Where `receita-divergente` surfaces (OP-1):_
the `importar` route's JSON (`kit.avisos`), the `importar:anuncio` CLI (one
`aviso do kit` line per warning in text mode, the same array under `--json`)
and, in the `importar-todos` job, one `console.warn` per kit with ids only. The
job REPORT carries no counter for it: that warn line and the aviso itself are
the only signals of a kit the job imported while keeping the ERP recipe.
_The stamp (R-4):_ every kit-model row it writes carries
`receitaKitConferida` = the fingerprint of the recipe written (fold-equal by
construction: that recipe IS the read-back) — except an ADDRESS-UNFAITHFUL
recipe (R2-F2): when two different Shopee addresses (another item, or another
model of the same item) resolve to ONE produto (`receitaFielAosEnderecos` says
no), the produto-level fingerprint is coarser than what Shopee holds, so the
map is still written but the row is NOT stamped and an earlier stamp on it is
CLEARED — the aviso opens. An EXISTING row whose recipe is already EQUAL is
stamped FIRST — a flat `mergeIfExists`, before any produto write — so the
recipe trigger those writes fire already reads it. ⚠️ Never when Shopee's
recipe WINS: there the stamp rides the row's own merge AFTER the child write,
because a stamp is never written ahead of the produto it describes — an import
that died in between would leave rows that read exactly like a pending ERP
edit, and every later import would keep the stale recipe (PR #1865 review). The
trigger the child write fires may open the aviso for a moment; after the writes
`reavaliarAvisoDeReceitaKit` re-decides the (conta, kit) aviso once, motivo
`importado`, and its newer clock resolves it. An import that dies between the
child write and the row merge converges on the next import while Shopee still
holds the same recipe; a second Seller Centre change before then is the
accepted double fault the `kitShopee.ts` docblock names: the aviso asks the
operator which recipe is right (edit the ERP kit to Shopee's, or recreate). _Família de um (R-u):_ a one-model kit imported onto a parent that
is a família de um binds its model to `filhoUnicoId`, never a new child. _The
single-model tier:_ the create publishes a família de um under tier `Kit` /
option `Padrão`; the import reads that exact pair as NO tier, so it plans no
taxonomy and leaves the member's variation fields alone. Step 9 never writes
`ehKitVirtual` — publishing as a native kit is the operator's decision.

**The job's dispositions, in one paragraph.** A `running` job scans one page
when both queues are empty, drains up to ten items per dispatch (forty with
`importarFotos: false`) and checkpoints after EVERY item. A **burst** rate limit
stops the drain, checkpoints and re-enqueues with
`scheduleDelaySeconds = retryAfterSeconds ?? 60` — it is never a per-item
failure row and never an attempt. The **daily** quota, and the first-attempt
classes (reauth, missing credential, a conta not configured or of the wrong
tipo, no shop id, an invalid credential, `ShopeeConfigError`, the Tasks valve
closed), stamp the job `failed` immediately — retrying them buys nothing and the
ladder would only delay the truth. Transient API / network / HTTP / Firestore /
`TypeError` are thrown into the 3-attempt ladder, and the final attempt stamps
`failed`. An item-level block, API error or schema error is CONTAINED as one
`failures[]` row. ⚠️ **The cursor is the SERVER's** (register item 66): the scan
reads `next_offset` only while `has_next_page`, treats a non-advancing offset as
exhausted, and treats `has_next_page: true` with NO usable `next_offset` as a
TERMINAL failure — never as silent exhaustion. The sandbox probe measured
`next_offset` ABSENT on a page that still had room, so its presence is not
guaranteed and its absence must not be read as "done".

**A busy start** (a `running` job already exists for the conta) answers 409
`SHOPEE_MASS_IMPORT_RUNNING` with the running job's `jobId` (step 21), so the
`/canais/shopee` card attaches to that job instead of offering a dead button.

**`finalizarImportacaoShopee` is the ONE transaction under `produtos/`**, class
B, and the transaction inventory carries the whole race analysis: `status` has
two uncoordinated writers (the dispatch stamping a terminal state and the
`cancelar` route stamping `cancelled` mid-drain), so both `status` and
`integracaoId` are re-derived from the `tx.get` snapshot and a concurrent winner
turns the call into a `not-running` no-op instead of a clobber. Every per-item
checkpoint is deliberately OUTSIDE it — they write no `status`, so they cannot
bury a terminal state.

**No ruleset regeneration.** Step 9 touches no `*Meta` permission or path, no
`PERM` and no validator whitelist: `importacaoShopee.ts` and
`shopeeLinkVariacoes.ts` are bare consts rather than `DomainSchema`s, and the
widened `item_status` enum is a field's value set, not a rule input. So
`gen:rules` / `gen:rules:e2e` are **not** run and the two snapshots do not move.

**Out of scope, on purpose**, so nobody reads a gap as a bug: publishing,
updating or pausing a listing (step 11), pushing stock (12) or price (13), size
charts (18 — the pick lives on `tabMedi`; the read-back `size_chart` URL is only
publish's diagnostic echo, never round-tripped onto the produto), creating a kit
ON Shopee (19), and `integracoesComProduto` / any Shopee link trigger — step 11
added that trigger, and `/produtos` has shown the Shopee badge since. Per-option and description images are a
recorded gap at Mercado Livre parity.
