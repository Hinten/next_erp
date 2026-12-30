import {
  ESTADO_FRETE,
  ESTADO_PEDIDO,
  isFreteMarketplaceOwned,
  pedidoMeta,
  pedidoSchema,
} from '@delfrance/schemas';
import { CAMPOS_ESTOQUE_SYNC } from './estoquePlan';
import type { PedidoDevolucaoDataPort } from './port';
import { PedidoConflictError } from './usecases';

/**
 * Duplicar pedido (#370) — port of Flutter `CopiarPedidoAction`
 * (`.old/lib/pedido/pages/pedidoTableView.dart`): clone an existing pedido into
 * a fresh, independent create-form draft. Cliente, operação, itens and the
 * "how do we ship this" half of the frete carry through unchanged; every field
 * below is state/print/marketplace/money metadata that belongs to the ORIGIN
 * pedido, not the new one, and is stripped back to its schema default before
 * the re-parse.
 *
 * ⚠️ The strip list has to be COMPLETE, because almost nothing downstream
 * re-derives it. `pedidoResolver` (`apps/web/.../PedidoForm.tsx`) recomputes
 * exactly the six `derivePedidoTotals` caches; everything else in
 * `defaultValues` flows verbatim through `{ ...rest }` → `pedidoSchema.parse`
 * → `createPedidoWithNumero`'s `tx.set({ ...values, numero })`. Whatever the
 * seed leaves in AND still models, gets written — `pedidoSchema` has no
 * `.passthrough()` (#462), so a genuinely unmodeled key on the origin (in
 * practice, one of the nine money fields #796 and #1151 removed from the
 * schema) is silently dropped by the re-parse rather than carried into the
 * duplicate, same as any other unmodeled key would be. That is a feature here,
 * not a gap: none of those fields describes the new pedido either, and it is
 * why the four #1151 removed need no strip-list entry — see the test that pins
 * it.
 *
 * Beyond the legacy Flutter list, this strips:
 *
 *  - `chNFeReferenciadas`, `itensDevolvidos` — the #370 legacy-context audit
 *    flagged their absence from the Flutter strip list as a bug (a duplicate
 *    could carry stale NFe-key / devolução data). Deliberately not reproduced.
 *  - `entradasRelacionadas` / `saidasRelacionadas` / `CAMPOS_ESTOQUE_SYNC` /
 *    `numero` — a duplicate is a brand new, unrelated pedido; carrying the
 *    origin's relational links or its server-owned stock-application snapshot
 *    would forge state that never happened. Same reason
 *    {@link import('./devolucao').buildDevolucaoIntegralSeed} nulls its
 *    siblings. `CAMPOS_ESTOQUE_SYNC` is spread rather than hand-listed so the
 *    pedido→estoque sync's write set and this list cannot drift apart.
 *  - `dataFinalExpedicao` — deprecated, but still a µs stamp of the origin and
 *    the last top-level date the legacy list missed.
 *  - `bloquearEmissaoNFe` — operator intent scoped to the ORIGIN ("do not emit
 *    NF-e for THIS order"). Carried over it silently blocks the duplicate's
 *    emission, surfacing only as a 409 `NFeBlockedError` at emit time.
 *  - `chNFePagamentoAntecipado` — the prepayment notas the ORIGIN settles
 *    (#331); a duplicate carrying them would settle the same prepayment twice.
 *  - `marketplace` / `capturaComprador` — the importers' diaries of the ORIGIN.
 *    Carried over, `marketplace` makes the copy read as an imported order
 *    (`pedidoCriadoNoErp`), and it is refused a payment link.
 *  - `foiImpresso` — pairs with `dtImpressao`: carrying `true` over without a
 *    real print date would mark a never-printed draft as printed.
 *
 * `observacoesInternas` deliberately SURVIVES, unlike in
 * `DEVOLUCAO_INTEGRAL_STRIP_KEYS`: a devolução is a *different* order, so the
 * saída's notes do not describe it, whereas a duplicate is the *same* order
 * placed again and its notes still apply. Pinned by a test so it is not
 * "fixed" into alignment later.
 */
