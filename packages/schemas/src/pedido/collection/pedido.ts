import { z } from 'zod';
import type { CollectionMetadata } from '../../types';
import { microsSinceEpoch } from '../../shared/datetime';
import { freteDoPedidoSchema } from '../../shared/frete';
import { outerRefSchema } from '../../shared/outerRef';
import { impostoPersistidoSchema } from '../../imposto/tribute';
// One-way edge: `nfe.ts` imports nothing from the pedido domain.
import { estadoNFeSchema } from '../../nfe';
// One-way edge: `incidente.ts` imports nothing from here, so this cannot cycle.
import { acaoBloqueadaSchema } from './incidente';

const PERM_PEDIDO_READ = 1n << 16n;
const PERM_PEDIDO_WRITE = 1n << 17n;
const PERM_PEDIDO_DELETE = 1n << 18n;

/**
 * ESTADOS_PEDIDO enum, mirroring `packages/pedido/lib/src/models.dart`.
 * Stored on disk as the enum's `name` (e.g. `'pago'`, `'emAnalise'`).
 */
export const ESTADO_PEDIDO_LABELS = {
  iniciado: 'Iniciado',
  carrinho: 'Carrinho',
  carrinhoAbandonado: 'Carrinho abandonado',
  escolhendoFormaDePagamento: 'Escolhendo forma de pagamento',
  aguardandoConfirmacaoDePagamento: 'Aguardando confirmação',
  pagamentoNaoRealizado: 'Pagamento não realizado',
  emAnalise: 'Em análise',
  emProcessamento: 'Em processamento',
  pago: 'Pago',
  estornadoParcialmente: 'Estornado parcialmente',
  estornadoIntegralmente: 'Estornado integralmente',
  processandoCancelamento: 'Processando cancelamento',
  cancelado: 'Cancelado',
  fraude: 'Fraude',
  finalizado: 'Finalizado',
  error: 'Erro',
} as const;

export const estadoPedidoSchema = z
  .enum([
    'iniciado',
    'carrinho',
    'carrinhoAbandonado',
    'escolhendoFormaDePagamento',
    'aguardandoConfirmacaoDePagamento',
    'pagamentoNaoRealizado',
    'emAnalise',
    'emProcessamento',
    'pago',
    'estornadoParcialmente',
    'estornadoIntegralmente',
    'processandoCancelamento',
    'cancelado',
    'fraude',
    'finalizado',
    'error',
  ])
  .meta({ labels: ESTADO_PEDIDO_LABELS });
export type EstadoPedido = z.infer<typeof estadoPedidoSchema>;

/**
 * Named members of {@link estadoPedidoSchema} — the ONLY way to write an
 * `EstadoPedido` in code. Values are identical to the keys here (unlike
 * `ESTADO_NFE`, whose wire values are single chars), so this buys rename-safety
 * and discoverability rather than translation: a typo'd `'cancelaado'` becomes a
 * compile error instead of a value Firestore happily stores.
 *
 * Enforced by the `delfrance/prefer-schema-enum` lint rule, which fires for any
 * Zod enum that has a companion constant like this one.
 */
export const ESTADO_PEDIDO = {
  iniciado: 'iniciado',
  carrinho: 'carrinho',
  carrinhoAbandonado: 'carrinhoAbandonado',
  escolhendoFormaDePagamento: 'escolhendoFormaDePagamento',
  aguardandoConfirmacaoDePagamento: 'aguardandoConfirmacaoDePagamento',
  pagamentoNaoRealizado: 'pagamentoNaoRealizado',
  emAnalise: 'emAnalise',
  emProcessamento: 'emProcessamento',
  pago: 'pago',
  estornadoParcialmente: 'estornadoParcialmente',
  estornadoIntegralmente: 'estornadoIntegralmente',
  processandoCancelamento: 'processandoCancelamento',
  cancelado: 'cancelado',
  fraude: 'fraude',
  /**
   * The order has **consolidated**: the return window has passed and the money
   * is certain to be received.
   *
   * ⚠️ NOT a synonym for "delivered", and the distinction is load-bearing —
   * delivery OPENS the return window, consolidation is what closes it, so the
   * two events are separated by the whole devolução period. No channel reports
   * the later one, which is why no marketplace import advances a pedido here:
   * `pago` is the last rung an ML/marketplace path may write (see
   * `apps/mercado-livre/CLAUDE.md` — from `emProcessamento` on, `estado`
   * belongs to the business).
   *
   * It is also a stock-removal trigger in its own right (`efeitoEstoquePedido`
   * tests `estado === finalizado` in `entradaRemocao`, independently of the
   * frete), which makes it the backstop that eventually removes the goods for an
   * order whose freight state never reported.
   */
  finalizado: 'finalizado',
  error: 'error',
} as const satisfies Record<string, EstadoPedido>;

/**
 * `det/DFeReferenciado` for one item (NT 2025.002 Grupo VC): the item of ANOTHER
 * NF-e this line refers to — its chave and, usually, its `nItem` (1–990).
 * Required per item on some notas de crédito/débito, and — this ERP's policy,
 * with or without the Reforma Tributária (#1683) — on EVERY item of a devolução
 * (SEFAZ's VC02-14 demanded it until NT 2025.002 v1.53 re-admitted the header
 * reference; the devolução seeds fill it from the origin's
 * authorized XML); mutually exclusive with the note-level
 * `chNFeReferenciadas` (`NFref`, rule 1010).
 *
 * The SHAPE is stored loosely, like `chNFeReferenciadas` (a string): the chave
 * format, its check digit and the `nItem` range are page-model rules
 * (`pedidoPageIssues`) so a half-typed value gets a readable message instead of
 * a failed save, and the emission pre-flight re-checks them.
 */
