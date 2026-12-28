/**
 * `POST /api/marketplace/mercado-livre/devolucao/auditoria` — "Auditar devolução
 * no marketplace": run ONE check of a devolução's origin sale against Mercado
 * Livre now and answer the stored block.
 *
 * Body: `pedidoAuditoriaDevolucaoSchema` — `{ integracaoId, pedidoOrigemId,
 * entradaId }` (400 when it is not JSON or does not parse).
 *
 * - `200 { auditoria }` — the block as stored after the check. The watermark may
 *   have dropped THIS check in favour of a newer one; the answer is still the
 *   stored block. A target that stopped being valid (switch turned off, link
 *   removed) but already HAS an audit answers 200 too, with that audit closed as
 *   `indisponivel`;
 * - `422 { error }` — no audit exists and the request is not one this backend may
 *   run; `error` is the core's `motivoAlvoInvalido` code
 *   (`auditoria-nao-aplicavel` — not linked to that origin, or the operação has
 *   the switch off; `pedido-nao-importado` — not an order this ML conta imported).
 *
 * Everything the body names is RE-READ server-side by `conferirAuditoriaDevolucao`;
 * nothing is trusted from it. The verdict logic is
 * `lib/marketplace/devolucoes/auditoria.ts`; this file is wiring.
 *
 * ⚠️ Gated on `PERM.pedido.write`: the check WRITES the audit incidente on the
 * origin pedido (and may raise an aviso), so a read bit is not enough.
 * CORS is `proxy.ts` (every `/api/marketplace/*` route).
 */
import type { NextResponse } from 'next/server';
import { conferirAuditoriaDevolucao } from '@delfrance/data/admin/auditoria-devolucao';
import { CANAL_AUDITORIA_DEVOLUCAO, MOTIVO_AUDITORIA_INDISPONIVEL } from '@delfrance/schemas';

import { PERM, verifyCaller } from '@/lib/auth/verifyCaller';
import { getAdminFirestore } from '@/lib/firebase/admin';
import { isMercadoLivreError, mercadoLivreErrorResponse } from '@/lib/marketplace/core/respond';
import { depsAuditoriaDevolucao } from '@/lib/marketplace/devolucoes/auditoriaDeps';
import { criarLeitorAuditoriaMl } from '@/lib/marketplace/devolucoes/auditoriaLeitura';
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

  const db = getAdminFirestore();
  try {
    const conferencia = await conferirAuditoriaDevolucao(
      db,
      pedido,
      CANAL_AUDITORIA_DEVOLUCAO.mercadoLivre,
      criarLeitorAuditoriaMl({ db }),
      depsAuditoriaDevolucao(),
    );
    if (conferencia.auditoria === null) {
      // Only an invalid target leaves no block; the fallback is defensive.
      const motivo =
        conferencia.motivoAlvoInvalido ?? MOTIVO_AUDITORIA_INDISPONIVEL.auditoriaNaoAplicavel;
      console.warn('[mercado-livre] auditoria de devolução recusada', {
        entradaId: pedido.entradaId,
        pedidoOrigemId: pedido.pedidoOrigemId,
        motivo,
      });
      return jsonSemCache({ error: motivo }, 422);
    }
    return jsonSemCache({ auditoria: conferencia.auditoria });
  } catch (err) {
    if (isMercadoLivreError(err)) {
      const response = mercadoLivreErrorResponse(err);
      response.headers.set('Cache-Control', 'no-store');
      return response;
    }
    throw err;
  }
}
