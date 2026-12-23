/**
 * `POST /api/marketplace/mercado-livre/devolucao/auditoria/consulta` — ask Mercado
 * Livre NOW about the return of a sale that has no devolução pedido in the ERP.
 *
 * The claim reaches the ERP as an incidente on the sale; the devolução pedido is a
 * human step that may come days later, and the stored audit only starts with it.
 *
 * Body: `pedidoConsultaDevolucaoSchema` — `{ integracaoId, pedidoOrigemId }`, strict.
 * Same reader and verdicts as the sibling `auditoria` route, over the whole sale (there
 * is no devolução to narrow a pack by), but ⚠️ it STORES NOTHING: no incidente, no
 * aviso, no re-check (`consultarDevolucaoNoCanal`).
 *
 * - `200 { consulta }` — also when ML could not be asked (`motivoIndisponivel`) or a
 *   verdict is `desconhecido`;
 * - `422 { error }` — `pedido-nao-importado`, or `sem-devolucao-no-canal` when ML shows
 *   no claim for the sale;
 * - `400` for a body that is not JSON or does not parse.
 *
 * Gated on `PERM.pedido.write`, like the audit it stands in for. CORS is `proxy.ts`.
 */
import type { NextResponse } from 'next/server';
import { consultarDevolucaoNoCanal } from '@delfrance/data/admin/auditoria-devolucao';
import { CANAL_AUDITORIA_DEVOLUCAO } from '@delfrance/schemas';

import { PERM, verifyCaller } from '@/lib/auth/verifyCaller';
import { getAdminFirestore } from '@/lib/firebase/admin';
import { isMercadoLivreError, mercadoLivreErrorResponse } from '@/lib/marketplace/core/respond';
import { depsAuditoriaDevolucao } from '@/lib/marketplace/devolucoes/auditoriaDeps';
import { criarLeitorAuditoriaMl } from '@/lib/marketplace/devolucoes/auditoriaLeitura';
import {
  corpoConsultaInvalido,
  jsonSemCache,
  lerPedidoConsulta,
} from '@/lib/marketplace/devolucoes/rotaAuditoria';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

export async function POST(req: Request): Promise<NextResponse> {
  const auth = await verifyCaller(req, PERM.pedido.write);
  if ('error' in auth) {
    auth.error.headers.set('Cache-Control', 'no-store');
    return auth.error;
  }

  const pedido = await lerPedidoConsulta(req);
  if (pedido === null) return corpoConsultaInvalido();

  const db = getAdminFirestore();
  try {
    const consulta = await consultarDevolucaoNoCanal(
      db,
      pedido,
      CANAL_AUDITORIA_DEVOLUCAO.mercadoLivre,
      criarLeitorAuditoriaMl({ db }),
      { agoraUs: depsAuditoriaDevolucao().agoraUs },
    );
    if (!consulta.ok) return jsonSemCache({ error: consulta.motivo }, 422);
    return jsonSemCache({ consulta: consulta.consulta });
  } catch (err) {
    if (isMercadoLivreError(err)) {
      const response = mercadoLivreErrorResponse(err);
      response.headers.set('Cache-Control', 'no-store');
      return response;
    }
    throw err;
  }
}