export const dfeReferenciadoItemSchema = z.strictObject({
  chaveAcesso: z.string(),
  nItem: z.number().int().nullable().default(null),
});
export type DfeReferenciadoItem = z.infer<typeof dfeReferenciadoItemSchema>;

/**
 * The IBS/CBS amounts one item of a nota de débito carries when its tipo binds
 * a fixed cClassTrib (NT 2025.002 UB14-70): débito 01/05 carry them in
 * `gTransfCred`, 02/03/08 in `gAjusteCompet` — both with `competApur`,
 * AAAA-MM (`grupoExigeCompetencia`; gTransfCred since v1.60) — and
 * 07 in `gEstornoCred`. They are AMOUNTS the operator states, never rates — no
 * alíquota applies to a transfer, an adjustment or a reversal of credit.
 *
 * Which group they ride in is the operação's tipo, deliberately not stored
 * here: a changed tipo re-reads the same amounts instead of leaving a stale
 * group name behind. Loose like `dfeReferenciado`: the page model checks the
 * values, `violacoesDoDocumento` whether the tipo needs them.
 */
export const ajusteRtcItemSchema = z.strictObject({
  vIBS: z.number(),
  vCBS: z.number(),
  competApur: z.string().nullable().default(null),
});
export type AjusteRtcItem = z.infer<typeof ajusteRtcItemSchema>;

/**
 * ItemDoPedido — embedded item structure inside `Pedido.itens`. Mirrors
 * `packages/pedido/lib/src/models.dart` ItemDoPedido — all 13 legacy fields
 * (`.old` `models.dart:57–195`) are enumerated below (confirmed 100% by the
 * #462 parity audit). `imposto` is a point-in-time fiscal snapshot, not a
 * reference, and therefore uses the recursively strict persisted variant.
 *
 * The item is a closed persisted shape: the #462 parity audit enumerated all
 * 13 legacy ItemDoPedido keys, and #469 closes the embedded fiscal snapshot
 * through `impostoPersistidoSchema`. Direct parses and registered writes reject
 * unknown item or fiscal keys instead of silently stripping them. On READ, an
 * incompatible nested legacy shape makes `parseSoftRead` return the complete
 * raw pedido unchanged; it preserves the corpus document but intentionally
 * applies none of this schema's defaults or coercions to that fallback value.
 */
export const itemDoPedidoSchema = z.strictObject({
  produtoUid: z.string().nullable().default(null),
  ordem: z.number().int().default(1),
  ensureUniqueId: z.string().nullable().default(null),
  mktplaceId: z.string().nullable().default(null),
  sku: z.string().nullable().default(null),
  gtin: z.string().nullable().default(null),
  nomeDeVenda: z.string().nullable().default(null),
  // The STORAGE floor is 0, not 0.01: a marketplace line can legitimately
  // price at zero (100% coupon/cashback, a bonus line, or a `206 Partial
  // Content` order response whose `unit_price` the mapper fills with `?? 0`)
  // and must import rather than park the whole delivery (#794). Negative is
  // still rejected — no channel produces one. The 0.01 DATA-ENTRY floor lives
  // in the pedido form (`min={0.01}` on the item price input), not here.
  precoDeVenda: z.number().min(0, 'O preço não pode ser negativo'),
  descontoUnitario: z.number().min(0).nullable().default(0),
  quantidade: z.number().min(0),
  custo: z.number().nullable().default(null),
  timestamp: microsSinceEpoch().nullable().default(null),
  imposto: impostoPersistidoSchema.nullable().default(null),
  // NOT a legacy field (the 13 above are): the item-level reference of
  // NT 2025.002 Grupo VC, emitted as `det/DFeReferenciado` (#330). Absent on
  // every migrated item, hence nullable + default null.
  dfeReferenciado: dfeReferenciadoItemSchema.nullable().default(null),
  // NOT a legacy field either: the adjustment amounts of a nota de débito
  // (NT 2025.002 gTransfCred / gAjusteCompet / gEstornoCred, #330).
  ajusteRtc: ajusteRtcItemSchema.nullable().default(null),
});

export type ItemDoPedido = z.infer<typeof itemDoPedidoSchema>;

/**
 * `pedido.estoqueAplicado` — the stock-sync applied-state snapshot, written ONLY
 * by the `sincronizarEstoquePedido` Cloud Function (apps/functions). Records
 * exactly what the sync holds per produto (post kit-expansion), so releases /
 * returns / adjustments reverse what was REALLY applied — never a recomputation
 * from the current items (the legacy drift bug the `recalcularIndisponivel.dart`
 * repair script existed for). `null` on a pedido with no stock effect applied.
 *
 * A legacy-era pedido with `dataIndisponivelEstoque`/`dataRemocaoEstoque` set but
 * NO snapshot is Flutter-owned: the sync skips it (quantities unknown) instead of
 * guessing. The ONE exception is a Mercado Livre pack sibling appended to such a
 * pedido (#795): the trigger's `before` revision holds exactly the items Flutter
 * stock-moved, so the snapshot is REBUILT from that anchor rather than guessed —
 * without it the appended units sell with no movement at all (overselling). See
 * `detectarCrescimentoLegado` in `apps/functions`.
 */
export const estoqueAplicadoSchema = z.strictObject({
  /** Depósito that received the applied movements (id, not a path). */
  depositoId: z.string(),
  /** Operação that authorized them (audit — reversal uses the maps, not config). */
  operacaoId: z.string().nullable().default(null),
  /** Direction the movements were applied under. */
  ehSaida: z.boolean(),
  /** produtoId → reserved qty currently held (`quantidadeReservada`). */
  reservado: z.record(z.string(), z.number()).nullable().default(null),
  /** produtoId → qty currently removed from physical stock (saída). */
  removido: z.record(z.string(), z.number()).nullable().default(null),
  /** produtoId → qty currently added to physical stock (entrada). */
  adicionado: z.record(z.string(), z.number()).nullable().default(null),
  /** µs since epoch of the last sync that changed this snapshot. */
  atualizadoEm: microsSinceEpoch('Atualização do estoque aplicado').nullable().default(null),
});

