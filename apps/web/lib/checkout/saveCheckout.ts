import { getDoc, runTransaction, type Firestore } from 'firebase/firestore';
import {
  ESTADO_PEDIDO,
  ESTADO_FRETE,
  ESTADO_FRETE_LABELS,
  ESTADOS_FRETE_MERCADORIA_FORA,
  avancaParaRetirada,
  bloqueioDespachoAtivo,
  checkCompleteness,
  checkoutFretePedidoSchema,
  freightCapsFor,
  toItemCheckoutPedido,
  type CheckoutFretePedido,
  type EngineProduto,
  type EstadoFrete,
  type EstadoPedido,
  type ExpectedItem,
  type FreteDoPedido,
  type AcaoBloqueada,
  type ItemDoPedido,
  type ScanLogEntry,
} from '@delfrance/schemas';
import { pedidoCollection } from '../data/pedidoCollection';
import { checkoutCollection } from '../data/checkoutCollection';
import { dereferenceOuterRef } from '../data/dereferenceOuterRef';
import { newDocId } from '../data/newDocId';

/**
 * The checkout save flow. Two pure, exhaustively-tested pieces — `evaluatePreSave`
 * (the 12 validation gates) and `buildCheckoutDoc` (the wire mapping) — plus the
 * Firestore transaction `salvarCheckoutTransacao`. Port of `checkout.dart`
 * `salvarCheckout` (930-1314) + `_save` (744-928), FIXING the two legacy bugs
 * (§2.3): the retirada phase-2 transaction ran even when phase-1 failed, and the
 * transaction re-checked `ehSaida` against the STALE outer pedido instead of the
 * transaction snapshot.
 */

/** Frete estados a pedido may be in for a normal (non-confirmed) checkout (legacy 766-769). */
const ALLOWED_FRETE_ESTADOS: ReadonlySet<EstadoFrete> = new Set<EstadoFrete>([
  ESTADO_FRETE.aguardandoNFe,
  ESTADO_FRETE.aguardandoValidacaoTransporadora, // legacy spelling (missing 't') — must match the stored value
  ESTADO_FRETE.despachoAutorizado,
  ESTADO_FRETE.emSeparacao,
]);

/** Writing this estado triggers the server `sincronizarEstoquePedido` (removes stock). */
const ESTADO_CHECK_FINALIZADO: EstadoFrete = ESTADO_FRETE.checkFinalizado;
const ESTADO_AGUARDANDO_RETIRADA: EstadoFrete = ESTADO_FRETE.aguardandoRetirada;
const ESTADO_PEDIDO_PAGO: EstadoPedido = ESTADO_PEDIDO.pago;

export type ConfirmKind = 'frete-changed' | 'frete-estado';

export interface PreSaveBlock {
  ok: false;
  decision: 'block';
  kind: string;
  title: string;
  message: string;
  /** epoch ms of a pre-existing checkout (kind === 'checkout-existente'); UI formats it. */
  atMs?: number;
}
export interface PreSaveConfirm {
  ok: false;
  decision: 'confirm';
  kind: ConfirmKind;
  title: string;
  message: string;
}
export interface PreSaveOk {
  ok: true;
  /** the out-of-allowed-set frete estado the operator confirmed (re-checked in the tx), else null. */
  estadoContinuar: EstadoFrete | null;
}
export type PreSaveResult = PreSaveBlock | PreSaveConfirm | PreSaveOk;

/** The subset of the fresh (server re-fetched) pedido the gates read. */
export interface PreSaveFresh {
  estado: EstadoPedido;
  numero: string | null;
  freteInicial: FreteDoPedido | null;
  /**
   * Marketplace dispute overlay (#1322) — µs of the oldest open blocking
   * incidente, or null. Server-owned; the sole writer is the
   * `onIncidenteBloqueioSync` trigger.
   *
   * ⚠️ Only `disputaAbertaEm` gates DISPATCH. `devolucaoAbertaEm` deliberately
   * does not: a return means the goods are already with the buyer, so there is
   * nothing left to ship and refusing the checkout would block the operator
   * from processing the pedido at all. What a return blocks is `finalizado`.
   */
  disputaAbertaEm: number | null;
  /** Actions released by an audited override on an open incidente (#1322). */
  bloqueiosLiberados: readonly AcaoBloqueada[] | null;
}

