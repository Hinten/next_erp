import { Fragment, useMemo, useState } from 'react';
import {
  Accordion,
  Alert,
  Button,
  Group,
  Paper,
  Select,
  SimpleGrid,
  Stack,
  Table,
  Text,
  Title,
} from '@mantine/core';
import type { DatasVendas, VendasPeriodo } from '@delfrance/schemas';
import {
  amount,
  changeLabel,
  channels,
  compareSales,
  dateLabel,
  growth,
  metrics,
  valueOfMetric,
  type Comparison,
  type Market,
  type SalesComparison,
  type SummaryMetric,
} from '@/lib/reports/yearlySales';
import SalesChart from './SalesChart';

function Summary({ total }: { total: Comparison }) {
  const labels = { ...metrics, ticket: 'Ticket médio', taxa: 'Taxa de devolução' };
  return (
    <SimpleGrid cols={{ base: 1, xs: 2, md: 3 }} spacing="xs">
      {(Object.keys(labels) as SummaryMetric[]).map((key) => {
        const current = valueOfMetric(total.current, key);
        const previous = valueOfMetric(total.previous, key);
        const delta = current === null || previous === null ? null : current - previous;
        const main = key === 'liquido';
        return (
          <Paper
            component="section"
            aria-label={labels[key]}
            key={key}
            p="md"
            withBorder
            bg={main ? 'var(--mantine-primary-color-light)' : undefined}
          >
            <Text size="sm" fw={600}>
              {labels[key]}
            </Text>
            <Text
              size={main ? '1.8rem' : 'xl'}
              lh={1.5}
              fw={main ? 750 : 650}
              style={{ overflowWrap: 'anywhere' }}
            >
              {amount(current, key)}
            </Text>
            <Text size="sm" c="dimmed">
              Ano anterior · {amount(previous, key)}
            </Text>
            <Text size="sm" mt="xs">
              {delta !== null && delta > 0 ? '+' : ''}
              {key === 'taxa' && delta !== null
                ? (delta * 100).toLocaleString('pt-BR', { maximumFractionDigits: 2 }) + ' p.p.'
                : amount(delta, key)}{' '}
              · {changeLabel(growth(current, previous))}
            </Text>
          </Paper>
        );
      })}
    </SimpleGrid>
  );
}

const columns = [
  'Marketplace',
  'Bruto',
  'Devoluções',
  'Líquido',
  'Líquido anterior',
  'Diferença',
  'Variação',
];
function figures({ current, previous }: Comparison) {
  return [
    current.bruto,
    current.devolucoes,
    current.liquido,
    previous.liquido,
    current.liquido - previous.liquido,
    growth(current.liquido, previous.liquido),
  ];
}
function Cells({
  pair,
  hasCurrent = true,
  hasPrevious = true,
}: {
  pair: Comparison;
  hasCurrent?: boolean;
  hasPrevious?: boolean;
}) {
  return (
    <>
      {figures(pair).map((n, i) => (
        <Table.Td key={i} ta="right">
          {(i !== 3 && !hasCurrent) || (i >= 3 && !hasPrevious)
            ? '—'
            : i === 5
              ? changeLabel(n)
              : amount(n)}
        </Table.Td>
      ))}
    </>
  );
}
function MarketplaceTable({
  data,
  select,
}: {
  data: SalesComparison;
  select: (market: string, store: string | null) => void;
}) {
  const [sort, setSort] = useState({ index: 3, asc: false });
  const [expanded, setExpanded] = useState<string[]>([]);
  function order(a: Market, b: Market) {
    const sign = sort.asc ? 1 : -1;
    if (sort.index === 0) return sign * a.name.localeCompare(b.name, 'pt-BR');
    const left = figures(a)[sort.index - 1],
      right = figures(b)[sort.index - 1];
    if (left == null || right == null) return Number(left == null) - Number(right == null);
    return sign * (left - right);
  }
  return (
    <Stack gap="xs">
      <Title order={2} size="h4">
        Desempenho por marketplace
      </Title>
      <Table.ScrollContainer minWidth={900}>
        <Table highlightOnHover aria-label="Comparativo por marketplace">
          <Table.Thead>
            <Table.Tr>
              {columns.map((label, i) => (
                <Table.Th
                  key={label}
                  ta={i ? 'right' : 'left'}
                  aria-sort={sort.index === i ? (sort.asc ? 'ascending' : 'descending') : 'none'}
                >
                  <Button
                    variant="subtle"
                    color="gray"
                    size="compact-sm"
                    onClick={() =>
                      setSort({ index: i, asc: sort.index === i ? !sort.asc : i === 0 })
                    }
                  >
                    {label}
                    {sort.index === i ? (sort.asc ? ' ↑' : ' ↓') : ''}
                  </Button>
                </Table.Th>
              ))}
            </Table.Tr>
          </Table.Thead>
          <Table.Tbody>
            {[...data.markets].sort(order).map((group) => {
              const open = expanded.includes(group.name);
              return (
                <Fragment key={group.name}>
                  <Table.Tr>
                    <Table.Th scope="row">
                      <Group gap={4} wrap="nowrap">
                        <Button
                          size="compact-sm"
                          variant="default"
                          aria-label={'Lojas de ' + group.name}
                          aria-expanded={open}
                          onClick={() =>
                            setExpanded(
                              open
                                ? expanded.filter((n) => n !== group.name)
                                : [...expanded, group.name],
                            )
                          }
                        >
                          {open ? '−' : '+'}
                        </Button>
                        <Button
                          size="compact-sm"
                          variant="subtle"
                          onClick={() => select(group.name, null)}
                        >
                          {group.name}
                        </Button>
                      </Group>
                    </Table.Th>
                    <Cells pair={group} />
                  </Table.Tr>
                  {open &&
                    [...group.stores].map(([id, pair]) => (
                      <Table.Tr key={id}>
                        <Table.Th scope="row" pl="xl">
                          <Button
                            size="compact-sm"
                            variant="subtle"
                            onClick={() => select(group.name, id)}
                          >
                            {data.labels.get(id)!.name}
                          </Button>
                        </Table.Th>
                        <Cells pair={pair} />
                      </Table.Tr>
                    ))}
                </Fragment>
              );
            })}
          </Table.Tbody>
          <Table.Tfoot fw={700}>
            <Table.Tr>
              <Table.Th scope="row">Total geral</Table.Th>
              <Cells pair={data.total} />
            </Table.Tr>
          </Table.Tfoot>
        </Table>
      </Table.ScrollContainer>
    </Stack>
  );
}

