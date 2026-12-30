'use client';

import { useMemo } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Badge, Group, Stack, Table, Text, Title } from '@mantine/core';
import {
  idFromRefOrNull,
  parseFakePath,
  type MlAttributeWire,
  type MlSizeChart,
} from '@delfrance/schemas';
import type { Proposal } from '@/lib/erp-mcp/console';
import {
  chartLevelAttributes,
  extractColumns,
  extractGridTemplates,
  measureTypeLabel,
} from '@/lib/mercado-livre/chartSpec';
import { useMercadoLivreClient } from '@/lib/mercado-livre/client';
import { mercadoLivreQueryRetry } from '@/lib/mercado-livre/errors';
import { attributeValue } from './listingAttributes';
import { object } from './presentation';
import { UnnamedNote } from './UnnamedNote';

/** ML changes a domain's specification on the order of months. */
const SPEC_STALE_MS = 30 * 60 * 1000;

const chartAttributes = (chart: MlSizeChart | null) => [
  ...(chart?.attributes ?? []),
  ...(chart?.rows ?? []).flatMap((row) => row.attributes ?? []),
];

/** The names two specifications give: the guide's own questions and its columns. */
export function specNames(domain: unknown, grid: unknown): Map<string, string> {
  const names = new Map(chartLevelAttributes(domain, grid).map((a) => [a.id, a.name]));
  // No measure type: a column of the other type still deserves its name here.
  for (const column of extractColumns(grid, null))
    for (const part of column.parts)
      // A «de / até» pair shares the column's label, so each half keeps its own.
      names.set(part.attributeId, column.parts.length > 1 ? part.label : column.label);
  return names;
}

/**
 * The names of a guide's attributes. A guide the agent wrote stores codes alone, so they
 * come from the domain's specification, by the two reads (and cache keys) of the guide
 * editor: the domain names the questions, and their answers unlock the columns.
 */
function useGuideNames(integracaoId: unknown, chart: MlSizeChart, previous: MlSizeChart | null) {
  const client = useMercadoLivreClient();
  const account = typeof integracaoId === 'string' && integracaoId ? integracaoId : null;
  const domainId = chart.domain_id || null;
  const own = useMemo(() => {
    const names = new Map<string, string>();
    for (const a of [...chartAttributes(chart), ...chartAttributes(previous)])
      if (a.name?.trim()) names.set(a.id, a.name.trim());
    return names;
  }, [chart, previous]);
  const ids = useMemo(
    () => new Set([...chartAttributes(chart), ...chartAttributes(previous)].map((a) => a.id)),
    [chart, previous],
  );
  const needed = [...ids].some((id) => !own.has(id));

  const domain = useQuery({
    queryKey: ['ml-chart-domain-specs', account, domainId],
    enabled: needed && client !== null && account !== null && domainId !== null,
    staleTime: SPEC_STALE_MS,
    queryFn: () => client!.sizeChartSpecs({ integracaoId: account!, domainId: domainId! }),
    retry: mercadoLivreQueryRetry,
  });
  const templates = useMemo(
    () => (domain.data ? extractGridTemplates(domain.data) : []),
    [domain.data],
  );
  const answers = templates.flatMap(({ id }) => {
    const a = chart.attributes?.find((entry) => entry.id === id);
    if (!a || (!a.value_id && !a.value_name)) return [];
    const value = { id: a.value_id ?? '', name: a.value_name ?? '' };
    return [{ id, value_id: value.id, value_name: value.name, values: [value] }];
  });
  const answered = templates.length > 0 && answers.length === templates.length;
  const grid = useQuery({
    queryKey: ['ml-chart-grid-specs', account, domainId, JSON.stringify(answers)],
    enabled: answered && client !== null && account !== null && domainId !== null,
    staleTime: SPEC_STALE_MS,
    queryFn: () =>
      client!.sizeChartSpecs({ integracaoId: account!, domainId: domainId!, attributes: answers }),
    retry: mercadoLivreQueryRetry,
  });

  const names = useMemo(
    () => new Map([...specNames(domain.data ?? null, grid.data ?? null), ...own]),
    [domain.data, grid.data, own],
  );
  const loading = domain.isLoading || grid.isLoading;
  return { names, unresolved: !loading && [...ids].some((id) => !names.has(id)) };
}

