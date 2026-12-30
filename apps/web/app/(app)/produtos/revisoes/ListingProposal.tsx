'use client';

import { useMemo, type ReactNode } from 'react';
import { useQuery } from '@tanstack/react-query';
import {
  Accordion,
  Alert,
  Anchor,
  Badge,
  Paper,
  SimpleGrid,
  Stack,
  Table,
  Text,
  Title,
} from '@mantine/core';
import { useIntegracoes } from '@/lib/data/useIntegracoes';
import type { Proposal } from '@/lib/erp-mcp/console';
import { getFirebaseFirestore } from '@/lib/firebase/client';
import { useMercadoLivreClient } from '@/lib/mercado-livre/client';
import { mercadoLivreQueryRetry } from '@/lib/mercado-livre/errors';
import { listingTypeLabel } from '@/lib/mercado-livre/listingFields';
import { estadoLabel, mlbProductUrl, mlStatusLabel } from '@/lib/mercado-livre/listingLinks';
import {
  attributeName,
  attributeRows,
  attributeValue,
  hiddenDifference,
  type AttributeChange,
  type AttributeRow,
} from './listingAttributes';
import { Diff, ProposalFootnotes } from './Preview';
import { object, shown } from './presentation';

export const LISTING_TOOL = 'propor_anuncio';

/** Matches `ListingForm`, whose cache entry this shares. */
const METADATA_STALE_MS = 30 * 60 * 1000;
/** How the server words a missing required attribute (`mlListings.ts`). */
const REQUIRED = 'Atributo obrigatório: ';
const CHANGE: Record<Exclude<AttributeChange, 'igual'>, { label: string; color: string }> = {
  novo: { label: 'Novo', color: 'teal' },
  alterado: { label: 'Alterado', color: 'blue' },
  removido: { label: 'Removido', color: 'red' },
};

const text = (value: unknown) => (typeof value === 'string' && value ? value : null);
const requiredId = (message: unknown) =>
  typeof message === 'string' && message.startsWith(REQUIRED)
    ? message.slice(REQUIRED.length)
    : null;

/**
 * The category's own attribute names, asked only when the stored rows do not carry one:
 * an attribute the agent edited is stored with its code and value alone.
 */
function useCategoryNames(integracaoId: string | null, categoryId: string | null, needed: boolean) {
  const client = useMercadoLivreClient();
  const query = useQuery({
    // Same key and answer as `ListingForm`'s attribute grid.
    queryKey: ['ml', 'atributos', integracaoId, categoryId],
    enabled: needed && client !== null && integracaoId !== null && categoryId !== null,
    staleTime: METADATA_STALE_MS,
    queryFn: () =>
      client!.categoriaAtributos({ integracaoId: integracaoId!, categoryId: categoryId! }),
    retry: mercadoLivreQueryRetry,
  });
  return useMemo(
    () => ({
      names: new Map(query.data?.atributos.map((a) => [a.id, a.name])),
      loading: query.isLoading,
    }),
    [query.data, query.isLoading],
  );
}

function Fact({ label, children }: { label: string; children: ReactNode }) {
  return (
    <Paper p="xs" radius="sm" withBorder>
      <Text size="xs" fw={600} c="dimmed">
        {label}
      </Text>
      <Text size="sm" component="div" style={{ whiteSpace: 'pre-wrap' }}>
        {children}
      </Text>
    </Paper>
  );
}

function Value({ value, note }: { value: string; note?: string }) {
  return (
    <>
      <Text size="sm" style={{ whiteSpace: 'pre-wrap' }}>
        {value}
      </Text>
      {note && (
        <Text size="xs" c="dimmed">
          {note}
        </Text>
      )}
    </>
  );
}

type Named = AttributeRow & { name: string | null };

/** A code is shown only where no name is known. */
function Name({ row }: { row: Named }) {
  return row.name ? (
    <Text size="sm" fw={500}>
      {row.name}
    </Text>
  ) : (
    <Text size="xs" c="dimmed" ff="monospace">
      {row.id}
    </Text>
  );
}

/** Fits a phone without scrolling: «Proposta» is the column being approved. */
function ChangedAttributes({ rows }: { rows: Named[] }) {
  return (
    <Table
      withTableBorder
      verticalSpacing="xs"
      style={{ tableLayout: 'fixed' }}
      aria-label="Atributos alterados"
    >
      <Table.Thead>
        <Table.Tr>
          <Table.Th w="34%">Atributo</Table.Th>
          <Table.Th>Antes</Table.Th>
          <Table.Th>Proposta</Table.Th>
        </Table.Tr>
      </Table.Thead>
      <Table.Tbody>
        {rows.map((row) => {
          const hidden = hiddenDifference(row);
          return (
            <Table.Tr key={row.id}>
              <Table.Td>
                <Stack gap={4} align="flex-start">
                  <Name row={row} />
                  {row.change !== 'igual' && (
                    <Badge size="xs" variant="light" color={CHANGE[row.change].color}>
                      {CHANGE[row.change].label}
                    </Badge>
                  )}
                </Stack>
              </Table.Td>
              <Table.Td c="dimmed">
                <Value value={attributeValue(row.before)} note={hidden?.before} />
              </Table.Td>
              <Table.Td bg="var(--mantine-color-teal-light)">
                <Value value={attributeValue(row.after)} note={hidden?.after} />
              </Table.Td>
            </Table.Tr>
          );
        })}
      </Table.Tbody>
    </Table>
  );
}

