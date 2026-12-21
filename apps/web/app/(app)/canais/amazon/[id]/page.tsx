'use client';

import { useSavedDeletion } from '@/lib/auth/savedDeletion';
import Link from 'next/link';
import { useParams, useRouter } from 'next/navigation';
import { Anchor, Card, Group, Stack, Text, Title } from '@mantine/core';
import { deleteDoc } from 'firebase/firestore';
import { PERM } from '@delfrance/auth';
import { integracaoSchema } from '@delfrance/schemas';
import { integracaoCollection } from '@/lib/data/integracaoCollection';
import { getFirebaseFirestore } from '@/lib/firebase/client';
import { IntegracaoObjectView } from '../../_components/IntegracaoObjectView';
import { useAuth, usePermission } from '@/lib/auth';
import { RecalcularPrecosCanalAction } from '../../_components/RecalcularPrecosCanalAction';
import { amazonExcludedFields, amazonFields } from '../_components/amazonFieldOverrides';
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

      {/* The conta's price run moved to the action rail of the conta LIST, like
          Shopee's and Mercado Livre's jobs. This pointer stays because the four
          price avisos deep-link HERE (`ROTAS_AVISO.canalAmazon`, frozen into
          each aviso document) and tell the operator to update the conta's
          prices. Static: no read, no polling. Only for the bit the run needs. */}
      {canWrite && <AtualizacaoPrecosNaLista />}

      {/* `key` as above, but PREFIXED: two siblings under one parent must never
          share a key. */}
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

/**
 * Where the conta's price update went. A plain card, never an `Alert`: Mantine's
 * Alert is `role="alert"`, which a screen reader would announce on every visit.
 */
function AtualizacaoPrecosNaLista() {
  return (
    <Card withBorder padding="md">
      <Stack gap="xs">
        <Text fw={600}>Atualização de preços na Amazon</Text>
        <Text size="sm">
          A atualização de preços na Amazon fica na lista de contas: selecione esta conta e clique
          em &quot;Atualizar preços&quot;.
        </Text>
        <Anchor component={Link} href="/canais/amazon" size="sm">
          Ir para a lista de contas
        </Anchor>
      </Stack>
    </Card>
  );
}