export type EstoqueAplicado = z.infer<typeof estoqueAplicadoSchema>;

/* -------------------------------------------------------------------------- */
/*        Marketplace lifecycle flag + buyer-capture diary (#1513, step 5)      */
/* -------------------------------------------------------------------------- */

/**
 * Which marketplace's lifecycle `pedido.marketplace` is reporting.
 *
 * A closed enum with a companion const, unlike `status` below, because this one
 * is OURS and it will grow (magalu, amazon…): `delfrance/prefer-schema-enum`
 * then binds every caller to {@link MARKETPLACE_PEDIDO_TIPO} instead of a bare
 * string literal.
 */
export const marketplacePedidoTipoSchema = z
  .enum(['shopee', 'amazon', 'tiktok'])
  .meta({ labels: { shopee: 'Shopee', amazon: 'Amazon', tiktok: 'TikTok Shop' } });
export type MarketplacePedidoTipo = z.infer<typeof marketplacePedidoTipoSchema>;

/** Named members of {@link marketplacePedidoTipoSchema}. */
export const MARKETPLACE_PEDIDO_TIPO = {
  shopee: 'shopee',
  amazon: 'amazon',
  tiktok: 'tiktok',
} as const satisfies Record<string, MarketplacePedidoTipo>;

/**
 * The marketplace's own lifecycle, mirrored beside the ERP `estado` it drives.
 *
 * ⚠️ **NOT a guard.** `estado` is what moves stock and what the operator acts
 * on; this block is the provider's word, kept verbatim so a status the ERP
 * ladder does not model is still visible (Shopee's `TO_RETURN` is the case that
 * earned it: `estado` reads `pago` and every other cell reads healthy).
 *
 * ⚠️ `status` is `z.string()` and must STAY one. An enum would turn the very
 * case the ladder exists for — a status the provider invents — into a parse
 * throw ON WRITE, so the pedido that most needs `estado: error` could not be
 * written at all. The closed set lives in the channel's own ladder module, where
 * an unknown value is DATA.
 *
 * ⚠️ Deliberately NOT in `serverOwnedFields`: forging it changes nothing (the
 * next delivery re-derives every field from the wire, and `estado` — which does
 * gate stock — is not here). It IS in `PEDIDO_HISTORY_IGNORE_FIELDS` and
 * `CONCURRENCY_IGNORE`, because no interactive editor can author it and a
 * marketplace re-import would otherwise write a phantom "Sistema" audit row and
 * raise a phantom conflict in an open editor.
 */
export const marketplacePedidoSchema = z.strictObject({
  tipo: marketplacePedidoTipoSchema,
  /** The provider's `order_status`, VERBATIM. Never an enum — see above. */
  status: z.string().nullable().default(null),
  /**
   * When the provider stamped that status (µs). Same value as
   * `pedido.lastMarketplaceUpdate` — that one is the WATERMARK the importer
   * compares, this one is what a screen renders.
   */
  statusEm: microsSinceEpoch('Status do marketplace em').nullable().default(null),
  /**
   * `null` = we did not ask (or the provider does not answer); `[]` = we asked
   * and the order carries none. The distinction is the whole value of the
   * field, so do not collapse it to an empty array.
   */
  pendingTerms: z.array(z.string()).nullable().default(null),
  completedScenario: z.string().nullable().default(null),
  cancelReason: z.string().nullable().default(null),
  cancelBy: z.string().nullable().default(null),
  /*
   * The three Amazon-only keys (Amazon step 5). Each is `.nullable().optional()`,
   * NEVER `.nullable().default(null)`: a default would make every block another
   * importer writes gain three `null` keys on its next parse, so a block that
   * never carried them must come back without them (absent stays absent).
   * Each is Amazon's own value, VERBATIM — open strings, for the `status`
   * reason above.
   *
   * ⚠️ An Amazon block (`tipo: 'amazon'`) never carries an Amazon value in
   * `cancelReason`, `pendingTerms` or `completedScenario`: the defaults above
   * store them as `null` on every write, so a comparator must read them as
   * `null`, never as absent. Amazon's cancellation reason is free text a buyer
   * may type, so it is not stored at all. `cancelBy` carries who cancelled,
   * verbatim.
   */
  /**
   * Amazon's `tax.taxInvoicing.invoiceStatus`: where the order stands on the
   * invoice Amazon expects for it. The freight and NF-e steps read it here.
   */
  invoiceStatus: z.string().nullable().optional(),
  /** Amazon's `fulfillment.fulfilledBy` (who ships the order). */
  fulfilledBy: z.string().nullable().optional(),
  /** Amazon's `programs[]`, in Amazon's order. */
  programs: z.array(z.string()).nullable().optional(),
});
export type MarketplacePedido = z.infer<typeof marketplacePedidoSchema>;

/** Where the buyer capture stands for one pedido. */
export const capturaCompradorEstadoSchema = z.enum(['pendente', 'capturado', 'expirado']).meta({
  labels: { pendente: 'Pendente', capturado: 'Capturado', expirado: 'Expirado' },
});
export type CapturaCompradorEstado = z.infer<typeof capturaCompradorEstadoSchema>;

