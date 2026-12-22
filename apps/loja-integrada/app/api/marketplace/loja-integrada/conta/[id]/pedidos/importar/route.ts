import { NextResponse } from 'next/server';
import { PERMISSOES_IMPORTAR_PEDIDOS_MARKETPLACE } from '@delfrance/auth';
import {
  CODIGO_ERRO_PEDIDO_MANUAL_LI,
  CONTA_ID_LI_REGEX,
  TIPO_TAREFA_PEDIDO_MANUAL_LI,
  corpoPedidoManualLiSchema,
  respostaInicioPedidoManualLiSchema,
} from '@delfrance/schemas';

import { verifyCaller } from '@/lib/auth/verifyCaller';
import { getAdminFirestore } from '@/lib/firebase/admin';
import {
  enfileirarPedidoManualLiAppHosting,
  regiaoDasFilasLiAppHosting,
  tarefasLiDesligadasNoAppHosting,
} from '@/lib/firebase/filasLi';
import { LiContaInativaError, LiContaNaoEncontradaError } from '@/lib/lojaIntegrada/core/erros';
import { lerContaLojaIntegrada } from '@/lib/lojaIntegrada/core/leituraDaConta';
import {
  lerCorpoLi,
  respostaChamadasDesligadas,
  respostaDeErroLi,
  respostaIdInvalido,
  respostaLi,
  respostaTarefasDesligadas,
} from '@/lib/lojaIntegrada/core/respond';
import { lerChaveDeChamadas } from '@/lib/lojaIntegrada/core/valvulas';
import { LiTarefasTransitoriasError } from '@/lib/lojaIntegrada/notificacoes/agendador';
import { registrarPedidoManualLi } from '@/lib/lojaIntegrada/pedidos/solicitacaoPedidoManualLi';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

export async function POST(
  req: Request,
  { params }: { params: Promise<{ id: string }> },
): Promise<NextResponse> {
  const auth = await verifyCaller(req, PERMISSOES_IMPORTAR_PEDIDOS_MARKETPLACE);
  if ('error' in auth) return auth.error;
  const { id } = await params;
  if (!CONTA_ID_LI_REGEX.test(id)) return respostaIdInvalido();
  const corpo = await lerCorpoLi(req, corpoPedidoManualLiSchema);
  if (!corpo.ok) return corpo.resposta;
  if (!lerChaveDeChamadas(process.env)) return respostaChamadasDesligadas();
  if (tarefasLiDesligadasNoAppHosting()) return respostaTarefasDesligadas();
  regiaoDasFilasLiAppHosting();

  const db = getAdminFirestore();
  const conta = await lerContaLojaIntegrada(db, id);
  if (conta === null) return respostaDeErroLi(new LiContaNaoEncontradaError(id));
  if (!conta.ativo) return respostaDeErroLi(new LiContaInativaError(id));

  const { solicitacaoId } = corpo.dados;
  const registrada = await registrarPedidoManualLi(
    db,
    id,
    auth.caller.uid,
    corpo.dados,
    Date.now(),
  );
  if (registrada === 'id-em-uso') {
    return respostaLi(
      409,
      CODIGO_ERRO_PEDIDO_MANUAL_LI.idEmUso,
      'Identificador de solicitação em uso.',
    );
  }
  if (registrada === 'pendente') {
    try {
      await enfileirarPedidoManualLiAppHosting({
        tipo: TIPO_TAREFA_PEDIDO_MANUAL_LI,
        solicitacaoId,
      });
    } catch (err) {
      if (!(err instanceof LiTarefasTransitoriasError)) throw err;
      return respostaLi(
        503,
        CODIGO_ERRO_PEDIDO_MANUAL_LI.filaIndisponivel,
        'Não foi possível confirmar o envio. Tente novamente com o mesmo número de pedido.',
      );
    }
  }
  return NextResponse.json(respostaInicioPedidoManualLiSchema.parse({ solicitacaoId }), {
    status: 202,
    headers: { 'Cache-Control': 'no-store' },
  });
}
