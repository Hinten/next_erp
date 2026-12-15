import { sha256Hex } from './hash';

/** Legacy-compatible ID of a Shopee order in pedidos. The account is the integração document. */
export function makePedidoIdShopee(contaId: string, orderSn: string): string {
  return sha256Hex(`${contaId}-${orderSn}`);
}

/** Extract the conta id from the order's stored integração reference. */
export function integracaoIdDoPedidoShopee(raw: Record<string, unknown>): string | null {
  const ref = raw.integracaoPedidoOuterRef;
  if (typeof ref !== 'string' || ref.length === 0) return null;
  return ref.split('/').filter(Boolean).pop() ?? null;
}

/** Imported orders keep this identity across migration. Manual copies receive a new ID. */
export function provaDeIdentidadeShopee(
  docId: string,
  raw: Record<string, unknown>,
): { readonly contaId: string; readonly orderSn: string } | null {
  const contaId = integracaoIdDoPedidoShopee(raw);
  const numero = raw.numero;
  if (contaId == null || typeof numero !== 'string' || numero.length === 0) return null;
  if (makePedidoIdShopee(contaId, numero) !== docId) return null;
  return { contaId, orderSn: numero };
}
