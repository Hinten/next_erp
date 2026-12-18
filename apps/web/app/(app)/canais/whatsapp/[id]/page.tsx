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
import { ContaWhatsappHealth } from '../_components/ContaWhatsappHealth';
import { ContaWhatsappPanel } from '../_components/ContaWhatsappPanel';
import {
  WHATSAPP_SECTIONS,
  whatsappExcludedFields,
  whatsappFields,
} from '../_components/whatsappFieldOverrides';

export default function ContaWhatsappPage() {
  const params = useParams<{ id: string }>();
  const router = useRouter();
  const { user } = useAuth();
  const { allowed: canWrite } = usePermission(PERM.integracao.write);
  const { allowed: canDelete, canDeleteNow } = useSavedDeletion();
  const db = getFirebaseFirestore();

  async function handleDelete(id: string) {
    if (!canDeleteNow()) return;
    await deleteDoc(integracaoCollection.docRef(db, {}, id));
    router.replace('/canais/whatsapp');
  }

  return (
    <Stack>
      <Group justify="space-between" align="center">
        <Title order={2}>Conta WhatsApp</Title>
        <Group gap="sm">
          <RecalcularPrecosCanalAction integracaoId={params.id} />
          <Anchor component={Link} href="/canais/whatsapp" size="sm">
            ← Voltar à lista
          </Anchor>
        </Group>
      </Group>

      <ContaWhatsappPanel integracaoId={params.id} />

      <ContaWhatsappHealth integracaoId={params.id} />

      <IntegracaoObjectView
        schema={integracaoSchema}
        db={db}
        currentUserUid={user?.uid ?? ''}
        recordId={params.id}
        excludedFields={whatsappExcludedFields}
        fields={whatsappFields}
        sections={WHATSAPP_SECTIONS}
        saveLabel="Salvar alterações"
        canEdit={canWrite}
        readOnly={!canWrite}
        canDelete={canDelete}
        onDelete={handleDelete}
        onSaved={() => router.replace('/canais/whatsapp')}
      />
    </Stack>
  );
}
