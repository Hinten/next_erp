/**
 * **The pure mapper** of the Shopee listing import (#1517, step 9): one listing
 * (and one model of it) → the produto fields, the extraData fields, the price
 * and stock verdicts, and the two link documents.
 *
 * Pure by construction — no Firestore, no wire call, no ambient clock read
 * (`nowMs` is a parameter) and nothing from the Next runtime, so the Cloud
 * Functions bundle reaches it. Everything it needs about what the ERP already
 * holds arrives as an argument, so every rule below is testable with a literal.
 *
 * ## The fill rule, copied VERBATIM from Mercado Livre
 *
 * `apps/mercado-livre/lib/marketplace/importacao/importCore.ts:318-335`, three
 * clauses and no fourth:
 *
 *  1. a **blank** stored value always takes the incoming one;
 *  2. a **filled** stored value is replaced only under `sobrescrever`;
 *  3. a **`null` incoming** value never lands, on either branch — *Shopee not
 *     reporting a field is not an instruction to erase the ERP's copy of it.*
 *
 * `sobrescrever` is derived ONCE (`atualizarProdutoPai && sobrescreverDadosProduto`)
 * rather than `&&`-ed at each use: ML's two sites drifted, and the one that had
 * escaped the gate was the one that clobbered the field the publish path derives
 * from.
 *
 * ## The carve-out is a LIST, and the list is asserted
 *
 * {@link CAMPOS_SOBRESCREVER_DADOS_PRODUTO} is exactly ML's
 * (`importCore.ts:74-87`): `sku`, the five weight/dimension fields, and
 * `extraData.marca`. It deliberately does NOT cover `descricao` (the most
 * destructive thing to clobber, and nobody asked for it), `publicado` (never
 * re-expose a produto the operator hid), `categoriaProdutoOuterRef` (gated by
 * `importarCategorias` and fill-blank only), or `nome`/`ehKit`/`ehUsado`
 * (create-only).
 *
 * ⚠️ `gtin` is NOT in the carve-out and is NOT in ML's list — ML has no gtin
 * writer at all. Here it is **fill-blank only**. Said out loud so nobody
 * "completes" the list later; widening it is a decision about someone's typed
 * data, not a refactor, and `mapeamento.test.ts` pins the list with a `toEqual`.
 *
 * ## ⚠️ The promotional price table is NEVER written
 *
 * The Shopee legacy read BOTH tables off the conta and sent `current_price` to
 * the promotional one whenever it was lower than `original_price`. That arm is
 * **REJECTED** (Lucas's decision, 2026-09-16; Mercado Livre's owner decision
 * #803 took the identical stance on 2026-08-06): `tabelaPromocionalOuterRef`
 * belongs to promotions the operator authors in the ERP — the canal lists' "Recalcular preços" action
 * offers it as a formula-recalculation target — so a Shopee deal must
 * not land in it. The import writes `original_price ?? current_price` to the
 * conta's NORMAL table and nothing else; there is no promotional branch in this
 * module and re-adding one is a decision, not a fix.
 *
 * ## ⚠️ Units and clocks
 *
 * `weight` is a STRING in KG, `dimension` is in CM, both `price_info` and
 * `stock_info_v2` are per-model when the listing has models, and Shopee's
 * `create_time`/`update_time` are wire SECONDS that this module never reads and
 * never stores. Every stamp written here is MILLISECONDS, from `nowMs`. No
 * microsecond helper appears anywhere under `produtos/`.
 */
import type {
  ShopeeItemBaseInfoRow,
  ShopeeModel,
  ShopeePriceInfo,
  ShopeeStockInfoV2,
  ShopeeTierVariation,
} from '@delfrance/integrations-shopee';
import {
  CONDICAO_PRODUTO,
  reservaEfetiva,
  makeEstoqueUid,
  mesmoPrecoEmReais,
  SHOPEE_ITEM_STATUS,
  SHOPEE_MODEL_STATUS,
  idFromRef,
  toOuterRef,
  type ImportacaoShopeeOptions,
  type ShopeeItemStatus,
  type ShopeeModelStatus,
} from '@delfrance/schemas';

import { EIXOS_PACOTE_SHOPEE, type EixoDePacoteProduto } from './eixos';
import { descricaoDe, ehKitDe, itemStatusDe, temModelosDe, type ItemLido } from './itemLido';
import { idProdutoFilhoShopee, idProdutoPaiShopee } from './produtoIds';

/* -------------------------------------------------------------------------- */
/*  Caps and sentinels — every one matched to the SCHEMA that enforces it      */
/* -------------------------------------------------------------------------- */

/** `produtoSchema.nome` is `string().min(1).max(100)`. */
export const PRODUTO_NOME_MAX = 100;
/** `produtoSchema.sku` / `.gtin` are `string().max(255)`. */
export const PRODUTO_TEXTO_MAX = 255;
/** `produtoExtraDataSchema.descricao` is `string().max(3000)`. */
export const DESCRICAO_MAX = 3000;
/** `produtoExtraDataSchema.marca` is `string().max(255)`. */
export const MARCA_MAX = 255;
/** `precoSchema.valor` is `number().min(0.01)` — a smaller value THROWS at parse time. */
export const PRECO_MINIMO = 0.01;

/**
 * The only currency this import keeps a price for.
 *
 * ⚠️ Matched EXACTLY, uppercase. Shopee sends `"BRL"`; accepting `"brl"` would
 * mean accepting a spelling nobody has ever observed, and the sandbox shop
 * (SGD) is the live proof that a non-matching currency is a normal answer, not
 * an error.
 */
export const MOEDA_IMPORTADA = 'BRL';

/** Shopee's documented "item without GTIN" sentinel — a STRING, never a number. */
export const GTIN_SEM_CODIGO = '00';

/**
 * The exact two-member "no brand" set, after trim + lowercase.
 *
 * ⚠️ No space-stripping and no diacritic-stripping: `'No Brand Shoes'`,
 * `'Nobrandia'` and `'Nob Rand'` are real brands and must survive.
 */
export const MARCAS_SEM_MARCA: ReadonlySet<string> = new Set(['no brand', 'nobrand']);

/**
 * `condition` values that mean "used", after trim + lowercase.
 *
 * Shopee documents the fold itself: *"USED、Used and used will be mapped to
 * Used"*. Exact membership, never `includes` — `'USED-LIKE-NEW'` and
 * `'unused'` are NOT used.
 */
const CONDICAO_USADA = 'used';

/**
 * The fields `sobrescreverDadosProduto` may REPLACE on a re-import — exactly
 * Mercado Livre's list (`importCore.ts:74-87`), verbatim.
 *
 * ⚠️ `'extraData.marca'` is spelled with its document prefix because it lives on
 * the `produtos/{id}/extraData/singleton` doc, not on the produto: the list is
 * the operator-facing contract of one checkbox, and a bare `marca` would read as
 * a produto field that does not exist.
 *
 * Pinned by a `toEqual` so adding a field is a reviewed act.
 */
export const CAMPOS_SOBRESCREVER_DADOS_PRODUTO = [
  'sku',
  'pesoLiquidoKg',
  'pesoBrutoKg',
  'alturaCm',
  'larguraCm',
  'profundidadeCm',
  'extraData.marca',
] as const;

/* -------------------------------------------------------------------------- */
/*  Field-level readers (the folds, each with an equal pair and a near-miss)   */
/* -------------------------------------------------------------------------- */

function textoOuNulo(bruto: string | null | undefined, max: number): string | null {
  const t = bruto?.trim() ?? '';
  return t.length > 0 ? t.slice(0, max) : null;
}

/**
 * `gtin_code` → `produto.gtin`.
 *
 * ⚠️ `'00'` is Shopee's documented "item without GTIN" and is the ONLY value
 * folded away. `'0'`, `'000'` and `'0012345678905'` are KEPT — a numeric read
 * (`Number(gtin) === 0`) would swallow all three, and the leading zeros of a
 * real GTIN are meaningful.
 */
