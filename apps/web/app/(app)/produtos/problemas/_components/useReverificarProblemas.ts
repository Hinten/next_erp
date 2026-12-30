'use client';

import { notifications } from '@mantine/notifications';
import { PERM } from '@delfrance/auth';
import { CANAL_PROBLEMA_ANUNCIO, type ProblemaAnuncio } from '@delfrance/schemas';
import type { ActionConfig } from '@delfrance/ui';
import { usePermission } from '@/lib/auth';
import {
  MercadoLivreClientHttpError,
  MercadoLivreClientNetworkError,
  useMercadoLivreClient,
} from '@/lib/mercado-livre/client';
import {
  ShopeeClientHttpError,
  ShopeeClientNetworkError,
  useShopeeClient,
} from '@/lib/shopee/client';

/** Each row is a request to the marketplace, one at a time. */
const MAX_REVERIFICAR = 20;

/**
 * Ask the marketplace again. The row itself is updated by the channel's link
 * trigger a moment later, never from here. `null` without `integracao.write`,
 * which both routes require.
 */
export function useReverificarProblemas(): ActionConfig<ProblemaAnuncio> | null {
  const { allowed } = usePermission(PERM.integracao.write);
  const mercadoLivre = useMercadoLivreClient();
  const shopee = useShopeeClient();
  if (!allowed) return null;
  return {
    id: 'reverificar',
    label: 'Reverificar',
    requiresSelection: true,
    maxSelection: MAX_REVERIFICAR,
    refreshOnComplete: true,
    rowIneligibleReason: ({ data }) => {
      if (data.canal === CANAL_PROBLEMA_ANUNCIO.amazon) {
        return 'A Amazon é lida uma vez por dia';
      }
      return data.linkDocId === null ? 'O vínculo do anúncio não foi registrado' : null;
    },
    rowEligibilityFields: ['canal', 'contaId', 'produtoId', 'linkDocId', 'anuncioId'],
    run: async (linhas) => {
      const falhas: string[] = [];
      let lidos = 0;
      for (const { data } of linhas) {
        const { linkDocId, contaId: integracaoId, produtoId } = data;
        const cliente = data.canal === CANAL_PROBLEMA_ANUNCIO.shopee ? shopee : mercadoLivre;
        if (linkDocId === null) continue;
        if (cliente === null) {
          falhas.push(`${data.anuncioId}: o serviço do canal não está configurado nesta página.`);
          continue;
        }
        try {
          await cliente.reverificarAnuncio({ integracaoId, produtoId, linkDocId });
          lidos += 1;
        } catch (err) {
          if (
            err instanceof MercadoLivreClientHttpError ||
            err instanceof MercadoLivreClientNetworkError ||
            err instanceof ShopeeClientHttpError ||
            err instanceof ShopeeClientNetworkError
          ) {
            falhas.push(`${data.anuncioId}: ${err.message}`);
            continue;
          }
          throw err;
        }
      }
      if (lidos > 0) {
        notifications.show({
          color: 'green',
          message: `${String(lidos)} anúncio(s) reverificado(s). A lista muda em alguns segundos; atualize para ver.`,
        });
      }
      if (falhas.length > 0) {
        notifications.show({
          color: 'red',
          title: `${String(falhas.length)} anúncio(s) não reverificado(s)`,
          message: falhas.slice(0, 5).join(' '),
          autoClose: 10_000,
        });
      }
    },
  };
}
