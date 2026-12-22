'use client';

import { useMemo } from 'react';
import { Alert, Badge, Stack, Table, Text } from '@mantine/core';
import { type FieldConfig, ObjectView } from '@delfrance/ui';
import { type PrecosMap, type ProdutoExtraData, idFromRefOrNull } from '@delfrance/schemas';
import { buildQuery, limit, orderByField } from '@delfrance/data';
import { useDocSnapshot, useSnapshot } from '@delfrance/data/hooks';
import { getFirebaseFirestore } from '@/lib/firebase/client';
import { AdminClientHttpError, AdminClientNetworkError } from '@/lib/firebase/callable';
import { consoleApi, errorMessage, type Proposal } from '@/lib/erp-mcp/console';
import { categoriaCollection } from '@/lib/data/categoriaCollection';
import { listaDePrecosCollection } from '@/lib/data/listaDePrecosCollection';
import { produtoCollection } from '@/lib/data/produtoCollection';
import { ExtraDataManager } from '../_components/ExtraDataManager';
import { PrecoCustoManager } from '../_components/PrecoCustoManager';
import { impliedGroupIds, VariationSelectors } from '../_components/VariationSelectors';
import {
  PRODUTO_EXCLUDED_FIELDS,
  PRODUTO_TRANSIENT_FIELDS,
  SECTION_KIT,
  SECTION_VARIACOES,
  produtoFieldOverridesEditar,
  produtoObjectViewSchema,
} from '../_components/produtoFields';
import { object, price, shown } from './presentation';
import { useGrupos } from './variationNames';
import {
  changes,
  editableField,
  formValues,
  marks,
  nextInput,
  type ProductProposal,
} from './productProposal';

/** The edit screen's tabs that hold something a product proposal can carry. */
export const REVIEW_SECTIONS = [
  'Dados gerais',
  'Descrição',
  'Dimensões e peso',
  'Preço e custo',
  SECTION_VARIACOES,
  SECTION_KIT,
];

/** Page-model fields with no tab here: each lives in its own document or screen. */
const REVIEW_EXCLUDED_FIELDS = [
  ...PRODUTO_EXCLUDED_FIELDS,
  'estoques',
  'impostos',
  'fotos',
  'videos',
  'anexos',
  'mercadoLivre',
  'shopee',
];

/**
 * The product proposal in the product editor: the same `ObjectView`, tabs,
 * labels and field widgets as `/produtos/[id]/editar`, painted from the server's
 * preview instead of Firestore. Changed fields carry the «Alterado pela IA» mark
 * with the current value in a tooltip. «Gerar nova prévia» never writes the
 * produto — it sends the edited input to the console `edit` action, which
 * re-validates it and returns the next revision (approval stays on the server).
 */