export function gtinDe(bruto: string | null | undefined): string | null {
  const t = textoOuNulo(bruto, PRODUTO_TEXTO_MAX);
  return t === GTIN_SEM_CODIGO ? null : t;
}

/**
 * `weight` (a STRING in KG) → a number of kilograms.
 *
 * ⚠️ **No default.** A listing whose seller never set a weight has none, and
 * inventing one would publish a freight quote nobody measured. Non-finite,
 * zero and negative all answer `null`.
 *
 * ⚠️ A comma decimal (`'1,1'`) answers `null` and must never reach the ERP's
 * shared pt-BR decimal reader: this is a documented dot-decimal WIRE field, not
 * operator input, so a comma means the value is not what the page says it is —
 * and "guess the seller meant 1.1" is how an import invents a measurement.
 * (Naming that reader here, even in a comment, would also earn this module a
 * mandatory equivalence-fold inventory entry for a fold it does not perform —
 * the guard greps raw text.)
 */
export function pesoDe(bruto: string | null | undefined): number | null {
  const t = bruto?.trim() ?? '';
  if (t.length === 0) return null;
  const n = Number(t);
  return Number.isFinite(n) && n > 0 ? n : null;
}

/** The produto's three package-dimension fields, as the mapper writes them. */
export interface DimensoesDoPacote {
  readonly alturaCm: number | null;
  readonly larguraCm: number | null;
  readonly profundidadeCm: number | null;
}

/**
 * Shopee's `dimension` block → the produto's three axes, through the ONE map
 * {@link EIXOS_PACOTE_SHOPEE}.
 *
 * ⚠️ `0` is `null`, not zero: a package 0 cm tall is not the same statement as a
 * package whose height was never set, and `produtoSchema` has no minimum that
 * would catch the difference later.
 */
export function dimensaoDe(
  dimension: { readonly [chave: string]: unknown } | null | undefined,
): DimensoesDoPacote {
  const saida: Record<EixoDePacoteProduto, number | null> = {
    alturaCm: null,
    larguraCm: null,
    profundidadeCm: null,
  };
  // Built by walking the ONE axis map, never by naming the three pairs again:
  // a second hand-written table is exactly what transposed two dimensions in the
  // legacy round trip.
  for (const wire of Object.keys(EIXOS_PACOTE_SHOPEE) as (keyof typeof EIXOS_PACOTE_SHOPEE)[]) {
    const v = dimension?.[wire];
    saida[EIXOS_PACOTE_SHOPEE[wire]] =
      typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : null;
  }
  return saida;
}

/**
 * `condition` → `produto.ehUsado`.
 *
 * Equal: `'USED'` ≡ `'Used'` ≡ `'used'` ≡ `' used '`. ⛔ Distinct: `'unused'`,
 * `'USED-LIKE-NEW'` and `'NEW'` are all `false` — exact membership after
 * trim+lowercase, never a prefix or an `includes`.
 */
export function ehUsadoDe(condition: string | null | undefined): boolean {
  return (condition?.trim().toLowerCase() ?? '') === CONDICAO_USADA;
}

/**
 * `brand` → `extraData.marca`.
 *
 * ⚠️ `brand_id === 0` is Shopee's documented "No brand" — an ANSWER, not an
 * absence — so it folds to `null` whatever name rides with it. The NAME is
 * folded too, against the exact two-member {@link MARCAS_SEM_MARCA} set, because
 * a shop may carry the sentinel in the name with a non-zero id.
 *
 * Equal: `'No brand'` ≡ `'NoBrand'` ≡ `' no brand '` ⇒ `null`.
 * ⛔ Distinct: `'No Brand Shoes'`, `'Nobrandia'`, `'Nob Rand'` — all real brands.
 */
export function marcaDe(brand: ShopeeItemBaseInfoRow['brand']): string | null {
  if (brand == null) return null;
  if (brand.brand_id === 0) return null;
  const nome = textoOuNulo(brand.original_brand_name, MARCA_MAX);
  if (nome == null) return null;
  return MARCAS_SEM_MARCA.has(nome.toLowerCase()) ? null : nome;
}

/** The listing's description, already capped at the produto's own limit. */
export function descricaoDoProduto(entrada: ItemLido): string | null {
  return textoOuNulo(descricaoDe(entrada), DESCRICAO_MAX);
}

/**
 * `item_status` as the LINK document stores it.
 *
 * ⚠️ An `item_status` Shopee invents tomorrow costs ONE field, never an item: a
 * value outside the six folds to `null` here rather than throwing, because a
 * strict read of a RESPONSE enum would fail a whole catalogue page.
 */
export function itemStatusDeLink(entrada: ItemLido): ShopeeItemStatus | null {
  const bruto = itemStatusDe(entrada);
  const conhecidos: readonly string[] = Object.values(SHOPEE_ITEM_STATUS);
  return bruto != null && conhecidos.includes(bruto) ? (bruto as ShopeeItemStatus) : null;
}

/** `model_status`, folded the same way and for the same reason. */
export function modelStatusDeLink(bruto: string | null | undefined): ShopeeModelStatus | null {
  const conhecidos: readonly string[] = Object.values(SHOPEE_MODEL_STATUS);
  return bruto != null && conhecidos.includes(bruto) ? (bruto as ShopeeModelStatus) : null;
}

/** Is this listing one Shopee has deleted? */
export function ehListagemDeletada(entrada: ItemLido): boolean {
  const s = itemStatusDe(entrada);
  return s === SHOPEE_ITEM_STATUS.sellerDelete || s === SHOPEE_ITEM_STATUS.shopeeDelete;
}

/* -------------------------------------------------------------------------- */
/*  Price and stock verdicts                                                   */
/* -------------------------------------------------------------------------- */

/** Why no price was planned. Persisted nowhere; printed by the CLI and the logs. */
export type MotivoPrecoIgnorado =
  /** The option is off (`importarPreco` on create / `sobrescreverPreco` on update). */
  | 'opcao-desligada'
  /** The conta has no `tabelaNormalOuterRef`; there is nowhere to write. */
  | 'sem-tabela'
  /**
   * A parent that owns children and gets no price of its own — its children
   * carry the prices. When the family rule decides a has-model parent (the
   * import CREATES it, or an existing produto with no children becomes the
   * family) this means its models are NOT all priced alike (they differ, or one
   * has no usable price: propagation is written OFF) or none has a usable price
   * (the flag is not written); see {@link planejarPrecoDaFamilia}. An existing
   * parent that ALREADY owns children always answers this (or
   * `opcao-desligada`): the import writes it neither a price nor the flag — and
   * so does a childless produto with `importarPreco` off, which the rule leaves
   * exactly as the import before it did.
   */
  | 'pai-com-filhos'
  /** `price_info` is absent or empty. */
  | 'sem-price-info'
  /** `price_info` has entries, none of them `BRL` (the SG sandbox's normal answer). */
  | 'moeda-nao-brl'
  /** The BRL entry's price is below `precoSchema`'s `min(0.01)` — writing it would throw. */
  | 'valor-abaixo-do-minimo';

/** Why no stock was planned. */
export type MotivoEstoqueIgnorado =
  | 'opcao-desligada'
  /** The row exists and `sobrescreverEstoque` is off (its default). */
  | 'sem-sobrescrever'
  /** The conta has no `depositoOuterRef`. */
  | 'sem-deposito'
  /** A parent that owns children never carries stock — see {@link ArgsMapearProdutoPai.temFilhos}. */
  | 'pai-com-filhos'
  /** `stock_info_v2` is absent: Shopee made no statement about this listing's stock. */
  | 'sem-stock-info';

/** The BRL price this import would write, or the reason it writes none. */
export interface VeredictoDePreco {
  readonly valor: number | null;
  readonly motivo: MotivoPrecoIgnorado | null;
}

/** A finite number strictly above zero — Shopee's zero-fill reads as "not a price". */
function numeroPositivo(valor: number | null | undefined): valor is number {
  return typeof valor === 'number' && Number.isFinite(valor) && valor > 0;
}

