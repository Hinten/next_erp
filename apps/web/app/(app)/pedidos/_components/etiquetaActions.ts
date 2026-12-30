'use client';

/**
 * Etiqueta row-action logic for the `/pedidos` list — port of the legacy
 * `emitirOuImprimirFrete` (`.old/lib/despacho/pages/emitirOuImprimirFrete.dart`),
 * which was a unified BUY-or-reprint action dispatched by carrier `tipo`.
 *
 * Supports Melhor Envio (buy/reprint), the generic label (motoboy/outros), the
 * marketplace fetch-label — Mercado Livre, Shopee (#1523) and Amazon (step
 * 15), each via its own marketplace client — and the Loja Integrada routing
 * action.
 * `etiquetaRowState` is the pure dispatch decision; `resolveEtiquetaCartInput`
 * lazily resolves the cart primitives from a pedido **doc** (not the form) for
 * the buy.
 */
import { type DocumentReference, type Firestore, getDocs } from 'firebase/firestore';
import {
  type AgenciaPadrao,
  ESTADO_NFE,
  type Endereco,
  type EstadoFrete,
  ESTADO_PEDIDO,
  ESTADOS_FRETE_MERCADORIA_FORA,
  type Filial,
  type IntFrete,
  type IntegracaoFrete,
  type Pedido,
  estimarDimensoes,
  freightCapsFor,
  isFreteJaPostado,
  pesoPedido,
  volumePadrao,
} from '@delfrance/schemas';
import type { CartInsertRequest } from '@delfrance/integrations-freight-br/http-client';

import { dereferenceOuterRef } from '@/lib/data/dereferenceOuterRef';
import { RegistroNaoConferidoError, lerDocConferido } from '@/lib/data/lerDocConferido';
import { nfeCollection } from '@/lib/data/nfeCollection';
import { descreverRecusaDimensoes } from '@/lib/produtos/dimensoesDoRascunho';
import { flattenItens } from './flattenItens';
import { type ClienteDestinoLike, buildPedidoCartPayload } from './tabs/frete/melhorEnvioCart';
import { rotuloDaLinha } from './tabs/frete/pesoPedido';
import {
  KitDimensoesRecusadasError,
  fetchMedidasDoPedido,
  produtoPesoIds,
} from './tabs/frete/produtoPeso';
import type { FreteInicialFormState } from './types';

/** Which etiqueta action the row offers. */
export type EtiquetaAction =
  | 'imprimir'
  | 'comprar'
  | 'fetch-label'
  | 'quote-first'
  /**
   * The pedido still names a ROUTER doc (Loja Integrada, master plan step 15):
   * the row routes it to a carrier first ("Definir transportadora" /
   * "Escolher transportadora…") and offers that carrier's action next time.
   */
  | 'rotear'
  | 'unsupported'
  | 'none';

export interface EtiquetaRowStateInput {
  /**
   * The DISPATCH tipo (`tipoDeDespacho`, #1523): a marketplace-owned frete
   * block's tipo, else the int_frete doc's — null while still resolving / no
   * integração. A Shopee pedido's block names it either way: one the importer
   * created since 2026-11-18 for a conta with an active int_frete doc also
   * carries that doc's ref (create-only), one created while its conta had none
   * (or, on staging only, one imported earlier) carries none, and a migrated
   * legacy one carries the legacy FreteShopee doc's ref — the provider reads
   * neither the ref nor the doc.
   */
  readonly tipo: IntegracaoFrete | null;
  readonly printLabelId: string | null;
  readonly externalOptionId: string | null;
  /**
   * The marketplace shipment id (`freteInicial.externalId`). NOT a dispatch
   * gate: a fetch-label tipo offers the action even without it — the provider
   * surfaces the missing-shipment support error, same rule as the checkout.
   */
  readonly externalId: string | null;
  readonly estado: EstadoFrete | undefined;
}

