import type { Firestore } from 'firebase-admin/firestore';
import { isAlreadyExists } from '@delfrance/data/admin';
import { importacaoManualAmazonCollection } from '@delfrance/data/admin/collections';
import {
  CODIGO_ERRO_AMAZON,
  expiraEmApos,
  type ImportacaoManualAmazon,
  importacaoManualAmazonSchema,
  pedidoImportacaoManualAmazonSchema,
  sellerIdAmazonSchema,
  solicitacaoImportacaoPedidoAmazonIdSchema,
  STATUS_IMPORTACAO_MANUAL_AMAZON,
  TIPO_IMPORTACAO_MANUAL_AMAZON,
  ttlExpirado,
  type TarefaImportacaoManualAmazon,
} from '@delfrance/schemas';

import { lerContaAmazon } from '../core/contas';
import { AmazonTarefasTransitoriasError } from '../core/filaTarefas';
import { respostaJson } from '../core/respond';
import { lerChaveDeChamadasAmazon } from '../core/valvulas';

interface DepsStatus {
  readonly db: () => Firestore;
  readonly agora: () => number;
}

interface DepsSolicitacao extends DepsStatus {
  readonly ambiente: Readonly<Record<string, string | undefined>>;
  readonly filaDesligada: boolean;
  readonly enfileirar: (tarefa: TarefaImportacaoManualAmazon) => Promise<void>;
}

function erro(status: number, code: string, mensagem: string) {
  return respostaJson(status, { code, error: mensagem });
}

export async function solicitarImportacaoManualAmazon(
  req: Request,
  uid: string,
  deps: DepsSolicitacao,
) {
  let corpo: unknown;
  try {
    corpo = await req.json();
  } catch (err) {
    if (!(err instanceof SyntaxError)) throw err;
    corpo = null;
  }
  const leitura = pedidoImportacaoManualAmazonSchema.safeParse(corpo);
  if (!leitura.success) {
    return erro(400, 'AMAZON_IMPORTACAO_CORPO_INVALIDO', 'Confira o número do pedido Amazon.');
  }

  if (!lerChaveDeChamadasAmazon(deps.ambiente)) {
    return erro(
      503,
      CODIGO_ERRO_AMAZON.CHAMADAS_DESLIGADAS,
      'As chamadas à Amazon estão desligadas.',
    );
  }
  if (deps.filaDesligada) {
    return erro(503, 'AMAZON_IMPORTACAO_FILA_DESLIGADA', 'A fila de importação está desligada.');
  }

  const { integracaoId, amazonOrderId, solicitacaoId } = leitura.data;
  const db = deps.db();
  const conta = await lerContaAmazon(db, integracaoId);
  if (conta === null) {
    return erro(404, 'AMAZON_IMPORTACAO_CONTA_INEXISTENTE', 'A conta Amazon não foi encontrada.');
  }
  if (conta.conta.ativo === false) {
    return erro(409, 'AMAZON_IMPORTACAO_CONTA_INATIVA', 'A conta Amazon está inativa.');
  }
  const seller = sellerIdAmazonSchema.safeParse(conta.conta.selling_partner_id);
  if (!seller.success) {
    return erro(409, 'AMAZON_IMPORTACAO_CONTA_DESCONECTADA', 'Conecte a conta à Amazon primeiro.');
  }

  const agora = deps.agora();
  const ref = importacaoManualAmazonCollection.docRef(db, {}, solicitacaoId);
  const registro: ImportacaoManualAmazon = {
    uid,
    integracaoId,
    amazonOrderId,
    sellerId: seller.data,
    gravacao: null,
    resultado: null,
    expiraEm: expiraEmApos(agora, 1),
  };
  try {
    await ref.create(registro);
  } catch (err) {
    if (!isAlreadyExists(err)) throw err;
    const raw = (await ref.get()).data();
    const anterior = raw === undefined ? undefined : importacaoManualAmazonSchema.parse(raw);
    if (
      anterior === undefined ||
      anterior.uid !== uid ||
      anterior.integracaoId !== integracaoId ||
      anterior.amazonOrderId !== amazonOrderId ||
      anterior.sellerId !== seller.data ||
      ttlExpirado(anterior.expiraEm, agora)
    ) {
      return erro(
        409,
        'AMAZON_IMPORTACAO_SOLICITACAO_INDISPONIVEL',
        'Inicie uma nova solicitação.',
      );
    }
    if (anterior.resultado !== null || anterior.gravacao !== null) {
      return respostaJson(202, { solicitacaoId });
    }
  }

  try {
    await deps.enfileirar({ tipo: TIPO_IMPORTACAO_MANUAL_AMAZON, solicitacaoId });
  } catch (err) {
    if (!(err instanceof AmazonTarefasTransitoriasError)) throw err;
    return erro(
      503,
      'AMAZON_IMPORTACAO_ENFILEIRAMENTO_INCERTO',
      'Não foi possível confirmar o envio. Tente novamente.',
    );
  }
  return respostaJson(202, { solicitacaoId });
}

export async function lerStatusImportacaoManualAmazon(req: Request, uid: string, deps: DepsStatus) {
  const busca = new URL(req.url).searchParams;
  const id = solicitacaoImportacaoPedidoAmazonIdSchema.safeParse(busca.get('solicitacaoId'));
  if (!id.success || busca.size !== 1) {
    return erro(400, 'AMAZON_IMPORTACAO_CONSULTA_INVALIDA', 'Solicitação inválida.');
  }

  const ref = importacaoManualAmazonCollection.docRef(deps.db(), {}, id.data);
  const raw = (await ref.get()).data();
  const registro = raw === undefined ? undefined : importacaoManualAmazonSchema.parse(raw);
  if (
    registro === undefined ||
    registro.uid !== uid ||
    ttlExpirado(registro.expiraEm, deps.agora())
  ) {
    return erro(
      404,
      'AMAZON_IMPORTACAO_SOLICITACAO_INEXISTENTE',
      'Solicitação não encontrada ou expirada.',
    );
  }
  return respostaJson(
    200,
    registro.resultado ?? {
      status: STATUS_IMPORTACAO_MANUAL_AMAZON.pendente,
      pedidoId: null,
      motivo: null,
    },
  );
}