/**
 * **The shelf price** of ONE `price_info[]` entry — `original_price` when it is
 * a finite number above zero, else `current_price` under the same test, else
 * `null`.
 *
 * Currency-agnostic, no minimum and no rounding: it answers "which of the two
 * wire numbers is the shelf price", and each reader applies its own rules on
 * top. It has TWO readers, and it exists so they cannot disagree about the
 * answer: step 9's import ({@link precoBrlDe}, which picks the `BRL` entry
 * first and then applies `precoSchema`'s minimum), and step 13's price push,
 * which reads it as the COMPARAND — the price Shopee holds now, against which
 * the ERP's price is judged equal or not.
 *
 * ⚠️ `original_price` is the shelf price and `current_price` the promotion, so
 * `original_price` WINS whenever it is a usable price — that is the whole point
 * of the rejected promotional arm (see the module header): a lower
 * `current_price` is a deal the operator did not author in the ERP, and it must
 * not become the produto's normal price, nor the number a push compares against.
 *
 * ⚠️ **Deviation from the literal `original_price ?? current_price`**, and it is
 * deliberate: Shopee zero-fills, so a listing with no promotion can answer
 * `original_price: 0`, and `??` keeps only `null`/`undefined`. Taken literally
 * the rule would then plan NO price for every un-promoted listing in the
 * catalogue — the exact silent failure this step exists to avoid. So a
 * non-positive `original_price` is treated as **not a price** and
 * `current_price` is read instead. It still cannot import a promotional price
 * over a shelf price, because a shop with a real `original_price` always has a
 * positive one.
 */
export function precoDePrateleiraDe(entrada: ShopeePriceInfo): number | null {
  if (numeroPositivo(entrada.original_price)) return entrada.original_price;
  if (numeroPositivo(entrada.current_price)) return entrada.current_price;
  return null;
}

/**
 * The FIRST `price_info[]` entry whose currency is exactly `BRL`, reduced to one
 * number through {@link precoDePrateleiraDe} — whose docblock carries why the
 * shelf price wins and why a zero-filled `original_price` falls through.
 *
 * On top of that shared answer this reader owns two rules of its own: the `BRL`
 * pick, and `precoSchema`'s `min(0.01)` ({@link PRECO_MINIMO}) — a smaller value
 * would THROW at parse time, so it is refused here as `valor-abaixo-do-minimo`,
 * and so is an entry with no positive price at all.
 */
export function precoBrlDe(
  precos: readonly ShopeePriceInfo[] | null | undefined,
): VeredictoDePreco {
  if (precos == null || precos.length === 0) return { valor: null, motivo: 'sem-price-info' };
  const entrada = precos.find((p) => p.currency === MOEDA_IMPORTADA);
  if (entrada === undefined) return { valor: null, motivo: 'moeda-nao-brl' };
  const valor = precoDePrateleiraDe(entrada);
  if (valor == null || valor < PRECO_MINIMO) {
    return { valor: null, motivo: 'valor-abaixo-do-minimo' };
  }
  return { valor, motivo: null };
}

/**
 * Σ `stock_info_v2.seller_stock[].stock` — the SELLER's own stock, and nothing
 * else.
 *
 * ⚠️ `shopee_stock[]` is never summed: it is what sits in a Shopee warehouse,
 * not what the store holds, and counting it would let the ERP advertise units it
 * cannot pick.
 *
 * An absent `stock_info_v2` answers `null` ("Shopee said nothing"), an empty
 * `seller_stock` answers `0` ("Shopee said none"). The two are different
 * statements and only the second is a quantity.
 */
export function estoqueDoVendedorDe(bloco: ShopeeStockInfoV2 | null | undefined): number | null {
  if (bloco == null) return null;
  const linhas = bloco.seller_stock;
  if (linhas == null) return null;
  let total = 0;
  for (const linha of linhas) {
    if (typeof linha.stock === 'number' && Number.isFinite(linha.stock)) total += linha.stock;
  }
  return total;
}

/* -------------------------------------------------------------------------- */
/*  The parent produto                                                         */
/* -------------------------------------------------------------------------- */

/** An estoque row this import already READ, in the shape the write reuses. */
export interface LinhaEstoqueLida {
  /**
   * ⚠️ The id of the row that was READ, which is NOT necessarily
   * `makeEstoqueUid(...)`: the Shopee legacy created estoque rows at Firestore
   * AUTO ids, so upserting at the canonical id beside a legacy row creates a
   * PHANTOM the operator then sees twice.
   */
  readonly docId: string;
  readonly quantidade: number;
  /** ⚠️ May be NEGATIVE at rest (#931) — always floored through `reservaEfetiva`. */
  readonly quantidadeReservada: number;
}

/** A produto this import already resolved, with the id it lives at. */
export interface ProdutoExistente {
  readonly id: string;
  readonly raw: Record<string, unknown>;
}

export interface ArgsMapearProdutoPai {
  readonly entrada: ItemLido;
  /** `null` ⇒ CREATE, at the deterministic id. */
  readonly existente: ProdutoExistente | null;
  readonly existenteExtraData: Record<string, unknown> | null;
  readonly options: ImportacaoShopeeOptions;
  /** MILLISECONDS, one read per dispatch, handed down. */
  readonly nowMs: number;
  readonly integracaoId: string;
  readonly tabelaNormalOuterRef: string | null;
  readonly depositoOuterRef: string | null;
  /** The chain leaf, already resolved and already gated by `importarCategorias`. */
  readonly categoriaOuterRef: string | null;
  /**
   * Does this produto own variation children?
   *
   * ⚠️ TWO inputs, never one: the payload's `has_model` **or** the ERP's own
   * child set. They part company when a seller consolidates a listing, the
   * divergence is permanent and does not self-heal, and a stock row written on a
   * parent that owns children is invisible to every reader while the badge, the
   * pedido line and the print all go stale.
   */
  readonly temFilhos: boolean;
  /**
   * The ERP half of {@link temFilhos} ALONE: does the ERP already hold children
   * for this produto? It is what tells an existing produto becoming a family (no
   * children yet ⇒ the family rule, {@link planejarPrecoDaFamilia}) from an
   * existing family (its price and flag are the operator's). ⚠️ REQUIRED, with
   * no fallback: an omitted value read as "no children" would flip the flag of
   * an existing family, so a caller that cannot say must not compile.
   */
  readonly jaTemFilhos: boolean;
  readonly estoqueExistente: LinhaEstoqueLida | null;
}

/** The stock write this import plans, keyed to the row it read. */
export interface EscritaDeEstoquePlanejada {
  readonly docId: string;
  readonly criar: boolean;
  readonly quantidade: number;
}

export interface MapaProdutoShopee {
  readonly produtoId: string;
  readonly criar: boolean;
  /** The FULL document on create, a merge patch on update. Never empty. */
  readonly patchProduto: Record<string, unknown>;
  readonly patchExtraData: Record<string, unknown> | null;
  /**
   * The normal-table price, or `null`.
   *
   * ⚠️ On CREATE this value is ALSO folded into `patchProduto.precos` — there is
   * nothing to clear on a document that does not exist yet. On UPDATE it is the
   * input to the guarded dotted-path patch, which runs BEFORE the produto merge.
   */
  readonly precos: { readonly tabelaId: string; readonly valor: number } | null;
  readonly precoIgnorado: MotivoPrecoIgnorado | null;
  readonly estoque: EscritaDeEstoquePlanejada | null;
  readonly estoqueIgnorado: MotivoEstoqueIgnorado | null;
}

/**
 * The PARENT's map: a child's has no flag at all, because no sender ever reads
 * a child's own `propagatePriceToChildren` — only the parent's decides which
 * map prices a model.
 */
