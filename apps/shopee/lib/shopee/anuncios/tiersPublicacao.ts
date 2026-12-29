/**
 * The INVERSE of step 9's tier reading: ERP grupos + variantes + the operator's
 * `linksVariacoesShopee` bindings → Shopee's `standardise_tier_variation[]` and
 * `model[]`, plus the reconciliation of what we would send against what the
 * listing already holds (#1519, step 11).
 *
 * PURE — no Firestore, no Shopee call, no clock, no `next/server`. Everything it
 * needs about the live listing arrives as {@link ArvoreVivaDoItem}, the shape of
 * one `get_model_list` payload, and the live tree is read through step 9's own
 * `tiersDoItem` rather than a second reader.
 *
 * ## The three things that decide whether a republish destroys a listing
 *
 * 1. **The tier ORDER is derived ONCE, on the create, and afterwards read off
 *    the live listing.** `update_tier_variation` may be used only *without
 *    changing the tier structure*, and `tier_index` is POSITIONAL — so
 *    re-deriving the order on every publish would silently permute every model's
 *    coordinates the day an operator edits a grupo's `ordem` or its name. See
 *    {@link ordenarTiers}.
 * 2. **On an update the option list of a tier STARTS as the live one, at the
 *    live indices**, and only then grows. Omitting a live model from
 *    `model_list` DELETES it, and an option that moves index moves every model
 *    that sits on it. The union with "the options our children need" is what
 *    makes "never delete a model by omission" structural instead of a promise;
 *    when the union breaches a wire cap the publish is REFUSED, because refusing
 *    is recoverable and a dropped live model is not.
 * 3. **The MODEL identity fold is EXACT** — {@link mesmoModelo}. A
 *    trim-and-lowercase rung would merge two different models and rewrite the
 *    wrong child's link document.
 *
 * ## ⚠️ The model fold's SCOPE (root CLAUDE.md, #1372)
 *
 * {@link mesmoModelo} decides that a STORED child link and a LIVE Shopee model
 * are the same model. What it treats as EQUAL: the same `model_id` however much
 * the `model_sku` was renamed at Seller Centre and however the options were
 * re-ordered — rung 1 dominates, and it dominates because
 * {@link reconciliarModelos} applies the rungs as PASSES over the candidate set
 * (rung 1 for every child, then rung 2, then rung 3), never as a fall-through
 * inside one `find`; a per-candidate fall-through hands the decision to
 * `get_model_list`'s row order. What must stay DISTINCT: `'az-p'` vs `'AZ-P'`
 * (rung 2 is byte-exact — no trim, no case fold), two EMPTY skus (emptiness is
 * not an identity), and `tier_index` `[0,1]` vs `[1,0]` (rung 3 is
 * element-wise and ORDERED, never a sorted or set comparison). The pair and the
 * three near-misses are the tests titled `⚠️ PAR` / `⚠️ QUASE` in the
 * `mesmoModelo` describe of `tiersPublicacao.test.ts`.
 *
 * That fold is hand-rolled on purpose, and the `equivalence-fold-inventory`
 * guard cannot see it (it matches a closed list of shared helper names). This
 * file IS inventoried there since #1911's batch-A review, for the two SHARED
 * folds it calls: the binding key (`resolverEntradaShopeeDoGrupo`, below) and
 * the tier NAME fold (`nomeDeTierShopee`, below); its entry names the pairs and
 * near-misses that pin both.
 *
 * ## ⚠️ The NAME fold: one string sent, read back and compared (#1911 batch-A)
 *
 * Every tier and option NAME this module SENDS (`variation_name`,
 * `variation_option_name` — the create, the init and the update alike) and both
 * sides of every name it PAIRS go through `nomeDeTierShopee` (defined in
 * `@delfrance/schemas` since #1911 P14b, so the web's binding editor folds with
 * it too, and imported here through `../produtos/taxonomiaShopeeCore.ts`'s
 * re-export), the fold `tiersDoItem` reads the live tree with: the ENDS trimmed,
 * nothing else. Case and inner whitespace stay distinct (`'Cor'` ≠ `'cor'`,
 * `'Azul Claro'` ≠ `'Azul  Claro'`). Before it, the reader trimmed while this
 * module sent and compared `grupo.nome` /
 * `variante.nome` verbatim: a grupo `'Cor '` was refused on every update of the
 * listing its own create had made, and a variante `'Azul '` never re-paired with
 * the option it had created — the live option was kept as a model-less orphan
 * and a twin appended, on every republish. The fold is applied HERE, not in the
 * publisher's projection, because `GrupoParaTier` is a public input (the plan,
 * the model leg and the tests build it).
 *
 * ## ⚠️ The name BANDS (#1911 batch-A)
 *
 * `get_item_limit`'s `tier_variation_name_length_limit` /
 * `tier_variation_option_length_limit` reach {@link ArgsMontarTiers} as
 * `bandaNomeDoTier` / `bandaNomeDaOpcao`. Every name this publish AUTHORS — a
 * custom tier's `variation_name` the live tree does not already hold, a custom
 * option name no live option of its tier already holds — is checked with the
 * shared `textoNaFaixaShopee` (the `item_name` check's function), measured AS
 * SENT, and refused `opcoes-demais` (the motivo Shopee's own
 * `error_tier_*_too_long` maps to) — never truncated. A blank name is refused
 * whatever the band, because our client's `assertTextoNaoVazio` would refuse it
 * only after the listing exists. A `null` band checks no length. A name the
 * listing already holds is never checked: Shopee accepted it, and renaming a
 * held option is not a fix this module can offer. (`viva: null` holds nothing,
 * so the plan — which has no live tree — checks only on a CREATE; on an update
 * `planoPublicacao.ts` withholds the bands and the model leg checks, against the
 * fresh reading.)
 *
 * ## The binding entry, the custom fallback and the re-code guard (#1911, D12)
 *
 * Which `linksVariacoesShopee` element is a grupo's entry for (conta, LEAF
 * category) is NOT decided here: it is `resolverEntradaShopeeDoGrupo` in
 * `@delfrance/schemas`, the ONE key the import's merge reads too (#1369 — the
 * two used to spell it twice and disagree on a path-form stored conta id). It
 * has three answers, and each authors a tier differently:
 *
 * - `armazenada` — the stored entry, as before #1911;
 * - `ilegivel` — an element names the pair but its schema refuses it: the
 *   operator's binding, stored broken. REFUSED (`variacao-sem-vinculo`), never
 *   the fallback below, which would silently swap the operator's STANDARD
 *   variation for a custom one;
 * - `personalizada-implicita` — nothing names the pair: a CUSTOM tier
 *   (`variation_id: 0`) named `grupo.nome`, one option per variante named
 *   `variante.nome` (both through the name fold above), every option id `0`.
 *   Outside Fashion every Shopee tier is custom, so this is the common case,
 *   not a degraded one; before #1911 it refused `variacao-sem-vinculo`.
 *
 * ⚠️ A custom tier has NO identity but its name, so on an UPDATE it pairs with
 * a live tier only by NAME — `grupo.nome` and the live name, both through the
 * name fold. A STANDARD live tier is claimed only by a STORED entry carrying its
 * own `variation_id`. When the model leg updates in
 * place (the live tree has the depth we author and addressable models), ANY
 * grupo that pairs with NO live tier is REFUSED, whatever its `variation_id`
 * (#2043): it would be rebuilt from the ERP alone while every live model keeps
 * its old `tier_index`, so each would silently point at ANOTHER option — wrong
 * stock and price per variant, and nothing to detect it afterwards. That covers
 * the implicit fallback, a STORED `variation_id: 0` entry (the import writes
 * those, and the legacy export named its custom tiers by `tipo`, so a migrated
 * listing hits it on its first republish) AND a STORED STANDARD entry whose
 * `variation_id` no live tier carries (the tier was recreated in Seller Centre
 * under another standard variation, the legacy Flutter form authored it, or it
 * was re-bound on purpose in Variações, tab Shopee) or
 * whose tier another grupo storing the same id already claimed: a live tier pairs
 * with ONE grupo, the first in `grupos`.
 *
 * The refusal says one of THREE things, each naming only the exit that works
 * (#1911 P14b: P14 Q3(a), P14a open points 5 and Q5). Which one is
 * `fraseDoTierSemPar`'s decision:
 *
 * - **S1** — a CUSTOM entry (a stored `0`, or the implicit one) while a live
 *   CUSTOM tier is left unclaimed and no unclaimed STANDARD tier is named like the
 *   grupo, or no live tier is readable at all: only a rename exits (the grupo's in
 *   Variações, or the tier's in Seller Centre). The
 *   pairing reads `grupo.nome` and the live name, and an import changes neither —
 *   its grupo patch never names `nome`, and an existing child's `variacoesUid` is
 *   fill-only, so `lerGrupos` keeps reading the same grupo — so S1 never says
 *   «Importe».
 * - **S2** — a CUSTOM entry while EVERY readable live tier no grupo claimed is
 *   STANDARD (and there is one). No rename can make a custom grupo claim a
 *   standard tier, so the first exit is a binding with that variation for THIS
 *   conta and category — the sentence names both, because the grupo may well hold
 *   that variation for another category. This is what a grupo gets once the
 *   binding editor removed its standard entry (P14 Q3(a)). The second exit is an
 *   import, which heals a stored `0` or an absent entry, but only when its grupo
 *   cascade lands on this grupo and the used variantes are named like the live
 *   options (otherwise it mints `shopee-<id>` variantes, and the next republish
 *   refuses the child's own variante instead — the per-variante refusal below).
 *   In a MIX of unclaimed custom and standard live tiers, a grupo named like an
 *   unclaimed STANDARD tier (through `nomeDeTierShopee`) gets S2 naming that tier's
 *   variation, since its name already matches and only a binding pairs it; every
 *   other unpaired custom grupo gets S1. S1 can never make a grupo claim a standard
 *   tier, but it does not name the tier to match, so a rename toward the wrong
 *   unclaimed custom tier is still possible.
 * - **S3** — a STANDARD entry: the binding is fixed or removed, because
 *   re-importing cannot clear it — the import's merge never overwrites a non-zero
 *   stored `variation_id` and, beside another variation, appends nothing (#2108
 *   point 8). The exit is the binding editor on `/variacoes/[id]`, tab Shopee:
 *   swap the entry for one carrying the variation the listing uses (remove it and
 *   add one for the same conta and category, in one save — the editor never
 *   changes a stored entry's variation in place), or remove it, after which the
 *   next republish answers S1 or S2 by the live tier. A tier another grupo
 *   claimed is fixed on the grupo that holds the wrong binding.
 *
 * Until then the refusal fails closed, stamped.
 *
 * A grupo the re-code guard lets through — one that pairs, or any grupo when the
 * model leg re-creates the structure (a create, an `init`) — whose STANDARD entry
 * binds no option to a used variante is refused per variante, naming the binding
 * editor's three exits: bind the variante to an option of that variation, swap the
 * binding for another variation, or remove it (#1911 P14b, §5-7). The plan runs
 * `montarTiers` with no live tree, so a create and every republish meet it there,
 * before any listing write. Since the import stopped appending another variation's
 * rows (#2108 point 8), that is the first refusal a grupo bound to one variation
 * meets on a listing of another. On a republish only one of the three exits gets
 * past the model leg too, and the listing decides which: a listing of THAT
 * variation (a new variante added in the ERP) needs the variante bound, while a
 * swap or a removal passes the plan and is refused on the live tree (S3 or S2);
 * a listing of another variation needs the swap. On a create all three work. A
 * listing whose live tier is CUSTOM and pairs with the grupo BY NAME (next
 * paragraph) is neither: there binding works only for a variante named exactly
 * like its live option (the name fold then claims it in the model leg), a variante
 * named otherwise, once bound, meets the Q1 refusal below, and a swap keeps the
 * entry standard, so it meets §5-7 or Q1 again. Only a removal gets past: the
 * grupo then reads as an implicit custom entry, the variante is appended, and a
 * child whose model sits on a live option moves onto the appended one, unrefused
 * (P14a open point 6's class).
 *
 * **Refused (#1911 P14b, Q1 — Lucas, 2026-11-11): every APPEND under a STANDARD
 * entry paired BY NAME with a live CUSTOM tier, when the model leg rewrites in
 * place.** A live custom option keeps its position for a variante only through an
 * id-`0` row of the entry or a variante NAMED like it (`varianteDaOpcaoViva`, both
 * through `nomeDeTierShopee`). A used variante that neither claims — named
 * otherwise, because the import's rung 3 tied it to that option (a gender-vowel or
 * a space/hyphen swap), because it was renamed in the ERP after the import, or
 * because the custom option was renamed in Seller Centre and the stored id-`0`
 * row's name went stale (P14a open point 6, which stays unguarded for a CUSTOM
 * entry) — and that holds a row of the entry would be APPENDED into the custom
 * tier under that row's option id (non-zero, or an id-`0` row named like no live
 * option), and `reconciliarModelos` would then move its child's model onto the
 * appended option, leaving the old live option with no model. Before #2108 point
 * 8 the import's id-`0` rows held the live position; now nothing does, so each
 * such variante is refused `variacao-sem-vinculo`, one problema per variante, and
 * never appended — the §5-7 shape (when every tier is authored, its child also
 * gets the "não tem posição" model refusal):
 * «A variante "{v}" do grupo "{g}" não casa pelo nome com nenhuma opção do tier
 * personalizado "{tier}" do anúncio, e o vínculo do grupo usa a variação
 * padronizada {id} — republicar acrescentaria uma opção e moveria o modelo.
 * Renomeie a variante em Variações para o nome da opção do anúncio, ou mova as
 * variações deste anúncio para outro grupo.» `{tier}` is the live tier's name as
 * `tiersDoItem` reads it (already through `nomeDeTierShopee`, the only form of a
 * live name this module ever holds — and the one it re-sends). The two exits are
 * the decided ones, each with a precondition the sentence does not state (pinned
 * `⚠️ PERGUNTA (Lucas):`). Renaming the variante to its live option's name lets
 * the name fold claim it and keep the position, unless another variante of the
 * grupo already claims that option — an id-`0` row binding it to another
 * variante (the row's first used variante, else its first), or an EARLIER
 * variante of the same name (the name rung takes the first homonym in grupo
 * order, used or not): the refusal then repeats with `{v}` equal to the
 * option's name, and the way out is that row or that homonym — unless the
 * variante's own row would append that very option (an id-`0` row whose SENT
 * name is the option's: its own name, or — stored blank — the renamed
 * variante's; one row binding both, say), when the duplicate check answers
 * instead (next paragraph). Moving the listing's children to another grupo
 * leaves this pairing only into a grupo named like the live tier (else S1);
 * there, under a custom entry, every used variante must be claimed by its live
 * option (named like it, or bound by an id-`0` row named like it), or the
 * custom-entry append moves the child's model unrefused (P14a open point 6's
 * class), and under another standard entry it meets this refusal again. A
 * variante with NO row stays on the §5-7 refusal; a live STANDARD tier, a
 * custom entry, a create and the `init` arm (which re-creates every model, so
 * nothing moves) append as before. The plan runs with no live tree, so a dry
 * run never shows this refusal.
 *
 * **Q1 yields to the option duplicate check (#1911 P14b, Q-B — Lucas,
 * 2026-11-11).** When that check would refuse the very option a variante would
 * append — an EARLIER option of another variante, itself unrefused, already
 * took its key: the same non-zero option id, or at id `0` the same name SENT
 * (an id-`0` row whose sent name — its own, else, stored blank, the
 * variante's — is an option another variante took; one row binding two used
 * variantes, the second named either way) — the variante is not refused here:
 * its option is pushed, and the check refuses it `combinacao-duplicada` with
 * its own sentence, as under a custom entry. The yield ASKS the check
 * (`opcoesDuplicadas`, one scan), and the check's verdict on an option depends
 * only on the options before it, so a yielded option is always refused there,
 * never appended unrefused. Its child is then PLACED in this grupo by the
 * pushed option and meets the remaining model checks like any placed child
 * (another grupo's position, price, stock, the model-combination duplicate).
 * The id arm is reachable only through a live CUSTOM option that carries a
 * non-zero standardise option id (`tiersDoItem` reads one), a wire shape not
 * yet measured. A key no earlier unrefused option took keeps the Q1 refusal: a
 * non-zero row two unclaimed variantes share (the first is refused, never
 * pushed, so both get Q1), a name carried only by a live option no variante
 * claims, a non-zero id beside a live custom option of the same name
 * (`{11, «Azul»}` is not `{0, «Azul»}`), a name that differs in case or in
 * inner whitespace, and a key that only an option the check itself refuses on
 * its variante key would have taken (one variante claiming two live options:
 * a refused option takes no key).
 *
 * ⚠️ Open for Lucas (pinned `⚠️ PERGUNTA (Lucas):` for the brand-new variante): a
 * child the reconciler would bind to NO live model — a BRAND-NEW variante (its
 * child has no model on the listing yet), or an unlinked child whose live model's
 * SKU differs (a model would be ADDED, none moved) — bound to a row of the standard
 * variation is an append in the same pairing, so it is refused too, although no
 * model moves and the listing may have no option to rename it to: the sentence's
 * «moveria o modelo» and «Renomeie… para o nome da opção do anúncio» do not fit
 * it. A brand-new variante gets here by following §5-7's own first exit (binding
 * it). `montarTiers` holds each child's stored link fields (`linkModelId`,
 * `tierIndexArmazenado`, `sku`), but WHICH live model a child binds is
 * `reconciliarModelos`' decision (stored id → sku → coordinate, plus a synthetic
 * candidate per child), so telling the cases apart here would re-derive that
 * binding — a second copy.
 *
 * A depth change is not guarded — by the re-code guard or by Q1: it is
 * `init_tier_variation`, which re-creates every model, and neither is a listing
 * with no addressable model. Both refusals land on a live reading, before
 * `update_item` (`recriarVariacoes.ts`), and are stamped.
 *
 * ## ⚠️ The ERP never renames a LIVE option it keeps (#1911 P14a, M1)
 *
 * Whenever the model leg sends `update_tier_variation`, every live option of a
 * tier that PAIRS goes at its index under its OWN current name
 * (`nomeDeTierShopee(viva.nome)`), never the paired variante's; a republish whose
 * leg plans `nenhuma` sends no tier body at all — and a changed tier-1 option IMAGE
 * set alone plans `update` ({@link imagensDeOpcaoDivergem}), so a swapped variation
 * cover still reaches Shopee. Only a nameless live option —
 * possible only beside a non-zero option id, which `tiersDoItem` keeps — falls back
 * to its stored row's `shopee_option_name`, then to the variante's name. The row's
 * name counts even when its variante has left the grupo (the position then pairs no
 * variante); with no name anywhere the blank is sent as it stands, beside the
 * non-zero id, exactly as main does, and what Shopee does with it is unmeasured. On
 * a CREATE (no live tree) an option bound by a stored row sends that row's name, and
 * an unbound custom option the variante's.
 *
 * A stored row whose name folds BLANK counts as no name (#1911 P14b, P14a open
 * point 7): the variante's name is sent instead, in every arm that authors an
 * option the live tree lacks — the create, the `init` arm and an option appended
 * on an update — exactly as a custom entry with no row already did. Beside a
 * STANDARD row's non-zero id that sends an ERP string, and Shopee's answer to it is
 * unmeasured (README register 318). Only when the variante has no name either is
 * the blank sent as it stands — a custom one then refused by its band check, a
 * standard one sent beside its id, as before.
 *
 * Why: a STANDARD option's name is Shopee's catalogue string, and Shopee's reaction
 * to an ERP string beside a non-zero option id is unmeasured (ignored, refused after
 * `update_item`, or a renamed standardised value). The echo renames nothing under
 * any of those; whether Shopee accepts the echo itself is also unmeasured (README
 * register 317). A CUSTOM option's name IS the identity the next pairing finds it by
 * (here and in the import's rung 1), so renaming it on every update would move that
 * identity.
 *
 * A republish never renames a kept option, but it can still APPEND one: after a
 * custom rename, a child left on the old variante brings the old name back and its
 * model moves there (the README has the rename paths). ⚠️ The exception to "kept" is
 * a grupo that pairs with NO live tier on the `init` arm (a depth change, or no
 * addressable model, where the re-code guard does not fire): its tier is authored
 * from the ERP alone, so that tier's live options and names are replaced. A paired
 * tier at a new depth keeps them.
 *
 * ## ⚠️ No local copy of a wire bound
 *
 * `SHOPEE_TIER_MAX_LEVELS` / `SHOPEE_TIER_MAX_OPTIONS` / `SHOPEE_MODEL_MAX_PER_ITEM`
 * are imported from `@delfrance/integrations-shopee`, and so is
 * `SHOPEE_MODEL_MAX_PER_CALL`. The options cap in particular was the conservative
 * arm of a contradiction in Shopee's own pages (20 and 50 on the same page) until
 * the sandbox probe of 2026-09-17 accepted 21 options in one tier; a local copy
 * here would have kept the refusing 20 alive beside a comment claiming the two
 * agreed.
 *
 * ## ⚠️ Two model bounds, never one
 *
 * An ITEM holds up to 100 models and a CALL carries up to 50. {@link montarTiers}
 * and {@link problemaDoTetoDeModelos} check the item's; {@link emPartesDeModelos}
 * cuts by the call's, and it is the ONE cut: the plan's step list and the leg that
 * sends both go through it.
 */