export const DUPLICAR_PEDIDO_STRIP_KEYS = [
  'estado',
  'foiImpresso',
  'dtImpressao',
  'lastMarketplaceUpdate',
  'ultimaModificacao',
  'timestamp',
  'dataFinalExpedicao',
  'error',
  'marketplace',
  'capturaComprador',
  'chNFeReferenciadas',
  'chNFePagamentoAntecipado',
  'itensDevolvidos',
  'entradasRelacionadas',
  'saidasRelacionadas',
  'bloquearEmissaoNFe',
  ...CAMPOS_ESTOQUE_SYNC,
  // Every other server-owned field too (the dispute overlay, the Desvincular
  // NF-e links): Firestore rejects a client create carrying any non-null one,
  // and none describes the new pedido. Same spread as devolução's list.
  ...(pedidoMeta.serverOwnedFields ?? []),
] as const;

/**
 * The `freteInicial` sub-fields describing the origin's SHIPMENT, LABEL, COST
 * and CARRIER DATES rather than "how do we ship this" — stripped from every
 * duplicate so schema defaults refill them to `null` (`estado` has no default
 * and is reset to `iniciado` explicitly).
 *
 *  - `codRastreio` / `externalId` / `printLabelId` — the origin's shipment and
 *    label. `/pedidos` renders the tracking code with a copy button.
 *  - `custoCalculado` / `custoFinal` — what the origin's label cost US. A new
 *    label is priced when it is quoted or bought.
 *  - `prazoDespacho` / `dataEntrega` / `dataPrevisaoEntrega` — the origin's
 *    carrier dates. `/pedidos` has a sortable "Expedição" column on
 *    `freteInicial.prazoDespacho` and the printed order sheet renders an
 *    overdue marker, so a fresh draft would enter the dispatch queue already
 *    late.
 *  - `externalOptionSelectionDate` — the moment the origin's option was picked.
 *  - `ultimaModificacao` / `timestamp` — the block's own stamps, including the
 *    freshness watermark the ML shipment merge gates on.
 *
 * Everything NOT listed here carries through: modalidade, transportadora,
 * veículo, reboques, vagão, balsa, volumes, `valor_assegurado`, `maoPropria`,
 * `avisoRecebimento`, `ehReverso`, `prazoExtra`, endereço de entrega and
 * recebedor — the operator's shipping intent, which a duplicate keeps — and:
 *
 *  - `valorCobrado`, the freight the CUSTOMER is charged. A duplicate is the
 *    same order placed again, and `derivePedidoTotals` adds this to the pedido's
 *    own total, so clearing it made the copy cheaper than its origin.
 *  - the chosen shipping service, unless a marketplace owned the block — see
 *    {@link FRETE_SERVICO_KEYS}.
 *
 * ⚠️ Deliberately NARROWER than the `onIntegracaoChange` reset in
 * `FreteTab.tsx`: there the operator moved to another integração, so the service
 * no longer exists; here the integração is the same one and it still does.
 */
export const FRETE_QUOTE_RESET_KEYS = [
  'externalId',
  'printLabelId',
  'externalOptionSelectionDate',
  'codRastreio',
  'custoCalculado',
  'custoFinal',
  'prazoDespacho',
  'dataEntrega',
  'dataPrevisaoEntrega',
  'ultimaModificacao',
  'timestamp',
] as const;

/**
 * The chosen shipping service: its id, the freight tipo that named it, and what
 * describes it. KEPT on a duplicate, because the label flow needs
 * `externalOptionId` to buy at all. On a pedido imported from Loja Integrada it
 * is no quote but the service the CUSTOMER chose, routed through the conta's
 * Mapeamento do Frete, and `externalOptionData` holds the method they picked (the
 * mapa key a pedido still on the conta's doc is routed by). Clearing the three
 * left the copy pointing at Melhor Envio with no service, found out only at the
 * checkout.
 *
 * Stripped only when the origin's block was marketplace-owned: that option is
 * the marketplace's, and a kept block tipo would lock the copy's Frete tab.
 */