export interface EvaluatePreSaveInput {
  /** the pedido as originally loaded into the screen. */
  loaded: {
    estado: EstadoPedido;
    itens: readonly ItemDoPedido[];
    freteInicial: FreteDoPedido | null;
  };
  /** the server re-fetch; null means the pedido was deleted. */
  fresh: PreSaveFresh | null;
  /** flattened, ordem-sorted items of the fresh pedido. */
  freshItens: readonly ItemDoPedido[];
  expected: readonly ExpectedItem[];
  log: readonly ScanLogEntry[];
  produtos: ReadonlyMap<string, EngineProduto>;
  existingCheckout: { timestampMs: number | null } | null;
  /** confirm gates the operator has already acknowledged (grows across the confirm loop). */
  confirmed: ReadonlySet<ConfirmKind>;
}

const makeBlock = (kind: string, title: string, message: string, atMs?: number): PreSaveBlock =>
  atMs === undefined
    ? { ok: false, decision: 'block', kind, title, message }
    : { ok: false, decision: 'block', kind, title, message, atMs };
const makeConfirm = (kind: ConfirmKind, title: string, message: string): PreSaveConfirm => ({
  ok: false,
  decision: 'confirm',
  kind,
  title,
  message,
});

/** Order-independent structural signature of the item list (matches legacy `unordered` compare). */
function itensSignature(itens: readonly ItemDoPedido[]): string {
  return itens
    .map((i) => JSON.stringify(i))
    .sort()
    .join('|');
}
function freteSignature(f: FreteDoPedido | null): string {
  return f === null ? '' : JSON.stringify(f);
}

/**
 * Run the 12 pre-save gates in legacy runtime order (salvarCheckout 1-8, then
 * _save 10 → 11 → 9 → 12). Returns the FIRST unresolved gate — a `block` the UI
 * shows as an error, or a `confirm` the UI dialogs (and, on "yes", re-calls with
 * the kind added to `confirmed`). `ok` carries `estadoContinuar` for the tx.
 *
 * Gate 12 here is the ERP's own `estado === 'pago'`, for every pedido. The Loja
 * Integrada paid re-check (master plan step 15) is deliberately NOT one of
 * these gates: it is a network read of the order's CURRENT situação, which a
 * pure function cannot make and a transaction must not hold. The checkout
 * screen runs it for an imported Loja Integrada order only, after this loop's
 * LAST confirm and before {@link salvarCheckoutTransacao}
 * (`conferirAntesDeDespacharLi`, `lib/loja-integrada/conferenciaDespacho.ts`):
 * a verdict that does not authorise dispatch blocks, one that cannot be
 * verified asks. What that leaves open is named on the transaction.
 */