import {
  SHOPEE_MODEL_MAX_PER_CALL,
  SHOPEE_MODEL_MAX_PER_ITEM,
  SHOPEE_TIER_MAX_LEVELS,
  SHOPEE_TIER_MAX_OPTIONS,
  type ShopeeModel,
  type ShopeeModelRequest,
  type ShopeeStandardiseTierVariation,
  type ShopeeTierVariation,
} from '@delfrance/integrations-shopee';
import {
  descreverFaixaShopee,
  parseFakePath,
  resolverEntradaShopeeDoGrupo,
  textoNaFaixaShopee,
  varianteFakePath,
  type FaixaDto,
  type Foto,
  type LinkVariacaoOpcaoShopee,
} from '@delfrance/schemas';

import {
  linhaDaOpcaoNaEntrada,
  nomeDeTierShopee,
  tiersDoItem,
  type TierShopee,
} from '../produtos/taxonomiaShopeeCore';

import {
  MOTIVO_PUBLICACAO_BLOQUEADA,
  limitarMensagemProblema,
  type ProblemaDeBloqueio,
} from './errosPublicacao';

/* -------------------------------------------------------------------------- */
/*  The inputs                                                                 */
/* -------------------------------------------------------------------------- */

/** One ERP variante of a grupo, in the operator's own order. */
export interface VarianteDoTier {
  readonly varianteId: string;
  readonly nome: string;
  readonly ordem: number;
}

