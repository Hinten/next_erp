'use client';

import { Suspense, useState } from 'react';
import Link from 'next/link';
import { useSearchParams, useRouter } from 'next/navigation';
import {
  Alert,
  Badge,
  Button,
  Center,
  Grid,
  Group,
  Loader,
  Paper,
  Select,
  Stack,
  Text,
  TextInput,
  Title,
  UnstyledButton,
} from '@mantine/core';
import { useLocalStorage } from '@mantine/hooks';
import {
  IconArrowLeft,
  IconChecklist,
  IconPhotoPlus,
  IconRefresh,
  IconSearch,
  IconSortDescending,
} from '@tabler/icons-react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { PERM } from '@delfrance/auth';
import { RequirePerm, useAuth, usePermission } from '@/lib/auth';
import { ERP_MCP_ENABLED } from '@/lib/erp-mcp/enabled';
import { consoleApi, errorMessage, formatTime, type Proposal } from '@/lib/erp-mcp/console';
import { label, status, summary } from './presentation';
import { Review } from './Review';
import { Upload } from './Photos';

export default function ReviewsPage() {
  if (!ERP_MCP_ENABLED) return <Alert color="gray">A central de revisões está desativada.</Alert>;
  return (
    <RequirePerm bit={PERM.produto.write} redirectTo="/produtos">
      <Suspense fallback={<Loader />}>
        <Connected />
      </Suspense>
    </RequirePerm>
  );
}

function Connected() {
  const params = useSearchParams();
  const { user } = useAuth();
  return user ? (
    <Queue
      key={user.uid}
      uid={user.uid}
      id={params.get('id')}
      upload={params.get('upload') === '1'}
    />
  ) : null;
}

const filters = [
  { value: 'all', label: 'Todos os estados' },
  ...Object.entries(status).map(([value, s]) => ({ value, label: s.label })),
];

type Order = 'updatedAt' | 'createdAt';
const orders: { value: Order; label: string }[] = [
  { value: 'updatedAt', label: 'Última modificação' },
  { value: 'createdAt', label: 'Data de criação' },
];
const parseOrder = (value: string | null | undefined): Order =>
  value === 'createdAt' ? 'createdAt' : 'updatedAt';

/** Newest first. Equal dates fall back to the other date, then to the id, so ties never move. */
function newestFirst(order: Order) {
  const other = order === 'createdAt' ? 'updatedAt' : 'createdAt';
  return (a: Proposal, b: Proposal) =>
    b[order] - a[order] || b[other] - a[other] || (a.id < b.id ? -1 : 1);
}

/** `review()` in apps/functions lists at most this many, picked by last modification. */
const LIST_LIMIT = 50;

