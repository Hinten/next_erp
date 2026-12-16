/**
 * The ONE Firestore write of the Shopee order import (#1513, step 5, plan
 * W2/W3/W6/W9) — create-or-update, in a single `db.runTransaction`.
 *
 * ## Why ONE transaction, where Mercado Livre needs four
 *
 * ML's data comes from four resources with four clocks, and its split also
 * serves the pack fan-out (N orders → 1 pedido). Shopee's comes from ONE
 * `get_order_detail` with ONE clock, and `consolidaPacote: 'nao'` means one
 * order → one pedido. Four transactions here would open four windows in which
 * halves of the same payload disagree, plus three more watermark comparisons
 * that can only ever disagree with the first.
 *
 * The consequence the caller must honour: `findOrCreateCliente` owns a separate
 * identity-index transaction, so the cliente and the endereço are resolved
 * BEFORE this call and only their outer-refs ride the single pedido write, as
 * fill-once fields re-checked against this transaction's own snapshot.
 *
 * ## The race class — **C**, and the honest reason
 *
 * The WHOLE mapped body is built outside the callback and re-applied verbatim on
 * an OCC retry. That is class B by the inventory's own definition, widened by
 * two network calls (`get_order_detail` + `get_escrow_detail`). ML's own
 * `orderPedidoTx.ts` is filed A because it maps INSIDE the callback; this one
 * deliberately does not, so a retry cannot re-run a mapper over a payload that
 * no longer matches the clock it was fetched with.
 *
 * The named guard, ADR 0011 tier 2, in **microseconds**:
 *
 *  - re-read the pedido with the callback's own `tx.get`;
 *  - compare the stored `lastMarketplaceUpdate` — read through `coerceToMicros`,
 *    because the legacy corpus holds ms ints and ISO strings — against the
 *    incoming watermark;
 *  - DROP with the named outcome `ignorado-obsoleto` when strictly older;
 *  - re-derive EVERY written value from that same snapshot: the estado through
 *    `estadoShopeeAplicavel`, the `hasUserInteraction` freeze, the fill-once
 *    refs (the delivery address among them), the item merge and the freight
 *    merge.
 *
 * The conta's `int_frete` ref is looked up BEFORE this transaction (an uncached
 * query in `importarPedido.ts`) and rides the mapped freight block, so only a
 * CREATE writes it; an update keeps whatever is stored.
 *
 * ⚠️ **The unit IS the guard.** `get_order_detail.update_time` is SECONDS and is
 * converted ONCE, by `microsDeSegundosShopee`. Never by `coerceToMicros`, which
 * classifies by magnitude and reads `1.78e9` as MILLISECONDS — 1970, and a
 * comparison that answers "older" for ever (ADR 0011: a cross-unit comparison is
 * a guard that never fires).
 *
 * ⚠️ **Accept is `>=`, not `>`**, for two independent reasons: ML's convergence
 * argument (a crash between the accepted write and a later step leaves the
 * watermark already at this payload's value, and `>` could then never converge),
 * and Shopee's 1-second resolution (`UNPAID → PENDING → READY_TO_SHIP` inside
 * one second share one stamp, so `>` would drop the last two for ever).
 * Re-mapping an EQUAL stamp is safe because the mapper is pure over the wire
 * payload: a replay is byte-identical, every comparison below answers "same",
 * the patch comes out EMPTY and nothing is written (`ignorado-sem-mudanca`).
 *
 * ⚠️ The absent-document branch is `tx.create`, never `tx.set`. OCC turns a
 * concurrent create into an abort-and-retry that falls through to the update
 * path, and if the engine ever failed to detect it, `create` fails loudly
 * instead of clobbering the winner.
 *
 * ⚠️ This module moves NO stock. `onPedidoEstoqueSync` owns that and reacts to
 * the `estado` this transaction writes.
 */
import type { Firestore, Transaction } from 'firebase-admin/firestore';
import { coerceToMicros } from '@delfrance/core/datetime';
import { pedidoCollection } from '@delfrance/data/admin/collections';
import {
  CAPTURA_COMPRADOR_ESTADO,
  ESTADO_PEDIDO,
  flattenPedidoItens,
  freteDoPedidoSchema,
  type CapturaComprador,
  type EstadoPedido,
  type FreteDoPedido,
  type ItemDoPedido,
  type MarketplacePedido,
  type NotaShopee,
  type Pedido,
  type Volume,
} from '@delfrance/schemas';

import { validationPaths } from '../core/validationIssues';
import { adotarLinhaLegada, linhaLegadaCorrespondente } from './linhasLegadas';
import { mesclarFreteInicialShopee } from './orderFreteMapping';
import { maiorUs, vazio, type PedidoMapeadoShopee } from './orderMapping';
import {
  ALVO_ESTADO_SHOPEE,
  PREFIXO_ERRO_SHOPEE,
  estadoShopeeAplicavel,
  type MotivoEstadoShopee,
} from './orderStatusMaps';

/* -------------------------------------------------------------------------- */
/*                                  outcomes                                   */
/* -------------------------------------------------------------------------- */