export const FRETE_SERVICO_KEYS = [
  'externalOptionId',
  'externalOptionIntegracao',
  'externalOptionData',
] as const;

/**
 * The `externalOptionData` keys that say WHICH service it is: a Loja Integrada
 * `forma_envio` (`id`, `code`, `nome`, `tipo`) or a Melhor Envio option (`id`,
 * `name`, `company`). An allow-list, because the rest belongs to the origin: the
 * quoted price and delivery time, the packages, and the `agency` its label was
 * bought for.
 */
const SERVICO_IDENTIDADE_KEYS = ['id', 'code', 'nome', 'tipo', 'name', 'company'] as const;

/** {@link SERVICO_IDENTIDADE_KEYS} of a stored option, or `null` when it has none. */
function identidadeDoServico(dados: unknown): Record<string, unknown> | null {
  if (dados == null || typeof dados !== 'object' || Array.isArray(dados)) return null;
  const origem = dados as Record<string, unknown>;
  const out: Record<string, unknown> = {};
  for (const key of SERVICO_IDENTIDADE_KEYS) {
    if (origem[key] !== undefined) out[key] = origem[key];
  }
  return Object.keys(out).length > 0 ? out : null;
}

/**
 * Per-line keys the clone must not inherit. `ensureUniqueId` is the Mercado
 * Livre line identity (`sha256(orderId-mktplaceId-index)`, `orderIds.ts`) and
 * `timestamp` is the origin line's creation stamp — neither describes a line on
 * a manually created pedido. `dfeReferenciado` points at an item of the NF-e the
 * ORIGIN was issued against (#330): a copy is a different operation, and a
 * reference carried over would emit a nota claiming to adjust someone else's.
 * `ajusteRtc` holds the IBS/CBS amounts of ONE nota de débito — the same
 * reasoning: a copy would re-transfer or re-reverse a credit already settled.
 */
const ITEM_STRIP_KEYS = ['ensureUniqueId', 'timestamp', 'dfeReferenciado', 'ajusteRtc'] as const;

/** Clone `itens`, dropping {@link ITEM_STRIP_KEYS} from every line. */
function cloneItens(itens: unknown): unknown {
  if (itens == null || typeof itens !== 'object' || Array.isArray(itens)) return itens;
  const out: Record<string, unknown> = {};
  for (const [produtoUid, lista] of Object.entries(itens as Record<string, unknown>)) {
    out[produtoUid] = Array.isArray(lista)
      ? lista.map((item) => {
          if (item == null || typeof item !== 'object') return item;
          const copy: Record<string, unknown> = { ...(item as Record<string, unknown>) };
          for (const key of ITEM_STRIP_KEYS) delete copy[key];
          return copy;
        })
      : lista;
  }
  return out;
}

/**
 * Reset the origin's `freteInicial` to a block nothing was shipped on yet: strip
 * {@link FRETE_QUOTE_RESET_KEYS}, keep the chosen service reduced to its identity
 * ({@link FRETE_SERVICO_KEYS}) and restart `estado`.
 *
 * When the origin's freight was MARKETPLACE-OWNED the service and the two
 * integração refs go too. Without that the duplicate's Frete tab is a dead end: `FreteTab`
 * resolves `int_frete.tipo` from `integracaoFreteOuterRef` and, for a
 * marketplace tipo, `isFreteMarketplaceOwned` locks the modalidade, endereço,
 * recebedor, status AND the `IntegracaoFreteSelect` itself while rendering the
 * body read-only — so the operator could never point the duplicate at Melhor
 * Envio. Dropping the refs falls the tab through to `GenericFreteFields` with
 * an enabled picker, keeping the endereço / volumes / dimensões the operator
 * still wants.
 *
 * Ownership is read off `externalOptionIntegracao`, the same no-extra-read seam
 * `admin/pedidoReconcile.ts` uses. ⚠️ `FreteTab` locks on the OR of that block
 * tipo and the RESOLVED `int_frete.tipo` (over the marketplace-owned
 * predicate), so the two still differ in one direction: a ref to a
 * marketplace-owned doc under a block tipo that is not one survives here and
 * would still lock the duplicate. The channels whose duplicates reach that lock
 * are covered, each its own way: `orderShipmentImport` always writes
 * `externalOptionIntegracao: 'mercadoLivre'` on an ML-imported pedido, so its
 * refs go here; the Shopee importer writes `externalOptionIntegracao: 'shopee'`
 * on every pedido and, on one it creates since 2026-11-18, the conta's
 * `int_frete` ref, so those refs go here too (a migrated legacy one's
 * FreteShopee ref goes as well — its block is `'shopee'` too; a ref-less one
 * has none to drop); a Loja Integrada pedido carries a null block tipo and
 * keeps its ref and its service. When that ref is still the conta's freight doc
 * — a ROUTER, not an owner — the Frete tab renders a read-only body but leaves
 * the header and the integração picker to the estado lock, so the duplicate
 * (back at `iniciado`) can be re-pointed there, or routed once paid by the
 * customer's method it still carries.
 */
