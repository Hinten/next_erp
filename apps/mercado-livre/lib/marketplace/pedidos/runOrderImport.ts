import type { Firestore } from 'firebase-admin/firestore';
import { millisToMicros } from '@delfrance/core/datetime';
import { createMercadoLivreApi } from '@delfrance/integrations-mercado-livre';
import type { MercadoLivreContext } from '../core/mercadoLivre';
import { importPedidoMercadoLivre, type OrderImportResult } from './orderImport';

export async function runOrderImport(
  db: Firestore,
  ctx: MercadoLivreContext,
  orderId: number,
): Promise<OrderImportResult> {
  const channel = await ctx.resolveChannelContext();
  const api = createMercadoLivreApi({
    getAccessToken: channel.getAccessToken,
    onAccessTokenRejected: channel.invalidateAccessToken,
  });
  const nowMs = Date.now();
  return importPedidoMercadoLivre(
    { db, api, integracaoId: ctx.integracaoId, nowMs, nowUs: millisToMicros(nowMs) },
    orderId,
  );
}
