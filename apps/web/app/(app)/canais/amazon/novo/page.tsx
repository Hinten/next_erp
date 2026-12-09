'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { Anchor, Group, Stack, Title } from '@mantine/core';
import { INTEGRACAO_TIPO, integracaoSchema } from '@delfrance/schemas';
import { getFirebaseFirestore } from '@/lib/firebase/client';
import { IntegracaoObjectView } from '../../_components/IntegracaoObjectView';
import { useAuth } from '@/lib/auth';
import { amazonExcludedFields, amazonFields } from '../_components/amazonFieldOverrides';

export default function NovaContaAmazonPage() {
  const router = useRouter();
  const { user } = useAuth();

  // After creating, land on the edit page: the natural next step for a fresh
  // conta, and where the connection panel will sit.
  return (
    <Stack>
      <Group justify="space-between" align="center">
        <Title order={2}>Nova conta Amazon</Title>
        <Anchor component={Link} href="/canais/amazon" size="sm">
          Cancelar
        </Anchor>
      </Group>

      <IntegracaoObjectView
        schema={integracaoSchema}
        db={getFirebaseFirestore()}
        currentUserUid={user?.uid ?? ''}
        defaultValues={{
          tipo: INTEGRACAO_TIPO.amazon,
          padrao: false,
          ativo: true,
        }}
        excludedFields={amazonExcludedFields}
        fields={amazonFields}
        saveLabel="Criar"
        showSaveAndContinue={false}
        onSaved={(id) => router.replace(`/canais/amazon/${id}`)}
      />
    </Stack>
  );
}