export interface EtiquetaRowStateResult {
  readonly action: EtiquetaAction;
  /** True when the frete is already posted → re-emit/reprint needs a confirm. */
  readonly needsPostedConfirm: boolean;
}

/**
 * Pure dispatch: given the resolved carrier tipo + the persisted frete fields,
 * decide which action the row offers. Driven by `FREIGHT_TIPO_CAPS` rather than a
 * hard-coded carrier check — a bought, printable label → reprint; a generic-label
 * tipo (motoboy/outros) → the on-demand generic PDF, available whenever frete is
 * configured (no buy step, so NOT gated on `printLabelId`); a fetch-label tipo
 * (Mercado Livre, Shopee, Amazon) → fetch + print via the marketplace client; a
 * selected quote on a buyable tipo → buy; a quotable tipo with neither →
 * quote-first; a router tipo (`labelMode: 'roteado'`) → rotear; anything else →
 * unsupported. The other marketplace (Magalu) sets no `can*` flag, so it still
 * resolves to `'unsupported'` (its fetch flow is not ported yet).
 *
 * ⚠️ A router sets no `can*` either, so its branch comes after every
 * capability check and before the `'unsupported'` fallback: it never shadows a
 * capability, and a pedido routed to Melhor Envio answers by the TARGET's caps
 * (`tipo` is then the target's, read from the doc its ref names).
 *
 * ⚠️ Shopee and Amazon are NOT printable: `canPrint` is tested BEFORE
 * `canFetchLabel` here, so a `canPrint` on their rows would route a
 * `printLabelId` to Melhor Envio's reprint (#1523, R-p).
 */
export function etiquetaRowState(input: EtiquetaRowStateInput): EtiquetaRowStateResult {
  const { tipo, printLabelId, externalOptionId, estado } = input;
  const needsPostedConfirm = estado != null && isFreteJaPostado(estado);

  if (tipo == null) return { action: 'none', needsPostedConfirm };
  // `tipo` is read unparsed from Firestore — `freightCapsFor` tolerates an
  // unknown/legacy value (→ unsupported) instead of throwing on a missing row.
  const caps = freightCapsFor(tipo);
  if (caps.canPrint && (caps.labelMode === 'generic' || printLabelId != null)) {
    return { action: 'imprimir', needsPostedConfirm };
  }
  // Deliberately NOT gated on `externalId` — the provider surfaces the legacy
  // support error for a missing shipment id, same rule as the checkout.
  if (caps.canFetchLabel) return { action: 'fetch-label', needsPostedConfirm };
  if (caps.canBuy && externalOptionId != null) return { action: 'comprar', needsPostedConfirm };
  if (caps.canQuote) return { action: 'quote-first', needsPostedConfirm };
  if (caps.labelMode === 'roteado') return { action: 'rotear', needsPostedConfirm };
  return { action: 'unsupported', needsPostedConfirm };
}

/**
 * Whether the row of a pedido that already HOLDS a bought label also offers
 * buying another one ("Comprar nova etiqueta…"). It is offered whenever the
 * goods are still here, not only on a `cancelado` freight: Melhor Envio sends no
 * event for an expired label, and a label whose payment failed leaves the
 * freight untouched. The window then asks Melhor Envio what the label really is.
 */
export function podeComprarNovaEtiqueta(
  tipo: IntegracaoFrete | null,
  pedido: Pick<Pedido, 'estado' | 'freteInicial'>,
): boolean {
  const frete = pedido.freteInicial;
  return (
    tipo != null &&
    freightCapsFor(tipo).canBuy &&
    frete?.printLabelId != null &&
    frete.externalOptionId != null &&
    pedido.estado !== ESTADO_PEDIDO.cancelado &&
    !ESTADOS_FRETE_MERCADORIA_FORA.has(frete.estado)
  );
}

/**
 * Direction mismatch between the pedido and its frete — legacy port of the
 * `emitirOuImprimirFrete` pre-print confirm: printing a reverse label on a
 * saída (or a non-reverse one on an entrada) is usually a mistake, so the row
 * action asks before printing. `null` = directions agree, print freely.
 */
