'use client';

import { Alert, Anchor, SimpleGrid, Stack, Text, Title } from '@mantine/core';
import { useIntegracoes } from '@/lib/data/useIntegracoes';
import type { Proposal } from '@/lib/erp-mcp/console';
import { getFirebaseFirestore } from '@/lib/firebase/client';
import { urlDoAnuncioShopee } from '@/lib/shopee/anuncioProduto';
import { Fact } from './ListingProposal';
import { Diff, ProposalFootnotes } from './Preview';
import { object, shown } from './presentation';

export const SHOPEE_LISTING_TOOL = 'propor_anuncio_shopee';

const TIPO: Record<string, string> = {
  novo: 'Novo rascunho',
  rascunho: 'Rascunho, ainda não publicado',
};
const list = (value: unknown) => (Array.isArray(value) ? value.filter(object) : []);
const text = (value: unknown) => (typeof value === 'string' && value ? value : null);
type Side = Record<string, unknown> | null;

/** The fields in words. The server sends the names of the category and of the brand. */
function plainFields(side: Side) {
  return (
    side && {
      title: side.item_name,
      descricao: side.description ?? 'A descrição do produto',
      category_id: side.categoria ?? side.category_id,
      marca: side.marca,
    }
  );
}

/**
 * Both sides' attributes keyed by name, for the field diff. Matched by id: an attribute
 * the old category named may have no name in the new one, and two can share a name.
 */
function attributeSides(before: Side, after: Side) {
  const sides = [before, after].map((side) => list(side?.attributes));
  const ids = new Set(sides.flat().map((a) => a.attribute_id));
  const out: [Record<string, string>, Record<string, string>] = [{}, {}];
  for (const id of ids) {
    const [a, b] = sides.map((rows) => rows.find((row) => row.attribute_id === id));
    const nome = shown((b ?? a)?.nome);
    const key = nome in out[0] || nome in out[1] ? `${nome} (${shown(id)})` : nome;
    const [antes, depois] = [a, b].map((row) => row && list(row.valores));
    const words = (values: Record<string, unknown>[]) =>
      values.map((v) => shown(v.texto)).join(' · ');
    // The same words can be an option of the list or a typed text: say which.
    const same = antes && depois && words(antes) === words(depois);
    const differs = same && JSON.stringify(antes) !== JSON.stringify(depois);
    [antes, depois].forEach((values, i) => {
      if (!values) return;
      const kind = values.some((v) => v.value_id == null) ? 'texto digitado' : 'opção da Shopee';
      out[i]![key] = words(values) + (differs ? ` (${kind})` : '');
    });
  }
  return out;
}

/** A Shopee listing proposal as the operator reads it. */
export function ShopeeListingProposal({ proposal: p }: { proposal: Proposal }) {
  const { antes, depois, motivo, tipo, itemId, shopId, pendencias } = p.preview;
  const before = object(antes) ? antes : null;
  const after = object(depois) ? depois : null;
  const [attributesBefore, attributesAfter] = attributeSides(before, after);
  const issues = Array.isArray(pendencias) ? pendencias : null;

  const accounts = useIntegracoes(getFirebaseFirestore());
  const integracaoId = text(p.preview.integracaoId);
  const account = integracaoId ? accounts.byId.get(integracaoId)?.nome : null;
  const url =
    typeof itemId === 'number' && typeof shopId === 'number'
      ? urlDoAnuncioShopee(shopId, itemId)
      : null;
  const published = tipo === 'publicado';
  return (
    <Stack gap="md" style={{ overflowWrap: 'anywhere' }}>
      <SimpleGrid cols={{ base: 1, sm: 2 }} spacing="xs">
        {integracaoId && (
          <Fact label="Conta da Shopee">
            {account ?? (accounts.status === 'pending' ? 'Carregando…' : integracaoId)}
          </Fact>
        )}
        <Fact label="Anúncio">
          {url ? (
            <Anchor href={url} target="_blank" rel="noopener noreferrer" size="sm">
              {shown(itemId)}
            </Anchor>
          ) : itemId != null ? (
            shown(itemId)
          ) : (
            (TIPO[shown(tipo)] ?? 'Ainda não publicado')
          )}
        </Fact>
      </SimpleGrid>
      {motivo != null && motivo !== '' && <Fact label="Motivo">{shown(motivo)}</Fact>}
      <Diff before={plainFields(before)} after={plainFields(after)} />
      <Title order={5}>Atributos</Title>
      <Diff before={attributesBefore} after={attributesAfter} />
      {issues && (
        <Alert
          color={issues.length ? 'yellow' : 'teal'}
          title={issues.length ? 'Pendências no anúncio' : 'Sem pendências nos campos verificados'}
        >
          {issues.map((message, i) => (
            <Text size="sm" key={i}>
              {shown(message)}
            </Text>
          ))}
          <Text size="sm">
            {published
              ? 'O anúncio só muda na Shopee depois de «Republicar» na aba Shopee do produto.'
              : 'Confira o rascunho na aba Shopee do produto antes de «Publicar».'}
          </Text>
        </Alert>
      )}
      <ProposalFootnotes proposal={p} />
    </Stack>
  );
}