export function ProductProposalEditor({
  proposal: p,
  view,
  editable,
  onResult,
  onDirtyChange,
}: {
  proposal: Proposal;
  view: ProductProposal;
  editable: boolean;
  onResult: (next: Proposal) => void;
  onDirtyChange: (dirty: boolean) => void;
}) {
  const db = getFirebaseFirestore();
  const initial = useMemo(() => formValues(view), [view]);

  // Same bounded query as the edit page, for the read-only price list.
  const listasQuery = useMemo(
    () => buildQuery(listaDePrecosCollection.ref(db, {}), [orderByField('nome'), limit(200)]),
    [db],
  );
  const listasSnap = useSnapshot(listasQuery);
  const listas = useMemo(() => listasSnap.data ?? [], [listasSnap.data]);

  // One read, to name the category a proposal replaces in its tooltip.
  const before = view.before?.categoriaProdutoOuterRef;
  const beforeId = typeof before === 'string' ? idFromRefOrNull(before) : null;
  const categoriaRef = useMemo(
    () => (beforeId ? categoriaCollection.docRef(db, {}, beforeId) : null),
    [db, beforeId],
  );
  const categoria = useDocSnapshot(categoriaRef).data?.data.nome;

  const m = useMemo(
    () =>
      marks(view, changes(view, p.input), (key) =>
        key === 'categoriaProdutoOuterRef' && categoria ? categoria : undefined,
      ),
    [view, p.input, categoria],
  );

  const fields = useMemo<Record<string, FieldConfig>>(() => {
    const out: Record<string, FieldConfig> = {};
    for (const key of Object.keys(produtoObjectViewSchema.shape)) {
      if (REVIEW_EXCLUDED_FIELDS.includes(key)) continue;
      const base = produtoFieldOverridesEditar[key] ?? {};
      out[key] = editableField(view, key) ? base : { ...base, editable: false };
    }
    out.extraData = {
      ...produtoFieldOverridesEditar.extraData,
      renderInput: (f) => (
        <ExtraDataManager
          produtoId={null}
          db={db}
          value={(f.value as ProdutoExtraData | null) ?? null}
          onChange={f.onChange}
          errorTree={f.errorTree}
          disabled={f.disabled}
          aiMarks={m.extraMarks}
          aiHints={m.extraHints}
        />
      ),
    };
    out.precos = {
      label: 'Preços',
      section: 'Preço e custo',
      editable: false,
      renderInput: (f) => (
        <Stack gap="sm">
          <PrecoCustoManager
            produtoId={null}
            db={db}
            listas={listas}
            listasError={listasSnap.error?.message}
            value={(f.value as PrecosMap) ?? null}
            onChange={f.onChange}
            disabled
          />
          <InitialPrices rows={p.preview.precosIniciais} />
        </Stack>
      ),
    };
    out.variacoesUid = {
      label: 'Variações',
      section: SECTION_VARIACOES,
      editable: false,
      renderInput: () => (
        <Stack gap="md">
          <ParentSelection after={view.after} />
          <ProposalVariations rows={p.preview.variacoes} />
        </Stack>
      ),
    };
    out.componentesKit = {
      label: 'Componentes do kit',
      section: SECTION_KIT,
      editable: false,
      renderInput: () => (
        <ProposalKit recipe={view.after.componentes} info={p.preview.componentes} />
      ),
    };
    return out;
  }, [view, db, m, listas, listasSnap.error?.message, p.preview]);

  return (
    <ObjectView
      schema={produtoObjectViewSchema}
      collection={produtoCollection}
      db={db}
      currentUserUid=""
      defaultValues={initial}
      sections={REVIEW_SECTIONS}
      fields={fields}
      excludedFields={REVIEW_EXCLUDED_FIELDS}
      transientFields={PRODUTO_TRANSIENT_FIELDS}
      assistantFields={m.fields}
      assistantHints={m.hints}
      assistantCounts={m.counts}
      saveLabel="Gerar nova prévia"
      showSaveAndContinue={false}
      canEdit={editable}
      readOnly={!editable}
      canDelete={false}
      onDirtyChange={onDirtyChange}
      onSubmitValues={async (values) => {
        try {
          onResult(await consoleApi.edit(p, nextInput(view, p.input, initial, values)));
        } catch (error) {
          if (error instanceof AdminClientHttpError || error instanceof AdminClientNetworkError)
            return errorMessage(error);
          throw error;
        }
      }}
    />
  );
}

function InitialPrices({ rows }: { rows: unknown }) {
  const list = Array.isArray(rows) ? rows.filter(object) : [];
  if (!list.length) return null;
  return (
    <Stack gap={4}>
      <Text size="sm" fw={600}>
        Preços iniciais calculados pela fórmula
      </Text>
      {list.map((row, i) => (
        <Text key={i} size="sm">
          {shown(row.nome ?? row.listaId)} · {price(row.preco)}
        </Text>
      ))}
    </Stack>
  );
}

const strings = (value: unknown) =>
  Array.isArray(value) ? value.filter((v): v is string => typeof v === 'string') : [];

