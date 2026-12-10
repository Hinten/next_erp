import type { Firestore } from 'firebase-admin/firestore';
import { pedidoManualLojaIntegradaCollection } from '@delfrance/data/admin/collections';
import { isAlreadyExists } from '@delfrance/data/admin/grpcErrors';
import {
  STATUS_PEDIDO_MANUAL_LI,
  expiraEmApos,
  pedidoManualLiSchema,
  type CorpoPedidoManualLi,
  type RespostaPedidoManualLi,
} from '@delfrance/schemas';

export async function registrarPedidoManualLi(
  db: Firestore,
  contaId: string,
  uid: string,
  corpo: CorpoPedidoManualLi,
  agoraMs: number,
): Promise<'pendente' | 'finalizado' | 'id-em-uso'> {
  const ref = pedidoManualLojaIntegradaCollection.docRef(db, {}, corpo.solicitacaoId);
  const registro = pedidoManualLiSchema.parse({
    contaId,
    uid,
    numero: corpo.numero,
    criadoEmMs: agoraMs,
    status: STATUS_PEDIDO_MANUAL_LI.pendente,
    expiraEm: expiraEmApos(agoraMs, 7),
  });
  try {
    await ref.create(registro);
    return 'pendente';
  } catch (err) {
    if (!isAlreadyExists(err)) throw err;
  }
  const existente = await ref.get();
  if (!existente.exists) return 'id-em-uso';
  const anterior = pedidoManualLiSchema.parse(existente.data());
  if (anterior.contaId !== contaId || anterior.uid !== uid || anterior.numero !== corpo.numero) {
    return 'id-em-uso';
  }
  return anterior.status === STATUS_PEDIDO_MANUAL_LI.pendente ? 'pendente' : 'finalizado';
}

export async function lerPedidoManualLi(
  db: Firestore,
  contaId: string,
  uid: string,
  solicitacaoId: string,
): Promise<RespostaPedidoManualLi | null> {
  const snap = await pedidoManualLojaIntegradaCollection.docRef(db, {}, solicitacaoId).get();
  if (!snap.exists) return null;
  const registro = pedidoManualLiSchema.parse(snap.data());
  if (registro.contaId !== contaId || registro.uid !== uid) return null;
  return { status: registro.status, criadoEmMs: registro.criadoEmMs };
}
