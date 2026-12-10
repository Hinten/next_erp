import type { Firestore } from 'firebase-admin/firestore';
import { pedidoManualLojaIntegradaCollection } from '@delfrance/data/admin/collections';
import { isFailedPrecondition, isNotFound } from '@delfrance/data/admin/grpcErrors';
import {
  ORIGEM_NOTIFICACAO_LI,
  STATUS_PEDIDO_MANUAL_LI,
  TIPO_TAREFA_LI,
  pedidoManualLiSchema,
  tarefaPedidoManualLiSchema,
  type StatusPedidoManualLi,
} from '@delfrance/schemas';
import {
  criarPipelineLi,
  type DepsTarefaLi,
  type ResultadoNotificacaoLi,
} from '../notificacoes/notificacao';

function statusDoResultado(resultado: ResultadoNotificacaoLi | undefined): StatusPedidoManualLi {
  if (resultado === undefined) return STATUS_PEDIDO_MANUAL_LI.tentativasEsgotadas;
  switch (resultado.kind) {
    case 'importado':
      return STATUS_PEDIDO_MANUAL_LI.sincronizado;
    case 'adiado':
      return resultado.motivo;
    case 'recusa-deterministica':
    case 'importador-ausente':
      return STATUS_PEDIDO_MANUAL_LI.recusado;
    case 'conta-inexistente':
    case 'hub':
    case 'obsoleto':
    case 'pedido-inexistente':
    case 'sem-mudanca':
    case 'situacao-desconhecida':
      return resultado.kind;
  }
}

export async function despacharPedidoManualLi(
  db: Firestore,
  dados: unknown,
  tentativa: number,
  deps: DepsTarefaLi,
): Promise<{ solicitacaoId: string | null; status: string }> {
  const tarefa = tarefaPedidoManualLiSchema.safeParse(dados);
  if (!tarefa.success) return { solicitacaoId: null, status: 'payload-invalido' };

  const { solicitacaoId } = tarefa.data;
  const ref = pedidoManualLojaIntegradaCollection.docRef(db, {}, solicitacaoId);
  const snap = await ref.get();
  if (!snap.updateTime) return { solicitacaoId, status: 'solicitacao-ausente' };
  const solicitacao = pedidoManualLiSchema.parse(snap.data());
  if (solicitacao.status !== STATUS_PEDIDO_MANUAL_LI.pendente) {
    return { solicitacaoId, status: solicitacao.status };
  }

  const resultado = await criarPipelineLi(deps).handleTask(
    db,
    {
      tipo: TIPO_TAREFA_LI.pedido,
      contaId: solicitacao.contaId,
      numero: solicitacao.numero,
      origem: ORIGEM_NOTIFICACAO_LI.manual,
      dataModificacaoLi: null,
      solicitacaoId,
    },
    tentativa,
  );
  const status = statusDoResultado(resultado.result);
  try {
    await ref.update({ status }, { lastUpdateTime: snap.updateTime });
  } catch (err) {
    if (isNotFound(err) || isFailedPrecondition(err)) {
      const atual = await ref.get();
      if (!atual.exists) return { solicitacaoId, status: 'solicitacao-ausente' };
      const atualizada = pedidoManualLiSchema.parse(atual.data());
      if (atualizada.status !== STATUS_PEDIDO_MANUAL_LI.pendente) {
        return { solicitacaoId, status: atualizada.status };
      }
    }
    throw err;
  }
  return { solicitacaoId, status };
}
