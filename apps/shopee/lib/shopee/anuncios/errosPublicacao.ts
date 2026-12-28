/**
 * The two per-PRODUTO refusals of the Shopee publish direction (#1519, step 11)
 * and the PERSISTED vocabularies that go with them.
 *
 * The split mirrors `produtos/errosImportacao.ts` exactly: the vocabulary and
 * the classes in one small module, the mapper (`problemasPublicacao.ts`, which
 * turns a Shopee `error` code into a {@link ProblemaPublicacao}) elsewhere. What
 * is new is that publishing has TWO refusals rather than one, because it has a
 * before and an after:
 *
 * - {@link ShopeePublishBlockedError} — **pre-write.** The publisher read the
 *   produto, the link and the conta and decided the body cannot be built. It is
 *   raised before any Shopee LISTING write for this produto — Shopee READS may
 *   precede it (ENSURE, the first create's same-SKU walk, the kit scan), and so
 *   may the photo uploads — EXCEPT the model leg's fresh-tree refusals on an
 *   UPDATE whose variations changed at Shopee after the first look, which follow
 *   `update_item` (`modelosPublicacao.ts`; README, «The model-leg exception»). Either way the operator may retry the
 *   identical request once the cause is fixed: a listing that exists makes the
 *   next publish an update that re-runs the leg.
 * - {@link ShopeePublishRejectedError} — **post-write.** A Shopee call was made
 *   and refused, and the refusal was classified onto a REQUEST field. It carries
 *   the {@link EtapaPublicacao} it died on, so "the listing exists but has no
 *   models" is distinguishable from "nothing was created".
 *
 * Without the second class a classified rejection would return 502
 * `SHOPEE_HTTP_ERROR` and drop `problemas[]` on the floor — the operator would
 * be told Shopee is broken when in fact one stale attribute on one produto was
 * refused. That is the whole reason it exists.
 *
 * ⚠️ **Next-free by declaration.** The Cloud Functions bundle reaches modules
 * under `lib/shopee/anuncios/` (the `onProdutoShopeeLinkChanged` trigger), and
 * `core/respond.ts` — which imports `next/server` — must stay out of it. The
 * dependency therefore runs ONE way: `respond.ts` imports this module to answer
 * 422, and nothing here knows an HTTP response exists.
 *
 * ## Why both are `ShopeeError` and neither is contained
 *
 * Both extend `ShopeeError`, for the reason `errosImportacao.ts` spells out:
 * `core/containment.ts`'s `erroContidoPorConta` names its classes EXPLICITLY and
 * deliberately never names the base, so inheriting from it does NOT turn one
 * refused produto into one conta's outage. That matters more here than on the
 * import side: a future bulk publish must catch a per-produto refusal PER
 * PRODUTO, not let one blocked produto abort a whole conta's tick.
 * `errosPublicacao.test.ts` pins both halves for both classes — each IS a
 * `ShopeeError`, and `erroContidoPorConta` answers `false` for each.
 *
 * ## The three vocabularies, and why there are three
 *
 * - {@link MOTIVO_PUBLICACAO_BLOQUEADA} — what the publisher may REFUSE with
 *   before writing the listing (the model leg's update-path refusals of
 *   `variacao-sem-vinculo` / `opcoes-demais` aside). 60 members: step 11's
 *   22, #2015's `logistica-nao-confirmada` and #1911 P14b's (CPY-4)
 *   `logistica-sem-valor-gravado` (both `anuncios/logisticaPublicacao.ts`: a
 *   compulsory channel's size or fee held only by — or, for the second, absent
 *   from — a stored list with no record that this app wrote it, on a listing an
 *   import would re-read), the nineteen native-kit
 *   refusals of step 19's kit core (`kits/planoKit.ts`, PR 5), the recriar's
 *   safety net `recriacao-sem-diferenca` (`kits/recriarKit.ts`, PR 6), the
 *   seven refusals only the publish dispatcher produces
 *   (`kits/armaDePublicacao.ts`: five from step 19's PR 7, and #1911's two draft
 *   refusals, `rascunho-em-kit-virtual` and `rascunho-nao-nomeado`), #1911's
 *   draft-brand refusal `marca-nao-escolhida` (P3, `anuncios/montagemAnuncio.ts`)
 *   and #1911's four refusals of an UNCERTAIN first create (P5,
 *   `anuncios/criacaoIncerta.ts`) — decided by READING Shopee before any second
 *   `add_item`, never by writing — plus the same file's three refusals of a
 *   FIRST create over a listing the conta already holds with that SKU (P5b),
 *   and its `criacao-incerta-encerrada` (batch-B review round 4): an
 *   attestation's expectation on a draft that no longer records the attempt,
 *   refused by the reservation before any look-up.
 * - {@link MOTIVO_PROBLEMA_PUBLICACAO} — what a `problemas[]` entry may carry:
 *   those 60 plus the thirteen only a WIRE rejection can produce (step 18 added
 *   the two size-chart refusals on `size_chart_info`; step 19 the seven
 *   native-kit refusals, whose ONE producer is `kits/recusaKit.ts`; #1911 P5 the
 *   duplicate-listing refusal `error_repeated_mtsku`, a row of
 *   `anuncios/problemasPublicacao.ts`). A problema is a field-level observation,
 *   and after the first Shopee call there are causes no pre-write check could
 *   have seen.
 * - {@link ETAPA_PUBLICACAO} — where in the `aplicar` sequence a rejection
 *   landed. Not a reason at all; the answer to "what exists on the channel now".
 *
 * ⚠️ `imposto-incompleto` is deliberately ABSENT from all three. Lucas chose the
 * OMIT arm for `tax_info` (Q2): an incomplete BR tax block is left out of the
 * body and recorded in `taxInfoOmitido`, so nothing can refuse a publish for it.
 * Same rule as `kit-nao-importado` on the import side — a vocabulary member
 * nothing can produce is a filter a UI renders and never fills. The two codes
 * that DO mean "Shopee did not accept the block we sent" classify as the
 * problema-only `imposto-recusado`.
 *
 * ⚠️ **All three vocabularies are PERSISTED and are not free to rename.** They
 * are stored in the link document's `falhaPublicacao` (`.motivo`, `.etapa`,
 * `.problemas[].motivo`) and they reach the operator through a 422 body. Adding
 * a member is cheap; renaming one orphans every row already written.
 */
