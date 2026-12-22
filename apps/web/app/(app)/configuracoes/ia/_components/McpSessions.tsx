'use client';

import { useState } from 'react';
import Link from 'next/link';
import { Alert, Badge, Button, Group, Loader, Paper, Stack, Text, Title } from '@mantine/core';
import { useQuery } from '@tanstack/react-query';
import { IconPlugConnected } from '@tabler/icons-react';
import { PERM } from '@delfrance/auth';
import { ConfirmAction } from '@/components/erp-mcp/ConfirmAction';
import { useAuth, usePermission } from '@/lib/auth';
import { consoleApi, errorMessage, formatTime } from '@/lib/erp-mcp/console';

export function McpSessions() {
  const { user } = useAuth();
  const { allowed } = usePermission(PERM.configuracoes.read | PERM.configuracoes.write);
  const [action, setAction] = useState<
    { enabled: boolean } | { id: string; clientId: string } | null
  >(null);
  const { data, isError, error, isFetching, refetch } = useQuery({
    queryKey: ['erpMcp', user?.uid, 'sessions'],
    queryFn: consoleApi.sessions,
    enabled: Boolean(user && allowed),
    retry: false,
    gcTime: 0,
  });
  if (!user || !allowed) return null;
  return (
    <Paper p="md" radius="md" withBorder>
      <Stack>
        <Group gap="xs">
          <IconPlugConnected size={22} />
          <Title order={3}>Conexões MCP</Title>
          {data && (
            <Badge color={data.enabled ? 'teal' : 'gray'} variant="light">
              {data.enabled ? 'Ativo' : 'Desativado'}
            </Badge>
          )}
          <Button
            ml="auto"
            variant="subtle"
            size="xs"
            onClick={() => void refetch()}
            loading={isFetching}
          >
            Atualizar
          </Button>
        </Group>
        {isError ? (
          <Alert color="red">{errorMessage(error)}</Alert>
        ) : !data ? (
          <Loader size="sm" />
        ) : (
          <>
            <Text size="sm">
              O aplicativo conectado pode consultar o catálogo e propor alterações. Você decide o
              que aplicar na central de revisões.
            </Text>
            <Group>
              <Button component={Link} href="/produtos/revisoes" variant="light">
                Revisões do catálogo
              </Button>
              <Button variant="default" onClick={() => setAction({ enabled: !data.enabled })}>
                {data.enabled ? 'Desativar acesso' : 'Ativar acesso'}
              </Button>
            </Group>
            <Text fw={600}>Sessões</Text>
            {!data.items.length && (
              <Text size="sm" c="dimmed">
                Nenhuma sessão conectada.
              </Text>
            )}
            {data.items.map((item) => (
              <Group key={item.id} justify="space-between">
                <Stack gap={2}>
                  <Text fw={500} size="sm">
                    {item.clientId}
                  </Text>
                  <Text size="xs" c="dimmed">
                    Conectado em {formatTime(item.createdAt)} · Expira em{' '}
                    {formatTime(item.expiresAt)}
                  </Text>
                </Stack>
                <Button color="red" size="xs" variant="light" onClick={() => setAction(item)}>
                  Revogar
                </Button>
              </Group>
            ))}
          </>
        )}
        {action && (
          <ConfirmAction
            title={
              'id' in action
                ? 'Revogar sessão'
                : action.enabled
                  ? 'Ativar acesso MCP'
                  : 'Desativar acesso MCP'
            }
            confirm={'id' in action ? 'Revogar sessão' : action.enabled ? 'Ativar' : 'Desativar'}
            destructive={'id' in action || !action.enabled}
            recent={'enabled' in action}
            onClose={() => setAction(null)}
            onConfirm={async () => {
              if ('id' in action) await consoleApi.revoke(action.id);
              else await consoleApi.toggle(action.enabled);
              await refetch();
            }}
          >
            <Text size="sm">
              {'id' in action
                ? 'A sessão de ' + action.clientId + ' perderá acesso ao ERP.'
                : action.enabled
                  ? 'O ERP voltará a aceitar solicitações de clientes autorizados.'
                  : 'Todas as sessões MCP perderão o acesso. Você precisará autorizar os clientes novamente após a reativação.'}
            </Text>
          </ConfirmAction>
        )}
      </Stack>
    </Paper>
  );
}