function resetFreteInicial(freteInicial: unknown): unknown {
  if (freteInicial == null || typeof freteInicial !== 'object') return freteInicial;
  const frete: Record<string, unknown> = { ...(freteInicial as Record<string, unknown>) };
  const marketplaceOwned = isFreteMarketplaceOwned(
    frete.externalOptionIntegracao as string | null | undefined,
  );
  for (const key of FRETE_QUOTE_RESET_KEYS) delete frete[key];
  delete frete.pacotes;
  delete frete.rastreiosPacotes;
  if (marketplaceOwned) {
    for (const key of FRETE_SERVICO_KEYS) delete frete[key];
    delete frete.integracaoFreteOuterRef;
    delete frete.integracaoTargetOuterRef;
  } else {
    frete.externalOptionData = identidadeDoServico(frete.externalOptionData);
  }
  frete.estado = ESTADO_FRETE.iniciado;
  return frete;
}

/**
 * Build the pre-seeded create-form values for a "Duplicar pedido" (#370): the
 * origin pedido cloned with the {@link DUPLICAR_PEDIDO_STRIP_KEYS} removed and
 * re-parsed so schema defaults refill them (`estado` has no schema default, so
 * it is reset to `'iniciado'` explicitly — the duplicate restarts the flow,
 * same as the devolução integral seed), its `freteInicial` reset by
 * {@link resetFreteInicial} and its item lines cleaned of the origin's per-line
 * ids. Pagamentos and incidentes are subcollections, never read here, so they
 * are never cloned — legacy carried them over by omission (a bug, not intended
 * UX); the new app leaves them out per the #370 audit comment.
 *
 * `vendedorPedidoOuterRef` becomes the CURRENT logged-in user, not the
 * original seller — mirrors legacy. `numero` stays null; the create flow
 * (`createPedidoWithNumero`) mints a fresh one on save, same as any other new
 * pedido — the legacy `'COPIA <numero>'` convention doesn't fit here.
 *
 * Throws `PedidoConflictError(null)` when the origin no longer exists.
 */
export async function buildDuplicarPedidoSeed(
  port: PedidoDevolucaoDataPort,
  args: { originId: string; usuarioRef: string | null },
): Promise<{ values: Record<string, unknown>; originNumero: string | null }> {
  const origin = await port.getPedido(args.originId);
  if (origin === null) throw new PedidoConflictError(null);
  const originNumero = typeof origin.numero === 'string' ? origin.numero : null;

  const clone: Record<string, unknown> = { ...origin };
  for (const key of DUPLICAR_PEDIDO_STRIP_KEYS) delete clone[key];

  const values = pedidoSchema.parse({
    ...clone,
    itens: cloneItens(clone.itens),
    freteInicial: resetFreteInicial(clone.freteInicial),
    estado: ESTADO_PEDIDO.iniciado,
    numero: null,
    vendedorPedidoOuterRef: args.usuarioRef,
  }) as Record<string, unknown>;

  return { values, originNumero };
}