import { ShopeeError } from '@delfrance/integrations-shopee';
import type { AcaoSugeridaPublicacaoShopee } from '@delfrance/schemas';

import { MAX_MENSAGEM_PROBLEMA } from './constantesAnuncio';

/**
 * Why the publisher refused ONE produto, before any Shopee LISTING write for it
 * — Shopee reads (the plan's, ENSURE, the first create's same-SKU walk, the kit
 * scan) and photo uploads may precede it, and the model leg's update-path
 * refusals follow `update_item` (the module docblock).
 *
 * Each member is a mechanism, not a sentence — the sentence is the matching
 * {@link ProblemaPublicacao.mensagem}.
 */
export type MotivoPublicacaoBloqueada =
  /** `nome` is blank; Shopee's `item_name` is required. */
  | 'sem-nome'
  /** `item_name` outside the category's `itemNameLengthLimit` band. */
  | 'nome-fora-da-faixa'
  /** `descricao` is blank; `description` is required on create. */
  | 'sem-descricao'
  /** `description` outside the category's `itemDescriptionLengthLimit` band. */
  | 'descricao-fora-da-faixa'
  /** No price at all on a produto without children. */
  | 'sem-preco'
  /** A produto WITH children where at least one child has no price. */
  | 'filho-sem-preco'
  /** A price outside the category's `priceLimit` band. */
  | 'preco-fora-da-faixa'
  /**
   * No gross or net weight. ⚠️ Never defaulted: the legacy exporter sent `1` kg
   * when the produto had none, which quietly published a freight quote nobody
   * chose.
   */
  | 'sem-peso'
  /** Any of the three axes missing — BR requires all three, not just a volume. */
  | 'sem-dimensoes'
  /** No usable photo: every candidate failed to upload, or there were none. */
  | 'sem-fotos'
  /** The category's `gtin_validation_rule` is `Mandatory` and the produto has none. */
  | 'sem-gtin'
  /** No `category_id`, or one that is not a LEAF (Shopee only accepts leaves). */
  | 'categoria-invalida'
  /** A mandatory attribute of the category has no value on the produto. */
  | 'atributo-obrigatorio'
  /**
   * A `brand_id` was resolved but its NAME could not be, and the create path
   * requires `original_brand_name`. On UPDATE the `brand` block is omitted
   * instead, so this is a create-only refusal.
   */
  | 'marca-sem-nome'
  /**
   * A variação the tier authoring cannot place (`tiersPublicacao.ts`): it has
   * no position in a grupo's tier (the model cannot be placed), its grupo's
   * binding entry is unreadable, a variante is bound to no option of the
   * standardised variation, a live option position cannot be read back, or
   * (#1911 P7, #2043) an unpaired tier, custom or standard, would be re-coded
   * in place on an update — the last two raised on a live reading. A re-creation
   * whose live variations cannot all be matched raises it too
   * (`recriarVariacoes.ts`). The kit arm (`kits/planoKit.ts`) raises it for a child with no variante in the
   * kit's grupo.
   */
  | 'variacao-sem-vinculo'
  /**
   * Two variantes resolve to the SAME tier combination. `arakene_variation_id`
   * is a LIST, so one option can legitimately bind several variantes — which is
   * exactly how two of them end up claiming one model.
   */
  | 'combinacao-duplicada'
  /**
   * The tier authoring breaks a wire limit (`tiersPublicacao.ts`): more tier
   * levels, more options in one tier or more models per item than Shopee
   * accepts, or (#1911 batch A) a tier or option NAME blank or outside its
   * band — the kit's tier and option names too (`kits/planoKit.ts`).
   */
  | 'opcoes-demais'
  /**
   * An item- or model-level available stock below the shop's
   * `stock_limit.min_limit`.
   *
   * ⚠️ Measured, and it is a real divergence from Mercado Livre rather than a
   * guess: on 2026-09-17 the sandbox refused a create with `stock: 1` —
   * `Stock should be within 2-1000000 for model` — where that shop's minimum was
   * **2**. ML accepts `0` and simply shows the listing as out of stock; Shopee
   * refuses the write. So a produto with nothing available cannot be published,
   * and the problema names the band rather than silently rounding the stock up
   * to something the operator never authorised.
   */
  | 'estoque-abaixo-do-minimo'
  /** The channel builder found no channel the item fits and the shop enables. */
  | 'logistica-sem-canal'
  /**
   * #2015 (Lucas D2): a COMPULSORY `SIZE_SELECTION` / `CUSTOM_PRICE` channel
   * whose `size_id` / `shipping_fee` exists only in a stored `logistic_info`
   * with no record that this app wrote it (`logisticaGravadaPeloErpShopee`,
   * `@delfrance/schemas`) — in production, a list the legacy exporter's era
   * left behind — which is therefore never re-sent. The sentence claims that
   * absence of a record and nothing stronger. Produced ONLY by `anuncios/logisticaPublicacao.ts`,
   * spelled there through this constant, and only when the listing exists at
   * Shopee: the remedy is importing it (its `item_id` is in the sentence), so
   * the value the shop holds today is recorded and stamped. The same channel
   * with NO readable value stored is `logistica-sem-valor-gravado` (#2099,
   * below); every other lost compulsory channel — a draft, a trusted list, a
   * parcel that does not fit — stays `logistica-sem-canal`. When EVERY lost
   * compulsory channel took it or its #2099 sibling, the builder adds neither
   * shop-wide `logistica-sem-canal` sentence (see `construirLogistica`). Campo
   * `logistic_info`, no `acao`.
   */
  | 'logistica-nao-confirmada'
  /**
   * #2099 (CPY-4, Lucas's sentence): a COMPULSORY `SIZE_SELECTION` /
   * `CUSTOM_PRICE` channel whose `size_id` / `shipping_fee` NO stored entry
   * holds readably — absent, or unreadable (`''`, `'12.5'`, `'0'`, a fee of
   * `'grátis'`) — on a stored list with no record that this app wrote it, for
   * a listing that exists at Shopee. Produced ONLY by
   * `anuncios/logisticaPublicacao.ts`, spelled there through this constant.
   * Before #1911 P14b this case kept `logistica-sem-canal`'s «só o Seller Centre
   * define» sentence — a dead end, because a distrusted list never sends a
   * stored value, so a value set in Seller Centre failed the same way. The
   * remedy is the import (the listing's `item_id` is in the sentence), after
   * setting the value in Seller Centre when it is not there yet; the channel
   * is named `«name» (id)`, or by its id alone when the shop's list carries no
   * usable name. Shares `logistica-nao-confirmada`'s shop-wide suppression.
   * Campo `logistic_info`, no `acao`.
   */
  | 'logistica-sem-valor-gravado'
  /**
   * The stored `estadoAnuncio` says the listing is gone. Refused rather than
   * re-created: a `removido` listing keeps its `item_id`, and `update_item`
   * against it fails — deciding to publish a NEW listing is the operator's.
   */
  | 'listagem-removida'
  /**
   * The produto is a CHILD (a variação's own produto). A listing is published
   * from the parent, and publishing a child would create a second listing for
   * the same goods.
   */
  | 'produto-e-filho'
  /**
   * A **NATIVE Shopee kit** reached step 11's ITEM planner — `kitNativo` on the
   * stored link (what Shopee reported about the live listing), or
   * `ehKitVirtual` on a first publish.
   *
   * ⚠️ Since step 19 (#1527, PR 7) this is a DEFENSIVE assertion, not an
   * operator-facing refusal: the publish dispatcher (`kits/armaDePublicacao.ts`)
   * routes every native kit to its own arms (`add_kit_item` /
   * `update_kit_item`), so reaching the item planner with one is a bug in the
   * routing, and the sentence says so.
   *
   * ⚠️ **NOT the ERP's `ehKit`**, which publishes as an ordinary listing whose
   * quantity merely derives from its components. Step 11 keyed this member on
   * that flag and blocked the entire legacy kit catalogue; step 12 (#1520)
   * narrowed the predicate. The SLUG is deliberately unchanged — it is
   * persisted in `falhaPublicacao.problemas[]`, so renaming it would orphan
   * every stored refusal.
   */
  | 'produto-e-kit'
  /*
   * ---- Step 19 (#1527): the native-kit refusals of the kit core (PR 5). ----
   * Each one is decided by READING (the produto, its children, the links, the
   * component resolution, the duplicate scan) before any Shopee WRITE, and each
   * is produced in `kits/` — spelled there through this constant only.
   */
  /** The kit produto has NO sellable unit (no child at all): nothing to make a kit model of. */
  | 'kit-sem-unidade-vendavel'
  /** A sellable unit (a family child, or a família de um's member) whose `componentesKit` is empty. */
  | 'kit-sem-componentes'
  /** More children than a kit takes models (`SHOPEE_KIT_MAX_MODELOS`, 9 — L2). */
  | 'kit-variacoes-demais'
  /**
   * 2+ children that do not vary on exactly ONE grupo — on two or more, or on
   * none at all (its own sentence); a kit has exactly one tier (L2).
   */
  | 'kit-dois-eixos'
  /** A kit model with ONE component row needs `quantity >= 2` (announcement 1262; R-5). */
  | 'kit-componente-unico-quantidade'
  /** K has no SKU: the duplicate scan and step 9's import key on it. Create arms only. */
  | 'kit-sem-sku'
  /** K's SKU has leading/trailing whitespace, which the scan and the import trim. Create arms only. */
  | 'kit-sku-com-espacos'
  /** Another ROOT produto shares K's SKU, so step 9's parent rung could not land on K (R-14). */
  | 'kit-sku-repetido'
  /** A component has no listing in this conta (no `prodshopee`/`variashopee` reaches it). */
  | 'componente-nao-publicado'
  /** A component whose listing HAS variations, with no model the ERP can name. */
  | 'componente-sem-modelo'
  /** A component that is itself a native Shopee kit — kit of kits is not supported. */
  | 'componente-e-kit-nativo'
  /** A component whose listing is neither `NORMAL` nor `UNLIST` (or unreadable). */
  | 'componente-anuncio-inativo'
  /** A kit model outside the served `component_count_limit_of_single_model` band (R-f). */
  | 'componentes-fora-da-faixa'
  /** The kit spans 2+ Shopee items and no `--principal` was named (L1). */
  | 'principal-obrigatorio'
  /** The named `--principal` is not part of the kit's composition. */
  | 'principal-invalido'
  /** The L6 scan found a Shopee kit with K's SKU that is not this produto's ("importe-o"). */
  | 'kit-ja-existe-na-shopee'
  /** The L6 scan stopped at its page ceiling: nothing was created. */
  | 'busca-de-kit-incompleta'
  /** Two or more LIVE native-kit links of the produto in this conta (native links only, L10(3)). */
  | 'vinculos-ambiguos'
  /** The link was superseded by a native kit (L8): publish no longer targets it. */
  | 'vinculo-substituido'
  /*
   * ---- Step 19 (#1527), PR 6: the recriar's safety net (R-m). ----
   * Produced ONLY by `kits/recriarKit.ts`, spelled there through this constant.
   */
  /**
   * `--recriar` named a LIVE kit whose shape and recipe already equal the ERP's
   * (and whose main is the one named, if any): there is nothing to recreate, so
   * nothing is deleted for nothing. Zero Shopee writes.
   */
  | 'recriacao-sem-diferenca'
  /*
   * ---- Step 19 (#1527), PR 7: the publish DISPATCHER's own refusals. ----
   * Produced ONLY by `kits/armaDePublicacao.ts`, spelled there through this
   * constant. Each is decided from the produto and the conta's link documents
   * alone, before any Shopee call.
   */
  /** `ehKitVirtual` is on while `ehKit` is off — the server refuses the mismatch (O-8). */
  | 'kit-virtual-sem-kit'
  /** `--converter-em-kit` found no live ORDINARY listing of the produto in this conta. */
  | 'converter-sem-anuncio-comum'
  /** `--converter-em-kit` on a produto whose `ehKit` is off: only a kit can become a native kit. */
  | 'converter-sem-kit'
  /** `--converter-em-kit` re-run after the conversion finished: exactly ONE live native kit, no ordinary listing. */
  | 'ja-e-kit-nativo'
  /** `--principal`, `--recriar` or `--converter-em-kit` on a publish the dispatcher routed to step 11's item arm. */
  | 'opcao-de-kit-em-anuncio-comum'
  /*
   * ---- #1911 (P1, D3): a draft is never live. ----
   * Produced ONLY by `kits/armaDePublicacao.ts`, spelled there through this
   * constant, like the five above. A DRAFT is a `prodshopee` doc Shopee never
   * answered for (`ehRascunhoShopee`, `@delfrance/schemas`): reachable only by a
   * named `linkDocId`, never picked by a resolver.
   */
  /**
   * A named DRAFT on a produto that publishes as a NATIVE kit
   * (`ehKitVirtualEfetivo`): the draft is an ordinary listing's intention and
   * does not apply — the kit is published without it (`kit-criar`).
   */
  | 'rascunho-em-kit-virtual'
  /**
   * An unnamed publish whose conta holds ONLY drafts of the produto: a draft is
   * never picked on its own, so the operator names one (`--link`).
   */
  | 'rascunho-nao-nomeado'
  /*
   * ---- #1911 (P3, D10): the draft's brand is a CHOICE. ----
   * Produced ONLY by `anuncios/montagemAnuncio.ts`, spelled there through this
   * constant, from the projection's `marcaNaoEscolhida` (which the ONE builder
   * fills with `rascunhoSemMarcaShopee`, `@delfrance/schemas`).
   */
  /**
   * A DRAFT whose `brand_id` is not a safe non-negative integer — `null`,
   * absent, `-1`, `'77'`, `1.5`… (fail-closed since P5, `rascunhoSemMarcaShopee`)
   * — "not chosen", which is NOT
   * Shopee's "No Brand" (`brand_id: 0`, the explicit «Sem marca»). The brand
   * cascade would otherwise answer `0` and publish "No Brand" on the operator's
   * behalf; a legacy draft (whose `null` meant either "Nenhuma" or "never
   * touched") needs one explicit pick. A listing's link is never refused for it.
   */
  | 'marca-nao-escolhida'
  /*
   * ---- #1911 (P5, D5 + K1-7): an UNCERTAIN first create is re-found, never re-sent. ----
   * Produced ONLY by `anuncios/criacaoIncerta.ts` (the ENSURE scan a draft in
   * `incerta` runs under its lock, before any second `add_item`), spelled there
   * through this constant. Each — but `criacao-incerta-encerrada`, which the
   * reservation raises before any look-up — is decided by READING Shopee
   * (`get_item_list` narrowed to the attempt's window, then the candidates'
   * base info) and the conta's links — the scan FAILS CLOSED: nothing is sent
   * unless it proved that the earlier attempt created nothing. `add_item` is
   * not idempotent, so every one of these is "we will not risk a second
   * listing", never "Shopee refused".
   */
  /**
   * The scan could not single the earlier attempt's listing out: two or more
   * unlinked items with the SKU the attempt SENT created inside the window, or
   * one whose SKU or `create_time` Shopee answered `null` (undecidable, linked
   * or not). The operator imports the right one (`acao` `importar{itemIds}`).
   * Also — never scanned, no `acao` — the produto's SKU MOVED since the attempt
   * (batch-A review): the look-up can only ask for what was sent.
   */
  | 'criacao-incerta-ambigua'
  /**
   * The scan did not complete (its page ceiling, or a cursor it could not
   * follow): a listing it never saw may exist, so nothing was created.
   */
  | 'busca-de-anuncio-incompleta'
  /**
   * The SKU the attempt sent folds blank (the import's SKU fold — trim only;
   * the produto's own when what was sent is unknown), so there is nothing to compare — never scanned, because a blank fold would
   * "hit" every SKU-less listing. Overridable by `confirmarCriacaoIncerta` (the operator checked
   * Seller Centre) — when the attestation also sends its expectation
   * (`criacaoIncertaAdota`, Lucas §I1), only while it matches: here `[]`, a
   * deliberate create (`criacaoIncerta.ts`, `atestacaoConfere`).
   */
  | 'criacao-incerta-sem-sku'
  /**
   * A listing ALREADY LINKED in the conta — to this produto or (batch-A review)
   * to another — with the SKU the attempt sent, created inside the window (or
   * with an unknown `create_time`): it may be the earlier attempt's own
   * listing, linked by another path. `acao` `importar{itemIds, vinculados}`,
   * each linked id with its produto; overridable by `confirmarCriacaoIncerta`
   * (a deliberate second listing created minutes before) — when the
   * attestation also sends its expectation (`criacaoIncertaAdota`, Lucas §I1),
   * only while ENSURE's FRESH verdict does exactly what it states (`[L]` ⇒
   * adopt `L`, `[]` ⇒ create; `criacaoIncerta.ts`, `atestacaoConfere`), else a
   * fresh refusal with nothing sent. When it IS the attempt's listing, the
   * exit is discarding the draft, attesting.
   */
  | 'criacao-incerta-ja-vinculada'
  /**
   * An attestation that states what it EXPECTS (`criacaoIncertaAdota`, #1911
   * batch-B review, Lucas §I1) reached a draft that no longer records the
   * uncertain attempt it attested (the reservation read it `livre`): only
   * ENSURE's verdict can honour an expectation, and such a draft runs none.
   * Refused by the reservation on its own read, BEFORE its lock — nothing
   * written, nothing sent, and NO look-up ran (neither ENSURE nor the first
   * create's). No `acao`: nothing was found, so there is nothing to import.
   * Its OWN slug (review round 4), never `-ja-vinculada`'s acao-less row —
   * that one answers a look-up that DID run, and a client cannot word the
   * two apart by the draft's state at render time.
   */
  | 'criacao-incerta-encerrada'
  /*
   * ---- #1911 (P5b — Lucas, 2026-10-26): a FIRST create never duplicates a listing. ----
   * Produced ONLY by `anuncios/criacaoIncerta.ts` (`problemasDoAnuncioExistente`,
   * the look-up a `livre` draft's first `add_item` runs under its lock, after
   * D15), spelled there through this constant. Each is decided by READING
   * Shopee — the kit arm's same-SKU scan mirrored for ORDINARY listings
   * (`kits/localizarKitPorSku.ts`: un-narrowed, 100 pages, the import's SKU
   * fold) — and the conta's links. None is attestable.
   */
  /**
   * The conta already holds a listing with the SKU the create would send, and
   * NO produto of the ERP links it: import it (`acao` `importar{itemIds}`)
   * instead of creating a second one.
   */
  | 'anuncio-existente-sem-vinculo'
  /**
   * The conta already holds a listing with that SKU, linked to ANOTHER produto:
   * two produtos share one SKU, so step 9's SKU rung could not land a new
   * listing on either (`acao` `importar{itemIds, vinculados}`, each with its
   * produto). A listing linked to THIS produto is D15's, never this one.
   */
  | 'anuncio-existente-de-outro-produto'
  /**
   * That scan did not complete (the kit's 100-page ceiling — 10 000 listings —
   * or a cursor it could not follow): a listing it never saw may exist, so
   * nothing was created. The item twin of `busca-de-kit-incompleta`.
   */
  | 'busca-de-anuncio-existente-incompleta';

