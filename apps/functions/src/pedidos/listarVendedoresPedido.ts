import { onCall, HttpsError, type CallableRequest } from 'firebase-functions/v2/https';
import { Filter } from 'firebase-admin/firestore';
import { z } from 'zod';
import { PERM, hasPerm } from '@delfrance/auth';
import { createReadCache, READ_CACHE_TTL } from '@delfrance/data/admin/cache';
import { usuarioMeta, vendedoresPedidoSchema } from '@delfrance/schemas';
import { getDb } from '../lib/admin';

const directory = createReadCache<string, z.infer<typeof vendedoresPedidoSchema>>({
  name: 'pedidos:vendedores',
  ttlMs: READ_CACHE_TTL.volatile,
  maxEntries: 1,
});

export async function listarVendedoresPedidoHandler(request: CallableRequest<unknown>) {
  if (!request.auth) throw new HttpsError('unauthenticated', 'Usuário não autenticado.');
  const { permissions, su } = request.auth.token;
  if (
    su !== true &&
    !hasPerm(typeof permissions === 'string' ? permissions : undefined, PERM.pedido.read)
  ) {
    throw new HttpsError('permission-denied', 'Sem permissão para consultar pedidos.');
  }
  if (!z.strictObject({}).safeParse(request.data).success) {
    throw new HttpsError('invalid-argument', 'Esta consulta não aceita parâmetros.');
  }

  return directory.get(usuarioMeta.collectionPath, async () => {
    const snapshot = await getDb()
      .collection(usuarioMeta.collectionPath)
      .where(
        Filter.or(
          Filter.where('colaborador', '==', true),
          Filter.where('jaFoiColaborador', '==', true),
          Filter.where('isSuperUser', '==', true),
          Filter.where('jaFoiSuperUser', '==', true),
        ),
      )
      .select('nome', 'externalId')
      .get();
    return snapshot.docs
      .flatMap((doc) => {
        const data = doc.data();
        if (data.externalId != null) return [];
        const result = vendedoresPedidoSchema.element.safeParse({ uid: doc.id, nome: data.nome });
        return result.success ? [result.data] : [];
      })
      .sort((a, b) => a.nome.localeCompare(b.nome, 'pt-BR') || a.uid.localeCompare(b.uid));
  });
}

export const listarVendedoresPedido = onCall(listarVendedoresPedidoHandler);
