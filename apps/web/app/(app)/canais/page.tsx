'use client';

import { useMemo } from 'react';
import { Alert, Badge, Card, Code, Group, Skeleton, Stack, Text } from '@mantine/core';
import { PageHeader } from '@delfrance/ui';
import { buildQuery, orderByField } from '@delfrance/data';
import { useSnapshot } from '@delfrance/data/hooks';
import {
  INTEGRACAO_TIPO_LABELS,
  INTEGRACAO_TIPO,
  type Integracao,
  type IntegracaoTipo,
  marketplaceCapsOrNull,
} from '@delfrance/schemas';
import { integracaoCollection } from '@/lib/data/integracaoCollection';
import { getFirebaseFirestore } from '@/lib/firebase/client';
import { fraseDosCanaisImplementados } from './_components/canaisImplementados';
import { StatusCanalBadge } from './_components/StatusCanalBadge';

export default function CanaisListPage() {
  const q = useMemo(() => {
    const base = integracaoCollection.ref(getFirebaseFirestore(), {});
    return buildQuery(base, [orderByField('nome', 'asc')]);
  }, []);

  const { data, loading, error } = useSnapshot<Integracao>(q);

  return (
    <Stack>
      <PageHeader title="Canais de venda" description="Integrações configuradas" />

      <Alert color="blue" title="Sincronização dos canais">
        Os canais com integração por API usam backends próprios (
        <Code mx={4}>apps/&lt;canal&gt;</Code>). As capacidades dessas APIs estão em{' '}
        <Code>MARKETPLACE_TIPO_CAPS</Code>. {fraseDosCanaisImplementados()}
      </Alert>

      {error && <Alert color="red">{error.message}</Alert>}

      {loading && (
        <Group grow>
          <Skeleton height={120} />
          <Skeleton height={120} />
        </Group>
      )}

      {!loading && data && data.length === 0 && (
        <Text c="dimmed">Nenhuma integração cadastrada.</Text>
      )}

      {!loading && data && (
        <Group align="stretch">
          {data.map(({ id, data: i }) => (
            <IntegracaoCard key={id} id={id} integracao={i} />
          ))}
        </Group>
      )}
    </Stack>
  );
}

function IntegracaoCard({ id, integracao }: { id: string; integracao: Integracao }) {
  const tipoLabel = INTEGRACAO_TIPO_LABELS[integracao.tipo as IntegracaoTipo];
  const caps = marketplaceCapsOrNull(integracao.tipo as IntegracaoTipo);
  return (
    <Card withBorder padding="md" w={280} shadow="xs">
      <Stack gap="xs">
        <Group justify="space-between">
          <Text fw={600}>{integracao.nome}</Text>
          {integracao.ativo ? (
            <Badge color="green" variant="light">
              Ativo
            </Badge>
          ) : (
            <Badge color="gray" variant="light">
              Inativo
            </Badge>
          )}
        </Group>
        <Text size="sm" c="dimmed">
          {tipoLabel}
        </Text>
        {integracao.padrao && (
          <Badge variant="outline" color="blue" size="xs">
            Padrão
          </Badge>
        )}
        <Group gap="xs">
          {integracao.tipo === INTEGRACAO_TIPO.tiktok ? (
            <Badge variant="light">Importação CSV</Badge>
          ) : (
            <StatusCanalBadge caps={caps} />
          )}
        </Group>
        <Text size="xs" c="dimmed">
          ID: {id}
        </Text>
      </Stack>
    </Card>
  );
}
