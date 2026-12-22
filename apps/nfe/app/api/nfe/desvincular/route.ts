/**
 * `POST /api/nfe/desvincular` — "Desvincular NF-e": move a pedido's NF-e (and
 * its CC-e records) onto a new `cancelado` copy pedido, so the original can be
 * re-emitted with a new número (`desvincularNFe`, one Admin transaction).
 *
 * No SEFAZ call, so no certificate and no `comPrazoSefazDaRequisicao`. Needs
 * `PERM.fiscal.write` AND `PERM.pedido.write`: it writes a fiscal document and
 * creates a pedido.
 *
 * Returns:
 *   200 { pedidoCopiaId, numeroCopia, chave, reused } — moved (or already moved)
 *   400  bad body
 *   401  no/invalid token
 *   403  insufficient perm
 *   404  pedido or NF-e not found
 *   409  { error, code } — `NFeDesvinculoError`: the note cannot be moved now
 *   500  anything else
 */
import { NextResponse } from 'next/server';
import { z } from 'zod';

import { CHAVE_NFE_REGEX } from '@delfrance/schemas';

import { authError, PERM, verifyCaller } from '@/lib/nfe/auth';
import { getAdminFirestore } from '@/lib/firebase/admin';
import { safeLog } from '@/lib/nfe/log';
import { desvincularNFe, NFeDesvinculoError, NFePedidoNotFoundError } from '@/lib/nfe/orchestrator';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

const bodySchema = z.strictObject({
  pedidoId: z.string().min(1).max(200),
  // The specific nfev4 doc id — a pedido may hold more than one NF-e.
  nfeId: z.string().min(1).max(200),
  // The chave the operator confirmed: a slot holding another one is a 409.
  chave: z.string().regex(CHAVE_NFE_REGEX, 'chave de acesso inválida'),
});

export async function POST(req: Request): Promise<NextResponse> {
  const auth = await verifyCaller(req, PERM.fiscal.write | PERM.pedido.write);
  if ('error' in auth) return auth.error;

  let body: z.infer<typeof bodySchema>;
  try {
    body = bodySchema.parse(await req.json());
  } catch (e) {
    if (e instanceof z.ZodError) {
      return authError(400, { error: 'Bad body', code: e.issues[0]?.message });
    }
    if (e instanceof SyntaxError) {
      return authError(400, { error: 'Bad JSON body' });
    }
    throw e;
  }

  try {
    const result = await desvincularNFe(getAdminFirestore(), {
      ...body,
      uid: auth.caller.uid,
    });
    return NextResponse.json(result, { status: 200 });
  } catch (e) {
    if (e instanceof NFePedidoNotFoundError) {
      return authError(404, { error: e.message });
    }
    if (e instanceof NFeDesvinculoError) {
      return authError(409, { error: e.message, code: e.code });
    }
    safeLog('error', '[nfe/desvincular]', e);
    return authError(500, {
      error: e instanceof Error ? e.message : 'Erro interno',
      code: e instanceof Error ? e.name : undefined,
    });
  }
}
