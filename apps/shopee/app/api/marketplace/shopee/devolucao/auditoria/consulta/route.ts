/**
 * `POST /api/marketplace/shopee/devolucao/auditoria/consulta` — ask Shopee NOW about
 * the return of a sale that has no devolução pedido in the ERP
 * (`ROTAS_AUDITORIA_DEVOLUCAO.shopee.consulta`). The ML twin is under
 * `apps/mercado-livre/app/api/marketplace/mercado-livre/devolucao/auditoria/consulta`.
 *
 * Shopee's return reaches the ERP as an incidente on the sale; the devolução pedido is
 * a human step that may come days later, and the stored audit only starts with it.
 *
 * Body: `{ integracaoId, pedidoOrigemId }` (`pedidoConsultaDevolucaoSchema`, strict).
 * Same reader and verdicts as the sibling `auditoria` route, but ⚠️ it STORES NOTHING:
 * no incidente, no aviso, no re-check (`consultarDevolucaoNoCanal`).
 *
 * Answers (all `Cache-Control: no-store`):
 * - 400 `SHOPEE_AUDITORIA_CORPO_INVALIDO`;
 * - 200 `{ consulta }` — also when Shopee could not be asked (`motivoIndisponivel`) or
 *   a verdict is `desconhecido`;
 * - 422 `{ error }` — `pedido-nao-importado`, or `sem-devolucao-no-canal` when Shopee
 *   shows no return for the order;
 * - the shared Shopee error mapper for OUR misconfiguration.
 *
 * Gated on `PERM.pedido.write`, like the audit it stands in for: the same operators,
 * and each call spends the shop's rate limit.
 */
import { NextResponse } from 'next/server';
import { consultarDevolucaoNoCanal } from '@delfrance/data/admin/auditoria-devolucao';
import { CANAL_AUDITORIA_DEVOLUCAO } from '@delfrance/schemas';

import { PERM, verifyCaller } from '@/lib/auth/verifyCaller';
import { getAdminFirestore } from '@/lib/firebase/admin';
import { isShopeeError, shopeeErrorResponse } from '@/lib/shopee/core/respond';
import {
  criarCacheMetricasShopee,
  criarLeitorAuditoriaShopee,
} from '@/lib/shopee/devolucoes/leitorAuditoria';
import { depsDeAuditoria, lerPedidoConsulta } from '@/lib/shopee/devolucoes/rotaAuditoria';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

async function responder(req: Request): Promise<NextResponse> {
  const auth = await verifyCaller(req, PERM.pedido.write);
  if ('error' in auth) return auth.error;

  const lido = await lerPedidoConsulta(req);
  if (!lido.ok) return NextResponse.json(lido.corpo, { status: 400 });

  const db = getAdminFirestore();
  const { agoraUs } = depsDeAuditoria(Date.now());
  try {
    const consulta = await consultarDevolucaoNoCanal(
      db,
      lido.pedido,
      CANAL_AUDITORIA_DEVOLUCAO.shopee,
      criarLeitorAuditoriaShopee({ db, agoraUs, cacheMetricas: criarCacheMetricasShopee() }),
      { agoraUs },
    );
    if (!consulta.ok) return NextResponse.json({ error: consulta.motivo }, { status: 422 });
    return NextResponse.json({ consulta: consulta.consulta });
  } catch (err) {
    if (isShopeeError(err)) return shopeeErrorResponse(err);
    throw err;
  }
}

export async function POST(req: Request): Promise<NextResponse> {
  const res = await responder(req);
  res.headers.set('Cache-Control', 'no-store');
  return res;
}