/**
 * Named members of {@link capturaCompradorEstadoSchema}.
 *
 * ⚠️ `packages/schemas` cannot import an app, so the channel adapter
 * (`apps/shopee/lib/shopee/pedidos/comprador.ts`) declares the same three
 * tokens; it `satisfies` THIS type, which is what stops the two vocabularies
 * drifting.
 */
export const CAPTURA_COMPRADOR_ESTADO = {
  pendente: 'pendente',
  capturado: 'capturado',
  expirado: 'expirado',
} as const satisfies Record<string, CapturaCompradorEstado>;

/**
 * Why a marketplace order's buyer is (or is not) linked to a cliente.
 *
 * Marketplaces redact buyer data outside a bounded "unmask window", per FIELD:
 * a masked import must write NOTHING, and this block is what says so afterwards
 * — otherwise a pedido with no `clientePedidoOuterRef` is indistinguishable from
 * one nobody tried to resolve.
 *
 * ⚠️ **A DIARY, never a GUARD.** The capture decision is re-derived from the
 * FRESH wire payload on every delivery through the shared usable-value
 * predicate; nothing may branch on the stored block. That is exactly why it can
 * stay client-writable: forging `capturado` unblocks no NF-e (the orchestrator
 * refuses on the absent `clientePedidoOuterRef`) and stops no re-attempt. Any
 * later step that wants to GATE on it must first move the field into
 * `serverOwnedFields` and pay the ruleset regeneration (rule 2).
 *
 * ⚠️ `camposRecusados` carries `<campo>:<veredito>` entries — field NAMES and
 * verdicts only (`'nome:mascarado'`, `'cpf_cnpj:invalido'`, `'regiao:nao-br'`).
 * **Never a value**, masked or not, and never a length or a prefix of one.
 */
export const capturaCompradorSchema = z.strictObject({
  estado: capturaCompradorEstadoSchema,
  /** The provider `order_status` observed at the last attempt. */
  statusObservado: z.string().nullable().default(null),
  /** When that attempt ran (µs, wall clock). */
  em: microsSinceEpoch('Captura do comprador em').nullable().default(null),
  tentativas: z.number().int().min(0).default(0),
  camposRecusados: z.array(z.string()).nullable().default(null),
});
export type CapturaComprador = z.infer<typeof capturaCompradorSchema>;

/**
 * One NF-e moved off a pedido by "Desvincular NF-e" — an entry of the
 * ORIGINAL's `nfesDesvinculadas`. It records where the note went and what it
 * was when it left, so the original can say so without reading the copy.
 * `numeracao`/`serie` are null only for a legacy doc that lacked them.
 */
export const nfeDesvinculadaSchema = z.strictObject({
  /** The copy pedido now holding the NF-e. */
  pedidoOuterRef: outerRefSchema,
  /** The nfev4 doc id the NF-e had here, and keeps on the copy. */
  nfeId: z.string().min(1),
  chave: z.string().min(1),
  numeracao: z.number().int().nullable().default(null),
  serie: z.number().int().nullable().default(null),
  /** The NF-e's estado at the move. */
  estadoNfe: estadoNFeSchema,
  /** When it was moved (µs). */
  em: microsSinceEpoch('Desvinculada em'),
  /** Who moved it (`documents/usuarios/<uid>`). */
  usuarioOuterRef: outerRefSchema.nullable().default(null),
});
export type NfeDesvinculada = z.infer<typeof nfeDesvinculadaSchema>;

/**
 * Pedido schema — aligned with the legacy Flutter `Pedido` class
 * (`.old/packages/pedido/lib/src/models.dart:2537–3498`). Every field
 * Flutter writes is enumerated below with the same nullability + default
 * semantics — the #462 parity audit confirmed all 39 persisted legacy
 * fields are modeled (five of them, `valorCusto`/`valorFreteInicial`/
 * `custoFreteInicial`/`valorDevolucao`/`valorCustoDevolvidos`, were later
 * REMOVED as pure derived caches with no reader, see `valorCobrado` below
 * and #796); `estoqueAplicado` is a new, server-owned field with no legacy
 * counterpart.
 *
 * No `.passthrough()` — this is a plain (strip-policy) `z.object`. On READ,
 * `parseSoftRead` (`@delfrance/data`) still tolerates an unmodeled key: it
 * strips it silently rather than throwing, which is what keeps a legacy
 * corpus doc carrying a since-retired field readable (root `CLAUDE.md` rule
 * 8). On WRITE, `parseForWrite`/`parseMergePatch` (same package) notice the
 * strip and re-parse with `.strict()`, so a genuinely unknown key throws a
 * `ZodError` instead of being silently persisted — see
 * `packages/data/src/zodParse.ts`.
 *
 * Timestamp convention: datetime fields are **microseconds since epoch**
 * (`microsSinceEpoch()`), the project's higher-precision standard — NOT the
 * legacy Flutter `int` milliseconds. The builder reads tolerantly (ms / µs /
 * ISO / `Date` all normalize to µs), so docs written before the backfill still
 * render correctly. The legacy ms↔µs mapping is documented in
 * `tools/migrations/pedido-pagamento-micros.README.md` for the future Flutter
 * import. UI rendering/editing is driven by the `kind: 'datetime'` metadata the
 * builder carries.
 *
 * Keep this schema **plain** (no top-level `.refine`/`.superRefine`): the
 * registry + rules generator + any `.pick()` call run against it. Cross-document
 * and cross-field rules live in `../pageModel/pageModel.ts` instead (Zod 4 throws
 * on `.pick()` over a refined object — see the `zod4-pick-refine-runtime-crash`
 * note).
 */