/** A cell as text. A multiple choice stores its options in `valueList`. */
export function cellText(cell: MlAttributeWire | undefined): string {
  if (!cell) return '—';
  const list = Array.isArray(cell.valueList) ? cell.valueList.filter(object) : [];
  const texts = list.flatMap((v) => {
    const text = v.value_name ?? v.name ?? v.value_id ?? v.id;
    return typeof text === 'string' && text ? [text] : [];
  });
  // An option that cannot be read keeps the count visible instead of vanishing.
  if (texts.length > 0 && texts.length === list.length) return texts.join(', ');
  return list.length > 0 ? JSON.stringify(cell.valueList) : attributeValue(cell);
}

/** The size a row measures, by the names the preview carries for the guide's own group. */
export function sizeName(
  path: string | null | undefined,
  grupo: string | null,
  sizes: unknown,
): string | null {
  if (!path) return null;
  const parsed = parseFakePath(path);
  if (!parsed || parsed.grupoId !== grupo || !Array.isArray(sizes)) return path;
  const size = sizes.filter(object).find((v) => v.id === parsed.varianteId);
  return typeof size?.nome === 'string' && size.nome ? size.nome : path;
}

/** The group's sizes by name, or as they came when one of them has none. */
export function sizeList(sizes: unknown): unknown {
  if (!Array.isArray(sizes)) return sizes;
  const names = sizes.map((v) => (object(v) && typeof v.nome === 'string' ? v.nome : ''));
  return names.every(Boolean) ? names.join(', ') : sizes;
}

function Grid({
  chart,
  names,
  refused,
  size,
}: {
  chart: MlSizeChart;
  names: ReadonlyMap<string, string>;
  /** Codes a refused send names, shown beside the column so it can be found. */
  refused: ReadonlySet<string>;
  size: (path: string | null | undefined) => string | null;
}) {
  const rows = chart.rows ?? [];
  const columns = Array.from(
    new Set(rows.flatMap((row) => (row.attributes ?? []).map((a) => a.id))),
  );
  return (
    <Stack gap={6}>
      <Group gap="sm">
        <Text fw={600}>{chart.nome}</Text>
        <Badge variant="outline">{chart.domain_id}</Badge>
        {chart.tipo && (
          <Text c="dimmed" size="xs">
            {measureTypeLabel(chart.tipo)}
          </Text>
        )}
      </Group>
      {(chart.attributes ?? []).map((a, i) => (
        <Text size="sm" key={i}>
          <Text span fw={500} inherit>
            {names.get(a.id) ?? a.id}:
          </Text>{' '}
          {cellText(a)}
        </Text>
      ))}
      <Table.ScrollContainer minWidth={360}>
        {/* Breaks between words only: the page's `anywhere` would cut the names on a phone. */}
        <Table striped withTableBorder withColumnBorders style={{ overflowWrap: 'break-word' }}>
          <Table.Thead>
            <Table.Tr>
              <Table.Th>Variação</Table.Th>
              {columns.map((id) => (
                <Table.Th key={id}>
                  {names.get(id) ?? id}
                  {names.has(id) && refused.has(id) && (
                    <Text size="xs" c="dimmed">
                      {id}
                    </Text>
                  )}
                </Table.Th>
              ))}
            </Table.Tr>
          </Table.Thead>
          <Table.Tbody>
            {rows.map((row, i) => (
              <Table.Tr key={i}>
                <Table.Td>
                  {i + 1}. {size(row.varianteUid) ?? (row.id || '—')}
                </Table.Td>
                {columns.map((id) => (
                  <Table.Td key={id}>{cellText(row.attributes?.find((a) => a.id === id))}</Table.Td>
                ))}
              </Table.Tr>
            ))}
          </Table.Tbody>
        </Table>
      </Table.ScrollContainer>
    </Stack>
  );
}

/** The stored guide, if any, and the proposed one, with every attribute by name. */
export function GuideGrids({
  proposal: p,
  chart,
  previous,
}: {
  proposal: Proposal;
  chart: MlSizeChart;
  previous: MlSizeChart | null;
}) {
  const { names, unresolved } = useGuideNames(p.preview.integracaoId, chart, previous);
  const refused = new Set((p.comment ?? '').split(/[^A-Za-z0-9_]+/));
  const grupo = idFromRefOrNull(chart.grupoDeVariacoesUid);
  const size = (path: string | null | undefined) => sizeName(path, grupo, p.preview.variantes);
  return (
    <>
      {previous && (
        <>
          <Title order={5}>Guia atual</Title>
          <Grid chart={previous} names={names} refused={refused} size={size} />
        </>
      )}
      <Title order={5}>Guia proposta</Title>
      <Grid chart={chart} names={names} refused={refused} size={size} />
      {unresolved && <UnnamedNote />}
    </>
  );
}