export interface MapaProdutoPaiShopee extends MapaProdutoShopee {
  /**
   * The `propagatePriceToChildren` this import WRITES on the parent, or `null`
   * ⇒ the field is not written at all. Only the family rule
   * ({@link planejarPrecoDaFamilia}) ever answers a boolean — a has-model parent
   * the import CREATES, or an existing produto with NO children that this
   * listing turns into a family with both price options on — and only when it
   * writes the family's prices;
   * an existing parent that already owns children and a no-model produto are
   * always `null`. Like {@link MapaProdutoShopee.precos}: on CREATE it is folded
   * into `patchProduto`; on the childless update it rides the guarded price
   * patch, never the plain merge.
   */
  readonly propagaPreco: boolean | null;
  /**
   * The family decision for the CREATE-race arm — on a has-model CREATE only,
   * {@link planejarPrecoDaFamilia} as it decides an existing produto with NO
   * children (`criar: false`, so both price options). The writer applies it,
   * through the guarded patch, only when `.create()` finds a document already
   * at the deterministic id AND that document has no ERP child. `null` on
   * every other path (an update, a no-model listing).
   */
  readonly precoDaFamiliaNaCorrida: PrecoDaFamiliaShopee | null;
}

/**
 * The two fields the family rule decides on a parent — the keys the CREATE-race
 * arm must NOT merge when the create finds a document already there (see
 * `planoImportacao.ts`'s `camposForaDaCorrida`).
 */
export const CAMPOS_DO_PRECO_DA_FAMILIA = ['precos', 'propagatePriceToChildren'] as const;

/** The shared produto-patch builder — the fill rule and nothing else. */
function criarFill(
  patch: Record<string, unknown>,
  existente: Record<string, unknown> | null,
  sobrescrever: boolean,
): (chave: string, valor: unknown) => void {
  return (chave, valor) => {
    const vazio = (existente?.[chave] ?? null) == null;
    if ((vazio || sobrescrever) && valor != null) patch[chave] = valor;
  };
}

/** Fill-blank-OR-EMPTY: a produto created before the taxonomy ran carries `[]`. */
function criarFillArray(
  patch: Record<string, unknown>,
  existente: Record<string, unknown> | null,
): (chave: string, valor: readonly string[] | null) => void {
  return (chave, valor) => {
    const atual = existente?.[chave];
    const vazio = atual == null || (Array.isArray(atual) && atual.length === 0);
    if (vazio && valor != null && valor.length > 0) patch[chave] = [...valor];
  };
}

function planejarPreco(args: {
  readonly criar: boolean;
  readonly options: ImportacaoShopeeOptions;
  readonly tabelaNormalOuterRef: string | null;
  readonly temFilhos: boolean;
  readonly precos: readonly ShopeePriceInfo[] | null | undefined;
}): {
  readonly precos: { readonly tabelaId: string; readonly valor: number } | null;
  readonly motivo: MotivoPrecoIgnorado | null;
} {
  const escrever = args.criar ? args.options.importarPreco : args.options.sobrescreverPreco;
  if (!escrever) return { precos: null, motivo: 'opcao-desligada' };
  // ⚠️ Checked BEFORE `price_info` is read, so the refusal names the real reason:
  // a has_model listing has no `price_info` at all, and reporting "sem-price-info"
  // for it would read as a Shopee gap instead of our own deliberate rule.
  if (args.temFilhos) return { precos: null, motivo: 'pai-com-filhos' };
  if (args.tabelaNormalOuterRef == null) return { precos: null, motivo: 'sem-tabela' };
  const veredicto = precoBrlDe(args.precos);
  if (veredicto.valor == null) return { precos: null, motivo: veredicto.motivo };
  return {
    precos: { tabelaId: idFromRef(args.tabelaNormalOuterRef), valor: veredicto.valor },
    motivo: null,
  };
}

/**
 * What the import writes on a has-model PARENT whose family it forms — one it
 * CREATES, or an existing produto with no children — price-wise.
 */
export interface PrecoDaFamiliaShopee {
  /** The parent's normal-table price, or `null` — the parent gets none. */
  readonly precos: { readonly tabelaId: string; readonly valor: number } | null;
  /** The parent's `propagatePriceToChildren` to WRITE, or `null` ⇒ not written. */
  readonly propagaPreco: boolean | null;
  readonly motivo: MotivoPrecoIgnorado | null;
}

/**
 * **The family price rule of the import** (Lucas, 2026-09-28): when the import
 * FORMS a has-model listing's family — it CREATES the parent, or the parent is
 * an existing produto with NO children yet — decide the parent's normal-table
 * price and its `propagatePriceToChildren` from the models' own prices. The ONE
 * copy — {@link mapearProdutoPai} is its only caller and routes nothing else
 * here; the listing planner and the kit arm both reach it through that mapper,
 * and the mass-import job drives those two.
 *
 * - Its premise is that the children carry Shopee's prices, so it needs the
 *   option that prices them. On CREATE that is `importarPreco`, which the
 *   parent and every child are created under. On the childless produto it is
 *   BOTH: the parent is overwritten under `sobrescreverPreco`, but every child
 *   is CREATED under `importarPreco` — with that one off the children hold no
 *   price, and turning propagation off would leave every model unpriced where
 *   the import before this rule left them pricing from the parent. Outside the
 *   premise the rule answers exactly what the import answered before it — the
 *   single-price rule's verdict for a parent with children (`opcao-desligada`
 *   or `pai-com-filhos`), no price and no flag.
 * - The import writes no family price (the conta has no normal table, or NO
 *   model has a usable BRL price, the SGD sandbox's normal answer) ⇒ no price
 *   AND no flag: a created document takes the schema default and an existing
 *   one keeps what it holds, exactly as before the rule.
 * - EVERY model has a usable BRL price ({@link precoBrlDe}) and they are all
 *   the same in reais ⇒ the parent takes that price (the FIRST model's
 *   `valor`) and `propagatePriceToChildren: true` — the ERP's "one price for
 *   the whole family", which is what the sync (step 13) and the publish
 *   (step 11) then read for every model.
 * - Otherwise — the prices differ, or at least one model has no usable price
 *   — the parent gets NO price and `propagatePriceToChildren: false`: each
 *   child is priced from its own map (a model Shopee leaves unpriced stays
 *   unpriced, as on Shopee). A childless produto that already holds a price
 *   keeps it — nothing here deletes a key — and it prices no model.
 *
 * Either way the children keep their OWN price exactly as before (each model's
 * {@link planejarPreco}); this function decides only the parent.
 *
 * ⚠️ **Why never on an existing FAMILY.** Once a parent owns children the flag
 * is the operator's, and it governs every ERP child in every tabela — not just
 * this listing's models in the normal one: flipping it to `true` makes the
 * produto trigger replace every child's WHOLE `precos` map with the parent's
 * (per-variation prices in other tabelas are erased, and ERP variations absent
 * from the listing are repriced), and flipping it to `false` strands children
 * that relied on the parent in other tabelas. So a parent that already owns
 * children keeps the single-price rule — `pai-com-filhos` (or
 * `opcao-desligada`), no price and no flag, byte-for-byte the import before
 * this rule — and a propagating one keeps pricing its models from its own map.
 * None of that exists while there are no children: every child is a model this
 * same import creates, carrying at most its normal-table price, so there is
 * nothing to erase, reprice or strand. On CREATE the parent is created with the
 * price and `true`; on a childless produto they ride the guarded price patch
 * together (`planoImportacao.ts`'s `precosPai`). If the produto trigger then
 * copies the parent's map onto the new children, they already hold the same
 * normal-table price, so no price in reais changes (a childless produto's
 * prices in OTHER tabelas reach the children too — which is what propagation
 * means, and nothing held a price there before). Any LATER parent price edit
 * propagates as the ERP always did.
 *
 * ⚠️ The CREATE-race arm (`.create()` ⇒ ALREADY_EXISTS ⇒ a merge of the create
 * document) merges NEITHER field this rule decides
 * ({@link CAMPOS_DO_PRECO_DA_FAMILIA}) — the CREATE decision assumed a new
 * document, and the one already there may hold an operator's price. It is
 * then decided like the childless produto it almost always is: the parent
 * link is written before any child, so an unlinked document at the
 * deterministic id is an earlier attempt that stopped before its link (a blank
 * or ambiguous `item_sku` misses the SKU rung on the retry). The writer asks
 * whether it has any ERP child; with none it applies
 * {@link MapaProdutoPaiShopee.precoDaFamiliaNaCorrida} — this function with
 * `criar: false`, both options — through the same guarded patch, and with one
 * it writes nothing more (an existing family's price and flag stay the
 * operator's).
 *
 * ⚠️ "The same in reais" is `mesmoPrecoEmReais` — the price sync's own
 * skip-if-equal fold, so a family this rule calls one-priced is one the sync
 * would call already in sync. Equal: `10` ≡ `10.004` (the same centavo after
 * rounding). Distinct: `10.00` ≠ `10.01` — one centavo apart is two prices,
 * and folding it would reprice a model on the first sync. Every model is
 * compared against the FIRST, which is an equivalence because the fold is
 * equality of the rounded values.
 *
 * ⚠️ Why it has to exist: under the shared child-price rule a propagating
 * parent prices every model from the PARENT's map, and the schema defaults the
 * flag to `true` — so a parent created with no price and no explicit flag
 * priced every model `null` (a sync right after an import had nothing to send
 * while publish refused `filho-sem-preco`), and a childless produto that became
 * a family priced every model at its OLD price (the first sync repriced them
 * all to it).
 */
