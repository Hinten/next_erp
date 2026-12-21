'use client';

import { useSavedDeletion } from '@/lib/auth/savedDeletion';
import Link from 'next/link';
import { useParams, useRouter } from 'next/navigation';
import { Anchor, Group, Stack, Title } from '@mantine/core';
import { deleteDoc } from 'firebase/firestore';
import { PERM } from '@delfrance/auth';
import { integracaoSchema } from '@delfrance/schemas';
import { integracaoCollection } from '@/lib/data/integracaoCollection';
import { getFirebaseFirestore } from '@/lib/firebase/client';
import { IntegracaoObjectView } from '../../_components/IntegracaoObjectView';
import { useAuth, usePermission } from '@/lib/auth';
import { RecalcularPrecosCanalAction } from '../../_components/RecalcularPrecosCanalAction';
import { balcaoExcludedFields, balcaoFields } from '../_components/balcaoFieldOverrides';

export default function BalcaoPage() {
  const params = useParams<{ id: string }>();
  const router = useRouter();
  const { user } = useAuth();
  const { allowed: canWrite } = usePermission(PERM.integracao.write);
  const { allowed: canDelete, canDeleteNow } = useSavedDeletion();
  const db = getFirebaseFirestore();

  async function handleDelete(id: string) {
    if (!canDeleteNow()) return;
    await deleteDoc(integracaoCollection.docRef(db, {}, id));
    router.replace('/canais/balcao');
  }

  return (
    <Stack>
      <Group justify="space-between" align="center">
        <Title order={2}>Balcão</Title>
        <Group gap="sm">
          <RecalcularPrecosCanalAction integracaoId={params.id} />
          <Anchor component={Link} href="/canais/balcao" size="sm">
            ← Voltar à lista
          </Anchor>
        </Group>
      </Group>

      <IntegracaoObjectView
        schema={integracaoSchema}
        db={db}
        currentUserUid={user?.uid ?? ''}
        recordId={params.id}
        excludedFields={balcaoExcludedFields}
        fields={balcaoFields}
        saveLabel="Salvar alterações"
        canEdit={canWrite}
        readOnly={!canWrite}
        canDelete={canDelete}
        onDelete={handleDelete}
        onSaved={() => router.replace('/canais/balcao')}
      />
    </Stack>
  );
}
