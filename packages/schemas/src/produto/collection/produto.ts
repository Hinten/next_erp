import { z } from 'zod';
import type { CollectionMetadata } from '../../types';
import { millisSinceEpoch } from '../../shared/datetime';
import { outerRefSchema } from '../../shared/outerRef';
import { fotoSchema } from '../../storage/foto';
import { videoSchema } from '../../storage/video';
import { componentesKitSchema } from './embedded/kit';
import { anexoSchema } from './embedded/anexo';

const PERM_PRODUTO_READ = 1n << 8n;
const PERM_PRODUTO_WRITE = 1n << 9n;
const PERM_PRODUTO_DELETE = 1n << 10n;

/**
 * One entry of the `produto.precos` map — Flutter `Preco` serializes as
 * `{ valor: double }` (`models.g.dart:136-138`); the map is keyed by the
 * ListaDePrecos doc id. A price is a real monetary value: `min(0.01)` rejects
 * 0/sub-cent entries at the form (clearing the input removes the entry instead
 * of storing 0).
 */
export const precoSchema = z.strictObject({
  valor: z.number().min(0.01, 'O preço mínimo é R$ 0,01'),
});

export type Preco = z.infer<typeof precoSchema>;

/**
 * The longest `produto.nome`. ⚠️ `nomeParaALojaLi` recognises a cut store name by this length, so a
 * change needs a decision about the names already cut.
 */
export const MAX_NOME_PRODUTO = 100;

/**
 * Produto schema. Parity with `packages/produtos/lib/src/models.dart`
 * for the fields this app reads/writes today. `componentesKit`, `anexos`,
 * `fotos` and `videos` are typed against their own schemas.
 *
 * No `.passthrough()` — this is a plain (strip-policy) `z.object`. On READ,
 * `parseSoftRead` (`@delfrance/data`) still tolerates an unmodeled key: it
 * strips it silently rather than throwing, which is what keeps a legacy
 * corpus doc carrying a since-retired field readable (root `CLAUDE.md` rule
 * 8). On WRITE, `parseForWrite`/`parseMergePatch` (same package) notice the
 * strip and re-parse with `.strict()`, so a genuinely unknown top-level key
 * throws a `ZodError` instead of being silently persisted — see
 * `packages/data/src/zodParse.ts`.
 */