export function planejarPrecoDaFamilia(args: {
  /** `true` ⇒ the parent is being CREATED; `false` ⇒ an existing produto with no children. */
  readonly criar: boolean;
  readonly options: ImportacaoShopeeOptions;
  readonly tabelaNormalOuterRef: string | null;
  /** The listing's models — each one's `price_info` is read, nothing else. */
  readonly modelos: readonly Pick<ShopeeModel, 'price_info'>[];
}): PrecoDaFamiliaShopee {
  // The premise — the children carry Shopee's prices. CREATE: `importarPreco`,
  // which the parent and every child are created under. A childless produto:
  // BOTH, because its parent is overwritten under `sobrescreverPreco` while
  // every child is CREATED under `importarPreco`.
  const premissa = args.criar
    ? args.options.importarPreco
    : args.options.importarPreco && args.options.sobrescreverPreco;
  if (!premissa) {
    // Outside it, exactly the import before the rule: the single-price rule's
    // verdict for a parent with children, and no flag.
    return {
      ...planejarPreco({
        criar: args.criar,
        options: args.options,
        tabelaNormalOuterRef: args.tabelaNormalOuterRef,
        temFilhos: true,
        precos: null,
      }),
      propagaPreco: null,
    };
  }
  if (args.tabelaNormalOuterRef == null) {
    return { precos: null, propagaPreco: null, motivo: 'sem-tabela' };
  }
  const valores = args.modelos.map((m) => precoBrlDe(m.price_info).valor);
  const usaveis = valores.filter((v): v is number => v !== null);
  const primeiro = usaveis[0];
  // No model priced at all (zero models included) — the import writes no family
  // price, so it writes no flag either: exactly the pre-rule answer.
  if (primeiro === undefined) return { precos: null, propagaPreco: null, motivo: 'pai-com-filhos' };
  const umPreco =
    usaveis.length === valores.length && usaveis.every((v) => mesmoPrecoEmReais(v, primeiro));
  if (!umPreco) return { precos: null, propagaPreco: false, motivo: 'pai-com-filhos' };
  return {
    precos: { tabelaId: idFromRef(args.tabelaNormalOuterRef), valor: primeiro },
    propagaPreco: true,
    motivo: null,
  };
}

function planejarEstoque(args: {
  readonly options: ImportacaoShopeeOptions;
  readonly depositoOuterRef: string | null;
  readonly temFilhos: boolean;
  readonly produtoId: string;
  readonly bloco: ShopeeStockInfoV2 | null | undefined;
  readonly existente: LinhaEstoqueLida | null;
}): {
  readonly estoque: EscritaDeEstoquePlanejada | null;
  readonly motivo: MotivoEstoqueIgnorado | null;
} {
  if (args.temFilhos) return { estoque: null, motivo: 'pai-com-filhos' };
  const existe = args.existente != null;
  const escrever = existe ? args.options.sobrescreverEstoque : args.options.importarEstoque;
  if (!escrever) return { estoque: null, motivo: existe ? 'sem-sobrescrever' : 'opcao-desligada' };
  if (args.depositoOuterRef == null) return { estoque: null, motivo: 'sem-deposito' };
  const quantidadeShopee = estoqueDoVendedorDe(args.bloco);
  if (quantidadeShopee == null) return { estoque: null, motivo: 'sem-stock-info' };
  // ⚠️ `reservaEfetiva` is load-bearing, not defensive (#931): Shopee reports the
  // BUYABLE count, the ERP stores the TOTAL, and `disponivel = quantidade −
  // reservada`. A stored negative reservation added here would shrink the ERP
  // count below Shopee's on every single re-import — and the value arrives from
  // a bare Admin-SDK read with no Zod and no floor.
  const reservada = args.existente != null ? reservaEfetiva(args.existente.quantidadeReservada) : 0;
  const depositoId = idFromRef(args.depositoOuterRef);
  return {
    estoque: {
      docId: args.existente?.docId ?? makeEstoqueUid(args.produtoId, depositoId),
      criar: !existe,
      quantidade: quantidadeShopee + reservada,
    },
    motivo: null,
  };
}

/**
 * One listing → the PARENT produto's write.
 *
 * ⚠️ Never writes `integracoesComProduto` (the `onProdutoShopeeLinkChanged`
 * trigger derives it from the link this import writes; a write here would race
 * it), `permiteVendaSemEstoque` (slated for removal),
 * `ofereceFreteGratis` (the legacy derived it from `logistic_info.every(is_free)`
 * and its own exporter rebuilt that block with `is_free: false`, so the value
 * round-trips to a lie) or `tabelaDeMedidasModaUid` (the read-back
 * `size_chart` is a URL, read only as publish's diagnostic echo and never
 * round-tripped; step 18 keeps the pick on `tabMedi`, and nothing derives a
 * produto's tabela from a listing).
 */
