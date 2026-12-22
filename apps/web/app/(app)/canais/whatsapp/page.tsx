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

export default function CanalWhatsappPage() {
  const db = getFirebaseFirestore();
  const { allowed: canDelete, canDeleteNow } = useSavedDeletion();
  const recalcular = useRecalcularPrecosAction();

  // The `integracao` collection holds every channel type; the WhatsApp screen
  // is one slice. integracaoMeta.defaultQuery declares the `tipo` param +
  // `nome` ordering (and its Firestore index); `queryParams` binds the slice.
  // Column filters keep working on top of the base `tipo` filter. Mirrors
  // the Balcão / Mercado Livre channel screens.
  return (
    <>
      <TableView<typeof integracaoSchema>
        title="WhatsApp"
        description="Contas do WhatsApp Business Cloud API conectadas a este ERP."
        schema={integracaoSchema}
        collection={integracaoCollection}
        db={db}
        meta={integracaoMeta}
        queryParams={{ tipo: INTEGRACAO_TIPO.whatsapp }}
        // Overrides `integracaoMeta.defaultQuery.columns`: the same meta backs
        // /canais/balcao and /canais/mercado-livre, which show padrão + data de
        // cadastro instead. One meta, three screens — hence the prop.
        defaultColumns={['nome', 'numero', 'ativo']}
        rowHref={(id) => `/canais/whatsapp/${id}`}
        rowLinkColumn="nome"
        renderNewButton={() => (
          <Button component={Link} href="/canais/whatsapp/novo">
            Nova conta WhatsApp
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
          // No "Conexão" column: `verificado` is written by nothing today (only
          // the e2e seed), so it would show a meaningless badge. Live connection
          // status belongs to the [id] page's ContaWhatsappPanel (Graph probe) —
          // same lesson as the Mercado Pago badge review.
        }}
        selectable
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
                    title: 'Excluir contas WhatsApp',
                    message: 'Contas excluídas não podem ser restauradas. Confirmar exclusão?',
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