/**
 * The closed set, for iteration and for a route's own validation.
 *
 * ⚠️ `imposto-incompleto` is deliberately ABSENT — see the module docblock.
 */
export const MOTIVO_PUBLICACAO_BLOQUEADA = {
  semNome: 'sem-nome',
  nomeForaDaFaixa: 'nome-fora-da-faixa',
  semDescricao: 'sem-descricao',
  descricaoForaDaFaixa: 'descricao-fora-da-faixa',
  semPreco: 'sem-preco',
  filhoSemPreco: 'filho-sem-preco',
  precoForaDaFaixa: 'preco-fora-da-faixa',
  semPeso: 'sem-peso',
  semDimensoes: 'sem-dimensoes',
  semFotos: 'sem-fotos',
  semGtin: 'sem-gtin',
  categoriaInvalida: 'categoria-invalida',
  atributoObrigatorio: 'atributo-obrigatorio',
  marcaSemNome: 'marca-sem-nome',
  variacaoSemVinculo: 'variacao-sem-vinculo',
  combinacaoDuplicada: 'combinacao-duplicada',
  opcoesDemais: 'opcoes-demais',
  estoqueAbaixoDoMinimo: 'estoque-abaixo-do-minimo',
  logisticaSemCanal: 'logistica-sem-canal',
  logisticaNaoConfirmada: 'logistica-nao-confirmada',
  logisticaSemValorGravado: 'logistica-sem-valor-gravado',
  listagemRemovida: 'listagem-removida',
  produtoEFilho: 'produto-e-filho',
  produtoEKit: 'produto-e-kit',
  kitSemUnidadeVendavel: 'kit-sem-unidade-vendavel',
  kitSemComponentes: 'kit-sem-componentes',
  kitVariacoesDemais: 'kit-variacoes-demais',
  kitDoisEixos: 'kit-dois-eixos',
  kitComponenteUnicoQuantidade: 'kit-componente-unico-quantidade',
  kitSemSku: 'kit-sem-sku',
  kitSkuComEspacos: 'kit-sku-com-espacos',
  kitSkuRepetido: 'kit-sku-repetido',
  componenteNaoPublicado: 'componente-nao-publicado',
  componenteSemModelo: 'componente-sem-modelo',
  componenteEKitNativo: 'componente-e-kit-nativo',
  componenteAnuncioInativo: 'componente-anuncio-inativo',
  componentesForaDaFaixa: 'componentes-fora-da-faixa',
  principalObrigatorio: 'principal-obrigatorio',
  principalInvalido: 'principal-invalido',
  kitJaExisteNaShopee: 'kit-ja-existe-na-shopee',
  buscaDeKitIncompleta: 'busca-de-kit-incompleta',
  vinculosAmbiguos: 'vinculos-ambiguos',
  vinculoSubstituido: 'vinculo-substituido',
  recriacaoSemDiferenca: 'recriacao-sem-diferenca',
  kitVirtualSemKit: 'kit-virtual-sem-kit',
  converterSemAnuncioComum: 'converter-sem-anuncio-comum',
  converterSemKit: 'converter-sem-kit',
  jaEKitNativo: 'ja-e-kit-nativo',
  opcaoDeKitEmAnuncioComum: 'opcao-de-kit-em-anuncio-comum',
  rascunhoEmKitVirtual: 'rascunho-em-kit-virtual',
  rascunhoNaoNomeado: 'rascunho-nao-nomeado',
  marcaNaoEscolhida: 'marca-nao-escolhida',
  criacaoIncertaAmbigua: 'criacao-incerta-ambigua',
  buscaDeAnuncioIncompleta: 'busca-de-anuncio-incompleta',
  criacaoIncertaSemSku: 'criacao-incerta-sem-sku',
  criacaoIncertaJaVinculada: 'criacao-incerta-ja-vinculada',
  criacaoIncertaEncerrada: 'criacao-incerta-encerrada',
  anuncioExistenteSemVinculo: 'anuncio-existente-sem-vinculo',
  anuncioExistenteDeOutroProduto: 'anuncio-existente-de-outro-produto',
  buscaDeAnuncioExistenteIncompleta: 'busca-de-anuncio-existente-incompleta',
} as const satisfies Record<string, MotivoPublicacaoBloqueada>;

