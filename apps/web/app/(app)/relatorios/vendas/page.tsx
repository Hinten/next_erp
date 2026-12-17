'use client';

import { useEffect, useState, type SubmitEvent } from 'react';
import Link from 'next/link';
import {
  Alert,
  Anchor,
  Button,
  Group,
  SimpleGrid,
  Skeleton,
  Stack,
  Tabs,
  Text,
  TextInput,
} from '@mantine/core';
import { skipToken, useQuery } from '@tanstack/react-query';
import { httpsCallable } from 'firebase/functions';
import { PageHeader } from '@delfrance/ui';
import { hasPerm } from '@delfrance/auth';
import {
  janelasVendas,
  vendasPeriodoRespostaSchema,
  type ConsultaVendasPeriodo,
  type DatasVendas,
} from '@delfrance/schemas';
import { useTenant } from '@/lib/auth/useTenant';
import { useAuth } from '@/lib/auth/useAuth';
import { getFirebaseFunctions } from '@/lib/firebase/client';
import { SALES_OVERVIEW_PERMISSION } from '@/lib/reports/access';
import { rangeLabel, salesPresets } from '@/lib/reports/yearlySales';
import StatusReport from './StatusReport';
import ComparisonResults from './ComparisonResults';

async function loadComparison(dates: DatasVendas) {
  const call = httpsCallable<ConsultaVendasPeriodo, unknown>(
    getFirebaseFunctions(),
    'consultarVendasPeriodo',
  );
  return vendasPeriodoRespostaSchema.parse((await call({ ...dates, incluirCores: true })).data);
}

function YearlyReport({ scope }: { scope: string }) {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 60_000);
    return () => window.clearInterval(timer);
  }, []);
  const presets = salesPresets(now);
  const [dates, setDates] = useState(presets['Até ontem']);
  const [request, setRequest] = useState<{ dates: DatasVendas; revision: number } | null>(null);
  const query = useQuery({
    queryKey: ['vendas-periodo', scope, request],
    queryFn: request ? () => loadComparison(request.dates) : skipToken,
    retry: false,
    staleTime: Infinity,
    gcTime: 0,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
    networkMode: 'always',
  });
  const changed =
    request && (request.dates.inicio !== dates.inicio || request.dates.fim !== dates.fim);
  const windows = janelasVendas(dates, (!changed && query.data?.geradoEm) || now);
  const loading = query.isFetching && !changed;
  function submit(event: SubmitEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!windows || loading) return;
    setRequest((before) => ({ dates, revision: (before?.revision ?? 0) + 1 }));
  }
  return (
    <Stack gap="lg">
      <form onSubmit={submit}>
        <Stack gap="sm">
          <Group gap={4}>
            {Object.entries(presets).map(([label, range]) => (
              <Button
                key={label}
                type="button"
                size="compact-sm"
                variant={
                  dates.inicio === range.inicio && dates.fim === range.fim ? 'light' : 'subtle'
                }
                onClick={() => setDates(range)}
              >
                {label}
              </Button>
            ))}
          </Group>
          <SimpleGrid cols={{ base: 1, xs: 2, md: 4 }} style={{ alignItems: 'end' }}>
            <TextInput
              type="date"
              label="Data inicial"
              max={presets.Hoje.fim}
              value={dates.inicio}
              onChange={(e) => setDates({ ...dates, inicio: e.currentTarget.value })}
            />
            <TextInput
              type="date"
              label="Data final"
              max={presets.Hoje.fim}
              value={dates.fim}
              onChange={(e) => setDates({ ...dates, fim: e.currentTarget.value })}
            />
            <Stack gap={3}>
              <Text size="sm" fw={500}>
                Ano anterior
              </Text>
              <Text size="sm">{windows ? rangeLabel(windows.anterior) : '—'}</Text>
            </Stack>
            <Button type="submit" loading={loading} disabled={!windows}>
              {request && !changed && query.data ? 'Atualizar' : 'Consultar'}
            </Button>
          </SimpleGrid>
          {!windows && (
            <Text role="alert" c="red" size="sm">
              Informe um período válido até hoje.
            </Text>
          )}
          {windows?.horaParcial && (
            <Text size="sm">
              Dia parcial até {windows.horaParcial} (horário de São Paulo). O mesmo corte vale para
              a data equivalente.
            </Text>
          )}
        </Stack>
      </form>
      {!request || changed ? (
        <Text role="status" c="dimmed">
          {changed
            ? 'Os filtros foram alterados. Clique em Consultar para atualizar.'
            : 'Clique em Consultar para comparar os dois períodos.'}
        </Text>
      ) : loading ? (
        <Skeleton height={315} role="status" aria-label="Carregando comparação" />
      ) : query.error ? (
        <Alert color="red" title="Não foi possível consultar as vendas">
          Verifique o período e tente novamente. {query.error.message}
        </Alert>
      ) : query.data ? (
        <ComparisonResults key={request.revision} report={query.data} dates={request.dates} />
      ) : null}
    </Stack>
  );
}

export default function SalesPage() {
  const { claims, loading } = useTenant();
  const { user } = useAuth();
  if (
    loading ||
    !claims ||
    claims.uid !== user?.uid ||
    !hasPerm(claims.permissions ?? undefined, SALES_OVERVIEW_PERMISSION)
  )
    return null;
  const scope = JSON.stringify([claims.uid, claims.permissions]);
  return (
    <Stack>
      <PageHeader
        title="Vendas por período"
        description="Compare pedidos pagos e finalizados pela data de criação. O líquido desconta as devoluções do valor cobrado, incluindo frete."
      />
      <Tabs key={scope} defaultValue="comparativo" keepMounted={false}>
        <Tabs.List mb="md">
          <Tabs.Tab value="comparativo">Comparativo anual</Tabs.Tab>
          <Tabs.Tab value="estado">Por estado</Tabs.Tab>
        </Tabs.List>
        <Tabs.Panel value="comparativo">
          <YearlyReport scope={scope} />
        </Tabs.Panel>
        <Tabs.Panel value="estado">
          <StatusReport />
        </Tabs.Panel>
      </Tabs>
      <Anchor component={Link} href="/relatorios" size="sm">
        ← Voltar a Relatórios
      </Anchor>
    </Stack>
  );
}