/**
 * One ERP `grupoDeVariacoes`, as the publisher reads it.
 *
 * `linksVariacoesShopee` stays `readonly unknown[] | null` although
 * `grupoDeVariacoesSchema` types it strictly (every element through the strict
 * binding schema, since the strict schema audit `927eed738`): the publisher
 * reads the grupo document RAW, through an unconverted `docRef`, and no rules
 * validator checks the field (`grupoDeVariacoes` has none), so a stored element
 * the schema refuses still arrives here. It must: `resolverEntradaShopeeDoGrupo`
 * parses the array element by element and tells such an element (`ilegivel`,
 * refused) apart from an absent one (the custom fallback). A typed array would
 * hide the difference.
 */
export interface GrupoParaTier {
  readonly grupoId: string;
  readonly nome: string;
  readonly ordem: number;
  readonly permiteFotos: boolean;
  readonly variacoes: readonly VarianteDoTier[];
  readonly linksVariacoesShopee: readonly unknown[] | null;
}

/** One child produto (a variação) of the produto being published. */
export interface FilhoParaPublicar {
  readonly produtoId: string;
  readonly sku: string | null;
  readonly gtin: string | null;
  readonly ordem: number;
  /** Fake paths — `documents/grupoDeVariacoes/<g>/variacoes/<v>`. */
  readonly variacoesUid: readonly string[];
  readonly preco: number | null;
  /**
   * Where `preco` came from (D-9): `true` when the PARENT propagates its price
   * to its variations, so `preco` is the parent's price in the tabela normal and
   * the child's own map was never read. It decides nothing but the WORDING of a
   * `filho-sem-preco` refusal: under propagation the web refuses a per-child
   * price edit, so the text names the parent — the field the operator can
   * actually fix. The motivo is the same either way. Absent reads as `false`
   * (the child's own price, the original wording); `publicarAnuncio.ts`'s
   * projection always sets it.
   */
  readonly precoDoPai?: boolean;
  readonly estoque: number;
  readonly fotos: readonly Foto[];
  /** The stored `variashopee.model_id`; `0`/null both mean "no usable id". */
  readonly linkModelId: number | null;
  readonly linkDocId: string | null;
  readonly tierIndexArmazenado: readonly number[] | null;
}

/**
 * The shop's `stock_limit` band, as `get_item_limit` reports it.
 *
 * ⚠️ Measured 2026-09-17: the sandbox refused `stock: 1` with
 * `Stock should be within 2-1000000 for model`. Below `min` is a REFUSAL, never
 * a clamp UP — rounding a child's stock up to a minimum publishes availability
 * the operator never authorised. Above `max` is clamped DOWN, which can only
 * under-state.
 *
 * Both members are independently nullable: a shop may report one bound and not
 * the other, and an absent bound must not be invented.
 */
export interface BandaDeEstoque {
  readonly min: number | null;
  readonly max: number | null;
}

/**
 * One `get_model_list` payload, as this module consumes it.
 *
 * Structurally a `ShopeeModelList`, so the parsed response is assignable with no
 * projection. Both trees are nullable and both may be absent, in any
 * combination — that is the wire, not a defensive habit.
 */
export interface ArvoreVivaDoItem {
  readonly tier_variation: readonly ShopeeTierVariation[] | null;
  readonly standardise_tier_variation: readonly ShopeeStandardiseTierVariation[] | null;
  readonly model: readonly ShopeeModel[];
}

/** Everything {@link montarTiers} needs. */
export interface ArgsMontarTiers {
  /**
   * The conta's BARE doc id. The shared key compares it, as given, against the
   * stored `integracaoShopeeId` read through `idDoRef` — so a stored
   * `documents/integracao/<id>` still binds, and `int-12` never binds `int-1`.
   */
  readonly integracaoId: string;
  /** The item's LEAF category, which selects the grupo's binding entry. */
  readonly categoryId: number;
  readonly grupos: readonly GrupoParaTier[];
  readonly filhos: readonly FilhoParaPublicar[];
  readonly bandaDeEstoque: BandaDeEstoque | null;
  /**
   * What a child under `stock_limit.min` does. Absent/`false` (a create) ⇒
   * refused here. `true` (an update) ⇒ kept, carrying the minimum plus its
   * {@link ModeloMontado.estoqueReal}: only the fresh tree says whether its stock
   * is sent at all, so `decidirModelos` decides.
   */
  readonly adiarEstoqueMinimo?: boolean;
  /**
   * `get_item_limit`'s `tier_variation_name_length_limit`: the band every
   * custom `variation_name` this publish AUTHORS is checked against, as sent
   * (module header, "The name BANDS"). `null` = no length check — a blank name
   * is still refused. REQUIRED, so a caller cannot forget it into a silent pass.
   */
  readonly bandaNomeDoTier: FaixaDto | null;
  /** `tier_variation_option_length_limit`: the same, for each custom option name. */
  readonly bandaNomeDaOpcao: FaixaDto | null;
  /** The FRESH `get_model_list` reading; `null`/absent = a first publish. */
  readonly viva?: ArvoreVivaDoItem | null;
  /**
   * `varianteFakePath(grupoId, varianteId)` → an already-uploaded `image_id`.
   *
   * Tier-1 only and ALL-OR-NONE: if one tier-1 option has no entry, NO option
   * image is sent at all (`error_tier_img_partial` is exactly this failure).
   */
  readonly imagensDeOpcao?: ReadonlyMap<string, string> | null;
}

/* -------------------------------------------------------------------------- */
/*  The outputs                                                                */
/* -------------------------------------------------------------------------- */

/** One authored tier option. */
export interface OpcaoMontada {
  /** `null` when the option exists ONLY to hold a live model's position. */
  readonly varianteId: string | null;
  readonly variation_option_id: number;
  readonly variation_option_name: string;
  readonly image_id: string | null;
  /** A live model sits on this position and no child of this publish claims it. */
  readonly ocupadaPorModeloSemFilho: boolean;
}

/** One authored tier, in the position it will occupy on the wire. */
export interface TierMontado {
  readonly grupoId: string;
  /** `0` = a CUSTOM variation — a VALUE, never an absence. */
  readonly variation_id: number;
  /** Sent only when non-zero. */
  readonly variation_group_id: number | null;
  /** Sent **iff** `variation_id === 0` (`announcement 873`). */
  readonly variation_name: string | null;
  readonly opcoes: readonly OpcaoMontada[];
}

/**
 * One model, with the ERP identity the link write-back needs beside the wire
 * fields.
 *
 * ⚠️ `model_sku` is ABSENT (never `''`) when the child has none: on
 * `update_model` an empty string is the documented DELETE. It is optional on
 * `add_model` and REQUIRED on `update_model`, which is why
 * {@link PlanoDeModelos.atualizarSku} carries it as a required string and this
 * shape does not.
 */
export interface ModeloMontado {
  /** The CHILD produto id — what the `variashopee` write-back is keyed on. */
  readonly produtoId: string;
  readonly linkDocId: string | null;
  readonly tier_index: readonly number[];
  readonly original_price: number;
  readonly seller_stock: readonly { readonly stock: number }[];
  /**
   * Present only when the child has LESS than the shop's minimum: the stock it
   * really has, while `seller_stock` carries the minimum. Never on the wire.
   */
  readonly estoqueReal?: number;
  readonly model_sku?: string;
  readonly gtin_code?: string;
}

/** What {@link montarTiers} answers. */
export interface ResultadoMontarTiers {
  readonly tiers: readonly TierMontado[];
  readonly modelos: readonly ModeloMontado[];
  /**
   * Every refusal found, in the order checked — the FIRST is the headline
   * motivo a `ShopeePublishBlockedError` reports. A non-empty list means the
   * publish must not proceed; `tiers`/`modelos` are then a partial reading kept
   * for the log, never a body to send.
   */
  readonly problemas: readonly ProblemaDeBloqueio[];
}

/** A stored `variashopee` child link, as {@link mesmoModelo} compares it. */
export interface ModeloArmazenado {
  readonly produtoId: string;
  readonly linkDocId: string;
  /** `0` = no usable stored id (Shopee's "this item has no variation" sentinel). */
  readonly modelId: number;
  readonly modelSku: string | null;
  readonly tierIndex: readonly number[];
}

/** Everything {@link reconciliarModelos} needs. */
export interface ArgsReconciliar {
  readonly montados: readonly ModeloMontado[];
  readonly armazenados: readonly ModeloArmazenado[];
  /** The FRESH `get_model_list` reading — NEVER the stored links. */
  readonly viva: ArvoreVivaDoItem | null;
  /** `montarTiers(...).tiers.length`. */
  readonly profundidadeNossa: number;
  /**
   * `montarTiers(...).tiers` — read ONLY for the tier-1 option images
   * ({@link imagensDeOpcaoDivergem}). Absent = images never decide the `acao`
   * (the plan's `viva: null` pass, where nothing live can be compared).
   */
  readonly tiers?: readonly TierMontado[];
}

/**
 * The tier/model leg as DATA — what `modelosPublicacao.ts` (wave 5) executes.
 *
 * ⚠️ On `acao: 'init'`, {@link PlanoDeModelos.novos} is the listing's COMPLETE
 * model set and {@link PlanoDeModelos.modelList} is empty; on `acao: 'update'`,
 * `novos` is the delta for `add_model` and `modelList` is the FULL
 * `update_tier_variation.model_list`. `add_model` runs AFTER
 * `update_tier_variation`, because a new combination's position has to exist
 * before a model can be placed on it (`error_param: Model tier_index error`).
 *
 * ⚠️ `novos` and `atualizarSku` may be longer than ONE call takes: they are sent
 * through {@link emPartesDeModelos}. On `init` the first part goes in
 * `init_tier_variation` and every other one in its own `add_model`. `modelList` is
 * never cut — it is a full-list replace.
 */
export interface PlanoDeModelos {
  readonly acao: 'init' | 'update' | 'nenhuma';
  readonly mudouProfundidade: boolean;
  readonly modelList: readonly {
    readonly model_id: number;
    readonly tier_index: readonly number[];
  }[];
  readonly novos: readonly ModeloMontado[];
  readonly atualizarSku: readonly {
    readonly model_id: number;
    readonly model_sku: string;
    readonly gtin_code?: string;
  }[];
  readonly modelosSemFilho: readonly {
    readonly model_id: number;
    readonly tier_index: readonly number[];
    readonly model_sku: string | null;
  }[];
  /** Stored links whose model is gone. The MARK itself is `sincronizarLinksDeVariacao`'s. */
  readonly desaparecidos: readonly {
    readonly produtoId: string;
    readonly linkDocId: string;
    readonly modelId: number;
  }[];
}

/* -------------------------------------------------------------------------- */
/*  Small exact helpers                                                        */
/* -------------------------------------------------------------------------- */

/** Plain code-unit comparison. ⚠️ Never `localeCompare`: it is locale-dependent. */
function compararCodeUnit(a: string, b: string): number {
  if (a < b) return -1;
  if (a > b) return 1;
  return 0;
}

