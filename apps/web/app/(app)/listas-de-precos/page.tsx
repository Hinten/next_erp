'use client';

import { useSavedDeletion } from '@/lib/auth/savedDeletion';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { deleteDoc } from 'firebase/firestore';
import { Badge, Button } from '@mantine/core';
import { PERM } from '@delfrance/auth';
import { type ListaDePrecos, listaDePrecosMeta, listaDePrecosSchema } from '@delfrance/schemas';
import { TableView } from '@delfrance/ui';
import { listaDePrecosCollection } from '@/lib/data/listaDePrecosCollection';
import { getFirebaseFirestore } from '@/lib/firebase/client';
import { usePermission } from '@/lib/auth';
import { hrefRecalculo } from '../canais/_components/useRecalcularPrecosAction';

/** Green/gray badge for a boolean cell (padrão / ativo). */
function boolBadge(value: unknown, on: string, off: string) {
  return value ? (
    <Badge color="green" variant="light">
      {on}
    </Badge>
  ) : (
    <Badge color="gray" variant="light">
      {off}
    </Badge>
  );
}

export default function ListasDePrecosPage() {
  const db = getFirebaseFirestore();
  const router = useRouter();
  const { allowed: canWrite } = usePermission(PERM.produto.write);
  const { allowed: canDelete, canDeleteNow } = useSavedDeletion();

  return (
    <TableView<typeof listaDePrecosSchema>
      title="Listas de preços"
      description="Listas de preços aplicáveis a canais e clientes."
      schema={listaDePrecosSchema}
      collection={listaDePrecosCollection}
      db={db}
      meta={listaDePrecosMeta}
      rowHref={(id) => `/listas-de-precos/${id}`}
      rowLinkColumn="nome"
      renderNewButton={
        canWrite
          ? () => (
              <Button component={Link} href="/listas-de-precos/novo">
                Nova lista de preços
              </Button>
            )
          : undefined
      }
      copyHref={canWrite ? '/listas-de-precos/novo' : undefined}
      fields={{
        padrao: { renderCell: (value) => boolBadge(value, 'Padrão', 'Não') },
        ativo: { renderCell: (value) => boolBadge(value, 'Ativo', 'Inativo') },
      }}
      selectable
      actions={[
        ...(canWrite
          ? [
              {
                // A plain link: with no lista selected, the operator picks one there.
                id: 'recalcular-precos',
                label: 'Recalcular preços',
                maxSelection: 1,
                run: (rows: Array<{ id: string }>) => {
                  const [lista] = rows;
                  router.push(lista ? hrefRecalculo(lista.id) : '/produtos/recalcular-precos');
                },
              },
            ]
          : []),
        ...(canDelete
          ? [
              {
                id: 'delete',
                label: 'Excluir',
                color: 'red' as const,
                requiresSelection: true,
                refreshOnComplete: true,
                confirm: {
                  title: 'Excluir listas de preços',
                  message:
                    'Listas de preços excluídas não podem ser restauradas. Confirmar exclusão?',
                },
                run: async (rows: Array<{ id: string; data: ListaDePrecos }>) => {
                  if (!canDeleteNow()) return;
                  await Promise.all(
                    rows.map((r) => deleteDoc(listaDePrecosCollection.docRef(db, {}, r.id))),
                  );
                },
              },
            ]
          : []),
      ]}
    />
  );
}
