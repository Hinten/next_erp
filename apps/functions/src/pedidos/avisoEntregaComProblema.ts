import type { DocumentData, Firestore } from 'firebase-admin/firestore';
import {
  escreverAviso,
  resolverAviso,
  type EscreverAvisoDeps,
  type ResolverAvisoOpts,
  type ResultadoAviso,
} from '@delfrance/data/admin/avisos';
import { intFreteCollection } from '@delfrance/data/admin/collections';
import {
  CANAL_AVISO,
  INTEGRACAO_FRETE,
  ROTAS_AVISO,
  SEVERIDADE_AVISO,
  TIPO_AVISO,
  chaveDeAviso,
  idIntFreteDaRefLi,
  motivoEntregaComProblemaSchema,
  type MotivoEntregaComProblema,
} from '@delfrance/schemas';

/**
 * The producer AND the resolver of the `entregaComProblema` aviso (its contract
 * is on `tipoAvisoSchema`, `packages/schemas/src/aviso.ts`): a parcel shipped with
 * Melhor Envio failed to be delivered, or its delivery was interrupted.
 *
 * ## Why it observes the pedido, not the Melhor Envio notification
 *
 * Raising from the notification handler would be enough to OPEN the row, but not
 * to close it. A failed delivery is usually finished by hand (the operator marks
 * the freight as returned), and Melhor Envio may never send another event for it.
 * There is no "dismiss" button for an aviso, so the row would stand for ever. The
 * pedido write is the one place that sees every writer: the webhook, the tracking
 * poll, a new label bought over the old one, and the operator.
 *
 * ## Races (root `CLAUDE.md` rule 7, tier 2)
 *
 * Trigger deliveries are at-least-once and unordered. Both writes carry the COMMIT
 * time of the pedido write as `relogioEvento`, and a clocked resolve of a row that
 * does not exist yet seeds it already closed, so a late "it failed" cannot open a
 * row after the "delivered" that followed it. A redelivery of the same event has an
 * equal clock and changes nothing.
 *
 * ## A call that FAILS is not retried
 *
 * `onPedidoChanged` declares no `retry`, so "at-least-once" covers a duplicate, not
 * a handler that threw: if the read or the write here fails after the Admin SDK's own
 * retries, that alert is not opened (or not closed), and nothing re-drives it, because
 * only a transition acts. Accepted: the audit trails beside it have the same limit,
 * and `retry: true` would re-run a permanent error too, for all of them. The trigger
 * logs the pedido at ERROR and rethrows, so a lost one can be found.
 */

/** The `resolucaoMotivo` of a row closed because the freight left its state. */
export const MOTIVO_RESOLUCAO_ENTREGA = 'estado-do-frete-mudou';

/** What one pedido snapshot says, before anything is read from Firestore. */
interface FreteObservado {
  readonly motivo: MotivoEntregaComProblema | null;
  readonly intFreteId: string | null;
}

/** What one pedido write did to the avisos. */
export interface EfeitoAvisoEntrega {
  readonly aberto: ResultadoAviso | null;
  /** `true` only when an OPEN row was closed. */
  readonly fechou: boolean;
}

export type DepsAvisoEntrega = Pick<EscreverAvisoDeps, 'increment'> & {
  /** The commit time of the pedido write, µs: the clock both writes carry. */
  readonly commitUs: number;
};

/** Raw `DocumentData` from any writer: the block may be absent, `null` or not an object. */
function observarFrete(doc: DocumentData | undefined): FreteObservado {
  const frete = doc?.freteInicial as unknown;
  if (typeof frete !== 'object' || frete === null) return { motivo: null, intFreteId: null };
  const { estado, integracaoFreteOuterRef } = frete as Record<string, unknown>;
  const motivo = motivoEntregaComProblemaSchema.safeParse(estado);
  return {
    motivo: motivo.success ? motivo.data : null,
    intFreteId: idIntFreteDaRefLi(integracaoFreteOuterRef),
  };
}

/** One read, and only for a freight that IS in a problem state. */
async function ehEnvioMelhorEnvio(db: Firestore, frete: FreteObservado): Promise<boolean> {
  if (frete.motivo === null || frete.intFreteId === null) return false;
  const snap = await intFreteCollection.docRef(db, {}, frete.intFreteId).get();
  return snap.data()?.tipo === INTEGRACAO_FRETE.melhorEnvios;
}

function planoDe(
  pedidoId: string,
  pedido: DocumentData | undefined,
  motivo: MotivoEntregaComProblema,
  relogioEvento: number,
): ResolverAvisoOpts {
  const numero = pedido?.numero as unknown;
  return {
    tipo: TIPO_AVISO.entregaComProblema,
    entidade: pedidoId,
    janela: motivo,
    severidade: SEVERIDADE_AVISO.atencao,
    canal: CANAL_AVISO.melhorEnvio,
    params: {
      pedido: typeof numero === 'string' && numero.trim() !== '' ? numero : pedidoId,
      motivo,
    },
    motivo,
    urlInterna: { rota: ROTAS_AVISO.pedido.build(pedidoId), campo: null },
    relogioEvento,
  };
}

/**
 * Open and close the avisos one pedido write calls for.
 *
 * Zero reads unless the write moved a pedido INTO or OUT OF one of the two states
 * (or changed which `int_frete` a freight in one of them names), so it costs
 * nothing on the ordinary pedido save.
 *
 * @returns `null` when the write has nothing to do with these avisos.
 */
export async function sincronizarAvisoEntrega(
  db: Firestore,
  pedidoId: string,
  before: DocumentData | undefined,
  after: DocumentData | undefined,
  deps: DepsAvisoEntrega,
): Promise<EfeitoAvisoEntrega | null> {
  // A pedido CREATED in one of the states is an import of an old order or a restored
  // document, not a delivery that just went wrong — and it has no row to close.
  if (before === undefined) return null;
  const antes = observarFrete(before);
  const depois = observarFrete(after);
  if (antes.motivo === depois.motivo) {
    if (antes.motivo === null || antes.intFreteId === depois.intFreteId) return null;
  }

  const [antesNoMe, depoisNoMe] = await Promise.all([
    ehEnvioMelhorEnvio(db, antes),
    ehEnvioMelhorEnvio(db, depois),
  ]);
  const agoraUs = deps.commitUs;

  // Raise first: if the second write throws, the operator still gets the new row.
  let aberto: ResultadoAviso | null = null;
  if (depoisNoMe && depois.motivo !== null && !(antesNoMe && antes.motivo === depois.motivo)) {
    const plano = planoDe(pedidoId, after, depois.motivo, agoraUs);
    aberto = (await escreverAviso(db, plano, { agoraUs, increment: deps.increment })).resultado;
  }

  let fechou = false;
  if (antes.motivo !== null && !(depoisNoMe && depois.motivo === antes.motivo)) {
    const plano = planoDe(pedidoId, before, antes.motivo, agoraUs);
    // Clocked (which may seed a closed row) only for a Melhor Envio freight. For
    // any other one — a marketplace's, or a Melhor Envio conta deleted since — the
    // clock-less form closes a row that exists and never creates one.
    fechou = await resolverAviso(
      db,
      chaveDeAviso(plano),
      MOTIVO_RESOLUCAO_ENTREGA,
      { agoraUs },
      antesNoMe ? plano : undefined,
    );
  }
  return { aberto, fechou };
}