/** Element-wise, ORDERED, exact. A sorted or set comparison is a different question. */
function mesmoTierIndex(a: readonly number[], b: readonly number[]): boolean {
  if (a.length !== b.length) return false;
  for (const [i, valor] of a.entries()) if (valor !== b[i]) return false;
  return true;
}

function problema(
  campo: string,
  motivo: ProblemaDeBloqueio['motivo'],
  mensagem: string,
): ProblemaDeBloqueio {
  return { campo, motivo, mensagem: limitarMensagemProblema(mensagem) };
}

/**
 * The three fields of a binding entry a tier is authored from. A STORED
 * `LinkVariacoesShopee` is one; {@link ENTRADA_PERSONALIZADA_IMPLICITA} is the
 * other.
 */
interface EntradaDeTier {
  /** `0` = a CUSTOM variation — a VALUE, never an absence. */
  readonly variation_id: number;
  /** A SCALAR group id; `0` = none, and then nothing is sent. */
  readonly variation_group_list: number;
  readonly variationOptions: readonly LinkVariacaoOpcaoShopee[];
}

/**
 * What a grupo with NO entry for the pair publishes (D12): a CUSTOM tier with
 * no option binding, so every option is `{ 0, variante.nome }` on a create, and
 * the tier itself is named `grupo.nome` (`variation_name`, sent because the id
 * is `0`) — both names through `nomeDeTierShopee`. On an update a live option
 * maps back to its variante by the same name, folded on BOTH sides: the create
 * sends the folded name, the reader folds what comes back, and the pairing folds
 * the variante's — so the create and the update agree by construction only
 * because all three are the one fold (#1911 batch-A: before it, a `'Azul '` was
 * sent verbatim, read back as `'Azul'` and never re-paired).
 */
const ENTRADA_PERSONALIZADA_IMPLICITA: EntradaDeTier = Object.freeze({
  variation_id: 0,
  variation_group_list: 0,
  variationOptions: Object.freeze([]),
});

/** The child's variante id inside one grupo, or `null`. */
function varianteDoFilho(filho: FilhoParaPublicar, grupoId: string): string | null {
  for (const uid of filho.variacoesUid) {
    const lido = parseFakePath(uid);
    if (lido && lido.grupoId === grupoId) return lido.varianteId;
  }
  return null;
}

/** Which variante ids of each grupo the children of THIS publish actually use. */
function variantesUsadas(filhos: readonly FilhoParaPublicar[]): Map<string, Set<string>> {
  const porGrupo = new Map<string, Set<string>>();
  for (const filho of filhos) {
    for (const uid of filho.variacoesUid) {
      const lido = parseFakePath(uid);
      if (!lido) continue;
      const jaVistos = porGrupo.get(lido.grupoId) ?? new Set<string>();
      jaVistos.add(lido.varianteId);
      porGrupo.set(lido.grupoId, jaVistos);
    }
  }
  return porGrupo;
}

/* -------------------------------------------------------------------------- */
/*  The tier ORDER                                                             */
/* -------------------------------------------------------------------------- */

/** The live reading a grupo was paired with, or `null` on a create. */
interface ParDeTier {
  readonly grupo: GrupoParaTier;
  readonly vivo: TierShopee | null;
}

/** The live tree plus what is needed to match our grupos onto it. */
export interface ArvoreParaOrdenar {
  readonly tiers: readonly TierShopee[];
  readonly integracaoId: string;
  readonly categoryId: number;
}

/**
 * The CREATE order: the tuple sort, ascending.
 *
 * 1. `permiteFotos ? 0 : 1` — Shopee's option images are TIER-1 ONLY, so a
 *    photo-bearing grupo landing in tier 2 has unsendable images;
 * 2. `grupo.ordem` — the operator's own integer, compared as a NUMBER;
 * 3. `grupoId`, plain code-unit comparison.
 *
 * ⛔ Never the legacy key `'<permiteFotos><ordem><nome>'`
 * (`.old/.../models.dart:4587`): it is a lexicographic compare of concatenated
 * fields, so `ordem` 2 sorts AFTER 10, and renaming a grupo permutes the tiers —
 * which moves every model's `tier_index` and invalidates every stored
 * `model_id`.
 */
function ordemDeCriacao(grupos: readonly GrupoParaTier[]): GrupoParaTier[] {
  return [...grupos].sort((a, b) => {
    const fa = a.permiteFotos ? 0 : 1;
    const fb = b.permiteFotos ? 0 : 1;
    if (fa !== fb) return fa - fb;
    if (a.ordem !== b.ordem) return a.ordem - b.ordem;
    return compararCodeUnit(a.grupoId, b.grupoId);
  });
}

function parearTiers(
  grupos: readonly GrupoParaTier[],
  viva: ArvoreParaOrdenar | null,
): ParDeTier[] {
  if (!viva || viva.tiers.length === 0) {
    return ordemDeCriacao(grupos).map((grupo) => ({ grupo, vivo: null }));
  }

  const restantes = new Set(grupos.map((g) => g.grupoId));
  const pares: ParDeTier[] = [];

  for (const tierVivo of viva.tiers) {
    const casado = grupos.find((grupo) => {
      if (!restantes.has(grupo.grupoId)) return false;
      if (tierVivo.variationId !== 0) {
        // A STANDARD live tier is claimed only by a STORED entry carrying its id;
        // the implicit custom fallback has no id to offer.
        const resolucao = resolverEntradaShopeeDoGrupo(
          grupo.linksVariacoesShopee,
          viva.integracaoId,
          viva.categoryId,
        );
        return (
          resolucao.tipo === 'armazenada' && resolucao.entrada.variation_id === tierVivo.variationId
        );
      }
      // A CUSTOM live tier has no identity but its name — compared through the
      // ONE name fold on both sides (ends trimmed; case and inner spaces kept).
      return nomeDeTierShopee(grupo.nome) === nomeDeTierShopee(tierVivo.nome);
    });
    if (!casado) continue;
    restantes.delete(casado.grupoId);
    pares.push({ grupo: casado, vivo: tierVivo });
  }

  for (const grupo of ordemDeCriacao(grupos.filter((g) => restantes.has(g.grupoId)))) {
    pares.push({ grupo, vivo: null });
  }
  return pares;
}

/**
 * The tier order, in the position each grupo will occupy on the wire.
 *
 * **On a CREATE** (`viva` absent or empty) it is the deterministic tuple sort of
 * {@link ordemDeCriacao}.
 *
 * **On an UPDATE the order is NOT re-derived** — it is read off the LIVE
 * listing: a STANDARD live tier claims the grupo whose STORED binding entry
 * carries its non-zero `variation_id`; a CUSTOM one claims the grupo whose NAME
 * equals the live tier's through `nomeDeTierShopee` (the ends trimmed, case and
 * inner spaces kept); a grupo matching nothing is APPENDED in
 * create order (and, when the model leg would rewrite in place, {@link montarTiers}
 * refuses it, custom or standard — the module header says why).
 * `update_tier_variation` may be used only "without changing the tier
 * structure", so re-deriving would permute `tier_index` for every model the day
 * an operator edits `ordem`.
 */
export function ordenarTiers(
  grupos: readonly GrupoParaTier[],
  viva?: ArvoreParaOrdenar | null,
): readonly GrupoParaTier[] {
  return parearTiers(grupos, viva ?? null).map((par) => par.grupo);
}

/**
 * Read one `get_model_list` payload's trees through step 9's own reader.
 *
 * ⚠️ `tiersDoItem` COMPACTS: a tier or option with no usable name and no
 * non-zero id is dropped, and every survivor carries its WIRE `indice` — the
 * raw coordinate `tier_index` addresses. Reading a compacted list with a raw
 * index binds a model to another option's variante.
 */
export function tiersVivosDe(viva: ArvoreVivaDoItem | null): readonly TierShopee[] {
  if (!viva) return [];
  return tiersDoItem({
    tiers: viva.tier_variation ?? [],
    padronizados: viva.standardise_tier_variation ?? [],
  });
}

/* -------------------------------------------------------------------------- */
/*  Option images — tier 1 only, all or none                                   */
/* -------------------------------------------------------------------------- */

/**
 * The photo that represents ONE tier option, in two rungs.
 *
 * 1. the FIRST child using this variante whose own `fotos` is non-empty ⇒ its
 *    first photo;
 * 2. else the first PARENT photo whose `variantePath` parses to this
 *    `(grupoId, varianteId)`;
 * 3. else `null`.
 *
 * ⚠️ It deliberately does **not** call the shared `fotosForVariacao`: that
 * helper's third rung falls back to EVERY parent photo, which would hand every
 * option the same first parent picture — a uniform, wrong image set published on
 * the listing. Answering `null` is what lets the all-or-none rule of
 * {@link montarTiers} refuse the whole set instead.
 *
 * The children are read in the order given; the caller orders them.
 */
export function fotoDaOpcaoDeTier(
  variante: VarianteDoTier,
  grupoId: string,
  filhos: readonly FilhoParaPublicar[],
  fotosDoPai: readonly Foto[],
): Foto | null {
  for (const filho of filhos) {
    if (varianteDoFilho(filho, grupoId) !== variante.varianteId) continue;
    const propria = filho.fotos[0];
    if (propria) return propria;
  }
  for (const foto of fotosDoPai) {
    if (typeof foto.variantePath !== 'string') continue;
    const lido = parseFakePath(foto.variantePath);
    if (lido && lido.grupoId === grupoId && lido.varianteId === variante.varianteId) return foto;
  }
  return null;
}

/* -------------------------------------------------------------------------- */
/*  montarTiers                                                                */
/* -------------------------------------------------------------------------- */

/** An option before the image pass and before `ocupadaPorModeloSemFilho`. */
interface OpcaoCrua {
  readonly varianteId: string | null;
  readonly variation_option_id: number;
  readonly variation_option_name: string;
}

/** Rebuild the RAW live option list from the compacted reading, by wire index. */
function opcoesVivasPorIndice(tier: TierShopee): {
  readonly lista: readonly (TierShopee['opcoes'][number] | null)[];
  readonly buraco: number;
} {
  let maior = -1;
  for (const opcao of tier.opcoes) if (opcao.indice > maior) maior = opcao.indice;
  const lista: (TierShopee['opcoes'][number] | null)[] = new Array<null>(maior + 1).fill(null);
  for (const opcao of tier.opcoes) lista[opcao.indice] = opcao;
  const buraco = lista.findIndex((o) => o === null);
  return { lista, buraco };
}

/**
 * A stored row's name, else — no row, or a row whose name folds BLANK — the
 * variante's, both through `nomeDeTierShopee` (#1911 P14b, P14a open point 7: a
 * blank stored name is treated like a missing one). `''` only when neither has a
 * name. The ONE rule behind both {@link opcaoDaVariante} (every option the live
 * tree lacks) and {@link nomeDaOpcaoViva}'s fallback for a nameless live option.
 *
 * Blank is decided AFTER the fold, so `'  '` and an NBSP count as blank while a
 * `'.'` or a zero-width space (not whitespace to `trim`) is a name and is sent as
 * stored; the variante's name is folded too (`' Tom '` sends `'Tom'`).
 */
