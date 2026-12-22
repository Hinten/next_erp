import { z } from 'zod';

import { naoDocId } from './shared/outerRef';

export const orderSnImportacaoShopeeSchema = z
  .string()
  .trim()
  .regex(/^[^\s,]+$/);

export const importarPedidoShopeeInputSchema = z.object({
  integracaoId: z.string().refine((id) => id.trim() !== '' && !naoDocId(id)),
  orderSn: orderSnImportacaoShopeeSchema,
});
export type ImportarPedidoShopeeInput = z.infer<typeof importarPedidoShopeeInputSchema>;

const statusImportacaoPedidoShopeeSchema = z.enum(['criado', 'atualizado', 'sem-alteracoes']);
type StatusImportacaoPedidoShopee = z.infer<typeof statusImportacaoPedidoShopeeSchema>;

export const STATUS_IMPORTACAO_PEDIDO_SHOPEE = {
  criado: 'criado',
  atualizado: 'atualizado',
  semAlteracoes: 'sem-alteracoes',
} as const satisfies Record<string, StatusImportacaoPedidoShopee>;

export const SHOPEE_PEDIDO_NAO_ENCONTRADO = 'SHOPEE_ORDER_NOT_FOUND';

export const respostaImportarPedidoShopeeSchema = z.object({
  pedidoId: z.string().min(1),
  status: statusImportacaoPedidoShopeeSchema,
});
export type RespostaImportarPedidoShopee = z.infer<typeof respostaImportarPedidoShopeeSchema>;
