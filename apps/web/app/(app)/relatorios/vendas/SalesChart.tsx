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

const sides = ['previous', 'current'] as const;
const neutral = 'var(--mantine-color-gray-6)';
const primary = 'var(--mantine-primary-color-filled)';
const periodLabels = { current: 'Atual', previous: 'Anterior' };

function Swatch({ color }: { color: string }) {
  return (
    <Box
      aria-hidden
      w={11}
      h={11}
      style={{
        backgroundColor: color,
        borderRadius: 2,
        border: '1px solid var(--mantine-color-default-border)',
        flexShrink: 0,
      }}
    />
  );
}

function LineKey({ side, color }: { side: (typeof sides)[number]; color: string }) {
  return (
    <Group gap={6} wrap="nowrap">
      <svg aria-hidden width="26" height="10">
        <line
          x1="0"
          x2="26"
          y1="5"
          y2="5"
          stroke={color}
          strokeWidth={3}
          strokeDasharray={side === 'previous' ? '6 4' : undefined}
        />
      </svg>
      <Text size="sm">{periodLabels[side]}</Text>
    </Group>
  );
}

function chartRows(periods: Period[], ids: string[], metric: Metric, cumulative: boolean) {
  let current = 0,
    previous = 0;
  return periods.map((p) => {
    current += p.current[metric];
    previous += p.previous[metric];
    const values: Record<string, number | null> = {};
    for (const [i, id] of ids.entries()) {
      for (const side of sides) values[side + i] = p.stores.get(id)?.[side][metric] ?? 0;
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
  const ids = data.markets.flatMap((group) => [...group.stores.keys()]).sort();
  const stores = ids.map((id) => {
    const label = data.labels.get(id)!;
    return { id, name: label.name, color: label.color ?? neutral };
  });
  const strokes = {
    current: stores.length === 1 ? stores[0]!.color : primary,
    previous: neutral,
  };
  const rows = chartRows(
    interval === 'Mensal' ? data.months : data.days,
    cumulative ? [] : ids,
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
              {(['current', 'previous'] as const).map((side) => (
                <Group key={side} gap={6}>
                  {cumulative ? (
                    <LineKey side={side} color={strokes[side]} />
                  ) : (
                    <Text size="sm">{periodLabels[side]}</Text>
                  )}
                  <Text size="sm">{format(row[side])}</Text>
                </Group>
              ))}
              <Text size="sm" fw={600}>
                Diferença ·{' '}
                {format(
                  row.current === null || row.previous === null ? null : row.current - row.previous,
                )}
              </Text>
              {!cumulative &&
                stores.map(({ id, name, color }, i) => (
                  <Group key={id} gap={6} wrap="nowrap">
                    <Swatch color={color} />
                    <Text size="xs">
                      {name} · {format(row.values['current' + i] ?? null)} /{' '}
                      {format(row.values['previous' + i] ?? null)}
                    </Text>
                  </Group>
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
          {metric === 'pedidos' ? '' : ' (R$)'}
          {!cumulative && ' · Ano anterior à esquerda em tom claro e período atual à direita.'}
        </Text>
        <Group gap="md" aria-label="Legenda do gráfico">
          {cumulative ? (
            <>
              <LineKey side="current" color={strokes.current} />
              <LineKey side="previous" color={strokes.previous} />
            </>
          ) : (
            stores.map(({ id, name, color }) => (
              <Group key={id} gap={6} wrap="nowrap">
                <Swatch color={color} />
                <Text size="sm">{name}</Text>
              </Group>
            ))
          )}
        </Group>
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
                      stroke={strokes[side]}
                      strokeDasharray={side === 'previous' ? '6 4' : undefined}
                    />
                  ))}
                </LineChart>
              ) : (
                <BarChart data={rows} stackOffset="sign" barGap={2} maxBarSize={48}>
                  {axes}
                  {sides.flatMap((side) =>
                    stores.map(({ id, color }, i) => (
                      <Bar
                        key={side + id}
                        dataKey={'values.' + side + i}
                        stackId={side}
                        fill={color}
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
          {platforms.map((name) => (
            <Button
              key={name}
              size="compact-sm"
              aria-pressed={market === name}
              variant={market === name ? 'light' : 'default'}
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
