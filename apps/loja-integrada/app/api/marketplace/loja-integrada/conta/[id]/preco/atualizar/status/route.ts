/**
 * `GET /api/marketplace/loja-integrada/conta/[id]/preco/atualizar/status` — what an "Atualizar
 * preços" request of the conta is doing. `?execucaoId=` names the request (the id the POST's 202
 * answered); without it, the conta's newest one, which is how a reloaded page finds its run again.
 * Requires `PERM.integracao.write`, the request's own bit. Answers 200
 * `respostaAndamentoAtualizacaoPrecoLiSchema`: `atualizacao: null` when nothing is recorded, or when
 * the id is another conta's. 400 `LI_ID_INVALIDO` for a conta id or an `execucaoId` off its shape.
 *
 * It only READS: at most three documents (`lib/lojaIntegrada/preco/situacaoPrecoLi.ts`), no Loja
 * Integrada call, no credential, no valve and no read switch — the price valve closing after a
 * request must not hide what became of it. It logs nothing: a card asks every few seconds.
 */
import { NextResponse } from 'next/server';
import { CONTA_ID_LI_REGEX, respostaAndamentoAtualizacaoPrecoLiSchema } from '@delfrance/schemas';

import { PERM, verifyCaller } from '@/lib/auth/verifyCaller';
import { getAdminFirestore } from '@/lib/firebase/admin';
import { respostaIdInvalido } from '@/lib/lojaIntegrada/core/respond';
import { ehIdExecucaoPrecoLi } from '@/lib/lojaIntegrada/preco/andamentoPrecoLi';
import { lerAndamentoAtualizacaoPrecoLi } from '@/lib/lojaIntegrada/preco/situacaoPrecoLi';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

export async function GET(
  req: Request,
  { params }: { params: Promise<{ id: string }> },
): Promise<NextResponse> {
  const auth = await verifyCaller(req, PERM.integracao.write);
  if ('error' in auth) return auth.error;
  const { id } = await params;
  if (!CONTA_ID_LI_REGEX.test(id)) return respostaIdInvalido();
  const execucaoId = new URL(req.url).searchParams.get('execucaoId');
  if (execucaoId !== null && !ehIdExecucaoPrecoLi(execucaoId)) return respostaIdInvalido();

  const atualizacao = await lerAndamentoAtualizacaoPrecoLi(getAdminFirestore(), {
    contaId: id,
    execucaoId,
    agoraMs: Date.now(),
  });
  return NextResponse.json(respostaAndamentoAtualizacaoPrecoLiSchema.parse({ atualizacao }), {
    headers: { 'Cache-Control': 'no-store' },
  });
}