/**
 * Everything a `problemas[]` entry may carry: every pre-write refusal, plus the
 * thirteen only a WIRE rejection (or, for the size-chart photo, a failed upload
 * of it) can produce.
 *
 * The same superset relationship `MOTIVO_FALHA_JOB` has to
 * `MOTIVO_IMPORT_BLOQUEADO` on the import side, and for the same reason: a
 * {@link ShopeePublishBlockedError} may never carry one of the extra thirteen,
 * because none of them is a decision reached by READING the produto.
 *
 * ⚠️ The seven native-kit members (step 19) are classified by SENTENCE AND code
 * in `kits/recusaKit.ts` — their only producer, which spells each one through
 * this constant and never as a quoted slug (`errosPublicacao.test.ts` O7 accepts
 * only the constant spelling for them).
 */
export type MotivoProblemaPublicacao =
  | MotivoPublicacaoBloqueada
  /**
   * Shopee refuses the write because the listing is inside a promotion. Nothing
   * on our side is wrong and no retry helps until the promotion ends.
   */
  | 'bloqueado-por-promocao'
  /**
   * Shopee did not accept the `tax_info` block we SENT (an invalid additional
   * information, a required field it wants filled). Distinct from "we could not
   * build it": that case omits the block and never reaches a problema.
   */
  | 'imposto-recusado'
  /**
   * Shopee did not accept the `size_chart_info.size_chart_id` we SENT (step 18):
   * the template was deleted in Seller Centre, or is not one this listing's
   * category takes. The pick is the operator's, so the publish is refused (a
   * 422 on `size_chart_info`, no retry without the key) and the fix is a
   * re-pick in `/medidas`. ⚠️ It never falls back to the tabela's photo.
   */
  | 'tabela-de-medidas-recusada'
  /**
   * The tabela's first photo, sent as an IMAGE chart
   * (`size_chart_info.size_chart`), was refused — by Shopee's size-chart image
   * validator (announcement 1337), or because its own `upload_image` failed.
   * Refuses the publish like a stale template (Lucas's Q1c): a 422 on
   * `size_chart_info`, never on `image`, and no retry without the chart.
   */
  | 'tabela-de-medidas-foto-recusada'
  /**
   * Step 19 — `product.error_busi` "Invalid product setting" on a kit: this
   * write does not apply to a kit (measured on `update_stock`). Permanent.
   */
  | 'operacao-invalida-para-kit'
  /**
   * Step 19 — `product.error_busi` carrying Shopee's database "Too many
   * connections" (measured on `add_kit_item`). TRANSIENT: the write may have
   * landed, so a create re-reads before it ever resends.
   */
  | 'instabilidade-shopee'
  /**
   * Step 19 — `product.error_server` "generate kit image toggle closed": the
   * feature is off in this shop. Permanent despite the code's `transient` kind;
   * the cover goes through `upload_image` instead.
   */
  | 'imagem-de-kit-desligada'
  /**
   * Step 19 — the code `.` with "product is not found" (a non-kit id, measured)
   * or `error_param` "The information you queried is not found" (documented).
   * ⚠️ A DELETED kit still reads, so this is "not a kit", never "deleted".
   */
  | 'kit-inexistente'
  /**
   * Step 19 — `error_busi_cannot_edit_vsku` on a kit op: this shop/app may not
   * create or edit kits through OpenAPI (a whitelist only the Shopee manager
   * opens). A store-level refusal, never a fault of the produto.
   */
  | 'kit-bloqueado-pela-shopee'
  /**
   * Step 19 — `product.error_busi` "The amount of component in this Kit
   * Variation …": a kit model's component band. The only way the band is
   * learnt when `get_kit_item_limit` is not served.
   */
  | 'faixa-de-componentes'
  /**
   * Step 19 — `product.error_busi` "mupltiple main sku" (probe #2): a second
   * main component in the kit. The package guard makes it unreachable; the row
   * exists so a guard drift reads as a refusal, never as "maybe created".
   */
  | 'kit-principal-duplicado'
  /** This publish left the listing paused: it failed while variations held stock they lack. */
  | 'anuncio-pausado'
  /**
   * #1911 (P5, D15) — `error_repeated_mtsku`, "A similar product has already
   * been uploaded" (the `add_item` AND `update_item` error lists): Shopee
   * refused a listing it judges a duplicate of one the shop already has, on
   * `item_sku`. Matched by the CODE alone, in step with `criacaoIncerta.ts`,
   * whose closed table reads the same code as `nao-criado` — so a refused create
   * is "nothing was created", never an uncertain one. The problema carries
   * Shopee's prose; our copy lives outside this row, keyed on the motivo, and
   * there are TWO, worded apart by design: the CLI's `FRASE_ANUNCIO_SEMELHANTE`
   * (`publicarAnuncioCli.ts`) and the web's `TEXTO_MOTIVO_ANUNCIO_SHOPEE` row
   * (`apps/web/lib/shopee/anuncioProduto.ts`; batch-B rev. 2a §C row 12 names
   * no import there). Read each by its name — never restate one here; this
   * folder's README («`error_repeated_mtsku` (D15)») says what each one says.
   */
  | 'anuncio-semelhante-existente'
  /**
   * A refusal the classifier could not attribute to any request field. The
   * entry's `campo` is `null` and its `mensagem` carries Shopee's own prose —
   * the one place provider text is allowed, because dropping it would leave the
   * operator with nothing at all.
   */
  | 'desconhecido';

