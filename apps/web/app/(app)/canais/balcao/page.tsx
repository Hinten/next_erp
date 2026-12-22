'use client';

import { useSavedDeletion } from '@/lib/auth/savedDeletion';
import Link from 'next/link';
import { deleteDoc } from 'firebase/firestore';
import { Badge, Button } from '@mantine/core';
import {
  INTEGRACAO_TIPO,
  type Integracao,
  integracaoMeta,
  integracaoSchema,
} from '@delfrance/schemas';
import { TableView } from '@delfrance/ui';
import { integracaoCollection } from '@/lib/data/integracaoCollection';
import { getFirebaseFirestore } from '@/lib/firebase/client';
import {
  RecalcularPrecosDialog,
  useRecalcularPrecosAction,
} from '../_components/useRecalcularPrecosAction';

export default function CanalBalcaoPage() {
  const db = getFirebaseFirestore();
  const { allowed: canDelete, canDeleteNow } = useSavedDeletion();
  const recalcular = useRecalcularPrecosAction();

  // The `integracao` collection holds every channel type; the Balcão screen is
  // one slice. integracaoMeta.defaultQuery declares the `tipo` param + `nome`
  // ordering (and its Firestore index); `queryParams` binds the slice. Column
  // filters keep working on top of the base `tipo` filter.
  return (
    <>
      <TableView<typeof integracaoSchema>
        title="Balcão"
        description="Canais de venda de balcão (sem integração com marketplace)."
        schema={integracaoSchema}
        collection={integracaoCollection}
        db={db}
        meta={integracaoMeta}
        queryParams={{ tipo: INTEGRACAO_TIPO.balcao }}
        rowHref={(id) => `/canais/balcao/${id}`}
        rowLinkColumn="nome"
        renderNewButton={() => (
          <Button component={Link} href="/canais/balcao/novo">
            Novo balcão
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
        // Hiding, not disabling: `ActionConfig` has no `hidden` flag, so the gate
        // filters the array (same shape as /canais/whatsapp). Firestore already
        // refuses the write — this stops the button promising what the rules
        // reject. `usePermission` reports false while claims resolve, so it
        // appears a beat after mount.
        actions={[
          ...(recalcular.action ? [recalcular.action] : []),
          ...(canDelete
            ? [
                {
                  id: 'delete',
                  label: 'Excluir',
                  color: 'red' as const,
                  requiresSelection: true,
                  refreshOnComplete: true,
                  confirm: {
                    title: 'Excluir canais de balcão',
                    message: 'Canais excluídos não podem ser restaurados. Confirmar exclusão?',
                  },
                  run: async (rows: Array<{ id: string; data: Integracao }>) => {
                    if (!canDeleteNow()) return;
                    await Promise.all(
                      rows.map((r) => deleteDoc(integracaoCollection.docRef(db, {}, r.id))),
                    );
                  },
                },
              ]
            : []),
        ]}
      />
      <RecalcularPrecosDialog state={recalcular.state} />
    </>
  );
}
