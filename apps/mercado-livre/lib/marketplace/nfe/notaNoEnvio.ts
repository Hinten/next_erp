/**
 * Which NF-e does Mercado Livre already hold for a shipment?
 *
 * The substatus cannot answer that. ML can accept a note and leave the shipment
 * in `invoice_pending`: on 2026-12-29 one shipment (order 2000020451145576)
 * stayed there for over 11 hours, and because every reader took the substatus as
 * "ML has no note", each click on print sent the same note again.
 *
 * So this asks ML for the note itself (`GET /shipments/{id}/invoice_data`) and
 * compares its chave with ours. It writes nothing.
 */
import type { Firestore } from 'firebase-admin/firestore';
import {
  CHAVE_NFE_REGEX,
  decideNfeSaleUploadDispatch,
  extractChaveNfeProc,
} from '@delfrance/schemas';
import {
  MercadoLivreHttpError,
  type MercadoLivreApi,
  type MlShipmentInvoice,
} from '@delfrance/integrations-mercado-livre';
import { nfev4Collection } from '@delfrance/data/admin/collections';

export interface NotaNoEnvio {
  /**
   * - `nenhuma`: ML has no note for this shipment (404, or an empty record);
   * - `mesma`: ML holds one of OUR notes;
   * - `outra`: ML holds a note with a different chave;
   * - `sem-chave`: ML holds a note, but one of the two chaves cannot be read.
   */
  readonly situacao: 'nenhuma' | 'mesma' | 'outra' | 'sem-chave';
  /** ML's record, for logs. Null when there is none. */
  readonly nota: MlShipmentInvoice | null;
}

/**
 * ML's chave, only when it came as a STRING in the shared format. A JSON number
 * cannot hold 44 digits exactly, so comparing one would call our own note another.
 */
function chaveDaNota(nota: MlShipmentInvoice): string | null {
  const k = nota.fiscal_key;
  return typeof k === 'string' && CHAVE_NFE_REGEX.test(k) ? k : null;
}

/**
 * Ask ML and compare. Only a 404 is an answer; every other failure is thrown as
 * the client raised it, because what an unanswered question means differs per
 * caller.
 */
export async function lerNotaNoEnvio(
  api: Pick<MercadoLivreApi, 'getShipmentInvoiceData'>,
  shipmentId: string,
  nossasChaves: readonly string[],
): Promise<NotaNoEnvio> {
  let nota: MlShipmentInvoice;
  try {
    nota = await api.getShipmentInvoiceData(shipmentId);
  } catch (err) {
    if (err instanceof MercadoLivreHttpError && err.status === 404) {
      return { situacao: 'nenhuma', nota: null };
    }
    throw err;
  }
  if (nota.id == null && nota.fiscal_key == null) return { situacao: 'nenhuma', nota: null };

  const noMl = chaveDaNota(nota);
  if (noMl == null || nossasChaves.length === 0) return { situacao: 'sem-chave', nota };
  return { situacao: nossasChaves.includes(noMl) ? 'mesma' : 'outra', nota };
}

/**
 * Must our note stay unsent? Yes when ML holds it, and when ML holds a note whose
 * chave cannot be read.
 *
 * ⚠️ The upload task and the label route both decide through this one function. If
 * they disagree, the route asks for a note the task then refuses to send, and the
 * operator never gets past it.
 */
export function mlJaTemANota({ situacao }: NotaNoEnvio): boolean {
  return situacao === 'mesma' || situacao === 'sem-chave';
}

/** The chaves of the pedido's approved production SALE notes: the ones the upload may send. */
export async function chavesDeVendaDoPedido(db: Firestore, pedidoId: string): Promise<string[]> {
  const snap = await nfev4Collection.ref(db, { pedidoId }).get();
  return snap.docs.flatMap((doc) => {
    const nfe = doc.data() as Record<string, unknown>;
    if (decideNfeSaleUploadDispatch(nfe).action !== 'enqueue') return [];
    const chave = extractChaveNfeProc(String(nfe.xml_nfe_proc));
    return chave == null ? [] : [chave];
  });
}