export type AcaoPedidoShopee =
  | 'criado'
  | 'atualizado'
  /** The stored watermark is NEWER: this payload is a stale redelivery. */
  | 'ignorado-obsoleto'
  /** Accepted, re-mapped, and nothing came out different. */
  | 'ignorado-sem-mudanca';

/** Which of the four field groups actually reached the document. */
export type GrupoAplicadoShopee = 'estado' | 'watermark' | 'sempre' | 'dados' | 'preencher-uma-vez';

export interface ResultadoPedidoShopee {
  readonly pedidoId: string;
  readonly acao: AcaoPedidoShopee;
  /** The estado this write stored, or `null` when none was written. */
  readonly estadoEscrito: EstadoPedido | null;
  /** Why no estado was written, or `null` when one was. */
  readonly motivoEstado: MotivoEstadoShopee | null;
  /** A terminal estado was left. Logged loudly; see `estadoShopeeAplicavel`. */
  readonly estadoRessuscitado: boolean;
  /** The watermark now STORED — the accepted one, or the stored one on a drop. */
  readonly watermarkUs: number;
  readonly gruposAplicados: readonly GrupoAplicadoShopee[];
  /**
   * The pedido's `itens` as this transaction LEFT them — what it found, plus
   * its own line merge on `atualizado` (`null` on a create) — handed to the
   * incidente writer so a line already stored WITH a produto, whoever bound it,
   * raises nothing. ⚠️ After the merge, not before: an ADOPTED legacy line
   * keeps its legacy `produtoUid` but only gains its `ensureUniqueId` here, so
   * the found snapshot would raise a false "não vinculado" for a bound line
   * (`linhasLegadas.ts`).
   */
  readonly itensGravados: Pedido['itens'] | null;
}

export interface SalvarPedidoShopeeArgs {
  /** `makePedidoIdShopee(contaId, orderSn)` — computed by the caller. */
  readonly pedidoId: string;
  readonly mapeado: PedidoMapeadoShopee;
  /** The order clock, µs. Compared with `>=` against the stored one. */
  readonly watermarkUs: number;
  /** The importer's ONE clock read, µs. Never a clock read in here. */
  readonly nowUs: number;
}

/* -------------------------------------------------------------------------- */
/*                          explicit, typed comparisons                        */
/* -------------------------------------------------------------------------- */

/**
 * ⚠️ Every comparison below is FIELD BY FIELD and STRICT, deliberately — there
 * is no generic deep-equal in this module.
 *
 * A generic fold is the #1372 shape: it decides which edits count as "no change"
 * and therefore which ones are silently never written, and its SCOPE is what
 * goes wrong (that one folded `value_name` to a number, so `'90,5'` ≡ `'90,50'`
 * and real edits reached neither the provider nor Firestore, behind a 200).
 * Writing the fields out means a new field is a compile-time decision rather
 * than something a generic structural comparison quietly absorbs, and every one
 * of these is pinned with an equal pair AND a near-miss in
 * `orderPedidoTx.test.ts`.
 *
 * (⚠️ Naming the shared helper here — even in prose — would pull this file into
 * `equivalence-fold-inventory`'s scope, which greps raw TEXT. It matches the
 * SHARED helpers only, and a hand-rolled strict `===` is invisible to it by
 * design; the doctrine still binds, and the tests are how it is honoured.)
 */
function mesmasStrings(a: readonly string[] | null, b: readonly string[] | null): boolean {
  if (a == null || b == null) return a === b;
  return a.length === b.length && a.every((v, i) => v === b[i]);
}

function mesmaNota(a: NotaShopee | null, b: NotaShopee | null): boolean {
  if (a == null || b == null) return a === b;
  if ('erro' in a || 'erro' in b) return 'erro' in a && 'erro' in b && a.erro === b.erro;
  return (
    a.vProd === b.vProd &&
    a.vDesc === b.vDesc &&
    a.vFrete === b.vFrete &&
    a.vOutro === b.vOutro &&
    a.vNF === b.vNF &&
    a.itens.length === b.itens.length &&
    a.itens.every((item, i) => {
      const outro = b.itens[i]!;
      return (
        item.id === outro.id &&
        item.quantidade === outro.quantidade &&
        item.unitario === outro.unitario
      );
    })
  );
}

function mesmoMarketplace(
  armazenado: MarketplacePedido | null | undefined,
  novo: MarketplacePedido,
): boolean {
  if (armazenado == null) return false;
  return (
    armazenado.tipo === novo.tipo &&
    armazenado.status === novo.status &&
    armazenado.statusEm === novo.statusEm &&
    mesmasStrings(armazenado.pendingTerms ?? null, novo.pendingTerms ?? null) &&
    armazenado.completedScenario === novo.completedScenario &&
    armazenado.cancelReason === novo.cancelReason &&
    armazenado.cancelBy === novo.cancelBy
  );
}