/** The closed set for {@link MotivoProblemaPublicacao}. Same persistence rule. */
export const MOTIVO_PROBLEMA_PUBLICACAO = {
  ...MOTIVO_PUBLICACAO_BLOQUEADA,
  bloqueadoPorPromocao: 'bloqueado-por-promocao',
  impostoRecusado: 'imposto-recusado',
  tabelaDeMedidasRecusada: 'tabela-de-medidas-recusada',
  tabelaDeMedidasFotoRecusada: 'tabela-de-medidas-foto-recusada',
  operacaoInvalidaParaKit: 'operacao-invalida-para-kit',
  instabilidadeShopee: 'instabilidade-shopee',
  imagemDeKitDesligada: 'imagem-de-kit-desligada',
  kitInexistente: 'kit-inexistente',
  kitBloqueadoPelaShopee: 'kit-bloqueado-pela-shopee',
  faixaDeComponentes: 'faixa-de-componentes',
  kitPrincipalDuplicado: 'kit-principal-duplicado',
  anuncioSemelhanteExistente: 'anuncio-semelhante-existente',
  anuncioPausado: 'anuncio-pausado',
  desconhecido: 'desconhecido',
} as const satisfies Record<string, MotivoProblemaPublicacao>;

/**
 * ONE field-level problem, in the shape both the 422 body and
 * `falhaPublicacao.problemas[]` store.
 *
 * ⚠️ **No PII and no payload.** `mensagem` is a MECHANISM sentence — what could
 * not be decided and why — except in the one case the module docblock names
 * (`desconhecido`, where it is Shopee's own refusal prose). Never a produto
 * name, never a description, never a URL, never a raw response body, never a
 * `tax_info` value. It is persisted AND returned, so anything put here is
 * published twice.
 */