function nomeDaLinhaOuDaVariante(
  linha: LinkVariacaoOpcaoShopee | null | undefined,
  variante: VarianteDoTier | null,
): string {
  const armazenado = nomeDeTierShopee(linha?.shopee_option_name);
  return armazenado.length > 0 ? armazenado : nomeDeTierShopee(variante?.nome);
}

/**
 * The variante (if any) an authored option binds, and the wire identity to send.
 * The NAME sent is always through `nomeDeTierShopee` (module header) — a stored
 * `shopee_option_name` too, since an operator may have typed it. This is the
 * name rule of an option the live tree LACKS (every option of a create, of the
 * `init` arm, and an option an update appends): the bound row's stored name,
 * else — a custom entry with no row, or a row stored BLANK, custom or standard
 * (#1911 P14b) — the variante's ({@link nomeDaLinhaOuDaVariante}). A live option
 * keeps its own name instead (`nomeDaOpcaoViva`, M1).
 */
function opcaoDaVariante(variante: VarianteDoTier, entrada: EntradaDeTier): OpcaoCrua | null {
  const ligada = entrada.variationOptions.find((o) =>
    o.arakene_variation_id.includes(variante.varianteId),
  );
  if (ligada) {
    return {
      varianteId: variante.varianteId,
      variation_option_id: ligada.shopee_option_id,
      variation_option_name: nomeDaLinhaOuDaVariante(ligada, variante),
    };
  }
  if (entrada.variation_id === 0) {
    return {
      varianteId: variante.varianteId,
      variation_option_id: 0,
      variation_option_name: nomeDeTierShopee(variante.nome),
    };
  }
  return null;
}

/**
 * Which of our variantes a LIVE option already stands for, if any: among the
 * variantes its stored row (`linhaDaOpcaoNaEntrada`, the ONE lookup, shared with the
 * import's rung 1) binds, the first in grupo
 * order that a child of THIS publish uses, else the first in grupo order — a row
 * may bind several variantes, and each child of a family uses only its own; else
 * — a custom live option only — the variante whose own name equals the live one,
 * both through `nomeDeTierShopee`. A standard live option with no row binds
 * nothing.
 */
function varianteDaOpcaoViva(
  viva: TierShopee['opcoes'][number],
  grupo: GrupoParaTier,
  linha: LinkVariacaoOpcaoShopee | null,
  usadasDoGrupo: ReadonlySet<string>,
): VarianteDoTier | null {
  if (linha) {
    const naLinha = grupo.variacoes.filter((v) =>
      linha.arakene_variation_id.includes(v.varianteId),
    );
    const casada = naLinha.find((v) => usadasDoGrupo.has(v.varianteId)) ?? naLinha[0];
    if (casada) return casada;
  }
  if (viva.optionId !== 0) return null;
  const nomeVivo = nomeDeTierShopee(viva.nome);
  return grupo.variacoes.find((v) => nomeDeTierShopee(v.nome) === nomeVivo) ?? null;
}

/**
 * The NAME an update re-sends for a LIVE option — its OWN, never the paired
 * variante's (module header, "The ERP never renames a LIVE option it keeps"). Only
 * when the live name is blank (a nameless option `tiersDoItem` kept for its
 * non-zero id) does it fall back to the stored row's `shopee_option_name`, then to
 * the variante's name — {@link nomeDaLinhaOuDaVariante}, the rule an option the live
 * tree lacks is named by. The row's name counts even when its variante has left the
 * grupo (`casada` is then `null`); with no name anywhere the blank is sent as it
 * stands, exactly as main does, and what Shopee does with it is unmeasured.
 */
function nomeDaOpcaoViva(
  viva: TierShopee['opcoes'][number],
  linha: LinkVariacaoOpcaoShopee | null,
  casada: VarianteDoTier | null,
): string {
  const vivo = nomeDeTierShopee(viva.nome);
  return vivo.length > 0 ? vivo : nomeDaLinhaOuDaVariante(linha, casada);
}

/**
 * The option duplicate check's KEY of one option: its non-zero option id, else —
 * a custom option, id `0` — the name SENT, compared exactly (it already went
 * through `nomeDeTierShopee` when the option was authored: {@link
 * nomeDaLinhaOuDaVariante} or {@link nomeDaOpcaoViva}). So `{11, «Azul»}` and
 * `{0, «Azul»}` are two keys, `«azul»` is not `«Azul»`, and `«Azul  Claro»`
 * (two inner spaces) is not `«Azul Claro»`.
 */
function chaveDaOpcao(opcao: OpcaoCrua): string {
  return opcao.variation_option_id !== 0
    ? `id:${String(opcao.variation_option_id)}`
    : `nome:${opcao.variation_option_name}`;
}

/** One option the duplicate check refuses: its variante, and the one that held the key first. */
interface OpcaoDuplicada {
  readonly opcao: OpcaoCrua;
  readonly varianteId: string;
  readonly anterior: string;
}

/**
 * The option duplicate check of ONE tier: a forward scan of `opcoes`, in order,
 * over every option a variante holds (a live option no variante claims is
 * skipped). An option is refused when an earlier one took its key
 * ({@link chaveDaOpcao}) or — an id-`0` option — when its variante already took an
 * id-`0` option. A custom option is keyed by the name SENT, and M1 sends each live
 * option's own, so two live custom options landing on ONE variante have different
 * names: the variante key is what still sees them. Unrefused, a full grid would
 * fail loudly (the client's repeated-`tier_index` guard, after `update_item`), and
 * only a free coordinate would reach Shopee, moving a model onto another option.
 * Two same-named variantes with their OWN rows are not a collision: the key is the
 * id, never the name. A refused option takes no key; its variante key is taken
 * all the same.
 *
 * The ONE copy, asked twice by `montarTiers` (#1911 P14b, Q-B): by the duplicate
 * check, and by the Q1 branch, which yields to it. The verdict on an option
 * depends only on the options before it, so what the Q1 branch reads before
 * pushing an option is what the check answers for it after.
 */
function opcoesDuplicadas(opcoes: readonly OpcaoCrua[]): readonly OpcaoDuplicada[] {
  const duplicadas: OpcaoDuplicada[] = [];
  const chaves = new Map<string, string>();
  for (const opcao of opcoes) {
    const { varianteId } = opcao;
    if (varianteId === null) continue;
    const chave = chaveDaOpcao(opcao);
    const chaveDaVariante = opcao.variation_option_id === 0 ? `variante:${varianteId}` : null;
    const anterior =
      chaves.get(chave) ?? (chaveDaVariante === null ? undefined : chaves.get(chaveDaVariante));
    if (chaveDaVariante !== null) chaves.set(chaveDaVariante, varianteId);
    if (anterior !== undefined) {
      duplicadas.push({ opcao, varianteId, anterior });
      continue;
    }
    chaves.set(chave, varianteId);
  }
  return duplicadas;
}

/**
 * The refusal of ONE name this publish authors, against its band — `null` when
 * it may be sent (module header, "The name BANDS"). `enviado` is the name AS
 * SENT (already folded); `textoNaFaixaShopee` measures exactly that string.
 */
function recusaDoNome(
  enviado: string,
  banda: FaixaDto | null,
  emBranco: string,
  rotulo: string,
): ProblemaDeBloqueio | null {
  const veredito = textoNaFaixaShopee(enviado, banda);
  if (veredito.estado === 'ok') return null;
  return problema(
    'standardise_tier_variation',
    MOTIVO_PUBLICACAO_BLOQUEADA.opcoesDemais,
    veredito.estado === 'ausente'
      ? emBranco
      : `${rotulo} tem ${String(veredito.comprimento)} caracteres, fora da faixa da categoria ` +
          `(${descreverFaixaShopee(banda)}) — nunca truncado; encurte o nome em Variações.`,
  );
}

/**
 * The re-code guard's sentence for ONE grupo that paired with no live tier — S1,
 * S2 or S3 (module header), each naming only the exit that works (#1911 P14b):
 *
 * - a STANDARD entry ⇒ S3, whatever the live tiers are: the stored binding is what
 *   is wrong, and a re-import cannot clear it;
 * - a CUSTOM entry (a stored `0`, or the implicit one) with `variacoesSoltas`
 *   non-empty ⇒ S2, naming those variations and THIS conta and category (the grupo
 *   may hold that variation for another category: the sentence must stay true
 *   there). The caller passes, per grupo, every unclaimed readable tier when EVERY
 *   one is STANDARD, or, in a mix, only the unclaimed STANDARD tiers named like the
 *   grupo through `nomeDeTierShopee`;
 * - otherwise — a custom live tier left unclaimed and no standard one named like
 *   the grupo, or nothing readable ⇒ S1, the rename, which can never make a grupo
 *   claim a standard tier (but names no tier, so a rename toward the wrong
 *   unclaimed custom tier stays possible).
 *
 * The sentences stay literal here, like every other refusal of this module.
 */
function fraseDoTierSemPar(
  grupo: GrupoParaTier,
  entrada: EntradaDeTier,
  variacoesSoltas: readonly number[],
  categoryId: number,
): string {
  if (entrada.variation_id !== 0) {
    return `O vínculo do grupo "${grupo.nome}" usa a variação padronizada ${String(entrada.variation_id)}, que nenhum tier do anúncio tem — republicar reescreveria as opções. Corrija o vínculo em Variações (aba Shopee): troque-o pela variação que o anúncio usa ou remova-o.`;
  }
  if (variacoesSoltas.length > 0) {
    const ids = variacoesSoltas.map(String).join(' ou ');
    return `Para esta conta e a categoria ${String(categoryId)}, o grupo "${grupo.nome}" não tem vínculo com a variação padronizada ${ids}, que o anúncio usa — republicar reescreveria as opções. Vincule o grupo a essa variação nessa categoria em Variações (aba Shopee), ou importe o anúncio.`;
  }
  return `O tier "${grupo.nome}" não casa pelo nome com nenhum tier do anúncio (grupo renomeado, ou anúncio exportado pelo app antigo) — republicar reescreveria as opções. Ajuste o nome do grupo em Variações, ou o do tier no Seller Centre, para que os dois fiquem iguais.`;
}

/**
 * ERP grupos + children → the tiers and models of one publish.
 *
 * The option set of a tier is **(the options our children need) ∪ (the options
 * live models occupy)**, and on an update the live options keep their live
 * INDEX: the base is the live list, ours are appended. That is what makes
 * "never delete a live model by omission" structural. When the union breaches a
 * wire cap the publish is REFUSED with `opcoes-demais` carrying the count —
 * refusing is recoverable, dropping a live model is not.
 *
 * Every refusal is collected; the caller aggregates them into ONE
 * `ShopeePublishBlockedError`.
 *
 * The grupo's entry comes from `resolverEntradaShopeeDoGrupo` (module header):
 * a stored entry as before, a refusal when it is stored unreadable, the
 * implicit CUSTOM tier when there is none. On an update that rewrites the tiers
 * in place, a grupo that paired with no live tier — custom or standard (#2043)
 * — is refused before any option is authored: the re-code guard. Every live
 * option of a paired tier keeps its live index AND its live name (module
 * header, M1). Each used variante no live option claimed is then APPENDED,
 * except two per-variante refusals, both `variacao-sem-vinculo`: a STANDARD
 * entry binding it no option (§5-7), and — on that in-place update — a STANDARD
 * entry whose paired live tier is CUSTOM, where the append would move the
 * child's model (#1911 P14b, Q1), unless the option duplicate check refuses
 * that very option, which then speaks instead (Q-B). Every custom name the live
 * tree does not already hold is then checked against its band (`opcoes-demais`,
 * module header) — on a create that is BEFORE `add_item`, because the plan runs
 * this.
 */