export function evaluatePreSave(input: EvaluatePreSaveInput): PreSaveResult {
  const { loaded, fresh, freshItens, expected, log, produtos, existingCheckout, confirmed } = input;

  // 1. Re-fetch: pedido deleted.
  if (fresh === null) {
    return makeBlock('pedido-deleted', 'Erro', 'Não foi possível salvar: o pedido foi excluído.');
  }
  // 2. Estado changed since load.
  if (fresh.estado !== loaded.estado) {
    return makeBlock('estado-changed', 'Erro', 'Não foi possível salvar: o pedido foi alterado.');
  }
  // 3. Itens changed since load.
  if (itensSignature(freshItens) !== itensSignature(loaded.itens)) {
    return makeBlock(
      'itens-changed',
      'Erro',
      'Não foi possível salvar: os itens do pedido foram alterados.',
    );
  }
  // 4. Frete changed since load → CONFIRM.
  if (
    freteSignature(fresh.freteInicial) !== freteSignature(loaded.freteInicial) &&
    !confirmed.has('frete-changed')
  ) {
    return makeConfirm(
      'frete-changed',
      'Atenção',
      'O frete do pedido foi alterado, deseja continuar?',
    );
  }
  // 5. An expected item has an error (produto não encontrado).
  if (expected.some((e) => e.error !== null)) {
    return makeBlock(
      'expected-error',
      'Erro',
      'Não foi possível salvar: o pedido contém produtos com erro.',
    );
  }
  // 6. Frete deleted.
  if (fresh.freteInicial === null) {
    return makeBlock('frete-null', 'Erro', 'Não foi possível salvar: o frete foi excluído.');
  }
  // 7. A launched row with an unresolved error (operator must soft-delete it first).
  if (log.some((e) => e.error !== null && e.excluidoMs === null)) {
    return makeBlock(
      'log-error',
      'Itens com erro',
      'Existem produtos lançados com erro. Exclua-os antes de continuar.',
    );
  }
  // 8. Completeness (over/under scan). BLOCK — legacy dialog is OK-only, not a confirm.
  if (!checkCompleteness({ itens: freshItens, produtos, log }).complete) {
    return makeBlock(
      'incompleto',
      'Quantidade inesperada',
      'Existem itens que não foram lançados ou que foram lançados a mais.',
    );
  }
  // 10. Frete reverso.
  if (fresh.freteInicial.ehReverso === true) {
    return makeBlock(
      'reverso',
      'Erro',
      `Não foi possível salvar: o frete do pedido ${fresh.numero ?? ''} é reverso.`,
    );
  }
  // 11. A checkout already exists for this pedido.
  if (existingCheckout !== null) {
    return makeBlock(
      'checkout-existente',
      'Erro',
      'Este pedido já possui um checkout.',
      existingCheckout.timestampMs ?? undefined,
    );
  }
  // 9. Frete estado out of the allowed set → CONFIRM (captures estadoContinuar on ok).
  // When the goods already LEFT the warehouse the dialog says the save will keep
  // that estado — the transaction never writes `checkFinalizado` over it.
  const freteEstado = fresh.freteInicial.estado;
  if (!ALLOWED_FRETE_ESTADOS.has(freteEstado) && !confirmed.has('frete-estado')) {
    return makeConfirm(
      'frete-estado',
      'Atenção',
      ESTADOS_FRETE_MERCADORIA_FORA.has(freteEstado)
        ? `O frete deste pedido está em "${ESTADO_FRETE_LABELS[freteEstado]}": a mercadoria já saiu do depósito. ` +
            'O checkout será salvo, mas o estado do frete não será alterado. Deseja continuar?'
        : 'Este pedido não está no estado "Despacho autorizado" ou "Em separação". Deseja continuar?',
    );
  }
  // 12. Pedido must be Pago — every pedido. An imported Loja Integrada order's
  // LIVE payment is checked by the screen after this loop (see the doc above).
  if (fresh.estado !== ESTADO_PEDIDO_PAGO) {
    return makeBlock(
      'nao-pago',
      'Erro',
      `O pedido está no estado "${fresh.estado}". Para salvar o checkout ele precisa estar Pago.`,
    );
  }
  // 13. An open marketplace dispute (#1322). LAST on purpose: it is the only
  // gate whose whole point is that everything ABOVE it passes — during a
  // mediation ML keeps the order `paid`, so the pedido is legitimately `pago`
  // with a bound cliente, a valid endereço and a healthy frete. Every earlier
  // gate is silent, which is exactly how an operator ends up shipping goods
  // that are about to be refunded.
  //
  // ⚠️ A `block`, never a `confirm`, and the release is NOT here. One release —
  // the audited, permission-gated override recorded on the incidente — serves
  // all three guards; a confirm loop local to this screen would make DISPATCH,
  // the irreversible one, the only block an operator can wave away without
  // leaving a record.
  //
  // ⚠️ The three guards are NOT equally enforced, and the comment here used to
  // imply otherwise. NF-e emission is server-side (`prepareEmission`, Admin
  // SDK). This one is client-side but its state is server-owned, so a forged
  // clear is not reachable from the browser. `finalizado` is **advisory only**:
  // it is a disabled `<Select>` option in `EstadoHistoricoTab`, `estado` is not
  // in `pedidoMeta.serverOwnedFields`, and no rule or callable enforces it — a
  // write from any other surface still lands `finalizado` on a pedido with an
  // open return. That is a deliberate scoping call rather than an oversight
  // (a premature `finalizado` is a wrong label an operator can correct, where
  // shipping goods that get refunded is not), but it is a real gap and the
  // reason to state it here rather than let the asymmetry read as accidental.
  if (bloqueioDespachoAtivo(fresh)) {
    const desde = new Date(Math.round(fresh.disputaAbertaEm! / 1000)).toLocaleDateString('pt-BR');
    return makeBlock(
      'pedido-em-disputa',
      'Pedido em disputa',
      `Este pedido tem uma reclamação/mediação aberta no marketplace desde ${desde}. ` +
        'Despachar agora pode significar enviar mercadoria que será reembolsada. ' +
        'Resolva a reclamação na aba Incidentes do pedido, ou libere o despacho por lá.',
    );
  }

  return {
    ok: true,
    estadoContinuar: ALLOWED_FRETE_ESTADOS.has(freteEstado) ? null : freteEstado,
  };
}