function DailyTable({ data }: { data: SalesComparison }) {
  return (
    <Accordion variant="contained" keepMounted={false}>
      <Accordion.Item value="days">
        <Accordion.Control>Detalhamento diário</Accordion.Control>
        <Accordion.Panel>
          <Table.ScrollContainer minWidth={900}>
            <Table striped aria-label="Detalhamento diário">
              <Table.Thead>
                <Table.Tr>
                  <Table.Th>Dia</Table.Th>
                  {columns.slice(1).map((c) => (
                    <Table.Th key={c} ta="right">
                      {c}
                    </Table.Th>
                  ))}
                </Table.Tr>
              </Table.Thead>
              <Table.Tbody>
                {data.days.map((day) => (
                  <Table.Tr key={day.date}>
                    <Table.Th scope="row">
                      {day.hasCurrent ? dateLabel(day.date) : '29/02 (apenas ano anterior)'}
                      {!day.hasPrevious ? ' (sem equivalente)' : ''}
                    </Table.Th>
                    <Cells pair={day} hasCurrent={day.hasCurrent} hasPrevious={day.hasPrevious} />
                  </Table.Tr>
                ))}
              </Table.Tbody>
            </Table>
          </Table.ScrollContainer>
        </Accordion.Panel>
      </Accordion.Item>
    </Accordion>
  );
}

export default function ComparisonResults({
  report,
  dates,
}: {
  report: VendasPeriodo;
  dates: DatasVendas;
}) {
  const [market, setMarket] = useState<string | null>(null);
  const [store, setStore] = useState<string | null>(null);
  const labels = useMemo(() => channels(report), [report]);
  const platforms = [...new Set([...labels.values()].map((x) => x.market))].sort();
  const data = useMemo(
    () => compareSales(report, dates, market, store),
    [report, dates, market, store],
  );
  function select(nextMarket: string | null, nextStore: string | null) {
    setMarket(nextMarket);
    setStore(nextStore);
  }
  return (
    <Stack gap="lg" style={{ fontVariantNumeric: 'tabular-nums', minWidth: 0 }}>
      {(report.operacoesNaoResolvidas > 0 || report.valoresInvalidos > 0) && (
        <Alert color="yellow" title="Dados incompletos nos períodos consultados">
          {!!report.valoresInvalidos && (
            <Text size="sm">
              {report.valoresInvalidos} valor(es) inválido(s) ou ausente(s) foram excluídos dos
              montantes. A contagem de pedidos foi mantida.
            </Text>
          )}
          {!!report.operacoesNaoResolvidas && (
            <Text size="sm">
              {report.operacoesNaoResolvidas} entrada(s) sem operação identificada não foram
              descontadas.
            </Text>
          )}
        </Alert>
      )}
      {!report.linhas.length ? (
        <Text role="status">Nenhuma venda ou devolução encontrada nos dois períodos.</Text>
      ) : (
        <>
          <SimpleGrid cols={{ base: 1, sm: 2 }}>
            <Select
              label="Marketplace"
              placeholder="Todos os canais"
              value={market}
              data={platforms}
              clearable
              onChange={(m) => select(m, null)}
            />
            <Select
              label="Loja"
              placeholder="Todas as lojas"
              value={store}
              searchable
              clearable
              onChange={setStore}
              data={[...labels]
                .filter(([id, c]) => id && (!market || c.market === market))
                .map(([id, c]) => ({ value: id, label: c.name }))}
            />
          </SimpleGrid>
          <Summary total={data.total} />
          <SalesChart
            data={data}
            platforms={platforms}
            market={market}
            select={(m) => select(m, null)}
          />
          <MarketplaceTable data={data} select={select} />
          <DailyTable data={data} />
          <Text size="sm" c="dimmed">
            O ticket médio usa as vendas brutas. A taxa de devolução divide as devoluções do período
            pelas vendas brutas. Entradas só reduzem o líquido quando a operação tem finalidade de
            devolução.
          </Text>
        </>
      )}
    </Stack>
  );
}