export function montarTiers(args: ArgsMontarTiers): ResultadoMontarTiers {
  const problemas: ProblemaDeBloqueio[] = [];
  const viva = args.viva ?? null;
  const vivos = modelosVivosDe(viva);
  const tiersVivos = tiersVivosDe(viva);
  const pares = parearTiers(args.grupos, {
    tiers: tiersVivos,
    integracaoId: args.integracaoId,
    categoryId: args.categoryId,
  });
  /**
   * The readable live tiers no grupo claimed — by identity: `parearTiers` pairs
   * the very objects it was handed. When EVERY one is STANDARD, an unpaired custom
   * grupo is healed by a binding (or an import), never by a rename: S2 names these
   * variations, once each. A custom one among them leaves the list empty, and so
   * does having none at all (nothing readable); the re-code guard below then asks,
   * per grupo, for the unclaimed STANDARD tiers named like it (S2), else S1.
   */
  const soltos = tiersVivos.filter((tier) => !pares.some((par) => par.vivo === tier));
  const variacoesSoltas = soltos.every((tier) => tier.variationId !== 0)
    ? [...new Set(soltos.map((tier) => tier.variationId))]
    : [];
  const usadas = variantesUsadas(args.filhos);
  /**
   * The model leg will `update_tier_variation` IN PLACE, keeping every live
   * model's `tier_index` — the ONE predicate `reconciliarModelos` decides
   * `init` with, asked of the depth we author. Only then can an unpaired tier
   * re-code a live model; `init` re-creates them all.
   */
  const reescreveNoLugar = !reconstroiAEstrutura(viva, args.grupos.length);

  /* ---- the tiers, option by option -------------------------------------- */

  const cruas: { readonly grupo: GrupoParaTier; readonly opcoes: OpcaoCrua[] }[] = [];
  const tiersParciais: Omit<TierMontado, 'opcoes'>[] = [];

  for (const par of pares) {
    const { grupo } = par;
    const resolucao = resolverEntradaShopeeDoGrupo(
      grupo.linksVariacoesShopee,
      args.integracaoId,
      args.categoryId,
    );
    if (resolucao.tipo === 'ilegivel') {
      problemas.push(
        problema(
          'standardise_tier_variation',
          MOTIVO_PUBLICACAO_BLOQUEADA.variacaoSemVinculo,
          `O vínculo do grupo "${grupo.nome}" com esta conta para a categoria ${String(args.categoryId)} existe mas não pôde ser lido — corrija-o em Variações.`,
        ),
      );
      continue;
    }
    const entrada: EntradaDeTier =
      resolucao.tipo === 'armazenada' ? resolucao.entrada : ENTRADA_PERSONALIZADA_IMPLICITA;

    // The re-code guard (module header): ANY unpaired grupo, whatever its
    // `variation_id` (#2043), refused with the sentence that names the exit that
    // works — a custom entry gets S1 (a rename) or S2 (a binding, or an import) by
    // the live tiers left unclaimed; a standard one gets S3, fix or remove the
    // binding, since a re-import cannot clear it: the import never overwrites a
    // non-zero stored `variation_id` and, beside another variation, appends
    // nothing (#2108 point 8).
    if (par.vivo === null && reescreveNoLugar) {
      // In a MIX (a custom tier among the unclaimed), the grupo whose NAME equals an
      // unclaimed STANDARD tier's — the ONE name fold, ends trimmed, case and inner
      // whitespace kept — still gets S2 for that tier: its name already matches, and
      // only a binding can pair it. Every other grupo of the mix gets S1.
      const variacoesDoGrupo =
        variacoesSoltas.length > 0
          ? variacoesSoltas
          : [
              ...new Set(
                soltos
                  .filter(
                    (tier) =>
                      tier.variationId !== 0 &&
                      nomeDeTierShopee(tier.nome) === nomeDeTierShopee(grupo.nome),
                  )
                  .map((tier) => tier.variationId),
              ),
            ];
      problemas.push(
        problema(
          'standardise_tier_variation',
          MOTIVO_PUBLICACAO_BLOQUEADA.variacaoSemVinculo,
          fraseDoTierSemPar(grupo, entrada, variacoesDoGrupo, args.categoryId),
        ),
      );
      continue;
    }

    const opcoes: OpcaoCrua[] = [];
    const jaAutoradas = new Set<string>();
    const usadasDoGrupo = usadas.get(grupo.grupoId) ?? new Set<string>();
    /**
     * The STANDARD entry paired BY NAME with a live CUSTOM tier, rewritten in
     * place (module header, "Refused (#1911 P14b, Q1)"): here every option this
     * publish would APPEND moves a model, so the append loop below refuses it —
     * or, when the option duplicate check refuses that very option, yields to it
     * (Q-B). `null` when the pairing is anything else — a create, the `init` arm,
     * a live standard tier, a custom entry — and appending proceeds as before.
     */
    const tierPersonalizadoSobPadrao =
      par.vivo !== null &&
      par.vivo.variationId === 0 &&
      entrada.variation_id !== 0 &&
      reescreveNoLugar
        ? par.vivo
        : null;

    if (par.vivo) {
      const { lista, buraco } = opcoesVivasPorIndice(par.vivo);
      if (buraco >= 0) {
        problemas.push(
          problema(
            'standardise_tier_variation',
            MOTIVO_PUBLICACAO_BLOQUEADA.variacaoSemVinculo,
            `A opção na posição ${String(buraco)} do tier "${grupo.nome}" não pôde ser lida do anúncio e a posição não pode ser reescrita.`,
          ),
        );
        continue;
      }
      for (const viva of lista) {
        if (!viva) continue;
        const linha = linhaDaOpcaoNaEntrada(entrada, viva) ?? null;
        const casada = varianteDaOpcaoViva(viva, grupo, linha, usadasDoGrupo);
        opcoes.push({
          varianteId: casada?.varianteId ?? null,
          variation_option_id: viva.optionId,
          // M1: the live option's OWN name — the ERP never renames it.
          variation_option_name: nomeDaOpcaoViva(viva, linha, casada),
        });
        if (casada) jaAutoradas.add(casada.varianteId);
      }
    }

    for (const variante of grupo.variacoes) {
      if (!usadasDoGrupo.has(variante.varianteId)) continue;
      if (jaAutoradas.has(variante.varianteId)) continue;
      const crua = opcaoDaVariante(variante, entrada);
      if (!crua) {
        problemas.push(
          problema(
            'standardise_tier_variation',
            MOTIVO_PUBLICACAO_BLOQUEADA.variacaoSemVinculo,
            `A variante "${variante.nome}" do grupo "${grupo.nome}" não está vinculada a nenhuma opção da variação padronizada ${String(entrada.variation_id)}. Corrija o vínculo em Variações (aba Shopee): vincule a variante a uma opção dessa variação, troque o vínculo por outra variação ou remova-o.`,
          ),
        );
        continue;
      }
      if (tierPersonalizadoSobPadrao !== null) {
        // #1911 P14b, Q1 (Lucas, 2026-11-11): no live option claimed this variante
        // (no id-0 row of the entry and no variante name pairs it), so the row
        // would land as a NEW option of the custom tier and the child's model would
        // move onto it. Refused per variante, never appended — the §5-7 shape.
        // Q-B (Lucas, 2026-11-11): unless the duplicate check below refuses that
        // very option — an earlier, unrefused option of another variante already
        // took its key — when Q1 yields and `combinacao-duplicada` speaks. The yield ASKS the check (one scan,
        // whose verdict on an option depends only on the options before it), so a
        // yielded option is refused there, never appended unrefused.
        const cedeADuplicada = opcoesDuplicadas([...opcoes, crua]).some((d) => d.opcao === crua);
        if (!cedeADuplicada) {
          problemas.push(
            problema(
              'standardise_tier_variation',
              MOTIVO_PUBLICACAO_BLOQUEADA.variacaoSemVinculo,
              `A variante "${variante.nome}" do grupo "${grupo.nome}" não casa pelo nome com nenhuma opção do tier personalizado "${tierPersonalizadoSobPadrao.nome}" do anúncio, e o vínculo do grupo usa a variação padronizada ${String(entrada.variation_id)} — republicar acrescentaria uma opção e moveria o modelo. Renomeie a variante em Variações para o nome da opção do anúncio, ou mova as variações deste anúncio para outro grupo.`,
            ),
          );
          continue;
        }
      }
      jaAutoradas.add(variante.varianteId);
      opcoes.push(crua);
    }

    for (const { varianteId, anterior } of opcoesDuplicadas(opcoes)) {
      problemas.push(
        problema(
          'standardise_tier_variation',
          MOTIVO_PUBLICACAO_BLOQUEADA.combinacaoDuplicada,
          `As variantes "${anterior}" e "${varianteId}" do grupo "${grupo.nome}" caem na mesma opção da Shopee — duas variações ocupariam um único modelo.`,
        ),
      );
    }

    /* ---- the names we AUTHOR, against the shop's bands (#1911 batch-A) ---- */

    const variationName = entrada.variation_id === 0 ? nomeDeTierShopee(grupo.nome) : null;
    // A paired custom tier already HOLDS this name (it paired by it), so only a
    // tier the live tree lacks — a create, or an `init` at a new depth — is new.
    if (variationName !== null && par.vivo === null) {
      const recusa = recusaDoNome(
        variationName,
        args.bandaNomeDoTier,
        `O grupo ${grupo.grupoId} não tem nome, e um tier personalizado leva o nome do grupo — dê um nome a ele em Variações.`,
        `O nome do tier "${variationName}"`,
      );
      if (recusa) problemas.push(recusa);
    }
    const nomesVivos = new Set((par.vivo?.opcoes ?? []).map((o) => nomeDeTierShopee(o.nome)));
    for (const opcao of opcoes) {
      // A STANDARD option's name is Shopee's, and a position a live model holds
      // (`varianteId: null`) or a name a live option already carries was
      // accepted once — none of them is ours to rename, so none is checked.
      if (opcao.varianteId === null || opcao.variation_option_id !== 0) continue;
      if (nomesVivos.has(opcao.variation_option_name)) continue;
      const recusa = recusaDoNome(
        opcao.variation_option_name,
        args.bandaNomeDaOpcao,
        `A variante ${opcao.varianteId} do grupo "${grupo.nome}" não tem nome, e uma opção personalizada leva o nome da variante — dê um nome a ela em Variações.`,
        `A opção "${opcao.variation_option_name}" do grupo "${grupo.nome}"`,
      );
      if (recusa) problemas.push(recusa);
    }

    tiersParciais.push({
      grupoId: grupo.grupoId,
      variation_id: entrada.variation_id,
      variation_group_id: entrada.variation_group_list !== 0 ? entrada.variation_group_list : null,
      variation_name: variationName,
    });
    cruas.push({ grupo, opcoes });
  }

  /* ---- the caps ---------------------------------------------------------- */

  if (cruas.length > SHOPEE_TIER_MAX_LEVELS) {
    problemas.push(
      problema(
        'standardise_tier_variation',
        MOTIVO_PUBLICACAO_BLOQUEADA.opcoesDemais,
        `${String(cruas.length)} níveis de variação; a Shopee aceita no máximo ${String(SHOPEE_TIER_MAX_LEVELS)}.`,
      ),
    );
  }
  for (const { grupo, opcoes } of cruas) {
    if (opcoes.length > SHOPEE_TIER_MAX_OPTIONS) {
      problemas.push(
        problema(
          'standardise_tier_variation',
          MOTIVO_PUBLICACAO_BLOQUEADA.opcoesDemais,
          `O grupo "${grupo.nome}" ficaria com ${String(opcoes.length)} opções; a Shopee aceita no máximo ${String(SHOPEE_TIER_MAX_OPTIONS)}.`,
        ),
      );
    }
  }

  /* ---- the models -------------------------------------------------------- */

  const modelos: ModeloMontado[] = [];
  const vistos = new Map<string, string>();
  /**
   * ⚠️ A refused tier means no model can be PLACED at all — a `tier_index` short
   * of the tier count is not a body Shopee would take, so emitting one would add
   * a second, misleading refusal on top of the tier's own.
   */
  const tiersCompletos = cruas.length === args.grupos.length;

  for (const filho of tiersCompletos ? args.filhos : []) {
    const indices: number[] = [];
    let colocado = true;
    for (const { grupo, opcoes } of cruas) {
      const varianteId = varianteDoFilho(filho, grupo.grupoId);
      const posicao =
        varianteId === null ? -1 : opcoes.findIndex((o) => o.varianteId === varianteId);
      if (posicao < 0) {
        problemas.push(
          problema(
            'model',
            MOTIVO_PUBLICACAO_BLOQUEADA.variacaoSemVinculo,
            `A variação ${filho.produtoId} não tem posição no grupo "${grupo.nome}" e o modelo não pode ser colocado.`,
          ),
        );
        colocado = false;
        break;
      }
      indices.push(posicao);
    }
    if (!colocado) continue;

    const chave = indices.join(',');
    const anterior = vistos.get(chave);
    if (anterior !== undefined) {
      problemas.push(
        problema(
          'model',
          MOTIVO_PUBLICACAO_BLOQUEADA.combinacaoDuplicada,
          `As variações ${anterior} e ${filho.produtoId} caem na mesma combinação de opções.`,
        ),
      );
      continue;
    }
    vistos.set(chave, filho.produtoId);

    if (filho.preco === null) {
      // The motivo never changes; only the text follows the price SOURCE (D-9).
      problemas.push(
        problema(
          'model',
          MOTIVO_PUBLICACAO_BLOQUEADA.filhoSemPreco,
          filho.precoDoPai === true
            ? `A variação ${filho.produtoId} não tem preço: o produto pai propaga o preço para ` +
                'as variações e não tem preço na tabela normal — defina o preço do pai ou ' +
                'desligue a propagação.'
            : `A variação ${filho.produtoId} não tem preço e a Shopee exige um original_price por modelo.`,
        ),
      );
      continue;
    }

    const min = args.bandaDeEstoque?.min ?? null;
    const max = args.bandaDeEstoque?.max ?? null;
    const faltaEstoque = min !== null && filho.estoque < min;
    if (faltaEstoque && args.adiarEstoqueMinimo !== true) {
      problemas.push(problemaDeEstoqueMinimo(filho.produtoId, filho.estoque, args.bandaDeEstoque));
      continue;
    }
    const estoque = faltaEstoque ? min : max !== null && filho.estoque > max ? max : filho.estoque;

    const sku = filho.sku !== null && filho.sku.length > 0 ? filho.sku : null;
    const gtin = filho.gtin !== null && filho.gtin.length > 0 ? filho.gtin : null;
    modelos.push({
      produtoId: filho.produtoId,
      linkDocId: filho.linkDocId,
      tier_index: indices,
      original_price: filho.preco,
      seller_stock: [{ stock: estoque }],
      ...(faltaEstoque ? { estoqueReal: filho.estoque } : {}),
      ...(sku === null ? {} : { model_sku: sku }),
      ...(gtin === null ? {} : { gtin_code: gtin }),
    });
  }

  if (modelos.length > SHOPEE_MODEL_MAX_PER_ITEM) {
    problemas.push(
      problema(
        'model',
        MOTIVO_PUBLICACAO_BLOQUEADA.opcoesDemais,
        `${String(modelos.length)} variações; a Shopee aceita no máximo ${String(SHOPEE_MODEL_MAX_PER_ITEM)} por anúncio.`,
      ),
    );
  }

  /* ---- images (tier 1 only, all or none) and the occupancy flag ----------- */

  const imagens = args.imagensDeOpcao ?? null;
  const tiers: TierMontado[] = cruas.map(({ grupo, opcoes }, t) => {
    const podeImagem = t === 0 && grupo.permiteFotos && opcoes.length > 0;
    const resolvidas =
      imagens === null || !podeImagem
        ? []
        : opcoes.map((o) =>
            o.varianteId === null
              ? undefined
              : imagens.get(varianteFakePath(grupo.grupoId, o.varianteId)),
          );
    const todas =
      resolvidas.length === opcoes.length &&
      resolvidas.every((id) => id !== undefined && id.length > 0);

    return {
      ...tiersParciais[t]!,
      opcoes: opcoes.map((o, j) => ({
        varianteId: o.varianteId,
        variation_option_id: o.variation_option_id,
        variation_option_name: o.variation_option_name,
        image_id: todas ? (resolvidas[j] ?? null) : null,
        ocupadaPorModeloSemFilho:
          vivos.some((m) => m.tier_index[t] === j) && !modelos.some((m) => m.tier_index[t] === j),
      })),
    };
  });

  return { tiers, modelos, problemas };
}

