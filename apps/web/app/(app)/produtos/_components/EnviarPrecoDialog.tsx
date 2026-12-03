'use client';

import { Checkbox, Stack } from '@mantine/core';
import { useIntegracoes } from '@/lib/data/useIntegracoes';
import { getFirebaseFirestore } from '@/lib/firebase/client';
import { useMercadoLivreClient } from '@/lib/mercado-livre/client';
import { useLojaIntegradaClient } from '@/lib/loja-integrada/client';
import { useShopeeClient } from '@/lib/shopee/client';
import { useAmazonClient } from '@/lib/amazon/client';
import { AvisoCanaisNaoSuportados } from '@/lib/marketplace/caps/AvisoCanaisNaoSuportados';
import { PushProgressDialog } from '@/lib/marketplace/push/PushProgressDialog';
import {
  type EnviarPrecoAlvo,
  type EnviarPrecoOpcoes,
  enviarPrecoParaMarketplaces,
} from '@/lib/marketplace/preco/enviarPrecoRun';
import { detalheLinhaPreco } from '@/lib/marketplace/preco/detalheLinhaPreco';
import { suportePrecoDoCanal } from '@/lib/marketplace/preco/registry';
import type { PricePushRow } from '@/lib/marketplace/preco/types';

/**
 * The bulk price-push dialog — the port of the legacy `EnviarPrecoDialog`
 * (`.old/lib/produtos/pages/produtoTableView.dart:466-1136`).
 *
 * The dialog itself is `PushProgressDialog`, shared with "Enviar estoque":
 * the legacy had two dialogs that differed only in the verb in the title and
 * the tick-box above the run. What is left here is exactly that difference.
 */

export interface EnviarPrecoDialogProps {
  opened: boolean;
  alvos: readonly EnviarPrecoAlvo[];
  onClose: () => void;
}

export function EnviarPrecoDialog({ opened, alvos, onClose }: EnviarPrecoDialogProps) {
  const mercadoLivre = useMercadoLivreClient();
  const shopee = useShopeeClient();
  const lojaIntegrada = useLojaIntegradaClient();
  const amazon = useAmazonClient();
  // The same shared `['integracoes']` entry `/produtos` already holds — this
  // resolves the selection's conta ids to a tipo at no extra read.
  const { byId, status } = useIntegracoes(getFirebaseFirestore());

  return (
    <PushProgressDialog<PricePushRow, EnviarPrecoOpcoes>
      opened={opened}
      onClose={onClose}
      titulo="Enviando preços para os marketplaces"
      rotuloAcao="Enviar preços"
      testIdPrefix="envio-preco-row-"
      totalAlvos={alvos.length}
      avisos={
        <AvisoCanaisNaoSuportados
          acao="preco"
          alvos={alvos}
          veredito={suportePrecoDoCanal}
          byId={byId}
          status={status}
        />
      }
      descricao={`O preço atual de ${String(alvos.length)} produto(s) será enviado para os canais em que eles estão anunciados.`}
      /**
       * BOTH default ON, for different reasons.
       *
       * `baixarPreco`: unlike the account-wide job — and unlike this dialog's
       * stock twin. Hand-picking produtos IS the explicit intent, and the legacy
       * per-produto action passed `baixarPreco: true` unconditionally
       * (`produtoTableView.dart:607`). The account-wide job keeps the opposite
       * default because one tick there moves every listing at once.
       *
       * `incluirNaoPublicados`: because REFUSING was the risky direction, not
       * sending. `publicado` is an ERP catalogue flag that says nothing about
       * whether the anúncio is live, so the unconditional skip this replaces
       * left ML advertising a stale price on a selling listing — the same
       * conclusion the account-wide job reached in #1072 and the stock side in
       * #1087. Unticked, those produtos come back as `NAO_PUBLICADO` rows.
       *
       * Both are still re-armed to THESE values on every open — the page mounts
       * the dialog fresh per run, so a run where the operator unticked one never
       * leaks into the next. A fresh object literal per render is harmless: it
       * only ever feeds a `useState` initialiser.
       */
      opcaoInicial={{ baixarPreco: true, incluirNaoPublicados: true }}
      renderOpcao={(opcoes, definir) => (
        <Stack gap="sm">
          <Checkbox
            label="Permitir baixar preços"
            description={
              'Deixe marcado para o preço do ERP substituir o do anúncio mesmo quando for MENOR. ' +
              'Desmarque para só aumentar: um anúncio mais caro que o ERP fica como está.'
            }
            checked={opcoes.baixarPreco}
            onChange={(e) => definir({ ...opcoes, baixarPreco: e.currentTarget.checked })}
          />
          <Checkbox
            label="Incluir produtos ocultos"
            description={
              'Deixe marcado para enviar o preço mesmo quando o produto estiver oculto ' +
              '(não publicado) no ERP, desde que o anúncio esteja ativo. Desmarcar só vale ' +
              'para o Mercado Livre: a Shopee envia o preço de todo anúncio ativo, oculto ou ' +
              'não no ERP.'
            }
            checked={opcoes.incluirNaoPublicados}
            onChange={(e) => definir({ ...opcoes, incluirNaoPublicados: e.currentTarget.checked })}
          />
        </Stack>
      )}
      executar={(opcoes, signal, onProgress) =>
        enviarPrecoParaMarketplaces(
          alvos,
          opcoes,
          {
            db: getFirebaseFirestore(),
            deps: { mercadoLivre, shopee, lojaIntegrada, amazon },
            signal,
          },
          onProgress,
        )
      }
      // The model a per-model row is about, and the listing's price on the rows
      // where it did NOT change — see `detalheLinhaPreco`.
      detalheLinha={detalheLinhaPreco}
    />
  );
}