export const produtoSchema = z.object({
  nome: z.string().min(1).max(MAX_NOME_PRODUTO),
  sku: z.string().max(255).nullable().default(null),
  codPai: z.string().max(255).nullable().default(null),
  paiId: z.string().nullable().default(null),
  /**
   * The doc id of this produto's SOLE variation child, when it has exactly one
   * (#1398). Null on a child, on a childless produto, and on a family with more
   * than one member.
   *
   * ⚠️ It is the pointer AND the family-of-one flag, deliberately one field:
   * a surface holding a parent asks "where is the sellable unit" and "is this a
   * family of one" as the same question, and two fields could disagree.
   *
   * ⚠️ **Why this is stored and not derived.** `variacoesUid == null` looks like
   * it identifies a sole member, and does not: `reconstructFromSkuSuffix`
   * (`pureLogic/variacoes.ts:241`) exists precisely because legacy children
   * legally carry an EMPTY `variacoesUid`, and `findDuplicateSkus` records that
   * a child SKU equal to the parent's is also legacy-legal. Any derived rule
   * therefore mislabels legacy variation children, and the mislabel is silent —
   * it would attribute the parent's stock to a real variation.
   *
   * ⚠️ It is a DENORMALISATION and can drift: a family of three still naming
   * child #1 sends every reader to the wrong produto. Every writer that changes
   * a produto's child set must recompute it with `derivarFilhoUnico` in the SAME
   * batch (`pureLogic/familia.ts`). It is deliberately not trigger-maintained —
   * root `CLAUDE.md` rejects derived-state-kept-by-trigger, and #869 worked that
   * exact trade.
   *
   * Not queried, so it needs no index; the reverse direction is `paiId`, already
   * covered by `produtos(paiId ASC, nome ASC)`.
   */
  filhoUnicoId: z.string().nullable().default(null),
  ordem: z.number().int().nullable().default(null),
  gtin: z.string().max(255).nullable().default(null),
  codFornecedor: z.string().max(255).nullable().default(null),

  // Categoria reference — the Flutter `OuterReference<Categoria>` serializes
  // to a `documents/categorias/<id>` doc-path string (read `as String?`). The
  // Categoria picker emits that exact shape.
  categoriaProdutoOuterRef: outerRefSchema.nullable().default(null),

  // Tabela de medidas (moda) reference. The Flutter `Produto.tabelaDeMedidasModaUid`
  // is a plain `documents/tabMedi/<id>` doc-path String (not an OuterReference),
  // so we keep that exact wire name to stay byte-compatible with existing docs.
  // The "Tabela de Medidas (Moda)" picker emits that shape.
  tabelaDeMedidasModaUid: outerRefSchema.nullable().default(null),

  // Dimensions / weights — all optional doubles.
  pesoLiquidoKg: z.number().nullable().default(null),
  pesoBrutoKg: z.number().nullable().default(null),
  alturaCm: z.number().nullable().default(null),
  larguraCm: z.number().nullable().default(null),
  profundidadeCm: z.number().nullable().default(null),

  // Kit + visibility + freight flags. Defaults match the Flutter
  // constructor defaults (`models.dart:1320-1333`): all false — a new produto
  // starts as a DRAFT (`publicado=false`), published explicitly by the user.
  /**
   * This produto is assembled from `componentesKit` rather than stocked on
   * its own. Its availability is DERIVED at read time from the components
   * (`kitEstoqueDisponivel`) and a sale moves the components' stock, never
   * the kit's — see ADR 0014.
   */
  ehKit: z.boolean().default(false),
  /**
   * A kit whose composition the **marketplace** resolves instead of us.
   *
   * ⚠️ Virtual does NOT mean unpublished, internal, or exempt from stock
   * signals. A virtual kit is published and sold like any other kit; the only
   * difference is the **shape of the upload**. For an ordinary kit we publish
   * one listing and send the kit's own computed availability. For a virtual
   * kit we upload the **components** and the marketplace manages the stock,
   * deriving what can be assembled on its side.
   *
   * Consequence for anything reading this flag: its estoque doc still needs
   * the same treatment as an ordinary kit's — notably the `ultimaModificacao`
   * stamp a sale writes (ADR 0014) — because the channels that DO support
   * this upload shape consume that signal.
   *
   * Mercado Livre has no usable form of it. ML's own Virtual Kits do compute
   * stock from the components, but they are User-Products-only
   * (`POST /items/kits`, `bundle.components[]` of `user_product_id`s),
   * immutable once published, and — because a component is already
   * variation-level — cannot represent a produto that has variations, so this
   * port never creates one.
   *
   * ⚠️ So on the ML wire a virtual kit is just an ordinary kit, and **both** ML
   * paths treat it as one: publish sends the component-min
   * (`quantidadeParaPublicar` — `POST /items` requires `available_quantity`, so
   * omitting it makes the produto unpublishable rather than making ML derive
   * anything), and since **#1087** the stock **sweep** does too.
   *
   * ⚠️ The sweep used to REFUSE (`quantidadeParaEnvio` → null), which read as a
   * property of virtual kits and was not one: it was legacy parity
   * (`functions.dart:286-289`) whose premise — that ML keeps the quantity
   * current from the components — never held here, because there is no ML kit.
   * The anúncio simply advertised its publish-time quantity for ever, which
   * oversells. The refusal survives only behind
   * `MERCADO_LIVRE_STOCK_KIT_VIRTUAL_SKIP_ENABLED`, an escape hatch that ships
   * OFF.
   *
   * That was a per-channel limitation, **not** a property of virtual kits, and
   * it must not be generalized into one.
   *
   * **Shopee is the channel that DOES have the upload shape** — its native kit
   * (`add_kit_item`, step 19, #1527). There this flag is the operator's INTENT
   * for a FIRST publish only: it asks the publisher to create a native kit
   * instead of an ordinary listing. Once a listing is linked, the truth is the
   * link's `kitNativo` (what Shopee reports), never this flag — an imported
   * native kit may carry `ehKitVirtual: false`, and an old-model kit listing
   * stays ordinary whatever the flag says. Shopee derives a native kit's stock
   * itself (min ⌊component stock / qty⌋ over ALL components, measured on the SG
   * sandbox) and refuses a stock write to the kit, so the ERP sends none.
   *
   * ⚠️ The flag only means anything on a kit: read it through
   * `ehKitVirtualEfetivo` (`ehKit && ehKitVirtual`, `pureLogic/familia.ts`).
   * `ehKitVirtual` without `ehKit` is refused by the Shopee publisher and
   * switched off by the web editor on save.
   */
  ehKitVirtual: z.boolean().default(false),
  /**
   * ⚠️ **DEMONSTRATIVE ONLY — an ERP catalogue-visibility flag.** It says
   * whether the operator wants this produto shown in the ERP's own catalogue,
   * and **nothing else**. It is not a marketplace state, not a lifecycle, and
   * not a permission.
   *
   * ⛔ **A channel integration must never gate on it.** Whether a listing is
   * live, sellable or updatable is decided by the MARKETPLACE's own internal
   * publication state, which this repo already models per conta:
   *
   * - `integracoesComProduto` — the produto-side denorm of "has a live anúncio
   *   on this conta", derived from `linkHasLiveListing` (an item id, and
   *   `estado !== 'c'`) and moved in real time by the channel's status sync;
   * - the per-conta link's `estado` / `status` / `sub_status` (`ESTADO_PUBLICACAO_ML`
   *   in `mercadoLivreLink.ts`) — the marketplace's own answer;
   * - the send-time whitelist each channel applies to that status
   *   (ML stock: `podeEnviarEstoque`).
   *
   * The two questions come apart constantly, and the direction that hurts is
   * `publicado: false` + a live, SELLING anúncio: gating on this flag then drops
   * the produto SERVER-SIDE, so the sync produces no skip row and no log line —
   * unobservable, not merely silent — and the marketplace goes on advertising a
   * stale quantity, which **oversells** (#804 class 1; fixed on the ML price
   * sweep by #1072 and on the ML stock sweep by #1087).
   *
   * Hiding a produto in the ERP is not a request to stop syncing a live
   * listing; close or pause the listing on the channel for that.
   *
   * ✅ A channel may WRITE it: a successful publish ticks it to `true`
   * (`marcarProdutoPublicado`, `@delfrance/data/admin/produtos` — Shopee since
   * 2026-11-17). Writing it is not gating on it; the rule above stands.
   */
  publicado: z.boolean().default(false),
  ofereceFreteGratis: z.boolean().default(false),
  /**
   * ⚠️ **Slated for removal** — do not build on it.
   *
   * The legacy ML publish used it as a backorder floor: a produto at zero
   * stock went out with `available_quantity: 1` instead of 0
   * (`.old/.../models.dart:1487-1497`). That floor is deliberately NOT ported
   * (#797 E5) precisely because the field is going away; ML publish reads the
   * real availability and nothing else.
   */
  permiteVendaSemEstoque: z.boolean().default(false),
  // "Produto usado" — Flutter reads `as bool?`, but we default to false like
  // the other flags so the ObjectView switch can't be left in an unclearable
  // null; an absent Flutter value reads back as false.
  ehUsado: z.boolean().default(false),
  /**
   * Keeps the product out of the WhatsApp attendant's answers. It counts on the
   * PARENT and covers the family, so whoever holds a variation reads its parent.
   * The sales channels and the internal MCP ignore it.
   */
  ocultarDaIa: z.boolean().default(false),
  crossdocking: z.number().int().min(0).nullable().default(null),

  // Pricing — `precos` keyed by ListaDePrecos doc id; `custo` feeds the
  // formula recalc (kits: Flutter sums component costs — Kit tab concern).
  precos: z.record(z.string(), precoSchema).nullable().default(null),
  custo: z.number().min(0).nullable().default(null),
  // Gates the server-side propagation of this PARENT's `precos` map onto its
  // variation children (the `onProdutoPrecoCustoChanged` Cloud Function,
  // apps/functions). Default true = every parent price edit cascades to the
  // children, matching the legacy Flutter behavior. false = the user
  // maintains each variation's prices manually through the product editor.
  // Every READER of a child's price — the channel senders and the pedido line
  // lookup — goes through `precoDoFilhoNaTabela` (pureLogic/precoCalculo.ts):
  // propagating ⇒ the parent's entry, never the child's; otherwise the child's
  // own, never the parent's.
  propagatePriceToChildren: z.boolean().default(true),

  // Variations.
  grupoDeVariacoesUid: z.array(z.string()).nullable().default(null),
  variacoesUid: z.array(z.string()).nullable().default(null),

  // Complex structures (kits, marketplace bindings, media).
  componentesKitKeys: z.array(z.string()).nullable().default(null),
  componentesKit: componentesKitSchema.nullable().default(null),
  integracoesComProduto: z.array(z.string()).default([]),

  fotos: z.array(fotoSchema).nullable().default(null),
  videos: z.array(videoSchema).nullable().default(null),
  anexos: z.array(anexoSchema).nullable().default(null),
  fotosArquivosIds: z.array(z.string()).nullable().default(null),

  // System stamps — create-only `timestamp` (nullish coalesce) and
  // `ultimaModificacao` on every write; both stamped by `saveRecord` /
  // ObjectView so the TableView update-monitor sees edits.
  //
  // ⚠️ BOTH are `.nullable().default(null)`, never `.nullable().optional()`.
  // `.optional()` with no default makes Zod DROP the key, so the document is
  // written with the field ABSENT — and Firestore `orderBy` silently SKIPS
  // documents missing the ordered field. `ultimaModificacao` is this list's
  // default sort (see `defaultQuery` below), so an absent key makes a produto
  // invisible in /produtos. That is exactly how ML-imported produtos vanished
  // before #861, and how seeded clientes vanished in #381/#384. Fixed in #159
  // together with a one-time backfill for rows written before it.
  timestamp: millisSinceEpoch('Criação').nullable().default(null),
  ultimaModificacao: millisSinceEpoch('Última modificação').nullable().default(null),
});