/** The refusal of a variation whose stock is under the shop's minimum. */
export function problemaDeEstoqueMinimo(
  produtoId: string,
  estoque: number,
  banda: BandaDeEstoque | null,
): ProblemaDeBloqueio {
  const min = banda?.min ?? null;
  const max = banda?.max ?? null;
  return problema(
    'model',
    MOTIVO_PUBLICACAO_BLOQUEADA.estoqueAbaixoDoMinimo,
    `A variação ${produtoId} tem ${String(estoque)} em estoque e a loja exige entre ${String(min ?? 0)} e ${max === null ? '∞' : String(max)}.`,
  );
}

/** Project a {@link ModeloMontado} onto the wire shape, omitting what is absent. */
export function requisicaoDeModelo(modelo: ModeloMontado): ShopeeModelRequest {
  return {
    tier_index: modelo.tier_index,
    original_price: modelo.original_price,
    seller_stock: modelo.seller_stock,
    ...(modelo.model_sku === undefined ? {} : { model_sku: modelo.model_sku }),
    ...(modelo.gtin_code === undefined ? {} : { gtin_code: modelo.gtin_code }),
  };
}

/* -------------------------------------------------------------------------- */
/*  The two model bounds                                                       */
/* -------------------------------------------------------------------------- */

/**
 * Cut a model list into the parts ONE Shopee call takes
 * (`SHOPEE_MODEL_MAX_PER_CALL`), order kept. An empty list has no part.
 *
 * ⚠️ Two readers, one cut: `passosDoLegDeModelos` counts the calls with it and
 * `aplicarModelos` sends them with it, so a dry run cannot announce another number
 * of calls than the publish makes. Never for `update_tier_variation.model_list`: a
 * part of a full-list replace DROPS the models of the others.
 */
export function emPartesDeModelos<T>(modelos: readonly T[]): readonly (readonly T[])[] {
  const partes: (readonly T[])[] = [];
  for (let i = 0; i < modelos.length; i += SHOPEE_MODEL_MAX_PER_CALL) {
    partes.push(modelos.slice(i, i + SHOPEE_MODEL_MAX_PER_CALL));
  }
  return partes;
}

/**
 * Would this leg leave the listing with more models than an item may have?
 *
 * {@link montarTiers} counts OUR children alone. On an update the listing also
 * keeps every live model no child binds, so 60 children beside 50 of the seller's
 * own are 110 — a total only the FRESH reading can show. Asked before the first
 * write: the new models go out in parts, and a listing past the ceiling would
 * otherwise take the first part and be refused on the second.
 */
export function problemaDoTetoDeModelos(plano: PlanoDeModelos): ProblemaDeBloqueio | null {
  if (plano.acao !== 'update') return null;
  const vivos = plano.modelList.length;
  const novos = plano.novos.length;
  if (vivos + novos <= SHOPEE_MODEL_MAX_PER_ITEM) return null;
  return problema(
    'model',
    MOTIVO_PUBLICACAO_BLOQUEADA.opcoesDemais,
    `O anúncio ficaria com ${String(vivos + novos)} variações: ${String(vivos)} já na Shopee ` +
      `(${String(plano.modelosSemFilho.length)} sem produto no ERP) e ${String(novos)} a criar; ` +
      `a Shopee aceita no máximo ${String(SHOPEE_MODEL_MAX_PER_ITEM)} por anúncio.`,
  );
}

/* -------------------------------------------------------------------------- */
/*  The ONE identity fold                                                      */
/* -------------------------------------------------------------------------- */

/**
 * Is this STORED child link the same model as this LIVE Shopee model?
 *
 * Three rungs — {@link DEGRAUS_DO_MODELO} — and every one of them exact:
 *
 * 1. a non-zero stored `modelId` equal to `vivo.model_id` — `0` is Shopee's
 *    "this item has no variation" sentinel and binds nothing;
 * 2. both `model_sku` non-empty **after no normalisation at all** and `===`;
 * 3. `tierIndex` and `tier_index` of the same length and element-wise equal.
 *
 * ⚠️ This answers ONE pair. It is deliberately NOT how the reconciler chooses a
 * binding: {@link reconciliarModelos} runs the rungs as PASSES over the whole
 * live list, because asking "does ANY rung hit?" per candidate lets a weaker
 * rung on an earlier row beat rung 1 on a later one, and the row order is
 * Shopee's, not ours.
 *
 * ⚠️ PAIR (rung 1 dominates): a model renamed at Seller Centre and re-ordered is
 * still the same model. ⚠️ NEAR-MISSES: `'az-p'` is not `'AZ-P'`; two empty skus
 * are not an identity; `[0,1]` is not `[1,0]`. The module docblock says why a
 * softer fold rewrites the wrong child's link.
 */
const DEGRAUS_DO_MODELO: readonly ((a: ModeloArmazenado, v: ShopeeModel) => boolean)[] = [
  // 1. the stored id. `0` binds nothing — it is Shopee's "no variation" sentinel.
  (a, v) => a.modelId !== 0 && a.modelId === v.model_id,
  // 2. both skus non-empty and byte-equal. No trim, no case fold.
  (a, v) =>
    a.modelSku !== null &&
    a.modelSku.length > 0 &&
    v.model_sku !== null &&
    v.model_sku.length > 0 &&
    a.modelSku === v.model_sku,
  // 3. the coordinate, element-wise and ORDERED.
  (a, v) => mesmoTierIndex(a.tierIndex, v.tier_index),
];

export function mesmoModelo(armazenado: ModeloArmazenado, vivo: ShopeeModel): boolean {
  return DEGRAUS_DO_MODELO.some((degrau) => degrau(armazenado, vivo));
}