function mesmosVolumes(a: readonly Volume[] | null, b: readonly Volume[] | null): boolean {
  if (a == null || b == null) return a === b;
  if (a.length !== b.length) return false;
  return a.every((v, i) => {
    const o = b[i]!;
    return (
      v.quantidade === o.quantidade &&
      v.especie === o.especie &&
      v.marca === o.marca &&
      v.numero === o.numero &&
      v.pesoBruto === o.pesoBruto &&
      v.pesoLiquido === o.pesoLiquido &&
      mesmasDimensoes(v.dimensoes, o.dimensoes) &&
      mesmasStrings(v.lacres ?? null, o.lacres ?? null)
    );
  });
}

function mesmasDimensoes(a: Volume['dimensoes'], b: Volume['dimensoes']): boolean {
  if (a == null || b == null) return a === b;
  return a.altura === b.altura && a.largura === b.largura && a.comprimento === b.comprimento;
}

/**
 * Did the freight merge change anything?
 *
 * ⚠️ It compares ONLY the SEVEN fields `mesclarFreteInicialShopee` can refresh —
 * which is sound BECAUSE that is the exact set the merge writes: everything else
 * is copied from `existente` by the spread and cannot differ. An eighth
 * refreshed field must be added in both places, and `orderFreteMapping.test.ts`
 * pins the set against the merge itself.
 *
 * ⚠️ The two refs a CREATE writes from the mapped block are not in that set, and
 * that is a decision, not a gap. `integracaoFreteOuterRef` (the conta's
 * `int_frete` doc): only NEW pedidos get it (Lucas, 2026-11-18, reversing step
 * 20's "no pedido this app imports points at it"), so the spread KEEPS a stored
 * ref or a stored `null`. `enderecoFreteOuterReference`: written by the
 * fill-once arm below, only in the transaction that FIRST fills
 * `enderecoFiscalOuterRef` — a write this comparison never has to see, because
 * the fiscal fill already makes the patch non-empty.
 *
 * ⚠️ It is therefore BLIND to everything step 7 (#1515) owns — `estado`,
 * `codRastreio`, `prazoDespacho`, `externalOptionId`'s package fold and the
 * whole `pacotes` diary. A `ignorado-sem-mudanca` here says nothing at all
 * about the shipment, which is why `importarPedido.ts` runs the freight
 * transaction on that outcome too.
 */
function mesmoFrete(armazenado: FreteDoPedido | null | undefined, novo: FreteDoPedido): boolean {
  if (armazenado == null) return false;
  return (
    armazenado.externalId === novo.externalId &&
    armazenado.externalOptionId === novo.externalOptionId &&
    armazenado.valorCobrado === novo.valorCobrado &&
    armazenado.custoCalculado === novo.custoCalculado &&
    armazenado.dataPrevisaoEntrega === novo.dataPrevisaoEntrega &&
    armazenado.ultimaModificacao === novo.ultimaModificacao &&
    mesmosVolumes(armazenado.volumes ?? null, novo.volumes ?? null)
  );
}

/** The item fields Shopee owns — the ones a re-read could disagree on. */
const CAMPOS_ITEM_DA_SHOPEE = [
  'quantidade',
  'precoDeVenda',
  'descontoUnitario',
  'nomeDeVenda',
  'sku',
] as const satisfies ReadonlyArray<keyof ItemDoPedido>;

/**
 * {@link CAMPOS_ITEM_DA_SHOPEE} minus the line's MONEY — what a delivery with
 * PROVISIONAL money (`dados.dinheiroProvisorio`: a paid order whose escrow did
 * not answer) may still refresh. The quantity stays: both readings take it from
 * the detail. Also all the doubled-lines repair (`reparoLinhasLegadas.ts`) takes
 * from a stored copy, whose money may have been provisional: nothing stored
 * says which.
 */
export const CAMPOS_ITEM_SEM_DINHEIRO = CAMPOS_ITEM_DA_SHOPEE.filter(
  (c) => c !== 'precoDeVenda' && c !== 'descontoUnitario',
);

/**
 * Refresh the fields Shopee owns on a line we already stored, and report it.
 *
 * ⚠️ **The LINE SET is append-only; the MONEY on a line is not.** `ensureUniqueId`
 * is `sha256(order_sn, mktplaceId, index)` and carries no price and no quantity,
 * so a re-priced line collides with itself. Mercado Livre answers that by
 * dropping the second reading entirely, and its reason does not transfer: ML
 * prices a line from ONE always-present document (`order_items[].unit_price`),
 * whereas here the authority is the ESCROW — the only carrier of the buyer-side
 * offsets (vouchers, coins) and of a bundle line's real money — and it is
 * routinely absent on the first delivery (an unpaid order has none; a contained
 * escrow failure or a refused kit parse produce the same). A first import
 * therefore stores a provisional detail-or-zero price, and dropping the
 * refinement would freeze it for ever WHILE the same `tx.update` refreshes
 * `valorCobrado` and `descontoTotal` from the money model (`dinheiroShopee.ts`,
 * which reads the escrow) — a pedido whose header and lines contradict
 * each other permanently, behind one `console.warn`. Since `pedidoTotal` derives
 * the sale value from the LINES, that disagreement is what the revenue report
 * and the NF-e read.
 *
 * ⚠️ The refinement runs ONE way. A paid delivery whose escrow did not answer
 * (`dados.dinheiroProvisorio`) re-takes {@link CAMPOS_ITEM_SEM_DINHEIRO} only:
 * its detail-priced lines are not net of the vouchers, and re-taking them would
 * undo money an earlier delivery had closed (the pagamentos freeze alike, in
 * `pagamentoTx.ts`).
 *
 * So the identity fields stay untouched — `produtoUid` (an operator's hand-made
 * binding), `ordem`, `ensureUniqueId`, `custo`, `imposto`, `timestamp` — and
 * only `campos` is re-taken from the fresh payload. Nothing
 * is ever REMOVED: a partially cancelled line still keeps its row, and the
 * `console.warn` still records every refresh, which is what turns the assumption
 * into data.
 *
 * Ids, field NAMES and numbers only — never a `nomeDeVenda` on the diverging
 * side, which would put a product title in a log for no gain.
 *
 * @returns the SAME object when nothing Shopee owns changed, so the caller can
 * use identity to decide whether the patch has to be written at all.
 */
