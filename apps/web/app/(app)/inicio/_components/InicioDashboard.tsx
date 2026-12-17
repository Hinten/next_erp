'use client';

import { useEffect, useState, type ReactNode } from 'react';
import Link from 'next/link';
import type { Route } from 'next';
import { useQuery, useQueryClient, type UseQueryResult } from '@tanstack/react-query';
import {
  Alert,
  Anchor,
  Button,
  Group,
  Paper,
  Progress,
  SegmentedControl,
  SimpleGrid,
  Skeleton,
  Stack,
  Text,
  Title,
} from '@mantine/core';
import { PieChart } from '@mantine/charts';
import {
  DESPACHO_METRICAS,
  despachoPorMetrica,
  proximoDespacho,
  rotuloDespacho,
  type DespachoMetrica,
  inicioCheckoutJanela,
  inicioDespachoHref,
  inicioDespachoJanela,
} from '@delfrance/schemas';
import { getFirebaseFirestore } from '@/lib/firebase/client';
import {
  CHECKOUT_PERIODOS,
  INICIO_CACHE_MS,
  loadCanaisInicio,
  loadCheckoutInicio,
  loadDespachoInicio,
  loadVendasInicio,
  type CheckoutPeriodo,
} from '@/lib/inicio/queries';

import styles from './InicioDashboard.module.css';

const money = new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' });
const COLORS = [
  'blue.6',
  'teal.6',
  'orange.6',
  'grape.6',
  'cyan.6',
  'pink.6',
  'lime.7',
  'indigo.6',
];

/** One timer at local midnight; visibility handles a sleeping/background tab. */
function useLocalCalendar() {
  const [day, setDay] = useState(() => inicioCheckoutJanela(new Date()).diaMs);
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout>;
    function check() {
      const now = new Date();
      setDay(inicioCheckoutJanela(now).diaMs);
      const next = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1);
      clearTimeout(timer);
      timer = setTimeout(check, next.getTime() - now.getTime() + 50);
    }
    check();
    document.addEventListener('visibilitychange', check);
    return () => {
      clearTimeout(timer);
      document.removeEventListener('visibilitychange', check);
    };
  }, []);
  return day;
}

function Card<T>({
  title,
  titleHref,
  query,
  children,
}: {
  title: string;
  titleHref?: Route;
  query: UseQueryResult<T>;
  children: (data: T) => ReactNode;
}) {
  return (
    <Paper component="section" aria-label={title} withBorder radius="md" p="md">
      <Stack gap="sm">
        <Group justify="space-between">
          <Title order={4}>
            {titleHref ? (
              <Anchor component={Link} href={titleHref} inherit>
                {title}
              </Anchor>
            ) : (
              title
            )}
          </Title>
          <Button
            variant="subtle"
            size="compact-xs"
            loading={query.isFetching}
            onClick={() => {
              void query.refetch();
            }}
          >
            Atualizar
          </Button>
        </Group>
        {query.isPending ? (
          <Skeleton height={100} />
        ) : query.isError ? (
          <Alert color="red" title="Erro ao carregar">
            Não foi possível carregar estes dados. Use Atualizar para tentar novamente.
          </Alert>
        ) : (
          children(query.data)
        )}
        {query.dataUpdatedAt > 0 && (
          <Text size="xs" c="dimmed">
            Atualizado em {new Date(query.dataUpdatedAt).toLocaleString('pt-BR')}
          </Text>
        )}
      </Stack>
    </Paper>
  );
}

