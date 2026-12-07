'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { Anchor, Group, Stack, Title } from '@mantine/core';
import { deleteDoc } from 'firebase/firestore';
import { PERM } from '@delfrance/auth';
import { INTEGRACAO_TIPO, integracaoSchema } from '@delfrance/schemas';
import { ObjectView, type ValidationIssue } from '@delfrance/ui';
import { useAuth, usePermission } from '@/lib/auth';
import { integracaoCollection } from '@/lib/data/integracaoCollection';
import { getFirebaseFirestore } from '@/lib/firebase/client';
import {
  integracaoExcludedFields,
  integracaoFieldsCompartilhados,
  integracaoFieldsIntermediador,
  validarIntermediador,
} from '../../_components/integracaoFieldOverrides';
import { TikTokCsvImport } from './TikTokCsvImport';

const fields = {
  ...integracaoFieldsCompartilhados({ canal: 'TikTok Shop' }),
  ...integracaoFieldsIntermediador(),
};
const excludedFields = integracaoExcludedFields(
  null,
  [
    'padrao',
    'cor',
    'tabelaNormalOuterRef',
    'tabelaPromocionalOuterRef',
    'operacaoDevolucaoOuterRef',
  ],
  { intermediador: true },
);

function validarConta(values: Record<string, unknown>): ValidationIssue[] {
  const issues = validarIntermediador(values);
  const obrigatorios = [
    ['filialIntegracaoPedidoOuterRef', 'Selecione a filial.'],
    ['operacaoOuterRef', 'Selecione a operação fiscal.'],
    ['depositoOuterRef', 'Selecione o depósito.'],
  ] as const;
  for (const [path, message] of obrigatorios) {
    if (!values[path]) issues.push({ path, message });
  }
  return issues;
}

export function TikTokAccountForm({ id }: { id?: string }) {
  const router = useRouter();
  const { user } = useAuth();
  const { allowed: canWrite } = usePermission(PERM.integracao.write);
  const { allowed: canDelete } = usePermission(PERM.integracao.delete);
  const db = getFirebaseFirestore();

  async function handleDelete(recordId: string) {
    await deleteDoc(integracaoCollection.docRef(db, {}, recordId));
    router.replace('/canais/tiktok');
  }

  return (
    <Stack>
      <Group justify="space-between">
        <Title order={2}>{id ? 'Conta TikTok Shop' : 'Nova conta TikTok Shop'}</Title>
        <Anchor component={Link} href="/canais/tiktok" size="sm">
          Voltar à lista
        </Anchor>
      </Group>
      {id && <TikTokCsvImport key={id} integracaoId={id} />}
      <ObjectView
        schema={integracaoSchema}
        collection={integracaoCollection}
        db={db}
        currentUserUid={user?.uid ?? ''}
        {...(id
          ? { recordId: id }
          : { defaultValues: { tipo: INTEGRACAO_TIPO.tiktok, ativo: true } })}
        excludedFields={excludedFields}
        fields={fields}
        validate={validarConta}
        saveLabel={id ? 'Salvar alterações' : 'Criar'}
        showSaveAndContinue={false}
        canEdit={canWrite}
        readOnly={!canWrite}
        canDelete={!!id && canDelete}
        onDelete={handleDelete}
        onSaved={(recordId) => router.replace(id ? '/canais/tiktok' : '/canais/tiktok/' + recordId)}
      />
    </Stack>
  );
}