export function mapearProdutoPai(args: ArgsMapearProdutoPai): MapaProdutoPaiShopee {
  const { entrada, existente, options, nowMs } = args;
  const base = entrada.base;
  const criar = existente == null;
  const produtoId = existente?.id ?? idProdutoPaiShopee(args.integracaoId, entrada.itemId);
  const existenteRaw = existente?.raw ?? null;

  const nome = textoOuNulo(base.item_name, PRODUTO_NOME_MAX);
  const sku = textoOuNulo(base.item_sku, PRODUTO_TEXTO_MAX);
  const gtin = gtinDe(base.gtin_code);
  const ehUsado = ehUsadoDe(base.condition);
  const peso = pesoDe(base.weight);
  const dims = dimensaoDe(base.dimension);
  // `crossdocking` is the pre-order handling time and ONLY that: a
  // `days_to_ship` riding a listing that is not pre-order is the ordinary
  // dispatch window, and writing it would tell the ERP every listing is a
  // backorder. Not pre-order ⇒ `null` ⇒ the fill rule writes nothing.
  const crossdocking = base.pre_order?.is_pre_order === true ? base.pre_order.days_to_ship : null;

  // A has-model listing whose FAMILY this import forms — it CREATES the parent,
  // or the parent is an existing produto with no children yet — decides the
  // parent from its MODELS' prices (the family rule — Lucas, 2026-09-28).
  // Anything else keeps the single-price rule: a has-model parent that ALREADY
  // owns children answers `pai-com-filhos` (or `opcao-desligada`) and writes
  // neither a price nor the flag, byte-for-byte the import before the rule, so
  // a re-import never touches that family's `propagatePriceToChildren`; so
  // does a no-model listing whose produto already owns ERP children.
  const modelos = entrada.models?.model ?? [];
  const temModelos = temModelosDe(entrada);
  const preco: PrecoDaFamiliaShopee =
    temModelos && (criar || !args.jaTemFilhos)
      ? planejarPrecoDaFamilia({
          criar,
          options,
          tabelaNormalOuterRef: args.tabelaNormalOuterRef,
          modelos,
        })
      : {
          ...planejarPreco({
            criar,
            options,
            tabelaNormalOuterRef: args.tabelaNormalOuterRef,
            temFilhos: args.temFilhos,
            precos: base.price_info,
          }),
          propagaPreco: null,
        };
  // The CREATE-race arm's decision: the same rule as for a childless produto.
  // Applied only if `.create()` finds a document there with no ERP child.
  const precoDaFamiliaNaCorrida =
    temModelos && criar
      ? planejarPrecoDaFamilia({
          criar: false,
          options,
          tabelaNormalOuterRef: args.tabelaNormalOuterRef,
          modelos,
        })
      : null;
  const estoque = planejarEstoque({
    options,
    depositoOuterRef: args.depositoOuterRef,
    temFilhos: args.temFilhos,
    produtoId,
    bloco: base.stock_info_v2,
    existente: args.estoqueExistente,
  });

  let patchProduto: Record<string, unknown>;
  if (criar) {
    patchProduto = {
      nome,
      sku,
      paiId: null,
      publicado: true,
      // ⚠️ Always `false` here, on the CREATE path only. The kit flag belongs to
      // `kitShopee.ts`, which folds `ehKit: true` in AFTER this mapper together
      // with the composition it owns — one writer for the three kit fields
      // instead of a seam this module can never reach.
      ehKit: false,
      ehUsado,
      gtin,
      pesoLiquidoKg: peso,
      pesoBrutoKg: peso,
      alturaCm: dims.alturaCm,
      larguraCm: dims.larguraCm,
      profundidadeCm: dims.profundidadeCm,
      crossdocking,
      // Nothing to clear on a document that does not exist yet.
      precos: preco.precos ? { [preco.precos.tabelaId]: { valor: preco.precos.valor } } : null,
      // Written only when the family rule decided it; absent ⇒ the schema's
      // default applies, exactly as before the rule.
      ...(preco.propagaPreco !== null ? { propagatePriceToChildren: preco.propagaPreco } : {}),
      categoriaProdutoOuterRef: args.categoriaOuterRef,
      timestamp: nowMs,
      ultimaModificacao: nowMs,
    };
  } else {
    const patch: Record<string, unknown> = { ultimaModificacao: nowMs };
    // ⚠️ Derived ONCE. `sobrescreverDadosProduto` is a STRONGER form of "update
    // the produto", so it cannot outlive `atualizarProdutoPai` being withdrawn —
    // and the ML site that drifted was the one that had escaped the gate.
    const sobrescrever = options.atualizarProdutoPai && options.sobrescreverDadosProduto;
    const fill = criarFill(patch, existenteRaw, sobrescrever);
    if (options.atualizarProdutoPai) {
      // The carve-out, in the order of CAMPOS_SOBRESCREVER_DADOS_PRODUTO.
      fill('sku', sku);
      fill('pesoLiquidoKg', peso);
      fill('pesoBrutoKg', peso);
      fill('alturaCm', dims.alturaCm);
      fill('larguraCm', dims.larguraCm);
      fill('profundidadeCm', dims.profundidadeCm);
      // NOT in the carve-out: fill-blank only, whatever `sobrescrever` says.
      const fillCego = criarFill(patch, existenteRaw, false);
      fillCego('gtin', gtin);
      fillCego('crossdocking', crossdocking);
    }
    // Its own gate is `importarCategorias`, applied upstream — never
    // `atualizarProdutoPai` — so it runs even when the produto-field update
    // above is skipped, and it never clobbers a category the operator set.
    criarFill(patch, existenteRaw, false)('categoriaProdutoOuterRef', args.categoriaOuterRef);
    patchProduto = patch;
  }

  // ---- extraData -----------------------------------------------------------
  const patchExtra: Record<string, unknown> = {};
  if (criar) patchExtra.condicao = ehUsado ? CONDICAO_PRODUTO.usado : CONDICAO_PRODUTO.novo;
  const descricao = descricaoDoProduto(entrada);
  if (descricao != null && (args.existenteExtraData?.descricao ?? null) == null) {
    patchExtra.descricao = descricao;
  }
  const marca = marcaDe(base.brand);
  const marcaExistente =
    typeof args.existenteExtraData?.marca === 'string' ? args.existenteExtraData.marca.trim() : '';
  const sobrescreverMarca = options.atualizarProdutoPai && options.sobrescreverDadosProduto;
  if (marca != null && (marcaExistente.length === 0 || sobrescreverMarca)) patchExtra.marca = marca;

  return {
    produtoId,
    criar,
    patchProduto,
    patchExtraData: Object.keys(patchExtra).length > 0 ? patchExtra : null,
    precos: preco.precos,
    precoIgnorado: preco.motivo,
    propagaPreco: preco.propagaPreco,
    precoDaFamiliaNaCorrida,
    estoque: estoque.estoque,
    estoqueIgnorado: estoque.motivo,
  };
}

/* -------------------------------------------------------------------------- */
/*  Variation children                                                         */
/* -------------------------------------------------------------------------- */

/**
 * The option names of one model, read from the tier tree BOUNDS-CHECKED.
 *
 * ⚠️ Every index is checked, and an out-of-range one contributes NOTHING rather
 * than throwing or inventing a label. The legacy dereferenced `tier_variation!`
 * unconditionally and asserted the index in a way release builds strip — so the
 * only two possible outcomes there were a correct name and a crash.
 */
export function nomesDasOpcoesDoModelo(
  tiers: readonly ShopeeTierVariation[],
  tierIndex: readonly number[] | null | undefined,
): readonly string[] {
  const nomes: string[] = [];
  for (const [i, idx] of (tierIndex ?? []).entries()) {
    const opcao = tiers[i]?.option_list?.[idx]?.option;
    const t = opcao?.trim() ?? '';
    if (t.length > 0) nomes.push(t);
  }
  return nomes;
}

/** What a child inherits from its parent, so the child mapper stays pure. */
export interface PaiDoFilhoShopee {
  readonly produtoId: string;
  readonly nome: string;
  readonly ehKit: boolean;
  readonly ehUsado: boolean;
  readonly categoriaOuterRef: string | null;
  readonly pesoLiquidoKg: number | null;
  readonly pesoBrutoKg: number | null;
  readonly alturaCm: number | null;
  readonly larguraCm: number | null;
  readonly profundidadeCm: number | null;
}

/** One model's resolved taxonomy, in the two produto wire shapes. */
export interface ComboDoModelo {
  readonly grupoDeVariacoesUid: readonly string[] | null;
  readonly variacoesUid: readonly string[] | null;
}

export interface ArgsMapearFilho {
  readonly entrada: ItemLido;
  readonly modelo: ShopeeModel;
  readonly pai: PaiDoFilhoShopee;
  readonly taxonomia: ComboDoModelo;
  readonly existente: ProdutoExistente | null;
  readonly options: ImportacaoShopeeOptions;
  readonly nowMs: number;
  readonly tabelaNormalOuterRef: string | null;
  readonly depositoOuterRef: string | null;
  readonly estoqueExistente: LinhaEstoqueLida | null;
}

