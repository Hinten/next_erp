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
import { amazonExcludedFields, amazonFields } from '../_components/amazonFieldOverrides';
import { AtualizacaoPrecosAmazon } from '../_components/AtualizacaoPrecosAmazon';
import { ContaAmazonPanel } from '../_components/ContaAmazonPanel';
import { VinculoSkuAmazon } from '../_components/VinculoSkuAmazon';

export default function ContaAmazonPage() {
  const params = useParams<{ id: string }>();
  const router = useRouter();
  const { user } = useAuth();
  const { allowed: canWrite } = usePermission(PERM.integracao.write);
  const { allowed: canDelete, canDeleteNow } = useSavedDeletion();
  const db = getFirebaseFirestore();

  async function handleDelete(id: string) {
    if (!canDeleteNow()) return;
    await deleteDoc(integracaoCollection.docRef(db, {}, id));
    router.replace('/canais/amazon');
  }

  return (
    <Stack>
      <Group justify="space-between" align="center">
        <Title order={2}>Conta Amazon</Title>
        <Group gap="sm">
          {/* Channel-agnostic: it recalculates produto prices for whichever
              integração this page is showing. */}
          <RecalcularPrecosCanalAction integracaoId={params.id} />
          <Anchor component={Link} href="/canais/amazon" size="sm">
            ← Voltar à lista
          </Anchor>
        </Group>
      </Group>

      {/* The connection panel sits above the form and is always visible, so the
          reconnection and reauthorization avisos' deep link lands on it.
          `key={params.id}`: a param-only A->B navigation must remount its
          per-conta state, and Next reuses the component across a param change. */}
      <ContaAmazonPanel key={params.id} integracaoId={params.id} />

      {/* The conta's price run — "Atualizar preços" sends the conta's prices to
          Amazon, unlike "Recalcular preços" above, which recalculates the ERP's
          own produto prices. Gated by its own permission check. `key` as above, but
          PREFIXED: two siblings under one parent must never share a key. */}
      <AtualizacaoPrecosAmazon key={`precos-${params.id}`} integracaoId={params.id} />

      <VinculoSkuAmazon key={`vinculo-${params.id}`} integracaoId={params.id} />

      <IntegracaoObjectView
        schema={integracaoSchema}
        db={db}
        currentUserUid={user?.uid ?? ''}
        recordId={params.id}
        excludedFields={amazonExcludedFields}
        fields={amazonFields}
        saveLabel="Salvar alterações"
        canEdit={canWrite}
        readOnly={!canWrite}
        canDelete={canDelete}
        onDelete={handleDelete}
        onSaved={() => router.replace('/canais/amazon')}
      />
    </Stack>
  );
}
