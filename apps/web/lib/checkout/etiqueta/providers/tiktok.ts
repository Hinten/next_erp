import { INTEGRACAO_FRETE, ehNumeroPedidoTikTok, type FreteDoPedido } from '@delfrance/schemas';
import type { CheckoutEtiquetaProvider } from '../types';

export function tiktokSellerOrderUrl(
  frete: Pick<FreteDoPedido, 'externalOptionIntegracao' | 'externalOptionId'> | null,
): string | null {
  if (frete?.externalOptionIntegracao !== INTEGRACAO_FRETE.tiktok) return null;
  const orderId = frete.externalOptionId;
  if (!orderId || !ehNumeroPedidoTikTok(orderId)) return null;
  const url = new URL('https://seller-br.tiktok.com/order/detail');
  url.searchParams.set('order_no', orderId);
  url.searchParams.set('shop_region', 'BR');
  return url.href;
}

export const tiktokProvider: CheckoutEtiquetaProvider = {
  tipos: [INTEGRACAO_FRETE.tiktok],
  reimpressao: 'mesmo-documento',
  emitirOuImprimir({ frete, ui }) {
    const url = tiktokSellerOrderUrl(frete);
    if (url === null) {
      return Promise.resolve({
        status: 'error',
        message: 'Número do pedido TikTok Shop inválido.',
      });
    }
    ui.openUrl(url);
    return Promise.resolve({ status: 'opened' });
  },
};