function refrescarLinhaDaShopee(
  orderSn: string,
  armazenado: ItemDoPedido,
  recebido: ItemDoPedido,
  campos: ReadonlyArray<(typeof CAMPOS_ITEM_DA_SHOPEE)[number]>,
): ItemDoPedido {
  const divergentes = campos.filter((c) => armazenado[c] !== recebido[c]);
  if (divergentes.length === 0) return armazenado;
  console.warn('[shopee/pedidos] linha já importada mudou no payload atual — campos atualizados', {
    orderSn,
    ensureUniqueId: recebido.ensureUniqueId,
    campos: divergentes,
  });
  const atualizado: ItemDoPedido = { ...armazenado };
  for (const campo of divergentes) {
    (atualizado as Record<string, unknown>)[campo] = recebido[campo];
  }
  return atualizado;
}

/** `Record<produtoUid | 'NONE', ItemDoPedido[]>` + its `itensIds` projection. */
function agruparItens(itens: readonly ItemDoPedido[]): {
  itens: Pedido['itens'];
  itensIds: string[];
} {
  const registro: Pedido['itens'] = {};
  for (const item of itens) {
    const chave = item.produtoUid ?? 'NONE';
    (registro[chave] ??= []).push(item);
  }
  return { itens: registro, itensIds: Object.keys(registro) };
}

/**
 * The capture diary as stored, read tolerantly.
 *
 * ⚠️ A DIARY, never a GUARD — nothing here decides whether a capture is
 * ATTEMPTED. `resolverComprador` re-derives that from the fresh wire payload on
 * every delivery and never reads this block, so a stored verdict can never stop
 * a later unmasked delivery from linking the cliente.
 *
 * What IS read back is `tentativas` (a counter) and the stored `estado`, which
 * LATCHES in both directions — the record has to stay true about the pedido, not
 * merely about the last delivery:
 *
 * - `expirado` — the window closed with nothing captured, so a later delivery
 *   must not reopen it as `pendente` and invite an operator to wait for
 *   something that will never arrive;
 * - `capturado` — the buyer WAS captured, so a later masked delivery (every
 *   `SHIPPED`/`COMPLETED` one, by construction) must not restate it as
 *   `expirado`, whose own vocabulary says "with no capture".
 *
 * ⚠️ `capturado` OUTRANKS `expirado`, so a delivery that really captures also
 * lifts a stored `expirado` — otherwise a pedido masked out of the window on its
 * first delivery and unmasked on a later one would end up with a linked cliente
 * and a diary saying nothing was ever captured, which is the same falsehood in
 * the other direction.
 */
function capturaArmazenada(raw: Record<string, unknown>): Partial<CapturaComprador> | null {
  const bruto = raw.capturaComprador;
  return typeof bruto === 'object' && bruto !== null ? (bruto as Partial<CapturaComprador>) : null;
}

/**
 * The estado a CREATE opens with.
 *
 * `{ tipo: 'manter' }` (`TO_RETURN`) has nothing to keep when the document does
 * not exist, so it seeds `pago`: the rung every returning order passed through,
 * since Shopee only returns what was delivered. `marketplace.status` carries the
 * truth. Refusing to create instead would leave a backfill-discovered returning
 * order with no pedido at all.
 */
function estadoDeCriacao(mapeado: PedidoMapeadoShopee): EstadoPedido {
  const { alvo } = mapeado;
  if (alvo.tipo === ALVO_ESTADO_SHOPEE.estado) return alvo.estado;
  if (alvo.tipo === ALVO_ESTADO_SHOPEE.erro) return ESTADO_PEDIDO.error;
  return ESTADO_PEDIDO.pago;
}

/* -------------------------------------------------------------------------- */
/*                               the transaction                               */
/* -------------------------------------------------------------------------- */

