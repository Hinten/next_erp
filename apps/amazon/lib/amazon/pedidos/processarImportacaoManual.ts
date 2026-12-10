import type { Firestore } from 'firebase-admin/firestore';
import { isFailedPrecondition, isNotFound } from '@delfrance/data/admin';
import { importacaoManualAmazonCollection } from '@delfrance/data/admin/collections';
import {
  importacaoManualAmazonSchema,
  type ResultadoImportacaoManualAmazon,
  STATUS_IMPORTACAO_MANUAL_AMAZON as STATUS,
  type TarefaImportacaoManualAmazon,
  ttlExpirado,
} from '@delfrance/schemas';

import {
  type DepsExecucaoAmazon,
  type ResultadoNotificacaoAmazon,
  processarNotificacaoAmazon,
  TASK_MAX_ATTEMPTS,
} from '../notificacoes/notificacao';
import { AmazonCancelamentoRecenteError } from './erros';
import { makePedidoIdAmazon } from './orderIds';

function resultadoManual(
  desfecho: ResultadoNotificacaoAmazon,
  pedidoId: string,
): ResultadoImportacaoManualAmazon {
  switch (desfecho.kind) {
    case 'importado':
      return { status: desfecho.detalhe?.acao ?? STATUS.atualizado, pedidoId, motivo: null };
    case 'sem-mudanca':
    case 'obsoleto':
      return { status: STATUS.semMudanca, pedidoId, motivo: null };
    case 'cancelado-nao-importado':
    case 'reversao-nao-importada':
    case 'marketplace-estrangeiro':
      return { status: STATUS.ignorado, pedidoId: null, motivo: desfecho.kind };
    case 'adiado':
      return { status: STATUS.falhou, pedidoId: null, motivo: desfecho.motivo };
    case 'conta-inexistente':
    case 'vendedor-mudou':
    case 'pedido-inexistente':
    case 'recusa-deterministica':
      return { status: STATUS.falhou, pedidoId: null, motivo: desfecho.kind };
  }
}

export async function processarImportacaoManualAmazon(
  db: Firestore,
  tarefa: TarefaImportacaoManualAmazon,
  deps: DepsExecucaoAmazon,
): Promise<ResultadoImportacaoManualAmazon | null> {
  const ref = importacaoManualAmazonCollection.docRef(db, {}, tarefa.solicitacaoId);
  const primeiraLeitura = await ref.get();
  const primeiraVersao = primeiraLeitura.updateTime;
  if (primeiraVersao === undefined) return null;
  const solicitacao = importacaoManualAmazonSchema.parse(primeiraLeitura.data());
  if (solicitacao.resultado !== null || ttlExpirado(solicitacao.expiraEm, deps.agora())) {
    return solicitacao.resultado;
  }

  const { integracaoId, amazonOrderId, sellerId } = solicitacao;
  const pedidoId = makePedidoIdAmazon(integracaoId, amazonOrderId);
  const ultimaTentativa = (deps.registro.tentativa ?? 0) + 1 >= TASK_MAX_ATTEMPTS;
  let resultado: ResultadoImportacaoManualAmazon | null = null;

  try {
    const desfecho = await processarNotificacaoAmazon(
      db,
      {
        origem: 'manual',
        solicitacaoId: tarefa.solicitacaoId,
        contaId: integracaoId,
        amazonOrderId,
        sellerId,
        registrarGravacao: (lote, gravacao) => {
          lote.update(
            ref,
            { gravacao: solicitacao.gravacao ?? gravacao },
            {
              lastUpdateTime: primeiraVersao,
            },
          );
        },
      },
      deps,
    );
    resultado = resultadoManual(desfecho, pedidoId);
  } catch (err) {
    if (!ultimaTentativa || !(err instanceof AmazonCancelamentoRecenteError)) throw err;
    resultado = { status: STATUS.falhou, pedidoId: null, motivo: 'cancelamento-recente' };
  } finally {
    // On the final failed dispatch publish an operator-facing result and let the
    // original rejection propagate to the task runtime.
    if (resultado !== null || ultimaTentativa) {
      resultado = await finalizar(
        resultado ?? {
          status: STATUS.falhou,
          pedidoId: null,
          motivo: 'tentativas-esgotadas',
        },
      );
    }
  }
  return resultado;

  async function finalizar(
    desfecho: ResultadoImportacaoManualAmazon,
  ): Promise<ResultadoImportacaoManualAmazon | null> {
    for (let tentativa = 0; ; tentativa += 1) {
      const atual = await ref.get();
      if (atual.updateTime === undefined) return null;
      const registro = importacaoManualAmazonSchema.parse(atual.data());
      if (registro.resultado !== null) return registro.resultado;
      if (ttlExpirado(registro.expiraEm, deps.agora())) return null;

      const final =
        registro.gravacao === null
          ? desfecho
          : {
              status: registro.gravacao,
              pedidoId,
              motivo: desfecho.status === STATUS.falhou ? 'pos-processamento' : null,
            };
      try {
        await ref.update({ resultado: final }, { lastUpdateTime: atual.updateTime });
        return final;
      } catch (err) {
        if (isNotFound(err)) return null;
        if (!isFailedPrecondition(err) || tentativa >= 2) throw err;
      }
    }
  }
}
