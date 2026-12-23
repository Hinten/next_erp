/**
 * `POST /api/marketplace/loja-integrada/enviar-precos/resultados` — what became of the price sends
 * a manual push queued. Body `corpoResultadosPrecoLiSchema` (`{ chaves[1..30] }`, strict): the
 * `chaveResultado` of each queued row. Requires `PERM.integracao.write`, the push's own bit. Answers
 * 200 `respostaResultadosPrecoLiSchema`; a key with no result yet is left out.
 *
 * A POST that only READS: the keys do not fit a query string. One `getAll` by id
 * (`lib/lojaIntegrada/preco/resultadosPrecoLi.ts`), at most 30 documents: no query, no Loja
 * Integrada call, no credential, no valve and no read switch — the price valve closing after a push
 * must not hide what its sends did. It logs nothing: a dialog asks every few seconds.
 */
import { NextResponse } from 'next/server';
import { corpoResultadosPrecoLiSchema, respostaResultadosPrecoLiSchema } from '@delfrance/schemas';

import { PERM, verifyCaller } from '@/lib/auth/verifyCaller';
import { getAdminFirestore } from '@/lib/firebase/admin';
import { lerCorpoLi } from '@/lib/lojaIntegrada/core/respond';
import { lerResultadosPrecoLi } from '@/lib/lojaIntegrada/preco/resultadosPrecoLi';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

export async function POST(req: Request): Promise<NextResponse> {
  const auth = await verifyCaller(req, PERM.integracao.write);
  if ('error' in auth) return auth.error;

  const corpo = await lerCorpoLi(req, corpoResultadosPrecoLiSchema);
  if (!corpo.ok) return corpo.resposta;

  const resultados = await lerResultadosPrecoLi(getAdminFirestore(), corpo.dados.chaves);
  return NextResponse.json(respostaResultadosPrecoLiSchema.parse({ resultados }), {
    headers: { 'Cache-Control': 'no-store' },
  });
}