export function DespachoCard({
  uid,
  canalId,
  nome,
  day,
}: {
  uid: string;
  canalId: string;
  nome: string;
  day: number;
}) {
  const date = new Date(day);
  const window = { canalId, ...inicioDespachoJanela(date), amanha: proximoDespacho(date) };
  const query = useQuery({
    queryKey: ['inicio', uid, 'despacho', canalId, day, window.inicioUs, window.fimUs],
    staleTime: INICIO_CACHE_MS,
    queryFn: () => loadDespachoInicio(getFirebaseFirestore(), window),
  });
  return (
    <Card title={nome} query={query}>
      {(counts) => {
        const { total, despachados, faltam } = counts;
        const progress = total ? (despachados / total) * 100 : 0;
        const metric = (metrica: DespachoMetrica, color?: string, primary = false) => (
          <Anchor
            component={Link}
            href={inicioDespachoHref(despachoPorMetrica(window, metrica)) as Route}
            aria-label={DESPACHO_METRICAS[metrica]}
            aria-description={String(counts[metrica])}
            c={counts[metrica] ? (color ?? 'text') : 'dimmed'}
            size="sm"
            fw={500}
            style={{
              display: 'flex',
              flexDirection: primary ? 'column' : 'row',
              justifyContent: 'space-between',
              alignItems: primary ? 'flex-start' : 'center',
              gap: 4,
              fontVariantNumeric: 'tabular-nums',
            }}
          >
            {DESPACHO_METRICAS[metrica]}
            <Text component="span" inherit fw={700} fz={primary ? 28 : 'md'} lh={1.15}>
              {counts[metrica]}
            </Text>
          </Anchor>
        );
        return (
          <Stack gap="xs">
            <Text size="xs" c="dimmed">
              {new Date(window.inicioUs / 1000).toLocaleDateString('pt-BR')} a{' '}
              {new Date(window.fimUs / 1000).toLocaleDateString('pt-BR')}
            </Text>
            <Group justify="space-between" gap="xs">
              {metric('faltam', 'orange', true)}
              {metric('despachados', 'teal', true)}
              {metric('total', 'text', true)}
            </Group>
            <Progress aria-label="Progresso do despacho" value={progress} color="teal" size="sm" />
            <Text size="xs" fw={600} c={faltam ? 'dimmed' : total ? 'teal' : 'dimmed'}>
              {faltam
                ? 'Checkout pendente, incluindo atrasados'
                : total
                  ? 'Todos os checkouts concluídos'
                  : 'Nenhum pedido no período'}
            </Text>
            {metric('atrasados', 'red')}
            {metric('faltaImprimir', 'orange')}
            <div className={styles.upcoming}>
              {(['paraAmanha', 'proximosDias', 'proximosDiasSemImpressao'] as const).map(
                (metrica) => {
                  const filter = despachoPorMetrica(window, metrica);
                  const label = rotuloDespacho(filter);
                  return (
                    <Link
                      key={metrica}
                      className={styles.preview}
                      href={inicioDespachoHref(filter) as Route}
                      aria-label={label}
                      aria-description={String(counts[metrica])}
                    >
                      <span>
                        {metrica === 'proximosDiasSemImpressao' ? 'Sem impressão' : label}
                      </span>
                      <strong>{counts[metrica]}</strong>
                    </Link>
                  );
                },
              )}
            </div>
          </Stack>
        );
      }}
    </Card>
  );
}

