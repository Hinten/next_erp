'use client';

import { useSavedDeletion } from '@/lib/auth/savedDeletion';
import { Suspense, useState } from 'react';
import Link from 'next/link';
import { deleteDoc } from 'firebase/firestore';
import { Alert, Badge, Button } from '@mantine/core';
import { PERM } from '@delfrance/auth';
import {
  INTEGRACAO_TIPO,
  type Integracao,
  integracaoMeta,
  integracaoSchema,
} from '@delfrance/schemas';
import { TableView, type ActionConfig } from '@delfrance/ui';
import { usePermission } from '@/lib/auth';
import { integracaoCollection } from '@/lib/data/integracaoCollection';
import { getFirebaseFirestore } from '@/lib/firebase/client';
import { contaRefFromRow, type ContaRef } from '@/lib/marketplace/contaJobs/types';
import { acoesDoCanal } from '../_components/acoesDoCanal';
import {
  RecalcularPrecosDialog,
  useRecalcularPrecosAction,
} from '../_components/useRecalcularPrecosAction';
import { AmazonCallbackToast } from './_components/AmazonCallbackToast';
import {
  AmazonJobsCards,
  AmazonJobsPanel,
  useContentorDoTrilho,
} from './_components/AmazonJobsPanel';
import { ImportarPedidoAmazonDialog } from './_components/ImportarPedidoAmazonDialog';
import { useAtualizarPrecosAmazonAction } from './_components/useAtualizarPrecosAmazonAction';

/**
 * `/canais/amazon`: the Amazon contas list (master plan step 21-conta), and the
 * conta's price RUN (step 13) — "Atualizar preços", started for the selected
 * conta from the action rail, with the conta's run card under the buttons
 * (`_components/AmazonJobsPanel.tsx`). Shopee's and Mercado Livre's lists are
 * the reference shape; the run moved here from the conta page. The cards are
 * mounted by this page, outside the TableView, and only SHOWN in the rail, so
 * collapsing it does not drop a run's state (that file's docblock says why).
 *
 * This screen replaced the static `CanalCapsPanel` placeholder; the panel
 * component itself stays for the channels with no screen yet (its own docblock
 * keeps that list). The connection itself lives on each conta's page
 * (`ContaAmazonPanel`); this list only toasts the callback failures that land
 * here.
 */
