'use client';

import { Suspense, useState } from 'react';
import { useSearchParams } from 'next/navigation';
import {
  Alert,
  Badge,
  Button,
  Center,
  Group,
  Loader,
  Paper,
  Stack,
  Text,
  Title,
} from '@mantine/core';
import { IconShieldLock } from '@tabler/icons-react';
import { useQuery, useMutation } from '@tanstack/react-query';
import { useAuth } from '@/lib/auth';
import { ConfirmAction } from '@/components/erp-mcp/ConfirmAction';
import { RequireErpMcp } from '@/components/erp-mcp/RequireErpMcp';
import { checkedCallback, consoleApi, errorMessage } from '@/lib/erp-mcp/console';

const permissions: Record<string, string> = {
  'catalog.read':
    'Consultar produtos, preços, anúncios, guias de tamanhos, notas do catálogo, contas de venda, categorias e unidades vendidas por período.',
  'catalog.propose': 'Preparar alterações para sua aprovação no ERP.',
  'context.write': 'Atualizar as notas do assistente onde as atualizações estiverem ativas.',
  'photos.stage': 'Enviar e consultar fotos privadas para revisão.',
  offline_access: 'Manter a conexão por até sete dias. Você pode revogar o acesso antes disso.',
};

export default function ConsentPage() {
  return (
    <RequireErpMcp disabled="O acesso MCP está desativado.">
      <Suspense fallback={<Loader />}>
        <Request />
      </Suspense>
    </RequireErpMcp>
  );
}

function Request() {
  const params = useSearchParams();
  const requestId = params.get('requestId');
  const { user } = useAuth();
  if (
    !requestId ||
    params.getAll('requestId').length !== 1 ||
    (typeof window !== 'undefined' && window.top !== window.self)
  ) {
    return (
      <Alert color="red">Solicitação de conexão inválida. Reinicie a conexão no aplicativo.</Alert>
    );
  }
  return user ? (
    <Consent
      key={requestId + ':' + user.uid}
      uid={user.uid}
      requestId={requestId}
      email={user.email}
    />
  ) : null;
}

function Consent({
  uid,
  requestId,
  email,
}: {
  uid: string;
  requestId: string;
  email: string | null;
}) {
  const [confirm, setConfirm] = useState(false);
  const query = useQuery({
    queryKey: ['erpMcp', uid, 'consent', requestId],
    queryFn: () => consoleApi.consentInfo(requestId),
    gcTime: 0,
    retry: false,
  });
  const decide = useMutation({
    retry: false,
    mutationFn: async (allow: boolean) => {
      if (!query.data) return;
      const { redirect } = await consoleApi.consent(requestId, allow);
      const callback = checkedCallback(query.data.redirectUri, redirect);
      if (callback) window.location.replace(callback);
      return callback !== null;
    },
  });
  const info = query.data;
  if (query.isPending)
    return (
      <Center>
        <Loader />
      </Center>
    );
  if (query.isError || !info || !checkedCallback(info.redirectUri, info.redirectUri)) {
    return (
      <Alert color="red">
        {query.isError
          ? errorMessage(query.error)
          : 'Endereço de retorno inválido. Reinicie a conexão no aplicativo.'}
      </Alert>
    );
  }
  if (decide.isSuccess)
    return decide.data ? (
      <Loader />
    ) : (
      <Alert color="red">
        O endereço de retorno mudou. Confira as sessões em Inteligência artificial.
      </Alert>
    );
  return (
    <Paper
      maw={560}
      mx="auto"
      mt="lg"
      withBorder
      radius="md"
      p="xl"
      style={{ overflowWrap: 'anywhere' }}
    >
      <Stack gap="md">
        <Group gap="xs">
          <IconShieldLock />
          <Text c="dimmed" size="sm">
            Acesso ao Next ERP
          </Text>
        </Group>
        <Title order={2}>Conectar {info.clientId}?</Title>
        <Text size="sm">Conta do ERP · {email}</Text>
        <Text>
          Confira quais dados o aplicativo poderá consultar e quais ações poderá executar em seu
          nome.
        </Text>
        <Text size="sm" fw={600}>
          Permissões solicitadas
        </Text>
        <Stack gap="xs">
          {info.scopes.map((scope) => (
            <div key={scope}>
              <Badge variant="light" tt="none">
                {scope}
              </Badge>
              <Text size="sm">
                {Object.hasOwn(permissions, scope)
                  ? permissions[scope]
                  : 'Permissão desconhecida. Recuse a conexão.'}
              </Text>
            </div>
          ))}
        </Stack>
        <Text size="sm" fw={600}>
          Retorno ao aplicativo
        </Text>
        <Text size="sm" ff="monospace">
          {info.redirectUri}
        </Text>
        <Alert color="yellow">
          Autorize somente se você iniciou esta conexão e reconhece o aplicativo e o endereço acima.
        </Alert>
        {decide.isError && !confirm && <Alert color="red">{errorMessage(decide.error)}</Alert>}
        <Group justify="flex-end">
          <Button
            variant="default"
            disabled={decide.isPending}
            onClick={() => decide.mutate(false)}
          >
            Recusar
          </Button>
          <Button
            disabled={
              decide.isPending ||
              !info.scopes.length ||
              !info.scopes.every((scope) => Object.hasOwn(permissions, scope))
            }
            onClick={() => setConfirm(true)}
          >
            Continuar
          </Button>
        </Group>
        {confirm && (
          <ConfirmAction
            recent
            title="Confirmar conexão"
            confirm="Autorizar acesso"
            onClose={() => setConfirm(false)}
            onConfirm={async () => {
              await decide.mutateAsync(true);
            }}
          >
            <Text>
              Permitir que {info.clientId} acesse os dados solicitados usando sua conta {email}?
            </Text>
          </ConfirmAction>
        )}
      </Stack>
    </Paper>
  );
}
