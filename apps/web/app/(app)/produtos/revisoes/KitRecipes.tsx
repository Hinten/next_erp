'use client';

import { z } from 'zod';
import { Badge, Group, Stack, Table, Text } from '@mantine/core';
import { ehMembroUnicoImplicito } from '@delfrance/schemas';
import { object, price, shown } from './presentation';

const recipe = z.array(z.looseObject({ produtoId: z.string(), quantidade: z.number() }));
/** The part of a previewed produto the recipes need; every other key is ignored. */
const side = z.object({
  nome: z.string().nullish(),
  sku: z.string().nullish(),
  ordem: z.number().nullish(),
  filhoUnicoId: z.string().nullish(),
  variacoesUid: z.array(z.string()).nullish(),
  grupoDeVariacoesUid: z.array(z.string()).nullish(),
  componentes: recipe.nullish(),
});
type Side = z.infer<typeof side>;
type Recipe = z.infer<typeof recipe>;

interface Row {
  id: string;
  after: Side;
  before: Recipe;
}

/**
 * The parent and the REAL variations of a previewed family. The hidden member of
 * a simple produto is left out: it mirrors the parent, and the operator never
 * sees it as a variation anywhere else. `unreadable` counts the variations that
 * could not be read and are therefore in neither list.
 */
export function kitRows(
  preview: Record<string, unknown>,
): { parent: Row; children: Row[]; unreadable: number } | null {
  const read = (row: Record<string, unknown>): Row | null => {
    const after = side.safeParse(row.depois).data;
    if (typeof row.produtoId !== 'string' || !after) return null;
    return {
      id: row.produtoId,
      after,
      before: side.safeParse(row.antes).data?.componentes ?? [],
    };
  };
  const parent = read(preview);
  if (!parent) return null;
  const sent: unknown[] = Array.isArray(preview.variacoes) ? preview.variacoes : [];
  const all = sent
    .filter(object)
    .map(read)
    .filter((row): row is Row => row !== null);
  return {
    parent,
    unreadable: sent.length - all.length,
    children: all.filter(
      (row) =>
        !ehMembroUnicoImplicito(
          { ...parent.after, id: parent.id },
          { ...row.after, id: row.id, paiId: parent.id },
          all.length,
        ),
    ),
  };
}

/** What a proposed kit is made of: the parent's recipe, then one per real variation. */
export function KitRecipes({ preview }: { preview: Record<string, unknown> }) {
  const rows = kitRows(preview);
  const parent = rows?.parent.after.componentes ?? [];
  const children = rows?.children ?? [];
  if (!rows || !(parent.length || children.some((c) => c.after.componentes?.length)))
    return (
      <Text size="sm" c="dimmed">
        Este produto não é um kit.
      </Text>
    );
  const info = new Map(
    (Array.isArray(preview.componentes) ? preview.componentes.filter(object) : []).map((c) => [
      c.produtoId,
      c,
    ]),
  );
  return (
    <Stack gap="md">
      <RecipeTable
        title="Produto pai"
        row={rows.parent}
        info={info}
        showTitle={children.length > 0}
      />
      {children.map((row) => (
        <RecipeTable
          key={row.id}
          title={[row.after.sku, row.after.nome].filter(Boolean).join(' – ') || row.id}
          row={row}
          info={info}
          showTitle
        />
      ))}
    </Stack>
  );
}

type Info = Map<unknown, Record<string, unknown>>;

function RecipeTable({
  title,
  row,
  info,
  showTitle,
}: {
  title: string;
  row: Row;
  info: Info;
  showTitle: boolean;
}) {
  const list = row.after.componentes ?? [];
  const name = (c: Recipe[number]) => shown(info.get(c.produtoId)?.nome ?? c.produtoId);
  // Compared by id, not by the text below: two components can share a name.
  const ids = (r: Recipe) => JSON.stringify(r.map((c) => [c.produtoId, c.quantidade]).sort());
  const line = (r: Recipe) => r.map((c) => shown(c.quantidade) + ' × ' + name(c)).join(' · ');
  return (
    <Stack gap={4}>
      {showTitle && (
        <Group gap="xs">
          <Text size="sm" fw={600}>
            {title}
          </Text>
          {!list.length && (
            <Badge size="sm" color="red" variant="light">
              Sem componentes
            </Badge>
          )}
        </Group>
      )}
      {row.before.length > 0 && ids(row.before) !== ids(list) && (
        <Text size="xs" c="dimmed">
          Composição atual: {line(row.before)}
        </Text>
      )}
      {list.length > 0 && (
        <Table.ScrollContainer minWidth={420}>
          <Table withTableBorder striped verticalSpacing="xs" aria-label={'Componentes: ' + title}>
            <Table.Thead>
              <Table.Tr>
                <Table.Th>Componente</Table.Th>
                <Table.Th>SKU</Table.Th>
                <Table.Th>Quantidade</Table.Th>
                <Table.Th>Custo</Table.Th>
              </Table.Tr>
            </Table.Thead>
            <Table.Tbody>
              {list.map((c) => {
                const d = info.get(c.produtoId);
                return (
                  <Table.Tr key={c.produtoId}>
                    <Table.Td>{name(c)}</Table.Td>
                    <Table.Td>{shown(d?.sku)}</Table.Td>
                    <Table.Td>{shown(c.quantidade)}</Table.Td>
                    <Table.Td>{price(d?.custo)}</Table.Td>
                  </Table.Tr>
                );
              })}
            </Table.Tbody>
          </Table>
        </Table.ScrollContainer>
      )}
    </Stack>
  );
}