function Queue({ uid, id, upload }: { uid: string; id: string | null; upload: boolean }) {
  const router = useRouter();
  const { allowed: photos } = usePermission(PERM.arquivo.read | PERM.arquivo.write);
  const client = useQueryClient();
  const [filter, setFilter] = useState('all');
  const [search, setSearch] = useState('');
  const [order, setOrder] = useLocalStorage<Order>({
    key: 'delfrance:revisoes:ordem',
    defaultValue: 'updatedAt',
    serialize: (value) => value,
    deserialize: parseOrder,
  });
  const listKey = ['erpMcp', uid, 'list'];
  const detailKey = ['erpMcp', uid, 'get', id];
  const list = useQuery({ queryKey: listKey, queryFn: consoleApi.list, retry: false, gcTime: 0 });
  const detail = useQuery({
    queryKey: detailKey,
    queryFn: () => consoleApi.get(id!),
    enabled: Boolean(id),
    retry: false,
    gcTime: 0,
  });
  const items = list.data?.items ?? [];
  // `filter` returns a new array, so sorting it leaves the query cache untouched.
  const rows = items
    .filter(
      (p) =>
        (filter === 'all' || p.status === filter) &&
        [summary(p), label(p.tool), p.id]
          .join(' ')
          .toLocaleLowerCase()
          .includes(search.trim().toLocaleLowerCase()),
    )
    .sort(newestFirst(order));
  const active = detail.data;
  const path = id
    ? (`/produtos/revisoes?id=${encodeURIComponent(id)}` as const)
    : '/produtos/revisoes';
  function changed(next: Proposal) {
    client.setQueryData(['erpMcp', uid, 'get', next.id], next);
    void client.invalidateQueries({ queryKey: listKey });
  }
  return (
    <Stack>
      <Group justify="space-between">
        <div>
          <Title order={2}>Revisões do catálogo</Title>
          <Text c="dimmed" size="sm">
            Confira as propostas do assistente antes de alterar o ERP.
          </Text>
        </div>
        <Group gap="xs">
          <Button
            variant="default"
            leftSection={<IconRefresh size={16} />}
            loading={list.isFetching || detail.isFetching}
            onClick={() => {
              void list.refetch();
              if (id) void detail.refetch();
            }}
          >
            Atualizar
          </Button>
          {photos && (
            <Button
              component={Link}
              href={
                id
                  ? `/produtos/revisoes?id=${encodeURIComponent(id)}&upload=1`
                  : '/produtos/revisoes?upload=1'
              }
              variant="light"
              leftSection={<IconPhotoPlus size={18} />}
            >
              Enviar fotos
            </Button>
          )}
        </Group>
      </Group>
      {photos && upload && <Upload onClose={() => router.replace(path, { scroll: false })} />}
      <Grid align="flex-start">
        <Grid.Col span={{ base: 12, md: 4, lg: 3 }} visibleFrom={id ? 'md' : undefined}>
          <Paper withBorder p="sm" radius="md">
            <Stack gap="xs">
              <TextInput
                aria-label="Buscar proposta"
                placeholder="Nome, tipo ou código"
                leftSection={<IconSearch size={16} />}
                value={search}
                onChange={(e) => setSearch(e.currentTarget.value)}
              />
              <Select
                aria-label="Estado da proposta"
                value={filter}
                allowDeselect={false}
                data={filters}
                onChange={(v) => setFilter(v ?? 'all')}
              />
              <Select
                aria-label="Ordenar propostas"
                leftSection={<IconSortDescending size={16} />}
                value={order}
                allowDeselect={false}
                data={orders}
                onChange={(v) => setOrder(parseOrder(v))}
              />
              {list.isError ? (
                <Alert color="red">{errorMessage(list.error)}</Alert>
              ) : list.isPending ? (
                <Loader size="sm" />
              ) : (
                <>
                  <Text size="xs" c="dimmed">
                    {rows.length} de {items.length} propostas
                  </Text>
                  {items.length >= LIST_LIMIT && (
                    <Text size="xs" c="dimmed">
                      A lista contém as {items.length} propostas modificadas por último. Outras
                      podem não aparecer aqui.
                    </Text>
                  )}
                  {!rows.length && (
                    <Text size="sm" c="dimmed" p="md">
                      Nenhuma proposta encontrada.
                    </Text>
                  )}
                  {rows.map((p) => (
                    <UnstyledButton
                      key={p.id}
                      component={Link}
                      href={`/produtos/revisoes?id=${encodeURIComponent(p.id)}`}
                      prefetch={false}
                      aria-current={p.id === id ? 'page' : undefined}
                      px="sm"
                      py="xs"
                      bg={p.id === id ? 'var(--mantine-color-blue-light)' : undefined}
                      style={{
                        borderRadius: 'var(--mantine-radius-sm)',
                        border:
                          '1px solid ' +
                          (p.id === id
                            ? 'var(--mantine-color-blue-outline)'
                            : 'var(--mantine-color-default-border)'),
                      }}
                    >
                      <Group justify="space-between" gap={4}>
                        <Badge size="xs" color={status[p.status].color} variant="light">
                          {status[p.status].label}
                        </Badge>
                        <Text size="xs" c="dimmed">
                          v{p.revision}
                        </Text>
                      </Group>
                      <Text
                        size="sm"
                        fw={600}
                        mt={4}
                        lineClamp={2}
                        style={{ overflowWrap: 'anywhere' }}
                      >
                        {summary(p)}
                      </Text>
                      <Text size="xs" c="dimmed">
                        {label(p.tool)}
                      </Text>
                      <Text size="xs" c="dimmed">
                        {order === 'createdAt' ? 'Criada em ' : 'Modificada em '}
                        {formatTime(p[order])}
                      </Text>
                    </UnstyledButton>
                  ))}
                </>
              )}
            </Stack>
          </Paper>
        </Grid.Col>
        <Grid.Col span={{ base: 12, md: 8, lg: 9 }} visibleFrom={!id ? 'md' : undefined}>
          {id && (
            <Button
              mb="sm"
              variant="subtle"
              hiddenFrom="md"
              component={Link}
              href="/produtos/revisoes"
              leftSection={<IconArrowLeft size={16} />}
            >
              Voltar às propostas
            </Button>
          )}
          {!id ? (
            <Paper radius="md" withBorder>
              <Center mih={320}>
                <Stack align="center" gap="xs">
                  <IconChecklist size={38} color="var(--mantine-color-dimmed)" />
                  <Text fw={600}>Selecione uma proposta</Text>
                  <Text size="sm" c="dimmed" ta="center">
                    Você poderá comparar os dados e decidir o que aplicar.
                  </Text>
                </Stack>
              </Center>
            </Paper>
          ) : detail.isError ? (
            <Alert color="red">{errorMessage(detail.error)}</Alert>
          ) : !active ? (
            <Loader />
          ) : active.id !== id ? (
            <Alert color="red">A proposta não corresponde à seleção.</Alert>
          ) : (
            <Review
              key={[active.id, active.revision, active.status].join(':')}
              proposal={active}
              onResult={changed}
            />
          )}
        </Grid.Col>
      </Grid>
    </Stack>
  );
}