/**
 * Build the `CheckoutFretePedido` doc to persist. `freteNoMomentoDoCheckout` is
 * the RE-FETCHED frete (a snapshot of the frete at save time); `itensCheckout`
 * is EVERY log row (active + soft-deleted + error) in insertion order. Pure.
 */
export function buildCheckoutDoc(input: {
  numero: string | null;
  frete: FreteDoPedido;
  uid: string;
  log: readonly ScanLogEntry[];
  nowMs: number;
}): CheckoutFretePedido {
  return checkoutFretePedidoSchema.parse({
    title: input.numero,
    obs: null,
    freteNoMomentoDoCheckout: input.frete,
    ehDoFreteInicial: true,
    usuarioCheckoutFretePedidoOuterRef: `documents/usuarios/${input.uid}`,
    itensCheckout: input.log.map(toItemCheckoutPedido),
    timestamp: input.nowMs,
  });
}

/** Thrown inside the transaction to abort it with a typed reason. */
export class CheckoutSaveError extends Error {
  constructor(
    readonly kind: string,
    message: string,
  ) {
    super(message);
    this.name = 'CheckoutSaveError';
  }
}

/**
 * Persist the checkout in a transaction, then (retiradaNaLoja only) advance the
 * frete estado to `aguardandoRetirada` in a SECOND transaction — but ONLY on
 * phase-1 success (fixes the legacy bug where phase 2 ran even after phase 1
 * failed). Reads precede writes; every gate re-checks the TX snapshot (fixes the
 * stale-`ehSaida` bug). The checkout write ITSELF flips `freteInicial.estado` to
 * `checkFinalizado`, which the server stock-sync reacts to — stock is NEVER
 * written client-side. Legacy did not bump `ultimaModificacao`; kept for parity.
 *
 * ⚠️ Except over an estado where the goods already LEFT the warehouse
 * (`ESTADOS_FRETE_MERCADORIA_FORA`, `@delfrance/schemas`): a carrier or a
 * marketplace importer moved the freight on before this commit, and
 * `checkFinalizado` is goods IN, so writing it would read back as "still on the
 * shelf" to every importer that decides from the stored estado — the Amazon
 * CANCELLED read restocks from it units the carrier holds. That estado is kept
 * and only the checkout doc is written. Re-derived from `tx.get`, like every
 * gate here; the operator is told at gate 9, the only way in from such an estado.
 *
 * ⚠️ The residual of the Loja Integrada paid re-check (rule 7, named rather
 * than closed). For an imported Loja Integrada order the screen asks the
 * order's live payment BEFORE this runs, and that answer cannot be re-derived
 * in here — it is a network read, which a transaction callback must not hold.
 * So a reversal landing in the seconds between that answer and this commit is
 * not seen by it. The in-transaction `estado === pago` guard below still
 * holds, and catches a reversal the import has already applied; it does NOT
 * see a dispute (the pedido stays `pago`, its payment `em_disputa`) or a
 * refund after the stock removal (the import keeps the stored estado). The
 * screen runs the check after its last confirm dialog to keep that window as
 * short as it can be. The class of the transaction below is unchanged.
 */