export type EtiquetaMismatch = 'saida-reversa' | 'entrada-nao-reversa' | null;

/**
 * Pure predicate. Nullish tolerant with the wire defaults (`ehReverso` → false,
 * `ehSaida` → true): a mismatch is exactly when the resolved flags are EQUAL —
 * a saída ships loja → cliente (não reverso), an entrada cliente → loja
 * (reverso), so agreement means `ehReverso === !ehSaida`.
 */
export function etiquetaMismatch(
  ehReverso: boolean | null | undefined,
  ehSaida: boolean | null | undefined,
): EtiquetaMismatch {
  const reverso = ehReverso ?? false;
  const saida = ehSaida ?? true;
  if (reverso !== saida) return null;
  return saida ? 'saida-reversa' : 'entrada-nao-reversa';
}

export type ResolveEtiquetaCartResult =
  | {
      readonly ok: true;
      readonly payload: CartInsertRequest;
      readonly intFreteId: string;
      /**
       * The shipment's sender location (`payload.from` — post reverse-swap, so
       * it matches where `ensureCartAgency` would look) — feeds the buy modal's
       * agency picker query. Empty address parts come through as null.
       */
      readonly remetente: { readonly estado: string | null; readonly cidade: string | null };
      /** The customer posts this package, not the store. */
      readonly reverso: boolean;
      /**
       * The integração's default agency per carrier. Always empty on a reverse
       * shipment: the store's agency says nothing about where the CUSTOMER posts.
       */
      readonly agenciasPadrao: readonly AgenciaPadrao[];
    }
  | { readonly ok: false; readonly error: string };

/** `null`: no ref, or the server confirmed that its document does not exist. */
async function readDoc<T>(db: Firestore, ref: unknown): Promise<T | null> {
  const docRef = dereferenceOuterRef(db, ref) as DocumentReference<T> | null;
  return docRef && lerDocConferido(docRef);
}

/**
 * The pedido's authorized NF-e access key (modelo 55) for the ME invoice, or
 * null. Reads `pedidos/{id}/nfev4` and picks the latest aprovada / EPEC-aprovada
 * doc carrying a chave. Lazy — called only when a buy is triggered.
 */
export async function resolveNfeChave(db: Firestore, pedidoId: string): Promise<string | null> {
  const snap = await getDocs(nfeCollection.ref(db, { pedidoId }));
  const authorized = snap.docs
    .map((d) => d.data())
    .filter(
      (n) =>
        (n.estado === ESTADO_NFE.aprovada || n.estado === ESTADO_NFE.epecAprovado) &&
        n.chave != null,
    )
    .sort((a, b) => (b.ultima_modificacao ?? 0) - (a.ultima_modificacao ?? 0));
  return authorized[0]?.chave ?? null;
}

/**
 * The volumes the cart is bought with: the pedido's stored ones, or — when it stores none — the
 * ONE default Volume the Frete tab seeds (`pesoPedido` + `estimarDimensoes` + `volumePadrao`,
 * `@delfrance/schemas`), built for THIS payload only and never written. A paid pedido is
 * edit-locked, and a marketplace order imported before its importer seeded a volume holds none:
 * without this the label would be bought for Melhor Envio's fabricated 20×20×20 cm / 1 kg box
 * (`buildCartItem`'s empty-list default). A produto read failure rejects — the modal shows it —
 * rather than quietly pricing the 1 kg-per-unit fallback. A KIT line weighs and boxes as its
 * components do (#2358, computed by the loader); a kit that cannot be computed rejects with
 * {@link KitDimensoesRecusadasError}, and a kit whose components carry no box at all rejects with
 * {@link KitsSemCaixaError} — both of which {@link resolveEtiquetaCartInput} turns into a message.
 *
 * ⚠️ Why a boxless kit REFUSES here while the Frete tab only WARNS (#2358 owner decision 1): the
 * tab's default package is an editable proposal the operator sees beside the warning, while this
 * Volume exists only inside the payload of a PAID purchase — the buy modal shows nothing but an
 * error, so "use the standard package and warn" would be a silent standard-package label.
 */