export async function salvarPedidoShopee(
  db: Firestore,
  args: SalvarPedidoShopeeArgs,
): Promise<ResultadoPedidoShopee> {
  const { pedidoId, mapeado, watermarkUs, nowUs } = args;
  const orderSn = mapeado.numero;

  return db.runTransaction(async (tx: Transaction) => {
    /* ------------------------------- READ (one) ------------------------------ */
    const ref = pedidoCollection.docRef(db, {}, pedidoId);
    const snap = await tx.get(ref);

    /* --------------------------------- CREATE -------------------------------- */
    if (!snap.exists) {
      const estado = estadoDeCriacao(mapeado);
      const { itens, itensIds } = agruparItens(mapeado.dados.itens);
      const corpo = {
        ehSaida: mapeado.criacao.ehSaida,
        estado,
        numero: mapeado.preencherUmaVez.numero,
        integracaoPedidoOuterRef: mapeado.preencherUmaVez.integracaoPedidoOuterRef,
        listaDePrecosOuterRef: mapeado.preencherUmaVez.listaDePrecosOuterRef,
        operacaoPedidoOuterRef: mapeado.preencherUmaVez.operacaoPedidoOuterRef,
        clientePedidoOuterRef: mapeado.preencherUmaVez.clientePedidoOuterRef,
        enderecoFiscalOuterRef: mapeado.preencherUmaVez.enderecoFiscalOuterRef,
        itens,
        itensIds,
        freteInicial: mapeado.dados.freteInicial,
        valorCobrado: mapeado.dados.valorCobrado,
        descontoTotal: mapeado.dados.descontoTotal,
        ...(mapeado.dados.notaShopee != null ? { notaShopee: mapeado.dados.notaShopee } : {}),
        observacoesInternas: mapeado.dados.observacoesInternas,
        bloquearEmissaoNFe: mapeado.criacao.bloquearEmissaoNFe,
        marketplace: mapeado.sempre.marketplace,
        capturaComprador: {
          // ⚠️ Named field by field, never spread: `camposRecusadosExtra` is a
          // MAPPER field the latch reads and the schema does not declare, and a
          // spread would store it.
          estado: mapeado.sempre.capturaComprador.estado,
          statusObservado: mapeado.sempre.capturaComprador.statusObservado,
          camposRecusados: [...mapeado.sempre.capturaComprador.camposRecusados],
          em: nowUs,
          tentativas: 1,
        },
        error: mapeado.sempre.erro.tipo === 'definir' ? mapeado.sempre.erro.mensagem : null,
        // ⚠️ The wall clock is the fallback, not a fabricated zero: Shopee
        // zero-fills `create_time` on some orders and a pedido with no
        // `timestamp` sorts to the bottom of `/pedidos` for ever (the list orders
        // by `timestamp desc`). "When we first saw it" is the honest answer.
        timestamp: mapeado.preencherUmaVez.timestamp ?? nowUs,
        ultimaModificacao: nowUs,
        lastMarketplaceUpdate: watermarkUs,
      };
      // `tx.create`, never `tx.set` — see the module header.
      tx.create(ref, pedidoCollection.parse(corpo));
      return {
        pedidoId,
        acao: 'criado',
        estadoEscrito: estado,
        motivoEstado: null,
        estadoRessuscitado: false,
        watermarkUs,
        gruposAplicados: ['estado', 'watermark', 'sempre', 'dados', 'preencher-uma-vez'],
        itensGravados: null,
      } satisfies ResultadoPedidoShopee;
    }

    /* --------------------------------- UPDATE -------------------------------- */
    const raw = (snap.data() ?? {}) as Record<string, unknown>;
    const atual = pedidoCollection.parseRead(raw, pedidoCollection.docPath({}, pedidoId));
    const itensGravados = (atual.itens ?? {}) as Pedido['itens'];

    // The watermark gate. `coerceToMicros` on the STORED side only — the legacy
    // corpus holds ms ints and ISO strings there.
    const armazenadoUs = coerceToMicros(raw.lastMarketplaceUpdate);
    if (armazenadoUs != null && watermarkUs < armazenadoUs) {
      // ADR 0011: a server-side handler drops AND says so.
      // eslint-disable-next-line no-console -- one line per dropped redelivery; ids and numbers only
      console.info('[shopee/pedidos] payload obsoleto descartado', {
        orderSn,
        pedidoId,
        armazenadoUs,
        recebidoUs: watermarkUs,
      });
      return {
        pedidoId,
        acao: 'ignorado-obsoleto',
        estadoEscrito: null,
        motivoEstado: null,
        estadoRessuscitado: false,
        watermarkUs: armazenadoUs,
        gruposAplicados: [],
        itensGravados,
      } satisfies ResultadoPedidoShopee;
    }

    const novaEntrega = armazenadoUs == null || watermarkUs > armazenadoUs;
    const congelado = atual.hasUserInteraction === true;
    const patch: Record<string, unknown> = {};
    const grupos = new Set<GrupoAplicadoShopee>();

    /* -- estado: re-derived from THIS snapshot, never from the wire alone ----- */
    const veredito = estadoShopeeAplicavel(atual.estado, mapeado.alvo);
    if (veredito.escrever) {
      patch.estado = veredito.estado;
      grupos.add('estado');
      if (veredito.ressuscitado) {
        console.warn('[shopee/pedidos] estado ressuscitado — um pedido cancelado voltou a viver', {
          orderSn,
          pedidoId,
          de: atual.estado,
          para: veredito.estado,
          status: mapeado.orderStatus,
        });
      }
    }

    /* -- the watermark: the ACCEPTED value, never max(stored, incoming) ------- */
    if (armazenadoUs !== watermarkUs) {
      patch.lastMarketplaceUpdate = watermarkUs;
      grupos.add('watermark');
    }

    /* -- ALWAYS ---------------------------------------------------------------- */
    if (!mesmoMarketplace(atual.marketplace, mapeado.sempre.marketplace)) {
      patch.marketplace = mapeado.sempre.marketplace;
      grupos.add('sempre');
    }

    // ⚠️ The latch runs in BOTH directions, and the `capturado` half is the one
    // whose absence lied. `avaliarCapturaComprador` re-derives its verdict from
    // THIS payload alone, and Shopee re-masks the buyer once the order leaves the
    // unmask window — which is where every completed BR order ends. Without this
    // arm the first `SHIPPED`/`COMPLETED` delivery after a successful capture
    // rewrote the diary to `expirado` (`'the window closed with NO capture'`)
    // while `clientePedidoOuterRef` still pointed at a real cliente, making that
    // the TERMINAL record of every captured BR order rather than an edge case.
    //
    // The stored estado is the only evidence used — never `clientePedidoOuterRef`,
    // which an operator can set by hand on the pedido form and which would then
    // report a capture Shopee never made.
    const capturaAnterior = capturaArmazenada(raw);
    // ⚠️ `capturado` OUTRANKS `expirado` in both directions, and the order of
    // these three arms is the whole rule: `capturado` is evidence that a capture
    // HAPPENED, which is strictly stronger than either "the window closed with
    // nothing captured" (the stored `expirado`) or "this delivery captured
    // nothing" (the incoming one). Whichever side says `capturado` wins.
    const jaCapturado =
      capturaAnterior?.estado === CAPTURA_COMPRADOR_ESTADO.capturado ||
      mapeado.sempre.capturaComprador.estado === CAPTURA_COMPRADOR_ESTADO.capturado;
    const capturaEstado = jaCapturado
      ? CAPTURA_COMPRADOR_ESTADO.capturado
      : capturaAnterior?.estado === CAPTURA_COMPRADOR_ESTADO.expirado
        ? CAPTURA_COMPRADOR_ESTADO.expirado
        : mapeado.sempre.capturaComprador.estado;
    // …and on the latched arm the BUYER refusals go with it: a field that was
    // captured was not refused. The `endereco:*` half survives — a linked cliente
    // with no endereço still cannot be fiscalizado.
    const camposRecusados = jaCapturado
      ? [...mapeado.sempre.capturaComprador.camposRecusadosExtra]
      : [...mapeado.sempre.capturaComprador.camposRecusados];
    const vereditoMudou =
      capturaAnterior == null ||
      capturaAnterior.estado !== capturaEstado ||
      capturaAnterior.statusObservado !== mapeado.sempre.capturaComprador.statusObservado ||
      !mesmasStrings(capturaAnterior.camposRecusados ?? null, camposRecusados);
    // ⚠️ `tentativas` counts DISTINCT order updates we tried to capture on, not
    // deliveries: a Cloud Tasks retry and the hourly sweep re-drive the SAME
    // payload, and counting those would both inflate the number and make a
    // byte-identical replay impossible to recognise as a no-op.
    if (novaEntrega || vereditoMudou) {
      patch.capturaComprador = {
        estado: capturaEstado,
        statusObservado: mapeado.sempre.capturaComprador.statusObservado,
        em: nowUs,
        tentativas:
          (typeof capturaAnterior?.tentativas === 'number' ? capturaAnterior.tentativas : 0) + 1,
        camposRecusados,
      };
      grupos.add('sempre');
    }

    if (mapeado.sempre.erro.tipo === 'definir') {
      if (atual.error !== mapeado.sempre.erro.mensagem) {
        patch.error = mapeado.sempre.erro.mensagem;
        grupos.add('sempre');
      }
    } else if (typeof atual.error === 'string' && atual.error.startsWith(PREFIXO_ERRO_SHOPEE)) {
      // ⚠️ The prefix is what makes the CLEAR provably OURS: an error another
      // writer left (an NF-e failure, a manual note) is never erased.
      patch.error = null;
      grupos.add('sempre');
    }

    // Fiscal evidence is independent of escrow and user-edited prices. Even a
    // frozen order can receive the first breakdown on a subsequent import.
    const nota = mapeado.dados.notaShopee ?? null;
    if (!mesmaNota(atual.notaShopee ?? null, nota)) {
      patch.notaShopee = nota;
      grupos.add('dados');
    }

    /* -- ONLY WHILE hasUserInteraction !== true -------------------------------- */
    if (!congelado) {
      // ⚠️ Provisional money (a PAID order whose escrow did not answer) never
      // overwrites stored money: the lines' price and discount, `valorCobrado`,
      // `descontoTotal` and the freight figures keep what an earlier delivery
      // wrote, and the next delivery the escrow answers refreshes them. A line
      // APPENDED here keeps its detail money and the header is not re-derived —
      // no observed order grows a line after payment.
      const provisorio = mapeado.dados.dinheiroProvisorio;
      const camposDaLinha = provisorio ? CAMPOS_ITEM_SEM_DINHEIRO : CAMPOS_ITEM_DA_SHOPEE;
      const plano = flattenPedidoItens(itensGravados);
      const vistos = new Set(
        plano.map((i) => i.ensureUniqueId).filter((id): id is string => id != null),
      );
      const porId = new Map(
        plano.filter((i) => i.ensureUniqueId != null).map((i) => [i.ensureUniqueId!, i]),
      );
      const merged = [...plano];
      let itensMudaram = false;
      // ⚠️ Pre-cutover lines carry NO `ensureUniqueId` (the Flutter importer never
      // set it), so the id test below can never recognise them. Without the
      // adoption arm every legacy pedido's first post-cutover delivery appended
      // a second copy of each line — and `onPedidoEstoqueSync` reads a legacy
      // pedido whose lines GROW as a pack merge and moves stock for them (#795).
      // See `linhasLegadas.ts`.
      const adotadas = new Set<ItemDoPedido>();
      for (const item of mapeado.dados.itens) {
        if (item.ensureUniqueId != null && vistos.has(item.ensureUniqueId)) {
          // The line SET is append-only — nothing is added and nothing removed —
          // but the money Shopee owns is re-taken, because the escrow that
          // carries it is routinely absent on the first delivery. See
          // `refrescarLinhaDaShopee`.
          const armazenado = porId.get(item.ensureUniqueId);
          if (armazenado == null) continue;
          const atualizado = refrescarLinhaDaShopee(orderSn, armazenado, item, camposDaLinha);
          if (atualizado !== armazenado) {
            const posicao = merged.indexOf(armazenado);
            if (posicao >= 0) merged[posicao] = atualizado;
            itensMudaram = true;
          }
          continue;
        }
        const legada = linhaLegadaCorrespondente(
          plano,
          item,
          mapeado.dados.mktplaceIdsLegados[item.ordem] ?? null,
          adotadas,
        );
        if (legada != null) {
          // ADOPT, never append: the stored line takes the fresh identity, then
          // gets the same Shopee-owned refresh a line recognised by id gets.
          adotadas.add(legada);
          const adotada = refrescarLinhaDaShopee(
            orderSn,
            adotarLinhaLegada(legada, item),
            item,
            camposDaLinha,
          );
          const posicao = merged.indexOf(legada);
          if (posicao >= 0) merged[posicao] = adotada;
          if (item.ensureUniqueId != null) vistos.add(item.ensureUniqueId);
          itensMudaram = true;
          continue;
        }
        if (item.ensureUniqueId != null) vistos.add(item.ensureUniqueId);
        merged.push(item);
        itensMudaram = true;
      }
      const legadasRestantes = plano.filter((i) => i.ensureUniqueId == null).length - adotadas.size;
      if (adotadas.size > 0 || legadasRestantes > 0) {
        // One line per pedido, ids and counts only. `adotadas` counts the legacy
        // pedidos converging; `legadasRestantes > 0` is the one to read — an
        // id-less line still stored beside ours: a pedido doubled before this
        // fix (the repair's population), an operator's line, or a legacy line
        // whose `order_item_id` did not match (`linhasLegadas.ts`).
        console.warn('[shopee/pedidos] linhas sem ensureUniqueId no pedido armazenado', {
          orderSn,
          adotadas: adotadas.size,
          legadasRestantes,
        });
      }
      if (itensMudaram) {
        const agrupado = agruparItens(merged);
        patch.itens = agrupado.itens;
        patch.itensIds = agrupado.itensIds;
        grupos.add('dados');
      }

      if (!provisorio && atual.valorCobrado !== mapeado.dados.valorCobrado) {
        patch.valorCobrado = mapeado.dados.valorCobrado;
        grupos.add('dados');
      }
      if (!provisorio && atual.descontoTotal !== mapeado.dados.descontoTotal) {
        patch.descontoTotal = mapeado.dados.descontoTotal;
        grupos.add('dados');
      }
      if (atual.observacoesInternas !== mapeado.dados.observacoesInternas) {
        patch.observacoesInternas = mapeado.dados.observacoesInternas;
        grupos.add('dados');
      }
      // Provisional: the two money figures ride as ABSENT, so the merge's
      // `mapeado ?? existente` keeps the stored ones (a block with none stored
      // still takes the mapped one whole).
      const freteDaEntrega =
        provisorio && atual.freteInicial != null
          ? { ...mapeado.dados.freteInicial, valorCobrado: null, custoCalculado: null }
          : mapeado.dados.freteInicial;
      const freteMesclado = mesclarFreteInicialShopee(atual.freteInicial ?? null, freteDaEntrega);
      if (!mesmoFrete(atual.freteInicial, freteMesclado)) {
        patch.freteInicial = freteMesclado;
        grupos.add('dados');
      }
    }

    /* -- FILL-ONCE: only where the STORED document holds nothing ---------------- */
    // ⚠️ Checked against the RAW snapshot, per field and per delivery. A masked
    // import supplies `null` for both buyer refs, so it writes nothing here and
    // structurally CANNOT unlink an already-linked cliente.
    const preencher: ReadonlyArray<[keyof typeof mapeado.preencherUmaVez, string]> = [
      ['numero', 'numero'],
      ['timestamp', 'timestamp'],
      ['integracaoPedidoOuterRef', 'integracaoPedidoOuterRef'],
      ['listaDePrecosOuterRef', 'listaDePrecosOuterRef'],
      ['operacaoPedidoOuterRef', 'operacaoPedidoOuterRef'],
      ['clientePedidoOuterRef', 'clientePedidoOuterRef'],
      ['enderecoFiscalOuterRef', 'enderecoFiscalOuterRef'],
    ];
    for (const [chave, campo] of preencher) {
      const valor = mapeado.preencherUmaVez[chave];
      if (valor != null && vazio(raw[campo])) {
        patch[campo] = valor;
        grupos.add('preencher-uma-vez');
      }
    }
    // ⚠️ `bloquearEmissaoNFe` is deliberately NOT in that list: it is written on
    // CREATE only. The field is operator-owned and client-writable, and an
    // importer that also filled it later could not tell an operator's own block
    // apart from its own — see `orderMapping.ts`'s docblock.

    // -- the DELIVERY address rides the FIRST fill of the fiscal one ----------
    // (Lucas, 2026-11-18, Mercado Livre's rule: the delivery address IS the
    // fiscal one.) Exactly one moment on the update path — THIS transaction is
    // the one writing `enderecoFiscalOuterRef` for the first time (a BR order
    // imported masked, then unmasked) — and only over an EMPTY stored delivery
    // ref, both re-checked against this callback's own `tx.get` snapshot (rule
    // 7). A pedido whose fiscal address was already set is never touched: no
    // backfill. No stored block ⇒ nothing (a block is never fabricated for it).
    // It sits OUTSIDE the `hasUserInteraction` freeze like the rest of this
    // group, and it REBUILDS the whole `freteInicial` — `update()` masks at the
    // top-level key (`freteTx.ts`'s rebuild) — over the block this transaction
    // already holds: the merge's when the unfrozen arm wrote one, else the
    // stored one, so a frozen pedido's freight money stays as stored.
    //
    // ⚠️ "No stored block" is read literally, and that leaves ONE known gap,
    // kept on purpose until Lucas decides otherwise: an UNFROZEN pedido stored
    // with `freteInicial: null` gets the merge's block in this same transaction,
    // with the delivery ref `null` (the merge clears both create-only refs), and
    // no later delivery is a first fill — so its delivery ref stays `null`, which
    // is what every Shopee pedido carried before 2026-11-18 (the NF-e then
    // reads the fiscal address).
    //
    // ⚠️ A rebuilt block that fails the freight schema (a legacy shape a frozen
    // pedido never had rewritten) skips ONLY this fill, with one warn naming the
    // paths: the `update()` below would otherwise throw the whole delivery —
    // estado, marketplace, capture — away over a convenience ref.
    const enderecoPreenchido = patch.enderecoFiscalOuterRef;
    const blocoGravado = raw.freteInicial;
    if (
      typeof enderecoPreenchido === 'string' &&
      typeof blocoGravado === 'object' &&
      blocoGravado !== null &&
      vazio((blocoGravado as Record<string, unknown>).enderecoFreteOuterReference)
    ) {
      const base = (patch.freteInicial as FreteDoPedido | undefined) ?? atual.freteInicial;
      if (base != null) {
        const reconstruido = { ...base, enderecoFreteOuterReference: enderecoPreenchido };
        const lido = freteDoPedidoSchema.safeParse(reconstruido);
        if (lido.success) {
          patch.freteInicial = reconstruido;
          grupos.add('preencher-uma-vez');
        } else {
          console.warn(
            '[shopee/pedidos] endereço de entrega não preenchido — o bloco de frete gravado não valida',
            { orderSn, pedidoId, campos: validationPaths(lido.error.issues) },
          );
        }
      }
    }

    if (Object.keys(patch).length === 0) {
      return {
        pedidoId,
        acao: 'ignorado-sem-mudanca',
        estadoEscrito: null,
        motivoEstado: veredito.escrever ? null : veredito.motivo,
        estadoRessuscitado: false,
        watermarkUs,
        gruposAplicados: [],
        itensGravados,
      } satisfies ResultadoPedidoShopee;
    }

    // Wall clock, monotonic and NEVER null: `parseMergePatch` keeps a null and
    // would erase the stamp. Other writers (a human save, the estoque sync) may
    // already have set it ahead of us.
    patch.ultimaModificacao = maiorUs(coerceToMicros(raw.ultimaModificacao), nowUs);

    tx.update(ref, pedidoCollection.parseMerge(patch));
    return {
      pedidoId,
      acao: 'atualizado',
      estadoEscrito: veredito.escrever ? veredito.estado : null,
      motivoEstado: veredito.escrever ? null : veredito.motivo,
      estadoRessuscitado: veredito.escrever && veredito.ressuscitado,
      watermarkUs,
      gruposAplicados: [...grupos],
      itensGravados: (patch.itens as Pedido['itens'] | undefined) ?? itensGravados,
    } satisfies ResultadoPedidoShopee;
  });
}
