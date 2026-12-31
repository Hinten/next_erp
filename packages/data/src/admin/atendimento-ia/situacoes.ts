/** How a customer reads the state of an order. The ERP's own labels are for operators. */
import type { EstadoFrete, EstadoPedido } from '@delfrance/schemas';

/** `null`: not an order yet, only a draft or a cart. It is neither shown nor a proof. */
export const SITUACAO_DO_PEDIDO = {
  iniciado: null,
  carrinho: null,
  carrinhoAbandonado: null,
  escolhendoFormaDePagamento: 'aguardando pagamento',
  aguardandoConfirmacaoDePagamento: 'aguardando a confirmação do pagamento',
  pagamentoNaoRealizado: 'pagamento não realizado',
  emAnalise: 'pagamento em análise',
  emProcessamento: 'em processamento',
  pago: 'pagamento confirmado',
  estornadoParcialmente: 'estornado em parte',
  estornadoIntegralmente: 'estornado',
  processandoCancelamento: 'cancelamento em andamento',
  cancelado: 'cancelado',
  // Never accuse a customer: a person explains.
  fraude: 'precisa de uma pessoa da equipe',
  finalizado: 'concluído',
  error: 'precisa de uma pessoa da equipe',
} as const satisfies Record<EstadoPedido, string | null>;

const EM_PREPARACAO = 'em preparação';
const SEM_INFORMACAO = 'sem informação';

export const SITUACAO_DA_ENTREGA = {
  fulfillment: EM_PREPARACAO,
  iniciado: EM_PREPARACAO,
  aguardandoAutorizacao: EM_PREPARACAO,
  aguardandoNFe: EM_PREPARACAO,
  aguardandoValidacaoTransporadora: EM_PREPARACAO,
  despachoAutorizado: EM_PREPARACAO,
  aguardandoAgendamento: EM_PREPARACAO,
  despachoNegado: EM_PREPARACAO,
  emSeparacao: EM_PREPARACAO,
  empacotado: 'embalado, aguardando envio',
  aguardandoPostagem: 'embalado, aguardando envio',
  checkFinalizado: 'embalado, aguardando envio',
  postado: 'enviado',
  recebidoPelaTransportadora: 'com a transportadora',
  aCaminho: 'a caminho',
  tentandoRealizarEntrega: 'saiu para entrega',
  entregue: 'entregue',
  falhaNaEntrega: 'a entrega falhou',
  suspenso: 'entrega suspensa',
  enderecoNaoEncontrado: 'endereço não encontrado',
  aCaminhoDoRemetente: 'voltando para a loja',
  devolvido: 'devolvido para a loja',
  objetoExtraviado: 'extraviado pela transportadora',
  cancelado: 'envio cancelado',
  desconhecido: SEM_INFORMACAO,
  error: SEM_INFORMACAO,
  aguardandoRetirada: 'disponível para retirada',
} as const satisfies Record<EstadoFrete, string>;

/** Undefined for a value this app does not know, which a legacy document may hold. */
export const situacaoDoPedido = (estado: string): string | null | undefined =>
  Object.hasOwn(SITUACAO_DO_PEDIDO, estado)
    ? SITUACAO_DO_PEDIDO[estado as EstadoPedido]
    : undefined;
export const situacaoDaEntrega = (estado: string): string =>
  Object.hasOwn(SITUACAO_DA_ENTREGA, estado)
    ? SITUACAO_DA_ENTREGA[estado as EstadoFrete]
    : SEM_INFORMACAO;