export interface ProblemaPublicacao {
  /** A Shopee REQUEST field path (`attribute_list`, `logistic_info`), or `null`. */
  readonly campo: string | null;
  readonly motivo: MotivoProblemaPublicacao;
  /** At most {@link MAX_MENSAGEM_PROBLEMA} characters — normalised by the classes. */
  readonly mensagem: string;
  /**
   * The machine-readable NEXT STEP (step 21, #1529), for the web: present on
   * every kit/dispatcher refusal whose `mensagem` names a CLI flag or command,
   * ABSENT everywhere else — never `undefined`-valued, so a body or a stored row
   * without it is byte-identical to before. The CLI keeps printing `mensagem`;
   * the produto's Shopee tab maps this to a button and never parses the
   * sentence. It rides the 422 because both constructors spread each entry.
   */
  readonly acao?: AcaoSugeridaPublicacaoShopee;
}

/**
 * A {@link ProblemaPublicacao} whose motivo is a PRE-WRITE refusal.
 *
 * The narrowing is what makes {@link ShopeePublishBlockedError.motivo} typed as
 * the blocked vocabulary while the class still derives it from its first
 * problema: a `bloqueado-por-promocao` entry cannot be handed to a pre-write
 * refusal, because nothing read off the produto could have produced it.
 */
