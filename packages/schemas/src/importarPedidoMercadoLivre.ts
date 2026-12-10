import { z } from 'zod';
import { docIdSchema } from './shared/outerRef';

const orderIdError = 'Informe um número de pedido válido do Mercado Livre.';

export const mercadoLivreImportarPedidoInputSchema = z.object({
  integracaoId: z.string().trim().pipe(docIdSchema),
  orderId: z
    .string()
    .trim()
    .regex(/^\d+$/, orderIdError)
    .refine((value) => {
      const id = Number(value);
      return Number.isSafeInteger(id) && id > 0;
    }, orderIdError),
});

export const mercadoLivreImportarPedidoResultSchema = z.object({
  pedidoId: docIdSchema,
  created: z.boolean(),
});

export type MercadoLivreImportarPedidoInput = z.infer<typeof mercadoLivreImportarPedidoInputSchema>;
export type MercadoLivreImportarPedidoResult = z.infer<
  typeof mercadoLivreImportarPedidoResultSchema
>;
