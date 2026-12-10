import { z } from 'zod';
import { contaIdLiSchema, numeroPedidoLiSchema } from './notificacaoLojaIntegrada';
import { ttlExpiry } from './shared/ttl';

export const solicitacaoPedidoManualLiIdSchema = z.uuidv4();
export const corpoPedidoManualLiSchema = z.strictObject({
  numero: numeroPedidoLiSchema,
  solicitacaoId: solicitacaoPedidoManualLiIdSchema,
});
export type CorpoPedidoManualLi = z.infer<typeof corpoPedidoManualLiSchema>;

export const CODIGO_ERRO_PEDIDO_MANUAL_LI = {
  naoEncontrado: 'LI_PEDIDO_MANUAL_NAO_ENCONTRADO',
  idEmUso: 'LI_PEDIDO_MANUAL_ID_EM_USO',
  filaIndisponivel: 'LI_PEDIDO_MANUAL_FILA_INDISPONIVEL',
} as const;
export type CodigoErroPedidoManualLi =
  (typeof CODIGO_ERRO_PEDIDO_MANUAL_LI)[keyof typeof CODIGO_ERRO_PEDIDO_MANUAL_LI];

export const respostaInicioPedidoManualLiSchema = corpoPedidoManualLiSchema.pick({
  solicitacaoId: true,
});
export type RespostaInicioPedidoManualLi = z.infer<typeof respostaInicioPedidoManualLiSchema>;

export const statusPedidoManualLiSchema = z.enum([
  'pendente',
  'sincronizado',
  'sem-mudanca',
  'obsoleto',
  'hub',
  'situacao-desconhecida',
  'pedido-inexistente',
  'conta-inexistente',
  'conta-inativa',
  'credencial-ausente',
  'credencial-invalida',
  'conta-parada',
  'chamadas-desligadas',
  'recusado',
  'tentativas-esgotadas',
]);
export type StatusPedidoManualLi = z.infer<typeof statusPedidoManualLiSchema>;
export const STATUS_PEDIDO_MANUAL_LI = {
  pendente: 'pendente',
  sincronizado: 'sincronizado',
  semMudanca: 'sem-mudanca',
  obsoleto: 'obsoleto',
  hub: 'hub',
  situacaoDesconhecida: 'situacao-desconhecida',
  pedidoInexistente: 'pedido-inexistente',
  contaInexistente: 'conta-inexistente',
  contaInativa: 'conta-inativa',
  credencialAusente: 'credencial-ausente',
  credencialInvalida: 'credencial-invalida',
  contaParada: 'conta-parada',
  chamadasDesligadas: 'chamadas-desligadas',
  recusado: 'recusado',
  tentativasEsgotadas: 'tentativas-esgotadas',
} as const satisfies Record<string, StatusPedidoManualLi>;

export const respostaPedidoManualLiSchema = z.object({
  status: statusPedidoManualLiSchema,
  criadoEmMs: z.number().int().nonnegative(),
});
export type RespostaPedidoManualLi = z.infer<typeof respostaPedidoManualLiSchema>;

// Admin-only collection, outside ALL_DOMAINS.
export const COLECAO_PEDIDOS_MANUAIS_LI = 'importacoesManuaisPedidoLojaIntegrada';
export const pedidoManualLiSchema = respostaPedidoManualLiSchema.extend({
  contaId: contaIdLiSchema,
  numero: numeroPedidoLiSchema,
  uid: z.string().min(1),
  expiraEm: ttlExpiry(),
});

export const TIPO_TAREFA_PEDIDO_MANUAL_LI = 'pedido-manual';
export const tarefaPedidoManualLiSchema = z.object({
  tipo: z.literal(TIPO_TAREFA_PEDIDO_MANUAL_LI),
  solicitacaoId: solicitacaoPedidoManualLiIdSchema,
});
export type TarefaPedidoManualLi = z.infer<typeof tarefaPedidoManualLiSchema>;
