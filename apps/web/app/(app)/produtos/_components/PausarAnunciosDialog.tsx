'use client';

import { Text } from '@mantine/core';
import { ACAO_STATUS_ANUNCIO, INTEGRACAO_TIPO } from '@delfrance/schemas';
import { useIntegracoes } from '@/lib/data/useIntegracoes';
import { getFirebaseFirestore } from '@/lib/firebase/client';
import { useMercadoLivreClient } from '@/lib/mercado-livre/client';
import { useLojaIntegradaClient } from '@/lib/loja-integrada/client';
import { useShopeeClient } from '@/lib/shopee/client';
import { useAmazonClient } from '@/lib/amazon/client';
import { AvisoCanaisNaoSuportados } from '@/lib/marketplace/caps/AvisoCanaisNaoSuportados';
import { PushProgressDialog } from '@/lib/marketplace/push/PushProgressDialog';
import {
  type PausarAnuncioAlvo,
  definirStatusParaMarketplaces,
} from '@/lib/marketplace/anuncioStatus/pausarAnunciosRun';
import { suporteAnuncioStatusDoCanal } from '@/lib/marketplace/anuncioStatus/registry';
import type { AnuncioStatusRow } from '@/lib/marketplace/anuncioStatus/types';

/**
 * The bulk "Pausar anúncios" dialog — `PushProgressDialog`, shared with the two
 * push flows. What is left here is this operation's wording and the fact that it
 * has no per-run option: the direction IS the action.
 */

export interface PausarAnunciosDialogProps {
  opened: boolean;
  alvos: readonly PausarAnuncioAlvo[];
  onClose: () => void;
}

export function PausarAnunciosDialog({ opened, alvos, onClose }: PausarAnunciosDialogProps) {
  const mercadoLivre = useMercadoLivreClient();
  const shopee = useShopeeClient();
  const lojaIntegrada = useLojaIntegradaClient();
  const amazon = useAmazonClient();
  // The same shared `['integracoes']` entry `/produtos` already holds — this
  // resolves the selection's conta ids to a tipo at no extra read.
  const { byId, status } = useIntegracoes(getFirebaseFirestore());
  const pausaNaFilaDaLojaIntegrada =
    suporteAnuncioStatusDoCanal(INTEGRACAO_TIPO.lojaIntegrada).suportado &&
    alvos.some((alvo) =>
      alvo.integracoesComProduto.some((id) => {
        const conta = byId.get(id);
        return conta?.tipo === INTEGRACAO_TIPO.lojaIntegrada && conta.ativo !== false;
      }),
    );

  return (
    <PushProgressDialog<AnuncioStatusRow, null>
      opened={opened}
      onClose={onClose}
      titulo="Pausando anúncios nos marketplaces"
      rotuloAcao="Pausar anúncios"
      testIdPrefix="pausar-anuncio-row-"
      totalAlvos={alvos.length}
      integracoesPorId={byId}
      avisos={
        <AvisoCanaisNaoSuportados
          acao="anuncioStatus"
          alvos={alvos}
          veredito={suporteAnuncioStatusDoCanal}
          byId={byId}
          status={status}
        />
      }
      descricao={
        <>
          <Text size="sm">
            Os anúncios de {alvos.length} produto(s) deixam de vender nos canais em que estão
            publicados. As variações publicadas como família são pausadas junto.
          </Text>
          {/* ⚠️ The behaviour that makes this warning necessary: Mercado Livre's
              publish sends `status: 'active'` on every update, so an ordinary
              save reactivates a listing paused here. Kept deliberately (legacy
              parity), which makes saying so part of shipping the action.
              Shopee is the opposite: an update never carries `item_status`, so
              a paused listing stays paused until someone reactivates it. */}
          <Text size="sm" c="dimmed" mt="xs">
            No Mercado Livre, salvar ou republicar um anúncio depois o reativa; na Shopee,
            republicar não reativa — use Reativar na aba Shopee do produto. Anúncios já pausados ou
            encerrados são ignorados.
          </Text>
          {/* Only for a run that reaches one: beside the "não implementado" warning,
              or for an inactive conta, it would promise a pause that the run skips. */}
          {pausaNaFilaDaLojaIntegrada ? (
            <Text size="sm" c="dimmed" mt="xs">
              Na Loja Integrada a pausa entra na fila e leva alguns minutos.
            </Text>
          ) : null}
        </>
      }
      // This operation has no per-run choice: the direction is the action.
      opcaoInicial={null}
      renderOpcao={() => null}
      rotuloSucesso={{ singular: 'Pausado', plural: 'Pausados' }}
      detalheLinha={(row) =>
        row.membros && row.membros.total > 1
          ? ` · ${String(row.membros.aplicados)}/${String(row.membros.total)} variações`
          : null
      }
      executar={(_opcao, signal, onProgress) =>
        definirStatusParaMarketplaces(
          alvos,
          ACAO_STATUS_ANUNCIO.pausar,
          {
            db: getFirebaseFirestore(),
            deps: { mercadoLivre, shopee, lojaIntegrada, amazon },
            signal,
          },
          onProgress,
        )
      }
    />
  );
}
