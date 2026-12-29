'use client';

import {
  Accordion,
  Alert,
  Badge,
  Button,
  Group,
  Loader,
  Paper,
  Stack,
  Switch,
  Text,
  Textarea,
} from '@mantine/core';
import { useForm, Controller, useWatch } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { z } from 'zod';
import { IconNotebook } from '@tabler/icons-react';
import { PERM } from '@delfrance/auth';
import { useAuth, usePermission } from '@/lib/auth';
import {
  consoleApi,
  errorMessage,
  formatTime,
  type Context,
  type Target,
} from '@/lib/erp-mcp/console';

const limit = 1000;
const formSchema = z
  .object({
    manual: z.string(),
    automatic: z.string(),
    paused: z.boolean(),
  })
  .refine((v) => v.manual.length + v.automatic.length <= limit, {
    path: ['automatic'],
    message: 'Reduza o texto para até 1.000 caracteres no total.',
  });
const copy = {
  global: 'Orientações gerais do catálogo',
  integration: 'Orientações para esta conta',
  product: 'Orientações para este produto',
};
const contextKey = (uid: string | undefined, target: Target) =>
  ['erpMcp', uid, 'context', target] as const;

export function ContextPanel({ target }: { target: Target }) {
  const { user } = useAuth();
  const domain =
    target.scope === 'global'
      ? PERM.configuracoes
      : target.scope === 'product'
        ? PERM.produto
        : PERM.integracao;
  const { allowed } = usePermission(domain.read | domain.write);
  const query = useQuery({
    queryKey: contextKey(user?.uid, target),
    enabled: Boolean(user && allowed),
    queryFn: () => consoleApi.context(target),
    retry: false,
    // Keep an unsaved human edit mounted, even if an assistant changes its own note meanwhile.
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
    gcTime: 0,
  });
  if (!allowed || !user) return null;
  return (
    <Paper withBorder p="md" radius="md">
      <Stack gap="sm">
        <Group gap="xs">
          <IconNotebook size={20} />
          <Text fw={600}>{copy[target.scope]}</Text>
          <Badge variant="light" color="gray">
            MCP
          </Badge>
        </Group>
        {query.isPending ? (
          <Loader size="sm" />
        ) : query.isError ? (
          <Alert color="red">
            {errorMessage(query.error)}{' '}
            <Button variant="subtle" size="xs" onClick={() => void query.refetch()}>
              Atualizar
            </Button>
          </Alert>
        ) : (
          <ContextEditor
            target={target}
            key={JSON.stringify([user.uid, target, query.data.revision])}
            context={query.data}
            uid={user.uid}
          />
        )}
      </Stack>
    </Paper>
  );
}

function ContextEditor({
  target,
  context,
  uid,
}: {
  target: Target;
  context: Context;
  uid: string;
}) {
  const {
    control,
    handleSubmit,
    formState: { isDirty },
    reset,
  } = useForm<z.infer<typeof formSchema>>({
    resolver: zodResolver(formSchema),
    defaultValues: { manual: context.manual, automatic: context.automatic, paused: context.paused },
  });
  const client = useQueryClient();
  const key = contextKey(uid, target);
  const save = useMutation({
    mutationFn: (value: z.infer<typeof formSchema>) =>
      consoleApi.saveContext(target, context.revision, value),
    onSuccess: (result) => {
      client.setQueryData(key, result);
    },
    retry: false,
  });
  const [manual, automatic] = useWatch({ control, name: ['manual', 'automatic'] });
  const count = manual.length + automatic.length;
  return (
    <Stack gap="sm">
      <Text size="sm" c="dimmed">
        O assistente consulta estas notas ao preparar sugestões. Não inclua senhas, dados pessoais
        ou chaves de acesso.
      </Text>
      <Controller
        control={control}
        name="manual"
        render={({ field }) => (
          <Textarea
            {...field}
            label="Suas instruções"
            description="Só pessoas alteram esta parte. Ela vale para todos os super usuários."
            autosize
            minRows={3}
            maxRows={12}
            disabled={save.isPending}
          />
        )}
      />
      <Controller
        control={control}
        name="automatic"
        render={({ field, fieldState }) => (
          <Textarea
            {...field}
            label="Notas do assistente"
            error={fieldState.error?.message}
            autosize
            minRows={2}
            maxRows={12}
            disabled={save.isPending}
          />
        )}
      />
      <Group justify="space-between">
        <Controller
          control={control}
          name="paused"
          render={({ field: { value, ...props } }) => (
            <Switch
              {...props}
              checked={value}
              label="Pausar atualizações do assistente"
              disabled={save.isPending}
            />
          )}
        />
        <Text size="xs" c={count > limit ? 'red' : 'dimmed'}>
          {count} de 1.000 caracteres
        </Text>
      </Group>
      {save.isError && (
        <Alert color="red">
          {errorMessage(save.error)}
          <Button
            variant="subtle"
            color="red"
            size="xs"
            onClick={() => void client.invalidateQueries({ queryKey: key })}
          >
            Recarregar e descartar alterações
          </Button>
        </Alert>
      )}
      <Group justify="flex-end">
        <Text size="xs" c="dimmed" mr="auto">
          Versão {context.revision} · Salvo separadamente do cadastro
        </Text>
        <Button
          size="xs"
          variant="default"
          disabled={!isDirty || save.isPending}
          onClick={() => reset()}
        >
          Desfazer
        </Button>
        <Button
          size="xs"
          loading={save.isPending}
          disabled={!isDirty || count > limit}
          onClick={() => void handleSubmit((v) => save.mutate(v))()}
        >
          Salvar contexto
        </Button>
      </Group>
      {context.history.length > 0 && (
        <Accordion variant="contained">
          <Accordion.Item value="history">
            <Accordion.Control>Histórico do contexto ({context.history.length})</Accordion.Control>
            <Accordion.Panel>
              <Stack>
                {context.history.map((entry, index) => (
                  <Paper key={index} p="sm" withBorder>
                    <Text size="xs" c="dimmed">
                      {formatTime(entry.updatedAt)} · {entry.source} ·{' '}
                      {entry.paused ? 'Pausado' : 'Ativo'}
                    </Text>
                    <Text size="sm" fw={500} mt="xs">
                      Instruções
                    </Text>
                    <Text size="sm" style={{ whiteSpace: 'pre-wrap' }}>
                      {entry.manual || '—'}
                    </Text>
                    <Text size="sm" fw={500} mt="xs">
                      Notas do assistente
                    </Text>
                    <Text size="sm" style={{ whiteSpace: 'pre-wrap' }}>
                      {entry.automatic || '—'}
                    </Text>
                  </Paper>
                ))}
              </Stack>
            </Accordion.Panel>
          </Accordion.Item>
        </Accordion>
      )}
    </Stack>
  );
}
