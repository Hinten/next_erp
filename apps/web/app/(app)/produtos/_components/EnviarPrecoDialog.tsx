'use client';

import { Checkbox, Stack } from '@mantine/core';
import { useIntegracoes } from '@/lib/data/useIntegracoes';
import { getFirebaseFirestore } from '@/lib/firebase/client';
import { useMercadoLivreClient } from '@/lib/mercado-livre/client';
import { useLojaIntegradaClient } from '@/lib/loja-integrada/client';
import { acompanharEnvioPrecoLi } from '@/lib/loja-integrada/resultadoPreco';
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
      integracoesPorId={byId}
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
       * OPPOSITE defaults, for different reasons.
       *
       * `baixarPreco` starts OFF, like every account-wide price action (owner
       * decision, 2026-12-07; it started ON before, as the legacy per-produto
       * action did). ONE tick governs every channel of the run, so lowering a
       * price is always asked for. Unticked, a decrease comes back as a skip.
       *
       * `incluirNaoPublicados` starts ON: REFUSING was the risky direction, not
       * sending. `publicado` is an ERP catalogue flag that says nothing about
       * whether the anúncio is live, so the unconditional skip this replaces
       * left ML advertising a stale price on a selling listing — the same
       * conclusion the account-wide job reached in #1072 and the stock side in
       * #1087. Unticked, those produtos come back as `NAO_PUBLICADO` rows.
       *
       * Both are still re-armed to THESE values on every open — the page mounts
       * the dialog fresh per run, so a run where the operator changed one never
       * leaks into the next. A fresh object literal per render is harmless: it
       * only ever feeds a `useState` initialiser.
       */
      opcaoInicial={{ baixarPreco: false, incluirNaoPublicados: true }}
      renderOpcao={(opcoes, definir) => (
        <Stack gap="sm">
          <Checkbox
            label="Permitir baixar preços"
            description={
              'Marque para o preço do ERP substituir o do anúncio mesmo quando for MENOR. ' +
              'Sem marcar, o envio só aumenta: um anúncio mais caro que o ERP fica como está.'
            }
            checked={opcoes.baixarPreco}
            onChange={(e) => definir({ ...opcoes, baixarPreco: e.currentTarget.checked })}
          />
          <Checkbox
            label="Incluir produtos ocultos"
            description={
              'Deixe marcado para enviar o preço mesmo quando o produto estiver oculto ' +
              '(não publicado) no ERP, desde que o anúncio esteja ativo. Desmarcar só vale ' +
              'para o Mercado Livre: os outros canais enviam o preço esteja o produto oculto ' +
              'ou não no ERP.'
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
      // Loja Integrada's rows are only queued: ask what each send did. Every other
      // channel's row has no result key, so nothing is asked for it.
      acompanhar={acompanharEnvioPrecoLi(lojaIntegrada)}
    />
  );
}
