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
import { ContextPanel } from '@/components/erp-mcp/ContextPanel';
import { ERP_MCP_ENABLED } from '@/lib/erp-mcp/enabled';
import { RecalcularPrecosCanalAction } from '../../_components/RecalcularPrecosCanalAction';
import { ContaMercadoLivrePanel } from '../_components/ContaMercadoLivrePanel';
import {
  mercadoLivreExcludedFields,
  mercadoLivreFields,
} from '../_components/mercadoLivreFieldOverrides';

export default function ContaMercadoLivrePage() {
  const params = useParams<{ id: string }>();
  const router = useRouter();
  const { user } = useAuth();
  const { allowed: canWrite } = usePermission(PERM.integracao.write);
  const { allowed: canDelete, canDeleteNow } = useSavedDeletion();
  const db = getFirebaseFirestore();

  async function handleDelete(id: string) {
    if (!canDeleteNow()) return;
    await deleteDoc(integracaoCollection.docRef(db, {}, id));
    router.replace('/canais/mercado-livre');
  }

  return (
    <Stack>
      <Group justify="space-between" align="center">
        <Title order={2}>Conta Mercado Livre</Title>
        <Group gap="sm">
          {ERP_MCP_ENABLED && canWrite && (
            <Anchor component={Link} href="/produtos/revisoes" size="sm">
              Revisões do catálogo
            </Anchor>
          )}
          <RecalcularPrecosCanalAction integracaoId={params.id} />
          <Anchor component={Link} href="/canais/mercado-livre" size="sm">
            ← Voltar à lista
          </Anchor>
        </Group>
      </Group>

      {/* key: a param-only A->B navigation must remount the panel — its local
          state is per-conta (an in-flight `connecting`, and the one-shot
          ?ml=connected toast effect), and Next reuses the component across a
          param change. */}
      <ContaMercadoLivrePanel key={params.id} integracaoId={params.id} />
      {ERP_MCP_ENABLED && canWrite && (
        <ContextPanel target={{ scope: 'integration', id: params.id }} />
      )}

      <IntegracaoObjectView
        schema={integracaoSchema}
        db={db}
        currentUserUid={user?.uid ?? ''}
        recordId={params.id}
        excludedFields={mercadoLivreExcludedFields}
        fields={mercadoLivreFields}
        saveLabel="Salvar alterações"
        canEdit={canWrite}
        readOnly={!canWrite}
        canDelete={canDelete}
        onDelete={handleDelete}
        onSaved={() => router.replace('/canais/mercado-livre')}
      />
    </Stack>
  );
}