export async function volumesDoCarrinho(
  db: Firestore,
  frete: NonNullable<Pedido['freteInicial']>,
  itens: ReturnType<typeof flattenItens>,
): Promise<NonNullable<Pedido['freteInicial']>['volumes']> {
  if (frete.volumes != null && frete.volumes.length > 0) return frete.volumes;
  const ids = produtoPesoIds(itens.map((i) => i.produtoUid));
  if (ids.length === 0) return [volumePadrao(pesoPedido(itens, {}), estimarDimensoes(itens, {}))];
  const { medidas, recusas, kitsSemCaixa } = await fetchMedidasDoPedido(db, ids);
  if (Object.keys(recusas).length > 0) throw new KitDimensoesRecusadasError(recusas);
  if (kitsSemCaixa.length > 0) throw new KitsSemCaixaError(kitsSemCaixa);
  return [volumePadrao(pesoPedido(itens, medidas), estimarDimensoes(itens, medidas))];
}

/**
 * Thrown by {@link volumesDoCarrinho} when a kit line's weight computed but none of its
 * components has the three measurements (#2358) — so the only box on offer would be the standard
 * package, which a label must never be bought with in silence.
 */
export class KitsSemCaixaError extends Error {
  constructor(readonly ids: readonly string[]) {
    super(`Kits sem caixa calculável: ${ids.join(', ')}`);
    this.name = 'KitsSemCaixaError';
  }
}

/** The operator's sentence for {@link KitsSemCaixaError}: each kit named by its pedido line. */
export function mensagemKitsSemCaixa(
  err: KitsSemCaixaError,
  itens: ReturnType<typeof flattenItens>,
): string {
  const kits = err.ids.map((id) => rotuloDaLinha(itens, id)).join(', ');
  return `Caixa do kit não calculada — ${kits}: nenhum componente tem altura, largura e profundidade cadastradas, e a etiqueta seria comprada com o pacote padrão. Cadastre as medidas nos componentes (aba Kit) ou informe os volumes na aba Frete antes de comprar a etiqueta.`;
}

/**
 * The operator's sentence for kits whose weight could not be computed (#2358: a cycle, nesting
 * too deep, a component that could not be read): each kit named by its pedido line, and why.
 */
export function mensagemKitsRecusados(
  err: KitDimensoesRecusadasError,
  itens: ReturnType<typeof flattenItens>,
): string {
  const kits = Object.entries(err.recusas).map(
    ([id, recusa]) => `${rotuloDaLinha(itens, id)}: ${descreverRecusaDimensoes(recusa)}`,
  );
  return `Peso do kit não calculado — ${kits.join(' ')} Corrija o kit antes de comprar a etiqueta.`;
}

/**
 * {@link volumesDoCarrinho}, with a refused kit as a result instead of a rejection. Any other
 * failure (a produto read error) still rejects, as before.
 */
async function volumesOuRecusa(
  db: Firestore,
  frete: NonNullable<Pedido['freteInicial']>,
  itens: ReturnType<typeof flattenItens>,
): Promise<
  | { readonly ok: true; readonly volumes: NonNullable<Pedido['freteInicial']>['volumes'] }
  | { readonly ok: false; readonly error: string }
> {
  try {
    return { ok: true, volumes: await volumesDoCarrinho(db, frete, itens) };
  } catch (err) {
    if (err instanceof KitDimensoesRecusadasError) {
      return { ok: false, error: mensagemKitsRecusados(err, itens) };
    }
    if (err instanceof KitsSemCaixaError) {
      return { ok: false, error: mensagemKitsSemCaixa(err, itens) };
    }
    throw err;
  }
}

