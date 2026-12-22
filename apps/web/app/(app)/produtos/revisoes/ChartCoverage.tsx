'use client';

import { Badge, Group, Paper, Stack, Table, Text } from '@mantine/core';
import type { Proposal } from '@/lib/erp-mcp/console';
import { object, shown } from './presentation';

/**
 * The size chart a proposal links, if any: `propor_produto` nests it in
 * `preview.tabelaMedidas` (#2611), `propor_vinculo_tabela` lists the guides of
 * an unlisted product in `preview.guias`. Checked without an account, each guide
 * carries the `integracaoId` it is stored under, and the list may be empty.
 */
export function proposalSizeChart(
  p: Proposal,
): { guides: unknown[]; table?: Record<string, unknown> } | null {
  const table = object(p.preview.tabelaMedidas) ? p.preview.tabelaMedidas : undefined;
  const guides = Array.isArray(table?.guias)
    ? table.guias
    : Array.isArray(p.preview.guias)
      ? p.preview.guias
      : null;
  return guides ? { guides, table } : null;
}

/** The size rows each variation gets from the chart linked by a proposal. */
export function ChartCoverage({
  guides,
  table,
}: {
  guides: unknown[];
  table?: Record<string, unknown>;
}) {
  return (
    <Paper p="sm" withBorder>
      <Stack gap="sm">
        <Text size="sm" fw={600}>
          Tabela de medidas
          {table ? ' · ' + shown(table.nome ?? table.tabMediId) : ''}
        </Text>
        {!guides.length && (
          <Text size="sm" c="dimmed">
            A tabela não tem guias de tamanhos no ERP. As variações não foram conferidas.
          </Text>
        )}
        {guides.filter(object).map((g, i) => (
          <Stack gap={4} key={i}>
            <Group gap="sm">
              <Text size="sm" fw={500}>
                {shown(g.nome ?? 'Guia ' + String(g.chartIndex))}
              </Text>
              {typeof g.integracaoId === 'string' && (
                <Badge variant="outline" color="gray" tt="none">
                  Conta {g.integracaoId}
                </Badge>
              )}
              {typeof g.dominio === 'string' && <Badge variant="outline">{g.dominio}</Badge>}
              <Badge color={g.enviada ? 'teal' : 'yellow'} variant="light">
                {g.enviada ? 'Enviada ao Mercado Livre' : 'Não enviada'}
              </Badge>
            </Group>
            <Table withTableBorder verticalSpacing={4}>
              <Table.Thead>
                <Table.Tr>
                  <Table.Th>Variação</Table.Th>
                  <Table.Th>Linha da guia</Table.Th>
                  <Table.Th>Tamanho</Table.Th>
                </Table.Tr>
              </Table.Thead>
              <Table.Tbody>
                {(Array.isArray(g.cobertura) ? g.cobertura : []).filter(object).map((c, n) => (
                  <Table.Tr key={n}>
                    <Table.Td>{shown(c.produtoId)}</Table.Td>
                    {c.linha == null ? (
                      <Table.Td colSpan={2} c="red">
                        Sem linha correspondente
                      </Table.Td>
                    ) : (
                      <>
                        <Table.Td>{shown(c.linha)}</Table.Td>
                        <Table.Td>{shown(c.tamanho)}</Table.Td>
                      </>
                    )}
                  </Table.Tr>
                ))}
              </Table.Tbody>
            </Table>
          </Stack>
        ))}
      </Stack>
    </Paper>
  );
}
