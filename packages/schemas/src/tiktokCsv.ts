import { z } from 'zod';

export const MAX_TIKTOK_CSV_BYTES = 1024 * 1024;
export const TIKTOK_IMPORT_CALLABLE = 'importarPedidosTikTokCsv';
export const TIKTOK_IMPORT_TIMEOUT_MS = 180_000;

export const tiktokImportInputSchema = z.strictObject({
  integracaoId: z.string().regex(/^[A-Za-z0-9_-]{1,128}$/),
  csv: z.string().min(1).max(MAX_TIKTOK_CSV_BYTES),
});
export type TikTokImportInput = z.infer<typeof tiktokImportInputSchema>;

export type TikTokImportOrderResult =
  | {
      status: 'importado';
      orderId: string;
      pedidoId: string;
      freteExcluidoCentavos: number;
      diferencaExcluidaCentavos: number;
      /** Older callable deployments omit this field. */
      skusSemVinculo?: string[];
    }
  | { status: 'existente'; orderId: string; pedidoId: string }
  | { status: 'rejeitado'; orderId: string; motivo: string };

export interface TikTokImportResult {
  pedidos: TikTokImportOrderResult[];
}

export function ehNumeroPedidoTikTok(orderId: string): boolean {
  return /^\d{18,20}$/.test(orderId);
}