export function CheckoutCard({ uid, day }: { uid: string; day: number }) {
  const [period, setPeriod] = useState<CheckoutPeriodo>('dia');
  const query = useQuery({
    queryKey: ['inicio', uid, 'checkout', day],
    staleTime: INICIO_CACHE_MS,
    queryFn: () => loadCheckoutInicio(getFirebaseFirestore(), inicioCheckoutJanela(new Date())),
  });
  return (
    <Card title="Checkout" titleHref="/despacho/checkout" query={query}>
      {(data) => (
        <Stack>
          <SimpleGrid cols={3}>
            {(Object.keys(CHECKOUT_PERIODOS) as CheckoutPeriodo[]).map((key) => (
              <Stack key={key} gap={0}>
                <Text c="dimmed">{CHECKOUT_PERIODOS[key]}</Text>
                <Text fw={700} size="xl">
                  {data.total[key]}
                </Text>
              </Stack>
            ))}
          </SimpleGrid>
          <SegmentedControl
            aria-label="Período dos checkouts"
            value={period}
            onChange={(value) => setPeriod(value as CheckoutPeriodo)}
            data={(Object.keys(CHECKOUT_PERIODOS) as CheckoutPeriodo[]).map((value) => ({
              value,
              label: CHECKOUT_PERIODOS[value],
            }))}
          />
          {data.total[period] === 0 ? (
            <Text c="dimmed">Nenhum checkout neste período.</Text>
          ) : (
            <>
              <PieChart
                mx="auto"
                size={200}
                withTooltip
                data={data.rows
                  .filter((row) => row[period] > 0)
                  .map((row, i) => ({
                    name: row.label,
                    value: row[period],
                    color: COLORS[i % COLORS.length]!,
                  }))}
              />
              <Stack gap={4} mah={240} style={{ overflowY: 'auto' }}>
                {data.rows
                  .filter((row) => row[period] > 0)
                  .map((row) => (
                    <Group key={row.userId ?? 'others'} justify="space-between">
                      <Text size="sm">{row.label}</Text>
                      <Text size="sm" fw={600}>
                        {row[period]}
                      </Text>
                    </Group>
                  ))}
              </Stack>
            </>
          )}
        </Stack>
      )}
    </Card>
  );
}

export function InicioDashboard({ uid }: { uid: string }) {
  const day = useLocalCalendar();
  const client = useQueryClient();
  const sales = useQuery({
    queryKey: ['inicio', uid, 'vendas', day],
    staleTime: INICIO_CACHE_MS,
    queryFn: loadVendasInicio,
  });
  const channels = useQuery({
    queryKey: ['inicio', uid, 'canais', day],
    staleTime: INICIO_CACHE_MS,
    queryFn: () => loadCanaisInicio(getFirebaseFirestore()),
  });
  return (
    <Stack>
      <Group justify="space-between">
        <Title order={3}>Painel de pedidos</Title>
        <Button
          variant="light"
          onClick={() => {
            void client.invalidateQueries({ queryKey: ['inicio', uid] });
          }}
        >
          Atualizar painel
        </Button>
      </Group>
      <SimpleGrid cols={{ base: 1, md: 2 }}>
        <Card title="Minhas vendas — últimos 7 dias" query={sales}>
          {(data) => (
            <Stack>
              <Text fw={700} size="xl">
                {money.format(data.receita)}
              </Text>
              <Text>
                {data.quantidade} pedidos · Ticket médio {money.format(data.ticketMedio)}
              </Text>
              {data.quantidade === 0 && <Text c="dimmed">Nenhuma venda neste período.</Text>}
              <Text size="xs" c="dimmed">
                {new Date(data.inicioUs / 1000).toLocaleString('pt-BR')} a{' '}
                {new Date(data.fimUs / 1000).toLocaleString('pt-BR')}
              </Text>
            </Stack>
          )}
        </Card>
        <CheckoutCard uid={uid} day={day} />
      </SimpleGrid>
      <Title order={3}>Despacho por canal de vendas</Title>
      {channels.isPending ? (
        <Skeleton height={130} />
      ) : channels.isError ? (
        <Alert color="red" title="Erro ao carregar canais">
          Não foi possível carregar os canais. Tente atualizar o painel.
        </Alert>
      ) : channels.data.length === 0 ? (
        <Text c="dimmed">Nenhum canal de vendas ativo.</Text>
      ) : (
        <SimpleGrid cols={{ base: 1, sm: 2, xl: 3 }}>
          {channels.data.map((channel) => (
            <DespachoCard
              key={channel.id}
              uid={uid}
              canalId={channel.id}
              nome={channel.data.nome}
              day={day}
            />
          ))}
        </SimpleGrid>
      )}
    </Stack>
  );
}
