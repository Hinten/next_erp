import { useState } from 'react';
import {
  Box,
  Button,
  Group,
  NativeSelect,
  Paper,
  SegmentedControl,
  Stack,
  Text,
  Title,
} from '@mantine/core';
import {
  Bar,
  BarChart,
  CartesianGrid,
  Line,
  LineChart,
  ReferenceLine,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import {
  amount,
  dateLabel,
  metrics,
  type Metric,
  type Period,
  type SalesComparison,
} from '@/lib/reports/yearlySales';

const palette = [
  'blue',
  'teal',
  'orange',
  'grape',
  'cyan',
  'pink',
  'indigo',
  'lime',
  'red',
  'yellow',
  'violet',
  'gray',
];
const sides = ['previous', 'current'] as const;
function color(index: number) {
  return 'var(--mantine-color-' + palette[index % palette.length] + '-6)';
}
function chartRows(periods: Period[], names: string[], metric: Metric, cumulative: boolean) {
  let current = 0,
    previous = 0;
  return periods.map((p) => {
    current += p.current[metric];
    previous += p.previous[metric];
    const values: Record<string, number | null> = {};
    for (const [i, name] of names.entries()) {
      for (const side of sides) values[side + i] = p.markets.get(name)?.[side][metric] ?? 0;
    }
    return {
      values,
      label: dateLabel(
        p.hasCurrent ? p.date : String(Number(p.date.slice(0, 4)) - 1) + p.date.slice(4),
      ),
      current: cumulative ? current : p.hasCurrent ? p.current[metric] : null,
      previous: cumulative ? previous : p.hasPrevious ? p.previous[metric] : null,
      unmatched: !p.hasCurrent || !p.hasPrevious,
    };
  });
}

export default function SalesChart({
  data,
  market,
  platforms,
  select,
}: {
  data: SalesComparison;
  market: string | null;
  platforms: string[];
  select: (value: string | null) => void;
}) {
  const [metric, setMetric] = useState<Metric>('liquido');
  const [interval, setIntervalMode] = useState(data.days.length > 62 ? 'Mensal' : 'Diário');
  const [mode, setMode] = useState('Barras');
  const cumulative = mode === 'Acumulado';
  const names = data.markets.map((g) => g.name);
  const rows = chartRows(
    interval === 'Mensal' ? data.months : data.days,
    names,
    metric,
    cumulative,
  );
  const format = (n: number | null) => amount(n, metric);
  const axisFormat = new Intl.NumberFormat('pt-BR', {
    notation: 'compact',
    maximumFractionDigits: 1,
  });
  const axes = (
    <>
      <CartesianGrid vertical={false} stroke="var(--mantine-color-default-border)" />
      <XAxis
        dataKey="label"
        axisLine={false}
        tickLine={false}
        tickMargin={12}
        height={40}
        minTickGap={18}
        fontSize={12}
        stroke="var(--mantine-color-text)"
        tickFormatter={(label: string) => (interval === 'Diário' ? label.slice(0, 5) : label)}
      />
      <YAxis
        width={75}
        axisLine={false}
        tickLine={false}
        tickMargin={12}
        stroke="var(--mantine-color-text)"
        fontSize={12}
        tickFormatter={(value: number) =>
          axisFormat.format(metric === 'pedidos' ? value : value / 100)
        }
        allowDecimals={false}
      />
      <ReferenceLine y={0} stroke="var(--mantine-color-dimmed)" />
      <Tooltip
        cursor={{ fill: 'var(--mantine-color-default-hover)' }}
        content={({ active, activeIndex }) => {
          const row = rows[Number(activeIndex)];
          if (!active || !row) return null;
          return (
            <Paper shadow="sm" withBorder p="sm" maw={300}>
              <Text size="sm" fw={600}>
                {row.label}
                {row.unmatched ? ' · sem data equivalente' : ''}
              </Text>
              <Text size="sm">Atual · {format(row.current)}</Text>
              <Text size="sm">Anterior · {format(row.previous)}</Text>
              <Text size="sm" fw={600}>
                Diferença ·{' '}
                {format(
                  row.current === null || row.previous === null ? null : row.current - row.previous,
                )}
              </Text>
              {!cumulative &&
                names.map((name, i) => (
                  <Text key={name} size="xs">
                    {name} · {format(row.values['current' + i] ?? null)} /{' '}
                    {format(row.values['previous' + i] ?? null)}
                  </Text>
                ))}
            </Paper>
          );
        }}
      />
    </>
  );
  return (
    <Paper withBorder p="md" miw={0}>
      <Stack gap="md">
        <Group justify="space-between">
          <Title order={2} size="h4">
            Evolução das vendas
          </Title>
          <Group gap="xs">
            <NativeSelect
              aria-label="Indicador"
              value={metric}
              onChange={(e) => {
                const key = e.currentTarget.value;
                if (Object.hasOwn(metrics, key)) setMetric(key as Metric);
              }}
              data={Object.entries(metrics).map(([value, label]) => ({ value, label }))}
            />
            <SegmentedControl
              value={interval}
              onChange={setIntervalMode}
              data={['Diário', 'Mensal']}
            />
            <SegmentedControl value={mode} onChange={setMode} data={['Barras', 'Acumulado']} />
          </Group>
        </Group>
        <Text size="sm" c="dimmed">
          {metrics[metric]}
          {metric === 'pedidos' ? '' : ' (R$)'} ·{' '}
          {cumulative
            ? 'Linha tracejada para o ano anterior e contínua para o atual.'
            : 'Ano anterior à esquerda em tom claro e período atual à direita.'}
        </Text>
        <Box
          role="group"
          aria-label={metrics[metric] + ' por período'}
          style={{ overflowX: 'auto' }}
        >
          <Box h={315} style={{ minWidth: Math.max(280, rows.length * 16 + 80) }}>
            <ResponsiveContainer width="100%" height="100%">
              {cumulative ? (
                <LineChart data={rows}>
                  {axes}
                  {sides.map((side) => (
                    <Line
                      key={side}
                      dataKey={side}
                      strokeWidth={3}
                      dot={rows.length < 8}
                      isAnimationActive={false}
                      stroke={
                        side === 'current'
                          ? 'var(--mantine-color-blue-6)'
                          : 'var(--mantine-color-orange-6)'
                      }
                      strokeDasharray={side === 'previous' ? '6 4' : undefined}
                    />
                  ))}
                </LineChart>
              ) : (
                <BarChart data={rows} stackOffset="sign" barGap={2} maxBarSize={48}>
                  {axes}
                  {sides.flatMap((side) =>
                    names.map((name, i) => (
                      <Bar
                        key={side + name}
                        dataKey={'values.' + side + i}
                        stackId={side}
                        fill={color(platforms.indexOf(name))}
                        fillOpacity={side === 'previous' ? 0.45 : 1}
                        isAnimationActive={false}
                      />
                    )),
                  )}
                </BarChart>
              )}
            </ResponsiveContainer>
          </Box>
        </Box>
        <Group gap="xs" aria-label="Filtrar gráfico por marketplace">
          <Button variant="subtle" size="compact-sm" onClick={() => select(null)}>
            Todos
          </Button>
          {platforms.map((name, i) => (
            <Button
              key={name}
              size="compact-sm"
              aria-pressed={market === name}
              variant={market === name ? 'light' : 'default'}
              leftSection={<Box w={10} h={10} bg={color(i)} />}
              onClick={() => select(market === name ? null : name)}
            >
              {name}
            </Button>
          ))}
        </Group>
        {data.days.some((d) => !d.hasCurrent || !d.hasPrevious) && (
          <Text size="sm">29/02 aparece apenas no ano bissexto. Os totais incluem esse dia.</Text>
        )}
      </Stack>
    </Paper>
  );
}