export const pedidoSchema = z.object({
  // Direction flag ----------------------------------------------------------
  ehSaida: z.boolean().default(true).describe('Saída'),
  hasUserInteraction: z.boolean().nullable().default(null).describe('Interação do usuário'),

  // Core state + numbering ----------------------------------------------------
  estado: estadoPedidoSchema.describe('Pagamento'),
  numero: z.string().nullable().default(null).describe('Número'),

  // Outer references — `documents/<col>/<id>` doc-path strings (Flutter ODM);
  // the UI dereferences them through Firestore .get() when needed. The issuing
  // Filial is NOT a pedido field: the NFe orchestrator resolves it from the
  // pedido's integração (`integracao.filialIntegracaoPedidoOuterRef`).
  // Older orders also store the seller as a bare usuarios/<uid>. Keep that
  // value intact through edits and accept it only on this reference.
  vendedorPedidoOuterRef: z
    .string()
    .regex(/^(?:documents(?:\/[^/]+\/[^/]+)+|usuarios\/[^/]+)$/)
    .nullable()
    .default(null)
    .describe('Vendedor'),
  integracaoPedidoOuterRef: outerRefSchema.nullable().default(null).describe('Integração'),
  operacaoPedidoOuterRef: outerRefSchema.nullable().default(null).describe('Operação'),
  clientePedidoOuterRef: outerRefSchema.nullable().default(null).describe('Cliente'),
  enderecoFiscalOuterRef: outerRefSchema.nullable().default(null).describe('Endereço fiscal'),
  listaDePrecosOuterRef: outerRefSchema.nullable().default(null).describe('Lista de preços'),

  // Related orders ------------------------------------------------------------
  entradasRelacionadas: z
    .array(z.string())
    .nullable()
    .default(null)
    .describe('Entradas relacionadas'),
  saidasRelacionadas: z.array(z.string()).nullable().default(null).describe('Saídas relacionadas'),
  chNFeReferenciadas: z
    .array(z.string())
    .nullable()
    .default(null)
    .describe('Chaves de NF-e referenciadas'),
  // NT 2025.002 `ide/gPagAntecipado` (#331): the NF-e de pagamento antecipado
  // (a nota de débito 06) whose installments this nota settles. Not a legacy
  // field — nullable, default null. Checked by the page model and at emission.
  chNFePagamentoAntecipado: z
    .array(z.string())
    .nullable()
    .default(null)
    .describe('NF-e de pagamento antecipado'),

  // Items (record keyed by produtoUid; 'NONE' / '' when no produto bound).
  itens: z.record(z.string(), z.array(itemDoPedidoSchema)).default({}).describe('Itens'),
  // Queryable produto-id projection of `itens`. No code queries it today —
  // if a screen adds `array-contains` on it, declare the
  // `pedidos(itensIds CONTAINS)` index first (Enterprise scans otherwise; #407).
  itensIds: z.array(z.string()).default([]).describe('IDs dos itens'),
  /** Returned items, nested by produto / volta. Heavy nested payload. */
  itensDevolvidos: z
    .record(z.string(), z.record(z.string(), z.array(itemDoPedidoSchema)))
    .nullable()
    .default(null)
    .describe('Itens devolvidos'),

  // Shipping --------------------------------------------------------------
  freteInicial: freteDoPedidoSchema.nullable().default(null).describe('Frete inicial'),

  // Stock sync (server-owned — see estoqueAplicadoSchema) ------------------
  estoqueAplicado: estoqueAplicadoSchema.nullable().default(null).describe('Estoque aplicado'),

  // Totals. `valorCobrado` is the ONE money field still persisted here: it
  // backs a server-side `orderBy` + currency filter on `/pedidos`
  // (`PedidosListView.tsx`) and the two indexes serving them, so it cannot be
  // computed at read time. NINE others Flutter wrote here were REMOVED, in two
  // passes with two different reasons:
  //
  //  - The five DERIVED caches (`valorCusto`, `valorFreteInicial`,
  //    `custoFreteInicial`, `valorDevolucao`, `valorCustoDevolvidos`) — each a
  //    pure function of `itens` or `freteInicial` on this same document, so a
  //    cache could only ever drift from the value it cached (#796).
  //    `derivePedidoTotals` still computes all six; they are display values now.
  //  - The four AGGREGATE pass-throughs (`valorComissoes`,
  //    `valorDespesasIncidentes`, `valorFretesIncidentes`, `impostos`) — never
  //    derivable from this document, which is exactly why they were persisted:
  //    the only way to report them used to be a stored cache. They had no
  //    writer in this app and no reader anywhere, and Enterprise's Pipelines
  //    API removed the constraint that created them: a correlated subquery
  //    CAN aggregate the pedido's own subcollections at read time —
  //    `incidentes` (`valor`, `frete`) for the two incident totals, `orderML`
  //    (`unnest(order_items)` → `sale_fee`) for the commission.
  //    ⚠️ No such pipeline is WRITTEN — nothing read these fields, so there is
  //    no number to replace and nothing regressed. The shape is proven by
  //    `bulkEstoquePlan.ts` (`apps/mercado-livre`), which runs exactly this
  //    kind of `subcollection()` aggregate; what changed is that the reason
  //    for persisting a cache is gone, not that a report now exists.
  //    `impostos` went with them for the same "no writer" reason, but it is
  //    the one a pipeline canNOT reach at all: `nfev4` persists the NF-e as
  //    raw XML, which no aggregation can parse. Keeping the field produced no
  //    number either way; giving it a real fiscal source is #1491. (#1151.)
  //
  // ⚠️ Do not re-add one to "make a report easier" — that is precisely the
  // reasoning #1151 retired. Reports should AGGREGATE: item subtotals and the
  // subcollections above, through a pipeline. NF-e reads `frete.valorCobrado`,
  // and the footer derives live. A re-added field also costs more than a dead
  // column: `TableView` offers every non-`hidden` schema field in its column
  // picker, and `/pedidos` sorts server-side, so one header click on an
  // unindexed field is a silent full scan billed by the byte (rule 1).
  valorCobrado: z.number().nullable().default(null).describe('Valor cobrado'),
  descontoTotal: z.number().default(0).describe('Desconto total'),

  // Timestamps — all stored as µs since epoch ----------------------------
  timestamp: microsSinceEpoch('Criação').nullable().default(null),
  ultimaModificacao: microsSinceEpoch('Última modificação').nullable().default(null),
  /** Deprecated in Flutter (kept for parse compatibility). */
  dataFinalExpedicao: microsSinceEpoch('Data final de expedição').nullable().default(null),
  dataIndisponivelEstoque: microsSinceEpoch('Indisponibilidade de estoque')
    .nullable()
    .default(null),
  dataRemocaoEstoque: microsSinceEpoch('Remoção de estoque').nullable().default(null),
  lastMarketplaceUpdate: microsSinceEpoch('Última atualização do marketplace')
    .nullable()
    .default(null),

  // Print metadata --------------------------------------------------------
  foiImpresso: z.boolean().default(false).describe('Impresso'),
  /** Print date (µs since epoch). The table view renders an icon if set. */
  dtImpressao: microsSinceEpoch('Data de impressão').nullable().default(null),

  // NF-e + observability --------------------------------------------------
  /** When true the orchestrator refuses to emit NF-e for this pedido. */
  bloquearEmissaoNFe: z.boolean().nullable().default(null).describe('Bloquear emissão de NF-e'),
  observacoesInternas: z.string().nullable().default(null).describe('Observações internas'),
  /** infCpl: NF-e complementary text (DANFE-only field). */
  infCpl: z.string().nullable().default(null).describe('Informações complementares'),
  /** Persisted error message from the last failed write / emission. */
  error: z.string().nullable().default(null).describe('Erro'),

  // Marketplace lifecycle + buyer capture (#1513) ---------------------------
  // Two blocks the marketplace importers own end to end. Both are DIARIES: they
  // report what the provider said and what the import could do with it, and
  // nothing in this repo gates on either. `null` on every pedido no marketplace
  // importer wrote. See the two schemas above for why neither is server-owned
  // and why `marketplace.status` is a plain string.
  marketplace: marketplacePedidoSchema.nullable().default(null).describe('Marketplace'),
  capturaComprador: capturaCompradorSchema
    .nullable()
    .default(null)
    .describe('Captura do comprador'),

  // Marketplace dispute overlay (#1322) ------------------------------------
  // Two denormalized markers, µs of the OLDEST still-open blocking incidente
  // of each kind (null = none). Derived state: the source of truth is the
  // `incidentes` subcollection, and `onIncidenteBloqueioSync` is the sole writer.
  //
  // ⚠️ Why a denorm at all. The dispatch decision is made on the /pedidos
  // LIST and in the checkout transaction, neither of which can afford a
  // subcollection read per row — and the whole failure this closes is an
  // operator looking at a perfectly healthy `pago` order with nothing on
  // screen to say a mediation is open. A scalar on the pedido doc rides the
  // projection both surfaces already fetch.
  //
  // ⚠️ Why µs rather than a boolean: null/not-null answers the guard, and the
  // timestamp additionally tells the banner HOW LONG the dispute has been
  // open — free information a boolean throws away. Same unit and shape as
  // `dataRemocaoEstoque` / `dtImpressao`.
  //
  // ⚠️ These are NOT interchangeable, and each blocks something different.
  // A dispute on an undelivered order must not SHIP; a return is goods
  // already with the buyer, so shipping is moot and what must not happen is
  // consolidating the sale — `finalizado` asserts the return window closed,
  // which an open return says is false by definition.
  /** Oldest open marketplace dispute/mediation (µs), or null. */
  disputaAbertaEm: microsSinceEpoch('Disputa aberta em').nullable().default(null),
  /** Oldest open marketplace return/devolução (µs), or null. */
  devolucaoAbertaEm: microsSinceEpoch('Devolução aberta em').nullable().default(null),
  /**
   * Which blocked actions an operator has released, unioned across the
   * pedido's OPEN blocking incidentes.
   *
   * ⚠️ Derived from the incidentes, never edited here — which is what makes
   * it self-clearing: the trigger recomputes from OPEN incidentes only, so a
   * release evaporates with the claim that justified it and cannot silently
   * unblock the next dispute on the same pedido.
   */
  bloqueiosLiberados: z
    .array(acaoBloqueadaSchema)
    .nullable()
    .default(null)
    .describe('Bloqueios liberados'),

  // Desvincular NF-e -------------------------------------------------------
  // A pedido has ONE nfev4 slot per emission mode, so an NF-e that has to be
  // replaced (cancelled, or kept and returned through a devolução) is MOVED
  // onto a new `cancelado` copy pedido, which then holds it for good — see
  // `apps/nfe/lib/nfe/orchestrator/desvincular.ts`. Both fields are written
  // only by that move, in its one transaction, and are server-owned: a client
  // that could edit them could point a pedido at a note it never held.
  /** On a COPY: the pedido whose NF-e this copy holds. `null` on every other pedido. */
  nfeDesvinculadaDe: outerRefSchema.nullable().default(null).describe('NF-e desvinculada de'),
  /**
   * On an ORIGINAL: every NF-e moved off it, oldest first. `null` (never `[]`)
   * until the first move, so a client create always passes the server-owned
   * guard.
   */
  nfesDesvinculadas: z
    .array(nfeDesvinculadaSchema)
    .nullable()
    .default(null)
    .describe('NF-es desvinculadas'),
});