/**
 * Resolve the Melhor Envio cart payload from a pedido **doc** (the list row
 * has no form). Lazy — call it only when the buy is actually triggered, so the
 * list never fans out these reads. Returns a discriminated result so the caller
 * surfaces a clear message instead of a thrown error — a document that was not found, and that
 * the server did not confirm as gone, included: it is never called "não encontrada".
 */
export async function resolveEtiquetaCartInput(
  db: Firestore,
  pedido: Pedido,
  pedidoId: string,
): Promise<ResolveEtiquetaCartResult> {
  try {
    return await montarCartInput(db, pedido, pedidoId);
  } catch (err) {
    if (err instanceof RegistroNaoConferidoError) return { ok: false, error: err.message };
    throw err;
  }
}

async function montarCartInput(
  db: Firestore,
  pedido: Pedido,
  pedidoId: string,
): Promise<ResolveEtiquetaCartResult> {
  const frete = pedido.freteInicial;
  if (!frete) return { ok: false, error: 'Pedido sem frete.' };

  const integracaoRef = dereferenceOuterRef(db, frete.integracaoFreteOuterRef);
  if (!integracaoRef) return { ok: false, error: 'Integração de frete não encontrada.' };
  const integracao = await readDoc<IntFrete>(db, frete.integracaoFreteOuterRef);
  if (!integracao) return { ok: false, error: 'Integração de frete não encontrada.' };
  if (!integracao.enderecoDeOrigem) {
    return { ok: false, error: 'Configure o endereço de origem da integração de frete.' };
  }

  const filial = await readDoc<Filial>(db, integracao.filialIntegracaoFreteOuterRef);
  if (!filial) return { ok: false, error: 'Filial da integração de frete não encontrada.' };

  const enderecoDestino = await readDoc<Endereco>(db, frete.enderecoFreteOuterReference);
  if (!enderecoDestino) return { ok: false, error: 'Pedido sem endereço de entrega.' };

  // Independent reads — the cliente fallback, the NF-e chave and (only when the pedido stores no
  // volume) the produto measures, in parallel.
  const itens = flattenItens(pedido.itens);
  const [clienteDestino, invoiceKey, volumesResolvidos] = await Promise.all([
    readDoc<ClienteDestinoLike>(db, pedido.clientePedidoOuterRef),
    resolveNfeChave(db, pedidoId),
    volumesOuRecusa(db, frete, itens),
  ]);
  // The carrier needs a recipient. A pedido quoted without a cliente has a real
  // address, so the "sem endereço" refusal above does not stop it.
  if (!clienteDestino && !enderecoDestino.nome?.trim()) {
    return { ok: false, error: 'Informe o cliente do pedido antes de comprar a etiqueta.' };
  }
  // A kit whose weight cannot be computed: say which and why — the modal shows only `error`, so a
  // rejection here would disable the buy with no message at all.
  if (!volumesResolvidos.ok) return volumesResolvidos;
  const { volumes } = volumesResolvidos;

  const payload = buildPedidoCartPayload({
    // `FreteDoPedido` (wire) is structurally what the mapper reads off
    // `FreteInicialFormState`.
    frete: { ...frete, volumes } as unknown as FreteInicialFormState,
    enderecoOrigem: integracao.enderecoDeOrigem,
    filial,
    enderecoDestino,
    clienteDestino,
    itens,
    pedidoNumero: pedido.numero,
    invoiceKey,
  });

  // `from` is passthrough on `CartInsertRequest`; read it back off the built
  // payload (not the integração) so a reverse shipment reports the recipient
  // side — the same address `ensureCartAgency` queries agencies against.
  const from = (payload as { from?: { state_abbr?: string; city?: string } }).from;
  const remetente = {
    estado: from?.state_abbr?.trim() || null,
    cidade: from?.city?.trim() || null,
  };

  const reverso = frete.ehReverso ?? false;
  return {
    ok: true,
    payload,
    intFreteId: integracaoRef.id,
    remetente,
    reverso,
    agenciasPadrao: reverso ? [] : (integracao.agenciasPadrao ?? []),
  };
}
