/**
 * `POST /api/marketplace/mercado-livre/devolucao/auditoria/ciente` — the operator
 * acknowledged a devolução audit: stamp `cienteEm` (first time only) and resolve
 * its `devolucaoComImpacto` aviso. No Mercado Livre call.
 *
 * Body: `pedidoAuditoriaDevolucaoSchema` (400 when it is not JSON or does not
 * parse). `200 { auditoria }` — the stored block; `404` — there is no audit for
 * that devolução on that origin under that conta.
 *
 * ⚠️ Gated on `PERM.pedido.write`, like the check itself: it writes the audit
 * incidente and resolves an aviso. CORS is `proxy.ts`.
 */
import type { NextResponse } from 'next/server';
import { registrarCienteAuditoria } from '@delfrance/data/admin/auditoria-devolucao';

import { PERM, verifyCaller } from '@/lib/auth/verifyCaller';
import { getAdminFirestore } from '@/lib/firebase/admin';
import { depsAuditoriaDevolucao } from '@/lib/marketplace/devolucoes/auditoriaDeps';
import {
  corpoAuditoriaInvalido,
  jsonSemCache,
  lerPedidoAuditoria,
} from '@/lib/marketplace/devolucoes/rotaAuditoria';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

export async function POST(req: Request): Promise<NextResponse> {
  const auth = await verifyCaller(req, PERM.pedido.write);
  if ('error' in auth) {
    auth.error.headers.set('Cache-Control', 'no-store');
    return auth.error;
  }

  const pedido = await lerPedidoAuditoria(req);
  if (pedido === null) return corpoAuditoriaInvalido();

  const auditoria = await registrarCienteAuditoria(
    getAdminFirestore(),
    pedido,
    depsAuditoriaDevolucao(),
  );
  if (auditoria === null) {
    return jsonSemCache(
      { error: 'Auditoria não encontrada para esta devolução.', code: 'AUDITORIA_NAO_ENCONTRADA' },
      404,
    );
  }
  return jsonSemCache({ auditoria });
}