export async function salvarCheckoutTransacao(
  db: Firestore,
  input: {
    pedidoId: string;
    uid: string;
    log: readonly ScanLogEntry[];
    estadoContinuar: EstadoFrete | null;
    nowMs: number;
  },
): Promise<{ checkoutId: string; retirada: boolean }> {
  const { pedidoId, uid, log, estadoContinuar, nowMs } = input;
  const pedidoRef = pedidoCollection.docRef(db, {}, pedidoId);
  const checkoutId = newDocId();
  // The freight estado phase 1 committed — set by the attempt that commits.
  let estadoAposFase1: EstadoFrete = ESTADO_CHECK_FINALIZADO;

  await runTransaction(db, async (tx) => {
    const snap = await tx.get(pedidoRef);
    if (!snap.exists()) throw new CheckoutSaveError('pedido-deleted', 'O pedido foi excluído.');
    const fresh = snap.data();

    // Re-validate on the TX snapshot (the stale-read bug fix).
    if (!fresh.ehSaida) throw new CheckoutSaveError('nao-saida', 'O pedido não é de saída.');
    const frete = fresh.freteInicial;
    if (frete === null) throw new CheckoutSaveError('frete-null', 'O frete foi excluído.');
    if (frete.ehReverso === true) {
      throw new CheckoutSaveError('reverso', `O frete do pedido ${fresh.numero ?? ''} é reverso.`);
    }
    if (fresh.estado !== ESTADO_PEDIDO_PAGO) {
      throw new CheckoutSaveError('nao-pago', `O pedido está em "${fresh.estado}", não Pago.`);
    }
    // The dispute gate, re-derived from the TX snapshot (#1322) — the same
    // reason every other gate here is re-checked: `evaluatePreSave` ran against
    // a re-fetch taken before the operator worked through the scan screen, and
    // a mediation can open in that window. Trusting the pre-save verdict would
    // be the stale-read bug this function's own comments were written about.
    if (bloqueioDespachoAtivo(fresh)) {
      throw new CheckoutSaveError(
        'pedido-em-disputa',
        'O pedido tem uma reclamação/mediação aberta no marketplace.',
      );
    }
    const freteAllowed =
      ALLOWED_FRETE_ESTADOS.has(frete.estado) ||
      (estadoContinuar !== null && frete.estado === estadoContinuar);
    if (!freteAllowed) {
      throw new CheckoutSaveError('frete-estado', `O frete está no estado "${frete.estado}".`);
    }

    tx.set(
      checkoutCollection.docRef(db, { pedidoId }, checkoutId),
      buildCheckoutDoc({ numero: fresh.numero, frete, uid, log, nowMs }),
    );
    // Goods already out of the warehouse: keep the estado (see the doc above).
    if (ESTADOS_FRETE_MERCADORIA_FORA.has(frete.estado)) {
      estadoAposFase1 = frete.estado;
      return;
    }
    // Dotted-path update → affectedKeys = {freteInicial}; never touches the
    // serverOwnedFields-blocked `estoqueAplicado` (precedent: pedido-print/batch.ts).
    tx.update(pedidoRef, { 'freteInicial.estado': ESTADO_CHECK_FINALIZADO });
    estadoAposFase1 = ESTADO_CHECK_FINALIZADO;
  });

  // Phase 2 — the pickup hand-off, and ONLY because phase 1 committed. The rule
  // is the shared `avancaParaRetirada` (`@delfrance/schemas`), the one the Loja
  // Integrada routing route applies when it re-points a checked-out pedido at a
  // pickup target — one copy, so the two can never disagree. BOTH halves
  // go through it: whether to open the transaction at all (from the estado
  // phase 1 just committed) and the re-check inside it (from `tx.get`). A local
  // `tipoAlvo === retiradaNaLoja` here would keep today's predicate after the
  // shared rule changes, and phase 2 would silently stop running.
  const tipoAlvo = await tipoDoIntFreteDoPedido(db, pedidoId);
  const retirada = avancaParaRetirada(estadoAposFase1, tipoAlvo);
  if (retirada) {
    await runTransaction(db, async (tx) => {
      const snap = await tx.get(pedidoRef);
      if (!snap.exists()) return; // vanished between phases — nothing to advance
      // Only advance from the estado phase 1 just wrote. `tipoAlvo` was decided
      // by two NON-transactional reads above, and this write used to be
      // unconditional — so anything that moved the frete forward in the gap (an
      // operator marking it delivered, a marketplace shipment handler) was
      // dragged BACK to `aguardandoRetirada`. Phase 1 re-checks every gate
      // against its own snapshot; phase 2 has to do the same (ADR 0011 trap 1):
      // the estado comes from `tx.get`, never from outside the transaction.
      if (!avancaParaRetirada(snap.data().freteInicial?.estado, tipoAlvo)) return;
      tx.update(pedidoRef, { 'freteInicial.estado': ESTADO_AGUARDANDO_RETIRADA });
    });
  }

  return { checkoutId, retirada };
}

/**
 * Phase 2 uses the tipo on the freight block for a manual seller-portal
 * handoff. For other orders it reads the RAW tipo of the linked freight doc.
 */
async function tipoDoIntFreteDoPedido(db: Firestore, pedidoId: string): Promise<unknown> {
  const snap = await getDoc(pedidoCollection.docRef(db, {}, pedidoId));
  if (!snap.exists()) return null;
  const frete = snap.data().freteInicial;
  const tipoDoBloco = frete?.externalOptionIntegracao ?? null;
  // A warehouse operator can save checkout without permission to read int_frete.
  if (freightCapsFor(tipoDoBloco).labelMode === 'externo') return tipoDoBloco;
  const ref = dereferenceOuterRef(db, frete?.integracaoFreteOuterRef);
  if (ref === null) return null;
  const intSnap = await getDoc(ref);
  if (!intSnap.exists()) return null;
  return (intSnap.data() as { tipo?: unknown }).tipo ?? null;
}