export interface ProblemaDeBloqueio extends ProblemaPublicacao {
  readonly motivo: MotivoPublicacaoBloqueada;
}

/**
 * Cap one problema `mensagem` at {@link MAX_MENSAGEM_PROBLEMA} characters.
 *
 * ⚠️ The result is never LONGER than the cap — the ellipsis replaces the last
 * kept character rather than being appended past it. `respond.ts`'s `safeJson`
 * appends and so answers one character over its own bound; that is tolerable for
 * a log line and not for a value the link document stores and a schema may one
 * day check.
 *
 * Both constructors run every entry through it, so the bound holds by
 * CONSTRUCTION instead of by every producer remembering it.
 */
export function limitarMensagemProblema(texto: string): string {
  if (texto.length <= MAX_MENSAGEM_PROBLEMA) return texto;
  return `${texto.slice(0, MAX_MENSAGEM_PROBLEMA - 1)}…`;
}

/**
 * `true` when the list has at least one entry, narrowed to a non-empty tuple.
 *
 * It exists so {@link ShopeePublishBlockedError} can require a non-empty
 * `problemas` at COMPILE time — its `motivo` IS the first entry's, so an empty
 * list would have no answer and the class would need a fallback member that
 * nothing legitimately produces. A collector builds a plain array and this guard
 * is what turns it into the constructor's argument.
 */
export function temProblemaDeBloqueio(
  problemas: readonly ProblemaDeBloqueio[],
): problemas is readonly [ProblemaDeBloqueio, ...ProblemaDeBloqueio[]] {
  return problemas.length > 0;
}

/**
 * OUR refusal: the body could not be built — raised before any Shopee LISTING
 * write, EXCEPT the model leg's fresh-tree refusals on an update, which follow
 * `update_item` (`modelosPublicacao.ts`; this folder's README, «The model-leg
 * exception»). Shopee reads and photo uploads may precede any of them.
 */
export class ShopeePublishBlockedError extends ShopeeError {
  /**
   * The FIRST problema's motivo — the headline reason, not a summary.
   *
   * The producers append in the order they check, so the first entry is the one
   * a reader should see first; taking the last instead would report whichever
   * check happened to run last as the cause.
   */
  readonly motivo: MotivoPublicacaoBloqueada;
  /** Always known — the produto is what the caller asked to publish. */
  readonly produtoId: string;
  /**
   * The listing the refusal is about, or `null` when it names none: a FIRST
   * publish (no listing yet), and the refusals that never carry the link's
   * `item_id` (the dispatcher's, the produto checks, the draft reservation's,
   * the first create's same-SKU walk). Every `null` producer runs before any
   * listing write; the model leg — the one producer AFTER a listing write (in
   * practice an update's: a create's leg sees `viva: null`, as the plan did) —
   * always carries the confirmed id. A non-`null` id does not say a write
   * happened (the plan's own refusals on an update carry it too).
   */
  readonly itemId: number | null;
  readonly problemas: readonly ProblemaDeBloqueio[];

  constructor(init: {
    readonly produtoId: string;
    readonly itemId: number | null;
    readonly problemas: readonly [ProblemaDeBloqueio, ...ProblemaDeBloqueio[]];
  }) {
    const motivo = init.problemas[0].motivo;
    const total = init.problemas.length;
    const alvo = init.itemId === null ? '' : ` (item ${String(init.itemId)})`;
    super(
      `Publicação bloqueada (${motivo}) no produto ${init.produtoId}${alvo}: ` +
        `${String(total)} problema${total === 1 ? '' : 's'}`,
    );
    this.name = 'ShopeePublishBlockedError';
    this.motivo = motivo;
    this.produtoId = init.produtoId;
    this.itemId = init.itemId;
    this.problemas = init.problemas.map((p) => ({
      ...p,
      mensagem: limitarMensagemProblema(p.mensagem),
    }));
  }
}

