import { NextResponse } from 'next/server';
import { PERMISSOES_IMPORTAR_PEDIDOS_MARKETPLACE } from '@delfrance/auth';
import {
  CODIGO_ERRO_PEDIDO_MANUAL_LI,
  CONTA_ID_LI_REGEX,
  respostaPedidoManualLiSchema,
  solicitacaoPedidoManualLiIdSchema,
} from '@delfrance/schemas';

import { verifyCaller } from '@/lib/auth/verifyCaller';
import { getAdminFirestore } from '@/lib/firebase/admin';
import { respostaIdInvalido, respostaLi } from '@/lib/lojaIntegrada/core/respond';
import { lerPedidoManualLi } from '@/lib/lojaIntegrada/pedidos/solicitacaoPedidoManualLi';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

export async function GET(
  req: Request,
  { params }: { params: Promise<{ id: string; solicitacaoId: string }> },
): Promise<NextResponse> {
  const auth = await verifyCaller(req, PERMISSOES_IMPORTAR_PEDIDOS_MARKETPLACE);
  if ('error' in auth) return auth.error;
  const { id, solicitacaoId } = await params;
  if (
    !CONTA_ID_LI_REGEX.test(id) ||
    !solicitacaoPedidoManualLiIdSchema.safeParse(solicitacaoId).success
  ) {
    return respostaIdInvalido();
  }

  const resposta = await lerPedidoManualLi(getAdminFirestore(), id, auth.caller.uid, solicitacaoId);
  if (resposta === null) {
    return respostaLi(
      404,
      CODIGO_ERRO_PEDIDO_MANUAL_LI.naoEncontrado,
      'Solicitação não encontrada.',
    );
  }
  return NextResponse.json(respostaPedidoManualLiSchema.parse(resposta), {
    headers: { 'Cache-Control': 'no-store' },
  });
}