/* -------------------------------------------------------------------------- */
/*  reconciliarModelos                                                         */
/* -------------------------------------------------------------------------- */

/**
 * The live tier depth, in the coordinate system `tier_index` actually uses.
 *
 * The models' own `tier_index` length is the strongest signal — the trees are
 * both nullable and both may be absent — so the raw tree lengths are only the
 * fallback when the item carries no model at all.
 */
function profundidadeViva(viva: ArvoreVivaDoItem | null): number {
  if (!viva) return 0;
  let maior = 0;
  for (const modelo of viva.model) {
    if (modelo.tier_index.length > maior) maior = modelo.tier_index.length;
  }
  if (maior > 0) return maior;
  return Math.max(viva.tier_variation?.length ?? 0, viva.standardise_tier_variation?.length ?? 0);
}

/** ⚠️ `model_id <= 0` binds nothing, so it occupies no position either. */
export function modelosVivosDe(viva: ArvoreVivaDoItem | null): readonly ShopeeModel[] {
  return (viva?.model ?? []).filter((m) => m.model_id > 0);
}

/** A live depth was read and it is not the one we author. */
function profundidadeMudou(viva: ArvoreVivaDoItem | null, profundidadeNossa: number): boolean {
  const profundidade = profundidadeViva(viva);
  return profundidade > 0 && profundidade !== profundidadeNossa;
}

/**
 * Does the model leg RE-CREATE the tier structure (`init_tier_variation`, every
 * model re-made) rather than rewrite it in place? Yes when no live model is
 * addressable, or when the depth changed.
 *
 * ONE predicate, two readers: {@link reconciliarModelos} plans `init` with it,
 * and {@link montarTiers}'s re-code guard fires only when it says no — so the
 * guard cannot drift from the leg it protects.
 */
function reconstroiAEstrutura(viva: ArvoreVivaDoItem | null, profundidadeNossa: number): boolean {
  return modelosVivosDe(viva).length === 0 || profundidadeMudou(viva, profundidadeNossa);
}

/** A non-empty image id, else `null` — the wire answers `''` and `null` alike for "none". */
function idDeImagem(valor: string | null | undefined): string | null {
  return typeof valor === 'string' && valor.length > 0 ? valor : null;
}

/**
 * The image id the LIVE listing holds on tier 1's option at wire index `j`, or
 * `null`. Read off the RAW trees, because `tiersDoItem` keeps no image: the
 * standardised tree first, then the custom one (`option_list[j].image`).
 */
function imagemVivaDaOpcao(viva: ArvoreVivaDoItem, j: number): string | null {
  const padronizada = idDeImagem(
    viva.standardise_tier_variation?.[0]?.variation_option_list[j]?.image_id,
  );
  if (padronizada !== null) return padronizada;
  return idDeImagem(viva.tier_variation?.[0]?.option_list[j]?.image?.image_id);
}

/**
 * Does the tier-1 option image set we AUTHORED differ from the one the live
 * listing holds? The reason, on its own, to send `update_tier_variation` — the
 * only call that carries option images on a republish. Without it, a republish
 * whose models did not move planned `nenhuma` and silently dropped every new
 * variation cover the publish had just uploaded.
 *
 * - Tier 1 only: `montarTiers` never authors an image anywhere else.
 * - Our set is ALL-OR-NONE, so one option with `image_id: null` means we hold no
 *   set to send ⇒ `false`. An image check must never be what sends a body with
 *   no images in it (what Shopee does with that is unmeasured).
 * - Option `j` of ours is the live option at wire index `j`: on an update the
 *   live options keep their index and ours are appended after them, so an
 *   appended option has no live image and reads as divergent.
 * - The comparison is EXACT — image ids are opaque, never trimmed or folded.
 *   PAIR: `'img-a'` ≡ `'img-a'`. NEAR-MISS: `'img-a'` vs `'IMG-A'` stay distinct,
 *   and a live option with no image differs from ours. Whether a re-read id is
 *   byte-equal to the one `upload_image` minted is unmeasured; if it is not,
 *   every republish sends one extra `update_tier_variation` with an unchanged
 *   `model_list` — an extra call, nothing lost.
 */
export function imagensDeOpcaoDivergem(
  tiers: readonly TierMontado[],
  viva: ArvoreVivaDoItem | null,
): boolean {
  if (!viva) return false;
  const opcoes = tiers[0]?.opcoes ?? [];
  if (opcoes.length === 0) return false;
  if (opcoes.some((o) => o.image_id === null)) return false;
  return opcoes.some((o, j) => o.image_id !== imagemVivaDaOpcao(viva, j));
}

/**
 * What to send on the tier/model leg, as DATA.
 *
 * - **`model_list` is built from the FRESH `get_model_list`, never from the
 *   stored links.** `update_tier_variation` is a FULL-LIST replace and omission
 *   DELETES; the completeness guard lives in the sender, with no fallback.
 * - **A live model with no ERP child KEEPS its position** and is reported in
 *   `modelosSemFilho[]` — never removed, never overwritten.
 * - **A depth change ⇒ `init_tier_variation`**, which invalidates every
 *   `model_id`; the caller then re-reads `get_model_list` and rewrites every
 *   child link IN PLACE. No link document is ever deleted, on any path.
 * - **`update_model` only for `model_sku` / `gtin_code` drift.** It sets neither
 *   price nor stock. ⚠️ A child with NO sku produces no entry at all: sending
 *   `''` is the documented DELETE, and deleting a sku the operator set at Seller
 *   Centre is not a decision this module may take.
 * - A stored link whose model is gone comes back in `desaparecidos` as a REPORT;
 *   the MARK (`model_status` + `modeloAusenteEm`) is
 *   `linkAnuncio.ts`'s `sincronizarLinksDeVariacao`, the one writer.
 *
 * ⚠️ A live model whose `model_id` is not positive is skipped entirely: `0` is
 * the "no variation" sentinel, a link carrying it binds any line of any listing,
 * and it is not addressable by `update_tier_variation` either. Same rule as the
 * child-link reader's.
 */
export function reconciliarModelos(args: ArgsReconciliar): PlanoDeModelos {
  const vivos = modelosVivosDe(args.viva);
  const mudouProfundidade = profundidadeMudou(args.viva, args.profundidadeNossa);

  if (reconstroiAEstrutura(args.viva, args.profundidadeNossa)) {
    const acao: PlanoDeModelos['acao'] =
      args.montados.length === 0 && vivos.length === 0 ? 'nenhuma' : 'init';
    return {
      acao,
      mudouProfundidade,
      modelList: [],
      novos: acao === 'init' ? args.montados : [],
      atualizarSku: [],
      modelosSemFilho: [],
      desaparecidos: [],
    };
  }

  const porProduto = new Map(args.armazenados.map((a) => [a.produtoId, a]));
  const casados = new Map<number, ModeloMontado>();

  // ⚠️ The rungs are PASSES over the whole candidate set, never a fall-through
  // inside one `find`. Evaluated per live candidate, a WEAKER rung matching an
  // EARLIER row beats rung 1 matching a LATER one — so the binding would be
  // decided by `get_model_list`'s row order, which Shopee promises nothing
  // about. A stored `tier_index` that went stale while the stored `model_id` is
  // still live (an option re-ordered or deleted at Seller Centre, the window
  // every republish operates in) then binds two children to each other's
  // models: `update_tier_variation` is told to SWAP two live models and
  // `update_model` to swap their skus, and every later stock/price push for a
  // variação lands on the wrong line. Rung 1 first, across EVERY child: an id
  // that is live is not a stale id.
  const pendentes = args.montados.map((montado) => ({
    montado,
    armazenado: porProduto.get(montado.produtoId) ?? null,
    // The synthetic candidate — a child whose link is new, or whose stored id an
    // earlier `init_tier_variation` invalidated. Its `modelId` is `0`, so its
    // rung 1 binds nothing and only the sku/coordinate passes can hit.
    sintetico: {
      produtoId: montado.produtoId,
      linkDocId: montado.linkDocId ?? '',
      modelId: 0,
      modelSku: montado.model_sku ?? null,
      tierIndex: montado.tier_index,
    } satisfies ModeloArmazenado,
  }));

  /** Pass order: the three STORED rungs, then the synthetic sku and coordinate. */
  const passes: readonly { readonly degrau: number; readonly sintetico: boolean }[] = [
    { degrau: 0, sintetico: false },
    { degrau: 1, sintetico: false },
    { degrau: 2, sintetico: false },
    { degrau: 1, sintetico: true },
    { degrau: 2, sintetico: true },
  ];

  const restantes = new Set(pendentes);
  for (const passe of passes) {
    for (const pendente of [...restantes]) {
      const candidato = passe.sintetico ? pendente.sintetico : pendente.armazenado;
      if (candidato === null) continue;
      const casa = DEGRAUS_DO_MODELO[passe.degrau]!;
      const achado = vivos.find((v) => !casados.has(v.model_id) && casa(candidato, v));
      if (achado === undefined) continue;
      casados.set(achado.model_id, pendente.montado);
      restantes.delete(pendente);
    }
  }

  const novos: readonly ModeloMontado[] = [...restantes].map((p) => p.montado);

  const modelList = vivos.map((vivo) => {
    const nosso = casados.get(vivo.model_id);
    return { model_id: vivo.model_id, tier_index: nosso ? nosso.tier_index : vivo.tier_index };
  });

  const atualizarSku: PlanoDeModelos['atualizarSku'] = vivos.flatMap((vivo) => {
    const nosso = casados.get(vivo.model_id);
    if (!nosso || nosso.model_sku === undefined) return [];
    const skuDivergiu = nosso.model_sku !== (vivo.model_sku ?? '');
    const gtinDivergiu =
      nosso.gtin_code !== undefined && nosso.gtin_code !== (vivo.gtin_code ?? '');
    if (!skuDivergiu && !gtinDivergiu) return [];
    return [
      {
        model_id: vivo.model_id,
        model_sku: nosso.model_sku,
        ...(nosso.gtin_code === undefined ? {} : { gtin_code: nosso.gtin_code }),
      },
    ];
  });

  const modelosSemFilho = vivos
    .filter((vivo) => !casados.has(vivo.model_id))
    .map((vivo) => ({
      model_id: vivo.model_id,
      tier_index: vivo.tier_index,
      model_sku: vivo.model_sku,
    }));

  const desaparecidos = args.armazenados
    .filter((a) => a.modelId > 0 && !vivos.some((v) => v.model_id === a.modelId))
    .map((a) => ({ produtoId: a.produtoId, linkDocId: a.linkDocId, modelId: a.modelId }));

  const listaMudou = modelList.some(
    (linha, i) => !mesmoTierIndex(linha.tier_index, vivos[i]!.tier_index),
  );
  // A changed tier-1 image set is a reason on its own: only
  // `update_tier_variation` carries option images, and the FULL `modelList`
  // above re-lists every live model at its own position, so nothing moves.
  const imagensMudaram = args.tiers !== undefined && imagensDeOpcaoDivergem(args.tiers, args.viva);
  const acao: PlanoDeModelos['acao'] =
    listaMudou || novos.length > 0 || atualizarSku.length > 0 || imagensMudaram
      ? 'update'
      : 'nenhuma';

  return {
    acao,
    mudouProfundidade,
    modelList,
    novos,
    atualizarSku,
    modelosSemFilho,
    desaparecidos,
  };
}