/** The groups and options approval leaves selected on the PARENT, as its editor shows them. */
function ParentSelection({ after }: { after: Record<string, unknown> }) {
  const uids = strings(after.variacoesUid);
  const groups = impliedGroupIds(strings(after.grupoDeVariacoesUid), uids);
  const { grupos, error } = useGrupos(groups.length > 0);
  if (!groups.length) return null;
  return (
    <Stack gap="sm">
      <Text size="sm" fw={600}>
        Opções selecionadas no produto pai
      </Text>
      {error && <Alert color="red">Falha ao carregar os grupos de variação: {error}</Alert>}
      <VariationSelectors grupos={grupos} groupsSelected={groups} uids={uids} readOnly />
    </Stack>
  );
}

function ProposalVariations({ rows }: { rows: unknown }) {
  const list = Array.isArray(rows) ? rows.filter(object) : [];
  if (!list.length)
    return (
      <Text size="sm" c="dimmed">
        A proposta não cria nem altera variações.
      </Text>
    );
  return (
    <Table.ScrollContainer minWidth={420}>
      <Table withTableBorder striped verticalSpacing="xs">
        <Table.Thead>
          <Table.Tr>
            <Table.Th>Variação</Table.Th>
            <Table.Th>SKU</Table.Th>
            <Table.Th>GTIN</Table.Th>
            <Table.Th>Código no fornecedor</Table.Th>
            <Table.Th>Situação</Table.Th>
          </Table.Tr>
        </Table.Thead>
        <Table.Tbody>
          {list.map((row, i) => {
            const after = object(row.depois) ? row.depois : {};
            const prior = object(row.antes) ? row.antes : null;
            const changed = prior
              ? Object.keys(after).filter((k) => shown(after[k]) !== shown(prior[k]))
              : [];
            return (
              <Table.Tr key={i}>
                <Table.Td>{shown(after.nome)}</Table.Td>
                <Table.Td>{shown(after.sku)}</Table.Td>
                <Table.Td>{shown(after.gtin)}</Table.Td>
                <Table.Td>{shown(after.codFornecedor)}</Table.Td>
                <Table.Td>
                  {!prior ? (
                    <Badge size="sm" color="violet" variant="light">
                      Nova
                    </Badge>
                  ) : changed.length ? (
                    <Badge size="sm" color="violet" variant="light">
                      Alterada
                    </Badge>
                  ) : (
                    <Text size="sm" c="dimmed">
                      Sem mudança
                    </Text>
                  )}
                </Table.Td>
              </Table.Tr>
            );
          })}
        </Table.Tbody>
      </Table>
    </Table.ScrollContainer>
  );
}

function ProposalKit({ recipe, info }: { recipe: unknown; info: unknown }) {
  const rows = Array.isArray(recipe) ? recipe.filter(object) : [];
  const details = new Map(
    (Array.isArray(info) ? info.filter(object) : []).map((c) => [c.produtoId, c]),
  );
  if (!rows.length)
    return (
      <Text size="sm" c="dimmed">
        Este produto não é um kit.
      </Text>
    );
  return (
    <Table.ScrollContainer minWidth={420}>
      <Table withTableBorder striped verticalSpacing="xs">
        <Table.Thead>
          <Table.Tr>
            <Table.Th>Componente</Table.Th>
            <Table.Th>SKU</Table.Th>
            <Table.Th>Quantidade</Table.Th>
            <Table.Th>Custo</Table.Th>
          </Table.Tr>
        </Table.Thead>
        <Table.Tbody>
          {rows.map((row, i) => {
            const d = details.get(row.produtoId);
            return (
              <Table.Tr key={i}>
                <Table.Td>{shown(d?.nome ?? row.produtoId)}</Table.Td>
                <Table.Td>{shown(d?.sku)}</Table.Td>
                <Table.Td>{shown(row.quantidade)}</Table.Td>
                <Table.Td>{price(d?.custo)}</Table.Td>
              </Table.Tr>
            );
          })}
        </Table.Tbody>
      </Table>
    </Table.ScrollContainer>
  );
}