/**
 * Where in the `aplicar` sequence a rejection landed.
 *
 * ⚠️ It is not a reason — it is the answer to "what exists on the channel now".
 * A rejection at `init_tier_variation` leaves an `UNLIST` item with no models;
 * one at `add_item` leaves nothing. Persisted in `falhaPublicacao.etapa` so the
 * next attempt (and the operator) can tell those apart.
 */
export type EtapaPublicacao =
  | 'fotos'
  | 'add_item'
  | 'update_item'
  | 'init_tier_variation'
  | 'update_tier_variation'
  | 'add_model'
  | 'update_model'
  | 'get_model_list'
  | 'relistagem'
  | 'leitura-de-volta'
  /** Pausing the listing before its variations are re-created. Nothing re-created yet. */
  | 'pausa'
  /** The real stock of the sold-out variations, after a re-creation. The listing is PAUSED. */
  | 'update_stock'
  /** Step 19 — the native-kit create (PR 5). A rejection here leaves nothing on the channel. */
  | 'add_kit_item'
  /** Step 19 — the native-kit republish (PR 5). */
  | 'update_kit_item'
  /** Step 19 — the recriar's delete of the OLD kit (its producer lands with PR 6). */
  | 'delete_item';

/**
 * The closed set of etapas.
 *
 * Not required by `delfrance/prefer-schema-enum` (that rule only knows Zod
 * enums, and this is a hand-written union), and declared anyway for the two
 * reasons the repo's own convention names: the value is PERSISTED, so one
 * spelling is worth having, and a type-only union cannot be enumerated by the
 * test that asserts these fifteen and no more.
 */
export const ETAPA_PUBLICACAO = {
  fotos: 'fotos',
  addItem: 'add_item',
  updateItem: 'update_item',
  initTierVariation: 'init_tier_variation',
  updateTierVariation: 'update_tier_variation',
  addModel: 'add_model',
  updateModel: 'update_model',
  getModelList: 'get_model_list',
  relistagem: 'relistagem',
  leituraDeVolta: 'leitura-de-volta',
  pausa: 'pausa',
  updateStock: 'update_stock',
  addKitItem: 'add_kit_item',
  updateKitItem: 'update_kit_item',
  deleteItem: 'delete_item',
} as const satisfies Record<string, EtapaPublicacao>;

/**
 * The headline's first clause — WHO refused, WHERE, and with which code.
 *
 * - Shopee refused, with a code ⇒ `Publicação recusada pela Shopee em <etapa> (<code>)`.
 * - Shopee refused, no code (a re-list `failed_reason` that names none, an
 *   `upload_image` refusal whose code the resolver keeps only as its closed
 *   motivo) ⇒ the same clause WITHOUT the parentheses — never an empty `()`.
 * - The publisher stopped before Shopee could judge ⇒
 *   `Publicação interrompida em <etapa>`: no "pela Shopee" (step 18's photo
 *   that never uploaded; the problema says what happened and what to do).
 *
 * Exported for the CLI's line, so the two renderings cannot disagree on who
 * refused.
 */
export function cabecalhoDaRecusa(
  etapa: EtapaPublicacao,
  shopeeCode: string,
  recusadaPelaShopee: boolean,
): string {
  const codigo = shopeeCode === '' ? '' : ` (${shopeeCode})`;
  return recusadaPelaShopee
    ? `Publicação recusada pela Shopee em ${etapa}${codigo}`
    : `Publicação interrompida em ${etapa}${codigo}`;
}

/**
 * A publish failure classified onto request fields at a known step. Earlier
 * writes may already have landed. A size-chart photo failure stops at `fotos`
 * before any listing write, after item and option images may have been uploaded.
 */
export class ShopeePublishRejectedError extends ShopeeError {
  readonly etapa: EtapaPublicacao;
  /**
   * Shopee's own `error` string, VERBATIM — module prefix and all
   * (`product.error_param`, not `error_param`).
   *
   * ⚠️ The stripped form exists for CLASSIFICATION only, and stripping it here
   * would throw away which module refused: two modules use the same suffix, and
   * the prefix is the only thing that says which page's error list to read. The
   * classifier strips a copy; this field keeps the original.
   */
  readonly shopeeCode: string;
  readonly produtoId: string;
  /** `null` when the rejection came from the very first `add_item`. */
  readonly itemId: number | null;
  /**
   * Possibly EMPTY: a wire refusal the classifier could not attribute to any
   * field still has to surface with its etapa and its code, and inventing a
   * `desconhecido` entry to fill the list would put provider prose in a place a
   * reader expects a mechanism.
   */
  readonly problemas: readonly ProblemaPublicacao[];
  /**
   * `false` for a size-chart photo failure without an explicit Shopee refusal:
   * a failed download, a skipped or missing file, or an upload response
   * without an image ID. This keeps the publish headline neutral.
   */
  readonly recusadaPelaShopee: boolean;

  constructor(init: {
    readonly etapa: EtapaPublicacao;
    readonly shopeeCode: string;
    readonly produtoId: string;
    readonly itemId: number | null;
    readonly problemas: readonly ProblemaPublicacao[];
    /** Default `true` — see {@link ShopeePublishRejectedError.recusadaPelaShopee}. */
    readonly recusadaPelaShopee?: boolean;
  }) {
    const total = init.problemas.length;
    const alvo = init.itemId === null ? '' : ` (item ${String(init.itemId)})`;
    const recusadaPelaShopee = init.recusadaPelaShopee ?? true;
    super(
      `${cabecalhoDaRecusa(init.etapa, init.shopeeCode, recusadaPelaShopee)} ` +
        `no produto ${init.produtoId}${alvo}: ${String(total)} problema${total === 1 ? '' : 's'}`,
    );
    this.name = 'ShopeePublishRejectedError';
    this.recusadaPelaShopee = recusadaPelaShopee;
    this.etapa = init.etapa;
    this.shopeeCode = init.shopeeCode;
    this.produtoId = init.produtoId;
    this.itemId = init.itemId;
    this.problemas = init.problemas.map((p) => ({
      ...p,
      mensagem: limitarMensagemProblema(p.mensagem),
    }));
  }
}