export type Pedido = z.infer<typeof pedidoSchema>;

export const pedidoMeta: CollectionMetadata = {
  collectionPath: 'pedidos',
  permissions: {
    read: PERM_PEDIDO_READ,
    write: PERM_PEDIDO_WRITE,
    delete: PERM_PEDIDO_DELETE,
  },
  // ⚠️ DECLARED BUT DELIBERATELY NOT ENFORCED — there is no `onPedidoDeleted`
  // cascade trigger, and adding one is a decision that has already been made and
  // rejected (owner call, 2026-08). `nfev4` holds emitted fiscal documents:
  // sweeping them on a pedido delete destroys records the business is required
  // to retain, and no convenience is worth that. Deleting a pedido therefore
  // ORPHANS these subcollections on purpose. If you are here to "finish" the
  // cascade with `defineCascadeCaroGenerico`, don't — read
  // `apps/functions/src/cascades/caroGenericoTriggers.ts` first.
  cascade: [
    { path: 'pedidos/{pedidoId}/itens', onDelete: 'cascade' },
    { path: 'pedidos/{pedidoId}/pagamentos', onDelete: 'cascade' },
    { path: 'pedidos/{pedidoId}/historicoEstadoPedido', onDelete: 'cascade' },
    { path: 'pedidos/{pedidoId}/incidentes', onDelete: 'cascade' },
    { path: 'pedidos/{pedidoId}/frete', onDelete: 'cascade' },
    { path: 'pedidos/{pedidoId}/nfev4', onDelete: 'cascade' },
    { path: 'pedidos/{pedidoId}/orderML', onDelete: 'cascade' },
    // Mercado Pago Checkout Pro links (#367) — the legacy leaf, serverOwned.
    { path: 'pedidos/{pedidoId}/linkPgtoMercadoPago', onDelete: 'cascade' },
    // Freight-history / checkout / checkin subcollections, all three reusing
    // the legacy leaf names, which is where the migrated corpus sits. The new app
    // writes two of them: `checkout` (saveCheckout, schema
    // `checkoutFretePedidoMeta`) and `historicoFtIni`, whose sole writer is the
    // `onPedidoChanged` trigger (schema `historicoFreteInicialMeta`).
    // `checkin` still has no schema and no writer here — only Flutter fills it
    // — but the cascade must clean it too so a deleted pedido never leaves
    // orphans (#372). `histestq` is intentionally omitted: it is a dead legacy
    // constant with no model, rules block, or writer in either app.
    { path: 'pedidos/{pedidoId}/historicoFtIni', onDelete: 'cascade' },
    { path: 'pedidos/{pedidoId}/checkout', onDelete: 'cascade' },
    { path: 'pedidos/{pedidoId}/checkin', onDelete: 'cascade' },
  ],
  defaultQuery: {
    // Direction slice: one collection serves both /pedidos (saídas) and
    // /pedidos/entradas — each list binds `ehSaida` via TableView queryParams.
    where: [{ field: 'ehSaida', param: true }],
    liveEqualityFields: ['numero'],
    // Most-recent-first, matching legacy, which closed EVERY pedido query with
    // `orderBy__timestamp(false)` (`.old/lib/pedido/pages/pedidoTableView.dart:237`).
    //
    // ⚠️ NOT `numero desc`, which this list used until #159. `numero` is a
    // string whose OPERAÇÃO PREFIX leads it (`VEN-000042` — see
    // `formatPedidoNumero`), so a lexicographic sort groups the list by
    // operação and only then orders by sequence *within* each prefix. Worse,
    // the Mercado Livre importer writes a bare numeric id
    // (`String(packId ?? order.id)`), and digits sort below letters — so every
    // marketplace order sat under every UI-created pedido, permanently,
    // regardless of date. (The often-repeated "'99' sorts above '100'" story is
    // NOT the defect: both apps zero-pad to a fixed width.)
    orderBy: [{ field: 'timestamp', direction: 'desc' }],
    // 100, matching legacy, which deliberately overrode this one screen to
    // `itensPerPage: 100` (`cacheExtent: 700`,
    // `.old/lib/pedido/pages/pedidoTableView.dart:2187`).
    //
    // ⚠️ This sat at 50 between #159 and #1216, and the reason is worth keeping:
    // `PedidoCells.NFCell` opens a REALTIME `onSnapshot` on that pedido's
    // `nfev4` subcollection, so the page size WAS also the concurrent-listener
    // count on first paint of the heaviest screen — 100 rows meant 100 live
    // listeners. The vendas e2e lane measured it across four runs: at 100 it
    // never produced a clean run (3 failed/2 flaky, then 1/1, then 1/1 — a
    // different /pedidos LIST spec each time, while every pedido EDITOR spec
    // passed); at 50 it was 166 passed, 0 failed, 0 flaky.
    //
    // ⚠️ Raising this is gated on FIRST-PAINT cost, not on the sustained count,
    // and the history is worth reading before touching it again.
    //
    // #1216 first made the NF listener RELEASABLE (`useLatestNfe`: subscribe at
    // mount, tear down once the IntersectionObserver reports the row off
    // screen). That cuts the SUSTAINED count but not the peak, and two attempts
    // at bounding the peak through the observer were both rejected by the
    // vendas lane, for opposite reasons:
    //
    //  1. Waiting for the observer before subscribing put intersection delivery
    //     on the critical path of the first badge — those callbacks are
    //     throttled and can lag by seconds while 100 rows render — and
    //     `pedidos-nfe-snapshot` went fail/fail/pass, pass, fail/fail/fail.
    //  2. Rationing the optimistic subscriptions (a 30-slot budget) was worse:
    //     rows past the ration never subscribe AT ALL when delivery is
    //     unreliable, so their badges never resolve. FOUR /pedidos LIST specs
    //     failed 3/3 — pedidos-anexos, pedidos-devolucao, pedidos-etiqueta-ml,
    //     pedidos-nfe-snapshot.
    //
    // ⭐ The lesson those two produced: never WITHHOLD a per-row read to bound
    // cost — BATCH it. `rowReadPrefetch` issues one chunked `getDocsByIds` for
    // the page's clientes, replacing up to N one-shot `getDoc`s from
    // `ClienteCell`, and seeds them into the cache key that cell already reads.
    // It cannot make data unreachable: a cell the batch missed, or whose batch
    // failed or never ran, falls back to its own read after
    // PREFETCH_MAX_WAIT_MS. That is a real improvement and it ships.
    //
    // ⛔ Attempts at 100 so far: observer-gated NF listener (#1283) →
    // fail/fail/pass, pass, fail/fail/fail; rationed subscriptions → four LIST
    // specs 3/3; cliente batching (#1303) → 1 failed / 3 flaky / 167, against
    // main's 171 / 0 / 0 at 50. Always the rotating /pedidos LIST spec
    // signature #159 recorded (pedidos-anexos, pedidos-devolucao,
    // pedidos-etiqueta-ml, pedidos-nfe-snapshot) while editor specs pass.
    //
    // ⚠️ The batching run is NOT valid evidence about batching, and the reason
    // is worth knowing before trusting any of these numbers: `TableView` fires
    // `onRowsChange([])` once at mount, and the gate treated that as "nothing
    // to batch" and released every cell BEFORE a row existed. So each cell
    // still issued its own `getDoc` AND the batch ran on top — the page paid
    // roughly double, which is very likely why that run was worse than the one
    // before it. Fixed in `rowReadPrefetch` (an empty row set is "not loaded
    // yet", never "nothing to do"); the measurement was never repeated.
    //
    // ⭐ So before raising this again: re-measure with the gate actually
    // gating, and MEASURE WHERE FIRST-PAINT TIME GOES rather than removing
    // another read on a hunch. Three of the four attempts targeted reads that
    // were not the bottleneck, and the fourth measured a mechanism that was
    // silently inert.
    // `limit` is the FIRST page only; "Carregar mais" grows it by the same
    // amount per click.
    limit: 50,
    // The nine columns legacy showed, plus `disputa` (#1322) and `integracao`.
    // ⚠️ `disputa` is declared in `PedidosListView` but was never listed HERE,
    // so it rendered on no fresh browser — the ColumnPicker was its only route
    // on screen, and that picker is going away. Its own docstring calls this
    // list "the dispatch surface" and notes every other cell reads healthy
    // while a mediation is open, so dropping it is a silent regression.
    // Legacy reference: `pedidoTableView.dart:2221-2256`.
    // Every virtual column declares `dependsOn`, so the Pipelines projection
    // stays on for this heavy collection — see `CollectionDefaultQuery.columns`.
    columns: [
      'numero',
      'estado',
      'nf',
      'disputa',
      'cliente',
      // Carries the Canal filter. A TableView filter affordance lives in a
      // column header, so an operator who works one marketplace at a time
      // cannot narrow the list without this column being on screen.
      'integracao',
      'expedicao',
      'vlr',
      'frete',
      'criacao',
      'imp',
    ],
  },
  // All three estoque-sync fields are written ONLY by the
  // `sincronizarEstoquePedido` Cloud Function, and this list must stay in step
  // with `CAMPOS_ESTOQUE_SYNC` (`packages/data/src/pedido/estoquePlan.ts`),
  // which is the source of truth for "the sync owns it end to end — it is their
  // only writer, and no interactive editor in `apps/web` can author any of
  // them".
  //
  // Forging `estoqueAplicado` could make the admin-privileged sync mint or leak
  // stock. Forging either legacy marker is milder — `ehMarcadorLegado` makes the
  // sync SKIP the pedido, so the exposure is a denial of sync, not a stock
  // move — but "milder" was never the reason they were left open.
  //
  // ⚠️ That reason was: "the Flutter app writes them back on every full-doc
  // save". It is VOID — there is no dual run (root `CLAUDE.md` rule 8), so no
  // Flutter write ever lands on a document this app writes, and the two files
  // above contradicted each other for as long as it stood. Nothing subject to
  // these rules writes the markers: `PedidoForm` seeds both null (which the
  // create guard allows), `buildPedidoPatch` emits only dirty form keys and no
  // control authors them, `EstoqueSyncTab` only displays them, and `duplicar`
  // strips them. The update guard keys on `diff().affectedKeys()`, so an update
  // that leaves them untouched is unaffected.
  // ⚠️ The two dispute markers are server-owned for the same reason
  // `estoqueAplicado` is: they GATE things. Left client-writable, any holder of
  // `d_pedido` write could clear a mediation flag from the client SDK and ship
  // an order that is about to be refunded — the exact failure the overlay
  // exists to prevent. The escape hatch is the audited per-action override on
  // the incidente, not editing the flag.
  serverOwnedFields: [
    'estoqueAplicado',
    'dataIndisponivelEstoque',
    'dataRemocaoEstoque',
    'disputaAbertaEm',
    'devolucaoAbertaEm',
    'bloqueiosLiberados',
    // Provider event-clock watermark. Client creates may omit/seed null, but
    // only server importers may advance, change or remove it afterwards.
    'lastMarketplaceUpdate',
    // The Desvincular NF-e links (apps/nfe is their only writer).
    'nfeDesvinculadaDe',
    'nfesDesvinculadas',
  ],
};

export const pedido = { schema: pedidoSchema, meta: pedidoMeta };