/**
 * One model → one CHILD produto.
 *
 * ⚠️ The child's `sku` is `model_sku` **verbatim**, and a 1-model listing gets
 * NO `-UN` suffix. `SUFIXO_MEMBRO_UNICO` exists because a Mercado Livre
 * User-Products sole member has no sku of its own and copies the parent's; a
 * Shopee model carries its own `model_sku`, and when the seller left it blank
 * the child simply has none, which is honest. Applying the suffix would also
 * make step 11 publish `model_sku: "X-UN"` back to Shopee, silently renaming the
 * seller's own model sku — and `derivarFilhoUnico`/`ehFamiliaDeUm` key on
 * `filhoUnicoId`, never on a sku shape, so the family-of-one machinery works
 * without it.
 *
 * ⚠️ The two `-UN` sku helpers of
 * `packages/schemas/src/produto/pureLogic/familia.ts` must never be called from
 * anywhere under `produtos/` — and they are not spelled out here on purpose:
 * both names are in `equivalence-fold-inventory.test.js`'s word-bounded
 * pattern, which greps RAW TEXT, so even a comment naming them would earn this
 * module a mandatory inventory entry claiming a fold this design deliberately
 * does not perform.
 *
 * ⚠️ Shopee DOES carry per-model prices, unlike Mercado Livre — so a child takes
 * its OWN `price_info`, never a mirror of the parent's map. That is a real
 * divergence from `assembleVariationChildPlan`, not an oversight. Whether a
 * parent whose family this import forms (it CREATES it, or it had no children)
 * also carries the price (and propagates it) is the family rule's call,
 * {@link planejarPrecoDaFamilia} — it never changes what a child gets, and a
 * child's map carries no flag at all.
 */
export function mapearFilho(args: ArgsMapearFilho): MapaProdutoShopee {
  const { entrada, modelo, pai, options, nowMs } = args;
  const criar = args.existente == null;
  const produtoId = args.existente?.id ?? idProdutoFilhoShopee(pai.produtoId, modelo.model_id);
  const existenteRaw = args.existente?.raw ?? null;

  const opcoes = nomesDasOpcoesDoModelo(entrada.models?.tier_variation ?? [], modelo.tier_index);
  const sufixo =
    opcoes.length > 0
      ? opcoes.join(' ')
      : (textoOuNulo(modelo.model_sku, PRODUTO_NOME_MAX) ?? String(modelo.model_id));
  const nome = `${pai.nome} ${sufixo}`.slice(0, PRODUTO_NOME_MAX);

  const sku = textoOuNulo(modelo.model_sku, PRODUTO_TEXTO_MAX);
  const gtin = gtinDe(modelo.gtin_code);
  // "If don't set the weight of this model, will use the weight of item by
  // default" — so the ITEM's value is the documented fallback, not a guess.
  const peso = pesoDe(modelo.weight) ?? pai.pesoLiquidoKg;
  const dimsProprias = dimensaoDe(modelo.dimension);
  const dims: DimensoesDoPacote = {
    alturaCm: dimsProprias.alturaCm ?? pai.alturaCm,
    larguraCm: dimsProprias.larguraCm ?? pai.larguraCm,
    profundidadeCm: dimsProprias.profundidadeCm ?? pai.profundidadeCm,
  };

  const preco = planejarPreco({
    criar,
    options,
    tabelaNormalOuterRef: args.tabelaNormalOuterRef,
    temFilhos: false,
    precos: modelo.price_info,
  });
  const estoque = planejarEstoque({
    options,
    depositoOuterRef: args.depositoOuterRef,
    temFilhos: false,
    produtoId,
    bloco: modelo.stock_info_v2,
    existente: args.estoqueExistente,
  });

  let patchProduto: Record<string, unknown>;
  if (criar) {
    patchProduto = {
      nome,
      sku,
      paiId: pai.produtoId,
      publicado: true,
      ehKit: pai.ehKit,
      ehUsado: pai.ehUsado,
      gtin,
      precos: preco.precos ? { [preco.precos.tabelaId]: { valor: preco.precos.valor } } : null,
      grupoDeVariacoesUid: args.taxonomia.grupoDeVariacoesUid
        ? [...args.taxonomia.grupoDeVariacoesUid]
        : null,
      variacoesUid: args.taxonomia.variacoesUid ? [...args.taxonomia.variacoesUid] : null,
      ...(options.atualizarProdutoPai
        ? {
            pesoLiquidoKg: peso,
            pesoBrutoKg: peso,
            alturaCm: dims.alturaCm,
            larguraCm: dims.larguraCm,
            profundidadeCm: dims.profundidadeCm,
            categoriaProdutoOuterRef: pai.categoriaOuterRef,
          }
        : {}),
      timestamp: nowMs,
      ultimaModificacao: nowMs,
    };
  } else {
    const patch: Record<string, unknown> = { ultimaModificacao: nowMs };
    const sobrescrever = options.atualizarProdutoPai && options.sobrescreverDadosProduto;
    const fill = criarFill(patch, existenteRaw, sobrescrever);
    const fillCego = criarFill(patch, existenteRaw, false);
    const fillArray = criarFillArray(patch, existenteRaw);
    fill('sku', sku);
    fillCego('gtin', gtin);
    // Fill-blank-OR-EMPTY: a child created before the taxonomy resolved carries
    // `[]`, not `null`, and `[]` is not the operator's work.
    fillArray('grupoDeVariacoesUid', args.taxonomia.grupoDeVariacoesUid ?? null);
    fillArray('variacoesUid', args.taxonomia.variacoesUid ?? null);
    if (options.atualizarProdutoPai) {
      fill('pesoLiquidoKg', peso);
      fill('pesoBrutoKg', peso);
      fill('alturaCm', dims.alturaCm);
      fill('larguraCm', dims.larguraCm);
      fill('profundidadeCm', dims.profundidadeCm);
      fillCego('categoriaProdutoOuterRef', pai.categoriaOuterRef);
    }
    patchProduto = patch;
  }

  return {
    produtoId,
    criar,
    patchProduto,
    patchExtraData: null,
    precos: preco.precos,
    precoIgnorado: preco.motivo,
    estoque: estoque.estoque,
    estoqueIgnorado: estoque.motivo,
  };
}

/* -------------------------------------------------------------------------- */
/*  The two link documents                                                     */
/* -------------------------------------------------------------------------- */