function AttributeList({ rows, label }: { rows: Named[]; label: string }) {
  return (
    <Table withTableBorder verticalSpacing="xs" style={{ tableLayout: 'fixed' }} aria-label={label}>
      <Table.Thead>
        <Table.Tr>
          <Table.Th w="40%">Atributo</Table.Th>
          <Table.Th>Valor</Table.Th>
        </Table.Tr>
      </Table.Thead>
      <Table.Tbody>
        {rows.map((row) => (
          <Table.Tr key={row.id}>
            <Table.Td>
              <Name row={row} />
            </Table.Td>
            <Table.Td>
              <Value value={attributeValue(row.after)} />
            </Table.Td>
          </Table.Tr>
        ))}
      </Table.Tbody>
    </Table>
  );
}

function Attributes({ rows, isNew }: { rows: Named[]; isNew: boolean }) {
  const changed = rows.filter((row) => row.change !== 'igual');
  const same = rows.filter((row) => row.change === 'igual');
  const sameLabel =
    same.length === 1
      ? 'Ver 1 atributo sem alteração'
      : `Ver ${same.length} atributos sem alteração`;
  return (
    <Stack gap="xs">
      <Title order={5}>Atributos</Title>
      {isNew ? (
        <AttributeList rows={rows} label="Atributos do novo anúncio" />
      ) : changed.length > 0 ? (
        <ChangedAttributes rows={changed} />
      ) : (
        <Text c="dimmed" size="sm">
          Nenhum atributo alterado.
        </Text>
      )}
      {same.length > 0 && (
        <Accordion variant="contained">
          <Accordion.Item value="same">
            <Accordion.Control>{sameLabel}</Accordion.Control>
            <Accordion.Panel>
              <AttributeList rows={same} label="Atributos sem alteração" />
            </Accordion.Panel>
          </Accordion.Item>
        </Accordion>
      )}
    </Stack>
  );
}

/** One side for the generic field diff: the listing type by name, attributes apart. */
function plainFields(side: unknown, separate: boolean): unknown {
  if (!object(side)) return side;
  const { attributes, ...rest } = side;
  return {
    ...rest,
    ...('listing_type_id' in rest
      ? { listing_type_id: listingTypeLabel(text(rest.listing_type_id)) }
      : {}),
    // Unreadable attributes stay here, raw: the review never hides them.
    ...(separate ? {} : { attributes }),
  };
}

/** A Mercado Livre listing proposal as the operator reads it. */
export function ListingProposal({ proposal: p }: { proposal: Proposal }) {
  const { antes, depois, motivo, estado, status, pendencias } = p.preview;
  const before = object(antes) ? antes : null;
  const after = object(depois) ? depois : {};
  const rows = useMemo(
    () => attributeRows(before?.attributes, after.attributes),
    [before?.attributes, after.attributes],
  );
  const issues = Array.isArray(pendencias) ? pendencias : null;
  const integracaoId = text(p.preview.integracaoId);
  const unnamed =
    (rows ?? []).some((row) => !attributeName(row)) || (issues ?? []).some((m) => requiredId(m));
  const { names, loading } = useCategoryNames(integracaoId, text(after.category_id), unnamed);
  const named = rows?.map((row) => ({ ...row, name: attributeName(row, names.get(row.id)) }));
  const unresolved = !loading && (named ?? []).some((row) => !row.name);

  const accounts = useIntegracoes(getFirebaseFirestore());
  const account = integracaoId ? accounts.byId.get(integracaoId)?.nome : null;
  const itemId = text(p.preview.itemId);
  // A User Products family id has no public page of its own.
  const url = itemId && /^MLB\d+$/.test(itemId) ? mlbProductUrl(itemId) : null;

  const [plainBefore, plainAfter] = [antes, depois].map((v) => plainFields(v, rows !== null));
  const otherChanges = JSON.stringify(plainBefore) !== JSON.stringify(plainAfter);
  return (
    <Stack gap="md" style={{ overflowWrap: 'anywhere' }}>
      <SimpleGrid cols={{ base: 1, sm: 2 }} spacing="xs">
        {integracaoId && (
          <Fact label="Conta do Mercado Livre">
            {account ?? (accounts.status === 'pending' ? 'Carregando…' : integracaoId)}
          </Fact>
        )}
        <Fact label="Anúncio">
          {url ? (
            <Anchor href={url} target="_blank" rel="noopener noreferrer" size="sm">
              {itemId}
            </Anchor>
          ) : (
            (itemId ?? 'Ainda não publicado')
          )}
        </Fact>
        {text(estado) && <Fact label="Situação no ERP">{estadoLabel(text(estado))}</Fact>}
        {text(status) && (
          <Fact label="Situação no Mercado Livre">{mlStatusLabel(text(status)!)}</Fact>
        )}
      </SimpleGrid>
      {motivo != null && motivo !== '' && <Fact label="Motivo">{shown(motivo)}</Fact>}
      {otherChanges && <Diff before={plainBefore} after={plainAfter} />}
      {named && named.length > 0 && <Attributes rows={named} isNew={before === null} />}
      {unresolved && (
        <Text size="xs" c="dimmed">
          O nome de alguns atributos não está disponível. O código do Mercado Livre aparece no
          lugar.
        </Text>
      )}
      {issues && (
        <Alert
          color={issues.length ? 'yellow' : 'teal'}
          title={issues.length ? 'Pendências no anúncio' : 'Sem pendências nos campos verificados'}
        >
          {issues.map((message, i) => {
            const id = requiredId(message);
            const name = id && names.get(id);
            return (
              <Text size="sm" key={i}>
                {name ? REQUIRED + name : shown(message)}
              </Text>
            );
          })}
          <Text size="sm">
            Confira o anúncio completo no ERP antes de publicar no Mercado Livre.
          </Text>
        </Alert>
      )}
      <ProposalFootnotes proposal={p} />
    </Stack>
  );
}
