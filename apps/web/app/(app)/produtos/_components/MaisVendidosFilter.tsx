'use client';

import { useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import {
  Alert,
  Anchor,
  Button,
  Group,
  MultiSelect,
  Paper,
  SegmentedControl,
  Stack,
  Text,
  TextInput,
} from '@mantine/core';
import { useQuery } from '@tanstack/react-query';
import { useMediaQuery } from '@mantine/hooks';
import { IconChartBar, IconRefresh } from '@tabler/icons-react';
import { INTEGRACAO_TIPO_LABELS, type Produto } from '@delfrance/schemas';
import type { RankedFilter, RankedResult, VirtualColumn } from '@delfrance/ui';
import type { UseIntegracoesResult } from '@/lib/data/useIntegracoes';
import { getFirebaseFirestore } from '@/lib/firebase/client';
import {
  catalogDiagnostics,
  lastDays,
  parseSalesSelection,
  salesChange,
  salesPeriods,
  type SalesSelection,
} from '@/lib/produtos/rankingVendas';
import type { ReportCacheScope } from '@/lib/reports/reportCache';
import { readProjectedDocuments } from '@/lib/reports/topProducts';
import { topProductsRunner, type TopProductsResult } from '@/lib/reports/topProductsSession';

const quantity = new Intl.NumberFormat('pt-BR', { maximumFractionDigits: 6 });
const VISIBLE_ISSUES = 5;
function salesRanking(
  value: string,
  primary: TopProductsResult,
  comparison: TopProductsResult | null,
): RankedResult<Produto> {
  const totals = new Map(primary.report.rows.map((row) => [row.produtoId, row.quantidade]));
  const columns: VirtualColumn<Produto>[] = [
    {
      key: 'vendidos',
      label: 'Vendidos ↓',
      tooltip: 'Unidades vendidas no período, em ordem decrescente',
      dependsOn: [],
      renderCell: ({ id }) => (
        <Text fw={600} size="sm">
          {quantity.format(totals.get(id)!)}
        </Text>
      ),
    },
  ];
  if (comparison) {
    const prior = new Map(comparison.report.rows.map((row) => [row.produtoId, row.quantidade]));
    columns.push(
      {
        key: 'anoAnterior',
        label: 'Ano anterior',
        dependsOn: [],
        renderCell: ({ id }) => quantity.format(prior.get(id) ?? 0),
      },
      {
        key: 'crescimento',
        label: 'Variação',
        dependsOn: [],
        renderCell: ({ id }) => {
          const current = totals.get(id)!;
          const previous = prior.get(id) ?? 0;
          return (
            <Text
              size="sm"
              c={!previous || current === previous ? 'dimmed' : current > previous ? 'teal' : 'red'}
            >
              {salesChange(current, previous)}
            </Text>
          );
        },
      },
    );
  }
  return { value, ids: [...totals.keys()], columns };
}

type Control = Parameters<RankedFilter<Produto>['renderControl']>[0];
interface Props extends Control {
  scope: ReportCacheScope;
  integrations: UseIntegracoesResult;
}

function MaisVendidosFilter({ value, scope, onChange, publish, integrations }: Props) {
  const [opened, setOpened] = useState(false);
  const narrow = useMediaQuery('(max-width: 64em)');
  const applied = value === undefined ? null : parseSalesSelection(value);
  const periods = applied && salesPeriods(applied);
  const [draft, setDraft] = useState<SalesSelection>(
    () => applied ?? { ...lastDays(30), mode: 'periodo', accounts: [] },
  );
  const preview = salesPeriods(draft);
  const [revision, refresh] = useState(0);
  const query = useQuery({
    queryKey: ['catalog-sales', scope, value, revision],
    enabled: !!periods,
    queryFn: async () => {
      if (!periods) throw new RangeError('Período inválido.');
      const db = getFirebaseFirestore();
      const [primary, comparison] = await Promise.all([
        topProductsRunner.ranking(db, scope, periods.primary, revision > 0),
        periods.comparison
          ? topProductsRunner.ranking(db, scope, periods.comparison, revision > 0)
          : null,
      ]);
      return {
        primary,
        comparison,
        expiresAt: Math.min(primary.expiresAt, comparison?.expiresAt ?? Infinity),
      };
    },
    staleTime: Infinity,
    gcTime: 0,
    retry: false,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
  });
  const [expiredAt, setExpiredAt] = useState<number>();
  const expiresAt = query.data?.expiresAt;
  useEffect(() => {
    if (expiresAt === undefined) return;
    const timer = window.setTimeout(
      () => setExpiredAt(expiresAt),
      Math.max(0, expiresAt - Date.now()),
    );
    return () => window.clearTimeout(timer);
  }, [expiresAt]);
  const expired = expiresAt !== undefined && expiredAt === expiresAt;
  const result = useMemo(() => {
    if (value === undefined || query.isFetching) return null;
    if (!query.data || expired || query.error) return { value, ids: [], columns: [] };
    return salesRanking(value, query.data.primary, query.data.comparison);
  }, [value, query.data, query.isFetching, expired, query.error]);
  useEffect(() => {
    publish(result);
  }, [publish, result]);
  const reports = query.data
    ? [query.data.primary, ...(query.data.comparison ? [query.data.comparison] : [])]
    : [];
  const issues = reports.flatMap((report, index) =>
    catalogDiagnostics(report.report.diagnostics).map((item) => ({
      ...item,
      period: index ? 'Ano anterior' : null,
    })),
  );
  const issueIds = [...new Set(issues.slice(0, VISIBLE_ISSUES).map((item) => item.produtoId))];
  // Names only decorate the warning: a failed read falls back to the ID
  // instead of turning a data warning into an error.
  const names = useQuery({
    queryKey: ['catalog-sales-names', issueIds],
    enabled: issueIds.length > 0 && !expired,
    queryFn: () => readProjectedDocuments(getFirebaseFirestore(), 'produtos', issueIds, ['nome']),
    staleTime: Infinity,
    retry: false,
    refetchOnWindowFocus: false,
  });
  const issueName = (id: string) => {
    const nome = names.data?.get(id)?.nome;
    return typeof nome === 'string' && nome.trim() ? nome.trim() : id;
  };
  const options = integrations.rows.map(({ id, data }) => ({
    value: id,
    label:
      data.nome +
      ' (' +
      INTEGRACAO_TIPO_LABELS[data.tipo] +
      ')' +
      (data.ativo === false ? ' — inativo' : ''),
  }));
  for (const id of draft.accounts) {
    if (!integrations.byId.has(id)) options.push({ value: id, label: id });
  }
  return (
    <Stack gap="xs">
      <Group gap="sm">
        <Button
          variant={value ? 'light' : 'default'}
          leftSection={<IconChartBar size={16} />}
          aria-expanded={opened}
          onClick={() => setOpened(!opened)}
        >
          Mais vendidos
        </Button>
        {periods && (
          <>
            <Button
              variant="subtle"
              size="xs"
              leftSection={<IconRefresh size={14} />}
              loading={query.isFetching}
              onClick={() => refresh((n) => n + 1)}
            >
              Atualizar vendas
            </Button>
            {reports.length > 0 && !expired && (
              <Text size="xs" c="dimmed" role="status">
                {reports
                  .map(
                    (r, i) =>
                      (i ? 'Ano anterior' : 'Vendas') +
                      (r.fromCache ? ' em cache' : '') +
                      ' de ' +
                      new Date(r.generatedAt).toLocaleString('pt-BR'),
                  )
                  .join(' · ')}
              </Text>
            )}
          </>
        )}
      </Group>
      {opened && (
        <Paper p="sm" withBorder>
          <Stack gap="sm">
            <Group gap="xs">
              {([30, 60, 90] as const).map((days) => (
                <Button
                  key={days}
                  size="xs"
                  variant="light"
                  onClick={() => setDraft({ ...draft, ...lastDays(days) })}
                >
                  Últimos {days} dias
                </Button>
              ))}
            </Group>
            <Group align="flex-start">
              <TextInput
                type="date"
                label="Data inicial"
                value={draft.start}
                onChange={(event) => setDraft({ ...draft, start: event.currentTarget.value })}
              />
              <TextInput
                type="date"
                label="Data final"
                value={draft.end}
                onChange={(event) => setDraft({ ...draft, end: event.currentTarget.value })}
                error={!preview && 'Informe um período válido.'}
              />
              <MultiSelect
                label="Contas de venda"
                placeholder="Todas as contas"
                searchable
                clearable
                disabled={integrations.status !== 'success'}
                data={options}
                value={draft.accounts}
                error={integrations.status === 'error' && 'Não foi possível carregar as contas.'}
                onChange={(accounts) => setDraft({ ...draft, accounts })}
                style={{ flex: '1 1 250px' }}
              />
            </Group>
            <Group gap="xs">
              <SegmentedControl
                aria-label="Período de vendas"
                orientation={narrow ? 'vertical' : 'horizontal'}
                fullWidth={narrow}
                autoContrast
                value={draft.mode}
                data={[
                  { value: 'periodo', label: 'Período selecionado' },
                  { value: 'anterior', label: 'Mesmo período do ano passado' },
                  { value: 'comparar', label: 'Comparar anos' },
                ]}
                onChange={(mode) => {
                  if (mode === 'periodo' || mode === 'anterior' || mode === 'comparar')
                    setDraft({ ...draft, mode });
                }}
              />
              <Button
                disabled={!preview}
                onClick={() => {
                  onChange(JSON.stringify({ ...draft, accounts: [...draft.accounts].sort() }));
                  setOpened(false);
                }}
              >
                Aplicar
              </Button>
            </Group>
            {preview && (
              <Text size="sm" fw={500}>
                {preview.label}
              </Text>
            )}
            <Text size="xs" c="dimmed">
              Saídas pagas ou finalizadas pela data de criação do pedido. As variações somam no
              produto pai e os kits contam pela composição atual. O filtro “Canais de venda” indica
              onde o produto está anunciado.
            </Text>
          </Stack>
        </Paper>
      )}
      {value !== undefined && !periods && (
        <Alert color="red">Filtro de vendas inválido. Ajuste ou remova o filtro.</Alert>
      )}
      {query.error && (
        <Alert color="red" title="Não foi possível carregar as vendas">
          {query.error.message}
        </Alert>
      )}
      {expired && (
        <Alert color="yellow">Dados expirados após seis horas. Clique em Atualizar vendas.</Alert>
      )}
      {issues.length > 0 && !expired && (
        <Alert color="yellow" title="Dados incompletos">
          <Stack component="ul" gap={4} m={0} pl="md">
            {issues.slice(0, VISIBLE_ISSUES).map((item, index) => (
              <Text
                component="li"
                size="sm"
                key={String(index) + ':' + item.kind + ':' + item.produtoId}
              >
                {item.period && item.period + ' — '}
                <Anchor component={Link} href={'/produtos/' + encodeURIComponent(item.produtoId)}>
                  {issueName(item.produtoId)}
                </Anchor>
                : {item.message} ({quantity.format(item.quantidade)} unidade(s) afetada(s))
              </Text>
            ))}
          </Stack>
          {issues.length > VISIBLE_ISSUES && (
            <Text size="sm" mt={4}>
              Mais {issues.length - VISIBLE_ISSUES} item(ns) no relatório de produtos mais vendidos.
            </Text>
          )}
        </Alert>
      )}
    </Stack>
  );
}

export function salesFilter(
  scope: ReportCacheScope,
  integrations: UseIntegracoesResult,
): RankedFilter<Produto> {
  return {
    key: 'maisVendidos',
    label: 'Mais vendidos',
    afterColumn: 'nomeLink',
    formatValue: (value) => {
      const applied = parseSalesSelection(value);
      if (!applied) return 'Filtro inválido';
      return [
        salesPeriods(applied)?.label,
        ...applied.accounts.map((id) => integrations.byId.get(id)?.nome ?? id),
      ].join(' · ');
    },
    renderControl: (props) => (
      <MaisVendidosFilter
        key={props.value ?? 'off'}
        {...props}
        scope={scope}
        integrations={integrations}
      />
    ),
  };
}