/**
 * `produtos/{paiId}/prodshopee/{autoId}` — the listing link document, built as a
 * SPREAD of what is stored followed by the stamp of what was just read.
 *
 * ⚠️ The stored corpus is in the **legacy Flutter WRITE shape**, so three
 * containers are renamed on the way in — `attribute_list → attributes`,
 * `wholesales → wholesale`, `brand.brand_id → brand_id` (unwrapped). ⚠️ There is
 * NO fourth rename: the inner wholesale field is `unit_price` on BOTH sides, and
 * re-applying the reported `unit → unit_price` would read the price off a field
 * that does not exist.
 *
 * ⚠️ `attributes` and `logistic_info` are stored **VERBATIM as read**, never
 * re-shaped into the `add_item` request shape: the legacy's re-shape silently
 * LOST every response value the request shape could not express.
 *
 * ⚠️ **`logisticaGravadaEm: nowMs` rides beside `logistic_info` (#2015)** — the
 * stamp that lets a publish re-send the stored list
 * (`logisticaGravadaPeloErpShopee`), because this list is the one Shopee just
 * answered. It is written in the SAME literal as the list, UNCONDITIONALLY
 * (a read `null` list is written and stamped too: it holds nothing to re-send,
 * so the planners' full pass runs anyway) and **after** the spread, so a
 * stored `null` stamp can never ride forward over the list just written.
 * Every caller inherits it: the item, kit and
 * mass imports, and the draft adoption — which keeps it in its `dados`, never
 * in the first-time-only keys or the keys the adoption clears.
 *
 * ⚠️ `contaProdutoShopeeOuterRef` is stamped UNCONDITIONALLY and **after** the
 * spread, so the key is always present and always CANONICAL — never a stored
 * value riding forward. ⚠️ It does NOT heal a row whose ref drifted, and cannot:
 * every cascade that reaches this builder found the row by exact string equality
 * on this very field, so a drifted ref is a link nothing can ever find again and
 * a re-import mints a second document beside it.
 *
 * ⚠️ Four fields are NEVER written: `violations` (the banned-item push owns it,
 * and `get_item_violation_info` has a different shape), `complaint_policy`
 * (PL-only, never requested), `sku` (neither schema in `shopeeLink.ts` declares
 * it — writing it would persist an untyped field through `.passthrough()`), and
 * `image`/`image_id_list` (the image ids land where they are useful,
 * `arquivos.externalIds`). A STORED value of any of them rides the spread
 * forward untouched; this builder simply never authors one.
 *
 * ⚠️ `tax_info` is the ONE field stamped conditionally, and the asymmetry is
 * deliberate: every other field here mirrors the listing ("last read wins"),
 * but an absent `tax_info` means the shop is not Brazilian or the block was not
 * requested — not that the listing lost its fiscal data — and `need_tax_info` is
 * always sent, so overwriting a stored block with `null` could only ever destroy
 * information. The values inside are STRINGS, all of them: `"00"` means absent
 * for `ncm`/`cest`, and the leading zeros of `origin`/`csosn`/`icms_cst` are
 * meaningful. A numeric coercion anywhere near this key is a defect.
 *
 * ⚠️ `kitNativo` is stamped UNCONDITIONALLY and **after** the spread, from
 * {@link ehKitDe} on the base read — `true` for a native Shopee kit, `false`
 * for an ordinary listing, on the create AND the merge branch alike. It is the
 * link-side flag steps 11, 12 and 13 read through `kitNativoDoAnuncio` /
 * `podeEnviarEstoqueShopee`, and this builder is ONE of its THREE writer sites
 * since step 19 (`shopeeLink.ts`'s inventory: this import, step 11's
 * write-back #2 and the native-kit arms in `kits/vinculosKit.ts`), all on ONE
 * rule — `ehKitDe` of the base row just read, save the kit link write's literal
 * `true`. Both arms reach this one: the listing importer refuses a
 * `tag.kit` record before planning, so every link it writes is `false`, and
 * the kit arm's `anuncioDerivadoDoKit` pins `tag.kit: true`, so every link it
 * writes is `true`. ⚠️ Never `produto.ehKit` — thousands of ERP kits are
 * ORDINARY Shopee listings, and conflating the two stops their stock and price
 * sync without a word.
 *
 * ⚠️ **`brand_id` and `original_brand_name` are stamped TOGETHER, from the same
 * `base.brand` (#1911, C9)** — an absent `brand` stamps BOTH `null`, and the
 * name is Shopee's own, verbatim (blank included: publish reads it through
 * `textoUtilizavel`, so a blank name reads as absent there). Until #1911 this
 * builder wrote the id alone, so the `...existente` spread kept the name of the
 * brand the listing USED to have: a brand changed in Seller Centre and
 * re-imported paired the NEW id with the OLD name, which publish's brand cascade
 * (`resolverMarcaDoAnuncio`, rung 2) sends UNCHECKED — a stored name skips the
 * `get_brand_list` walk. Publish's write-back #2 (`publicarAnuncio.ts`) writes
 * the name with the same expression; both writers now agree with the read they
 * just made. Self-healing: the next import of a listing converges its pair, so
 * no migration.
 */
export function dadosLinkListagem(
  entrada: ItemLido,
  existenteRaw: Record<string, unknown> | null,
  integracaoId: string,
  nowMs: number,
): Record<string, unknown> {
  const base = entrada.base;
  const existente = existenteRaw ?? {};
  return {
    ...existente,
    // ⚠️ AFTER the spread — always canonical, never the stored value, which is
    // the reason this is not a key in the object literal above it.
    contaProdutoShopeeOuterRef: toOuterRef(`integracao/${integracaoId}`),
    item_name: base.item_name,
    item_id: base.item_id,
    category_id: base.category_id,
    // Raw and un-sliced: the produto's own capped copy lives on `extraData`.
    description: base.description,
    description_type: base.description_type,
    description_info: base.description_info,
    attributes: base.attribute_list,
    pre_order: base.pre_order,
    item_status: itemStatusDeLink(entrada),
    logistic_info: base.logistic_info,
    // ⚠️ The list's provenance stamp (#2015), in the SAME literal as the list
    // and AFTER the spread — a stored `null` stamp never rides forward over
    // the list Shopee just answered. UNCONDITIONAL, like the list itself (a
    // read `null` list is stamped too). See the docblock.
    logisticaGravadaEm: nowMs,
    wholesale: base.wholesales,
    // ⚠️ The brand is a PAIR, both halves from this ONE read (#1911, C9) — never
    // the id alone. See the docblock.
    brand_id: base.brand?.brand_id ?? null,
    original_brand_name: base.brand?.original_brand_name ?? null,
    item_dangerous: base.item_dangerous,
    ...(entrada.taxInfo != null ? { tax_info: entrada.taxInfo } : {}),
    // ⚠️ UNCONDITIONAL, unlike `tax_info` above: a stored `null` (a link
    // imported before this stamp existed) must converge to what Shopee reports
    // NOW, and `ehKitDe` answers a boolean for every read. See the docblock.
    kitNativo: ehKitDe(base),
    ultimaModificacao: nowMs,
    dataCadastro: (existente.dataCadastro as number | undefined) ?? nowMs,
  };
}

/**
 * `produtos/{filhoId}/variashopee/{autoId}` — one model's link document, or
 * `null` when the model cannot have one.
 *
 * ⚠️ **`model_id: 0` is never written**, and the refusal is this function's
 * whole reason to return `null`. `variacaoShopeeLinkSchema.model_id` is a
 * required non-nullable int, so the schema cannot express "absent" — and `0` is
 * Shopee's documented "no model item" sentinel, which the order resolver's
 * highest-priority rung would then match against ANY line of ANY listing. The
 * CHILD produto is still created (the sku and combination rungs can re-find it);
 * only the link is skipped, and the caller counts it in `variacoes.semLink`.
 *
 * ⚠️ `produtoShopeeOuterRef` is the full **LINK document** path
 * (`produtos/<paiId>/prodshopee/<linkId>`), not the parent produto's path. That
 * is why the parent link is written BEFORE the children.
 *
 * ⚠️ `caminhoDoLinkPai` is `null` when the parent link does not exist yet (it is
 * being ADDed at an auto id this very run, so its id is unknowable before the
 * write lands). The key is then **OMITTED**, deliberately: the caller must stamp
 * it from the id the `add` returned, and if it ever forgets,
 * `variacaoShopeeLinkSchema.produtoShopeeOuterRef` is a REQUIRED non-nullable
 * `outerRefSchema`, so the write THROWS. A placeholder path would have been the
 * silent alternative — a link pointing at a document that does not exist.
 *
 * ⚠️ `promotion_id` is NEVER stamped. It became a uint64 in 2026, so a value
 * above 2^53 cannot survive `JSON.parse` and `z.number().int()` would accept the
 * already-corrupted result; it is also volatile promotion state. A stored value
 * rides the spread forward; a fresh document takes the schema's `.default(null)`.
 *
 * ⚠️ `modeloAusenteEm` is always CLEARED: the model was just read from the
 * listing, so a stored "gone" mark is stale, and while it stands the stock and
 * price senders skip the variation.
 */
export function dadosLinkVariacao(
  modelo: ShopeeModel,
  caminhoDoLinkPai: string | null,
  existenteRaw: Record<string, unknown> | null,
  integracaoId: string,
): Record<string, unknown> | null {
  if (typeof modelo.model_id !== 'number' || modelo.model_id === 0) return null;
  return {
    ...(existenteRaw ?? {}),
    contaVariacaoShopeeOuterRef: toOuterRef(`integracao/${integracaoId}`),
    ...(caminhoDoLinkPai !== null ? { produtoShopeeOuterRef: toOuterRef(caminhoDoLinkPai) } : {}),
    model_id: modelo.model_id,
    tier_index: [...(modelo.tier_index ?? [])],
    model_status: modelStatusDeLink(modelo.model_status),
    modeloAusenteEm: null,
  };
}

/** The `produtos/<paiId>/prodshopee/<linkId>` path a `variashopee` points AT. */
export function caminhoDoLinkDaListagem(produtoPaiId: string, linkDocId: string): string {
  return `produtos/${produtoPaiId}/prodshopee/${linkDocId}`;
}