export type Produto = z.infer<typeof produtoSchema>;

export const produtoMeta: CollectionMetadata = {
  collectionPath: 'produtos',
  permissions: {
    read: PERM_PRODUTO_READ,
    write: PERM_PRODUTO_WRITE,
    delete: PERM_PRODUTO_DELETE,
  },
  // Catalog listing shows parents only — variation children carry
  // `paiId = <parentId>` and are reached through their parent's Variações tab.
  // Both Flutter and this app always write `paiId` (explicitly null on
  // parents), so the equality filter misses nothing.
  defaultQuery: {
    where: [{ field: 'paiId', value: null }],
    // Most-recently-EDITED first (#159). Legacy browsed newest-created first
    // (`orderBy__timestamp(false)`, `.old/lib/produtos/pages/produtoTableView.dart:302`);
    // `nome asc` was only ever its semantic-search branch (`:238`), never the
    // browse order. Requires `ultimaModificacao` to be present on every doc —
    // see the stamp note on the field.
    //
    // ⚠️ The /produtos search box range-filters `nome`, and Firestore requires
    // an inequality field to be the FIRST orderBy — so that page overrides the
    // sort back to `nome asc` while the box is non-empty. Do not delete the
    // `produtos(paiId, nome)` index: the search still rides it.
    orderBy: [{ field: 'ultimaModificacao', direction: 'desc' }],
    limit: 50,
    // Legacy showed Foto · SKU · Nome · Preço · Canais de Venda
    // (`produtoTableView.dart:1568-1587`). `foto`, `preco` and `integracoes`
    // are page-owned virtual columns; `ultimaModificacao` is here because it is
    // the sort key — without it the list is ordered by a column nobody can see
    // and no sort arrow renders. "Canais de venda" was deferred by #159 for
    // needing a join; it is now the `integracoes` column, which resolves the
    // `integracoesComProduto` ids through one cached read of `integracao`.
    //
    // ⚠️ This set is FIXED on screen: /produtos passes
    // `showColumnPicker={false}`, so the ⚙ is gone and nothing else can edit
    // it. That makes the list below the whole truth about both what renders AND
    // what is projected — there is no per-user override widening the read.
    // `gtin` was dropped when the set was fixed; restoring it is a one-line
    // change here, not a user preference.
    columns: ['foto', 'nomeLink', 'sku', 'preco', 'publicado', 'integracoes', 'ultimaModificacao'],
  },
};

export const produto = { schema: produtoSchema, meta: produtoMeta };