export default function CanalAmazonPage() {
  const db = getFirebaseFirestore();
  // The price run's three routes are PERM.integracao.write-gated on the
  // backend; the delete is PERM.integracao.delete-gated by the Firestore rules.
  // `ActionConfig` has no `hidden` flag, so gating means filtering the array
  // (same shape as /canais/shopee). `usePermission` reports `false` while claims
  // resolve, so the buttons appear a beat after mount.
  const { allowed: canWrite } = usePermission(PERM.integracao.write);
  const { allowed: canDelete, canDeleteNow } = useSavedDeletion();
  const { allowed: podeImportar } = usePermission(PERM.integracao.read | PERM.pedido.write);
  const precos = useAtualizarPrecosAmazonAction();
  const [selecionadas, setSelecionadas] = useState<readonly ContaRef[]>([]);
  const contentorPrecos = useContentorDoTrilho();
  const [contaParaImportar, setContaParaImportar] = useState<ContaRef | null>(null);
  const recalcular = useRecalcularPrecosAction();

  const importarPedido: ActionConfig<Integracao> = {
    id: 'amazon-importar-pedido-manual',
    label: 'Importar pedido manualmente',
    requiresSelection: true,
    maxSelection: 1,
    rowEligibilityFields: ['ativo'],
    rowIneligibleReason: ({ data }) =>
      data.ativo === false ? 'A conta Amazon está inativa.' : null,
    run: ([conta]) => {
      if (conta !== undefined) setContaParaImportar(contaRefFromRow(conta));
    },
  };

  // The `integracao` collection holds every channel type; this screen is one
  // slice. `integracaoMeta.defaultQuery` declares the `tipo` param + `nome`
  // ordering (and its Firestore index); `queryParams` binds the slice.
  return (
    <>
      {/* The OAuth callback redirects HERE for the two failures that happen
          before a trustworthy conta id exists (config / bad_state). Behind
          Suspense because the hook reads useSearchParams — without a boundary
          the production build refuses to prerender this static route. */}
      <Suspense fallback={null}>
        <AmazonCallbackToast />
      </Suspense>

      {/*
        An operator has no way to tell a channel that is merely quiet from one
        whose calls are switched off. Saying it here is cheaper than the support
        ticket that starts with "the Amazon orders never arrived".
      */}
      <Alert color="blue" title="O que esta tela faz hoje" mb="md">
        Esta tela cadastra a conta da Amazon. Na página de cada conta ficam a conexão com a Amazon
        (a autorização do vendedor) e o vínculo de anúncios com produtos do ERP. Pela conta
        selecionada na lista, é possível atualizar os preços da conta e importar um pedido. As
        chamadas à Amazon ficam desligadas até a virada do sistema: até lá a conexão não pode ser
        concluída, os anúncios não podem ser vinculados, os preços não podem ser atualizados, os
        pedidos não podem ser importados manualmente e nada é sincronizado automaticamente com a
        Amazon, em nenhuma direção.
      </Alert>

      <TableView<typeof integracaoSchema>
        title="Amazon"
        description="Contas da integração com a Amazon."
        schema={integracaoSchema}
        collection={integracaoCollection}
        db={db}
        meta={integracaoMeta}
        queryParams={{ tipo: INTEGRACAO_TIPO.amazon }}
        // Overrides `integracaoMeta.defaultQuery.columns`: the same meta backs
        // every channel list, and this list shows no channel-specific column.
        defaultColumns={['nome', 'ativo', 'padrao']}
        rowHref={(id) => `/canais/amazon/${id}`}
        rowLinkColumn="nome"
        renderNewButton={() => (
          <Button component={Link} href="/canais/amazon/novo">
            Nova conta
          </Button>
        )}
        fields={{
          ativo: {
            renderCell: (value) =>
              value ? (
                <Badge color="green" variant="light">
                  Ativo
                </Badge>
              ) : (
                <Badge color="gray" variant="light">
                  Inativo
                </Badge>
              ),
          },
          padrao: {
            renderCell: (value) =>
              value ? (
                <Badge color="blue" variant="outline">
                  Padrão
                </Badge>
              ) : (
                '—'
              ),
          },
        }}
        selectable
        onSelectionChange={(rows) => setSelecionadas(rows.map(contaRefFromRow))}
        // The price run takes MINUTES and its card has to stay on screen while
        // the operator keeps working the table — the rail can host it, the top
        // ActionBar cannot (#816). 300px keeps the card legible.
        actionsPanel={{ width: 300 }}
        // ⚠️ The whole panel only for `canWrite`: every price-run route is a
        // `.write` route, so a read-only viewer would get a rail of 403s, for
        // runs they cannot start anyway.
        renderActionsPanelExtra={
          canWrite
            ? ({ collapsed }) => (
                <AmazonJobsPanel
                  collapsed={collapsed}
                  selecionadas={selecionadas}
                  precos={precos.state}
                  contentor={contentorPrecos}
                />
              )
            : undefined
        }
        actions={acoesDoCanal({
          importarPedido: podeImportar ? importarPedido : null,
          recalcularPrecos: recalcular.action,
          atualizarPrecos: canWrite ? precos.action : null,
          excluir: canDelete
            ? {
                id: 'delete',
                label: 'Excluir',
                color: 'red' as const,
                requiresSelection: true,
                // One conta at a time: deleting a conta drops its channel
                // credential, and a multi-row confirm names none of the
                // accounts it is about to take down.
                maxSelection: 1,
                refreshOnComplete: true,
                confirm: {
                  title: 'Excluir conta Amazon',
                  message:
                    'Excluir a conta remove a configuração e a credencial do canal. Confirmar exclusão?',
                },
                run: async (rows: Array<{ id: string; data: Integracao }>) => {
                  if (!canDeleteNow()) return;
                  await Promise.all(
                    rows.map((r) => deleteDoc(integracaoCollection.docRef(db, {}, r.id))),
                  );
                },
              }
            : null,
        })}
      />
      <RecalcularPrecosDialog state={recalcular.state} />
      {canWrite && (
        <AmazonJobsCards
          selecionadas={selecionadas}
          precos={precos.state}
          contentor={contentorPrecos}
        />
      )}
      {podeImportar && contaParaImportar !== null && (
        <ImportarPedidoAmazonDialog
          conta={contaParaImportar}
          onClose={() => setContaParaImportar(null)}
        />
      )}
    </>
  );
}
