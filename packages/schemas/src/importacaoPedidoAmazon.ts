import { z } from 'zod';

import { contaIdAmazonSchema, pedidoAmazonSchema, sellerIdAmazonSchema } from './notificacaoAmazon';
import { ttlExpiry } from './shared/ttl';

export const solicitacaoImportacaoPedidoAmazonIdSchema = z.uuidv4().toLowerCase();

export const pedidoImportacaoManualAmazonSchema = z.strictObject({
  integracaoId: contaIdAmazonSchema,
  amazonOrderId: z.string().trim().pipe(pedidoAmazonSchema),
  solicitacaoId: solicitacaoImportacaoPedidoAmazonIdSchema,
});
export type PedidoImportacaoManualAmazon = z.infer<typeof pedidoImportacaoManualAmazonSchema>;

export const TIPO_IMPORTACAO_MANUAL_AMAZON = 'importar-pedido-manual';

export const tarefaImportacaoManualAmazonSchema = z.strictObject({
  tipo: z.literal(TIPO_IMPORTACAO_MANUAL_AMAZON),
  solicitacaoId: solicitacaoImportacaoPedidoAmazonIdSchema,
});
export type TarefaImportacaoManualAmazon = z.infer<typeof tarefaImportacaoManualAmazonSchema>;

export const GRAVACAO_IMPORTACAO_MANUAL_AMAZON = {
  criado: 'criado',
  atualizado: 'atualizado',
} as const;
const gravacaoSchema = z.enum(GRAVACAO_IMPORTACAO_MANUAL_AMAZON);
export type GravacaoImportacaoManualAmazon = z.infer<typeof gravacaoSchema>;

export const STATUS_IMPORTACAO_MANUAL_AMAZON = {
  ...GRAVACAO_IMPORTACAO_MANUAL_AMAZON,
  pendente: 'pendente',
  semMudanca: 'sem-mudanca',
  ignorado: 'ignorado',
  falhou: 'falhou',
} as const;
const statusSchema = z.enum(STATUS_IMPORTACAO_MANUAL_AMAZON);
export type StatusImportacaoManualAmazon = z.infer<typeof statusSchema>;

export const resultadoImportacaoManualAmazonSchema = z.strictObject({
  status: statusSchema.exclude([STATUS_IMPORTACAO_MANUAL_AMAZON.pendente]),
  pedidoId: z
    .string()
    .regex(/^[a-f0-9]{64}$/)
    .nullable(),
  motivo: z.string().nullable(),
});
export type ResultadoImportacaoManualAmazon = z.infer<typeof resultadoImportacaoManualAmazonSchema>;

export const statusImportacaoManualAmazonSchema = resultadoImportacaoManualAmazonSchema.extend({
  status: statusSchema,
});
export type RespostaImportacaoManualAmazon = z.infer<typeof statusImportacaoManualAmazonSchema>;

export const importacaoManualAmazonAceitaSchema = z.strictObject({
  solicitacaoId: solicitacaoImportacaoPedidoAmazonIdSchema,
});
export type ImportacaoManualAmazonAceita = z.infer<typeof importacaoManualAmazonAceitaSchema>;

/** Server-only receipt. Clients read the scoped status endpoint. */
export const importacaoManualAmazonSchema = pedidoImportacaoManualAmazonSchema
  .omit({ solicitacaoId: true })
  .extend({
    uid: z.string().min(1),
    sellerId: sellerIdAmazonSchema,
    gravacao: gravacaoSchema.nullable(),
    resultado: resultadoImportacaoManualAmazonSchema.nullable(),
    expiraEm: ttlExpiry(),
  });
export type ImportacaoManualAmazon = z.infer<typeof importacaoManualAmazonSchema>;
