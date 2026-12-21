/**
 * `POST /api/marketplace/shopee/devolucao/auditoria/ciente` — the operator
 * acknowledged a devolução's audit (`ROTAS_AUDITORIA_DEVOLUCAO.shopee.ciente`):
 * stamp `cienteEm` (first time only) and resolve the `devolucaoComImpacto`
 * aviso, through the shared core's `registrarCienteAuditoria`. No Shopee call.
 *
 * Body: `{ integracaoId, pedidoOrigemId, entradaId }` (the same strict contract
 * as the check route).
 *
 * Answers (all `Cache-Control: no-store`):
 * - 400 `SHOPEE_AUDITORIA_CORPO_INVALIDO` — not JSON, or not the contract;
 * - 200 `{ auditoria }` — the block after the stamp (idempotent: a second
 *   "Ciente" answers the stored block, its first `cienteEm` untouched);
 * - 404 `SHOPEE_AUDITORIA_INEXISTENTE` — no audit for that entrada on that
 *   origin, or it belongs to another conta.
 *
 * ⚠️ Gated on `PERM.pedido.write`, like the check route.
 */
import { NextResponse } from 'next/server';
import { registrarCienteAuditoria } from '@delfrance/data/admin/auditoria-devolucao';

import { PERM, verifyCaller } from '@/lib/auth/verifyCaller';
import { getAdminFirestore } from '@/lib/firebase/admin';
import {
  CODIGO_AUDITORIA_INEXISTENTE,
  MSG_AUDITORIA_INEXISTENTE,
  depsDeAuditoria,
  lerPedidoAuditoria,
} from '@/lib/shopee/devolucoes/rotaAuditoria';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

async function responder(req: Request): Promise<NextResponse> {
  const auth = await verifyCaller(req, PERM.pedido.write);
  if ('error' in auth) return auth.error;

  const lido = await lerPedidoAuditoria(req);
  if (!lido.ok) return NextResponse.json(lido.corpo, { status: 400 });

  const auditoria = await registrarCienteAuditoria(
    getAdminFirestore(),
    lido.pedido,
    depsDeAuditoria(Date.now()),
  );
  if (auditoria === null) {
    return NextResponse.json(
      { error: MSG_AUDITORIA_INEXISTENTE, code: CODIGO_AUDITORIA_INEXISTENTE },
      { status: 404 },
    );
  }
  return NextResponse.json({ auditoria });
}

export async function POST(req: Request): Promise<NextResponse> {
  const res = await responder(req);
  res.headers.set('Cache-Control', 'no-store');
  return res;
}
