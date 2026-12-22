'use client';

import { useSavedDeletion } from '@/lib/auth/savedDeletion';
import Link from 'next/link';
import { deleteDoc } from 'firebase/firestore';
import { Button } from '@mantine/core';
import { bandeiraCartaoMeta, bandeiraCartaoSchema } from '@delfrance/schemas';
import { TableView } from '@delfrance/ui';
import { bandeiraCartaoCollection } from '@/lib/data/bandeiraCartaoCollection';
import { getFirebaseFirestore } from '@/lib/firebase/client';

export default function BandeirasCartaoPage() {
  const { allowed: canDelete, canDeleteNow } = useSavedDeletion();

  return (
    <TableView
      title="Bandeiras de cartão"
      description="Cadastro das bandeiras de cartão aceitas."
      schema={bandeiraCartaoSchema}
      collection={bandeiraCartaoCollection}
      db={getFirebaseFirestore()}
      meta={bandeiraCartaoMeta}
      rowHref={(id) => `/bandeiras-cartao/${id}`}
      rowLinkColumn="nome"
      renderNewButton={() => (
        <Button component={Link} href="/bandeiras-cartao/novo">
          Nova bandeira
        </Button>
      )}
      copyHref="/bandeiras-cartao/novo"
      selectable
      // Hiding, not disabling: `ActionConfig` has no `hidden` flag, so the gate
      // filters the array (same shape as /canais/whatsapp). Firestore already
      // refuses the write — this stops the button promising what the rules
      // reject. `usePermission` reports false while claims resolve, so it
      // appears a beat after mount.
      actions={
        canDelete
          ? [
              {
                id: 'delete',
                label: 'Excluir',
                color: 'red',
                requiresSelection: true,
                refreshOnComplete: true,
                confirm: {
                  title: 'Excluir bandeiras de cartão',
                  message: 'Bandeiras excluídas não podem ser restauradas. Confirmar exclusão?',
                },
                run: async (rows) => {
                  if (!canDeleteNow()) return;
                  const db = getFirebaseFirestore();
                  await Promise.all(
                    rows.map((r) => deleteDoc(bandeiraCartaoCollection.docRef(db, {}, r.id))),
                  );
                },
              },
            ]
          : []
      }
    />
  );
}
