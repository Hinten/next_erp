'use client';

import { useSavedDeletion } from '@/lib/auth/savedDeletion';
import { useMemo, useState } from 'react';
import Link from 'next/link';
import { useQuery } from '@tanstack/react-query';
import { deleteDoc, documentId, query, where } from 'firebase/firestore';
import {
  Alert,
  Badge,
  Button,
  CloseButton,
  Group,
  Loader,
  Stack,
  Text,
  TextInput,
} from '@mantine/core';
import { PERM } from '@delfrance/auth';
import {
  type Cliente,
  type TipoCliente,
  TIPO_CLIENTE_LABELS,
  clienteMeta,
  clienteSchema,
} from '@delfrance/schemas';
import { TableView, type ActionConfig, type FieldConfig } from '@delfrance/ui';
import {
  correspondeBuscaCliente,
  filtrosBuscaCliente,
  type ClienteBuscaModo,
} from '@/lib/clientes/busca';
import { formatCpfCnpj, formatTelefone, obscure } from '@/lib/pedido-print/format';
import { usePermission } from '@/lib/auth';
import { clienteCollection } from '@/lib/data/clienteCollection';
import { getFirebaseFirestore } from '@/lib/firebase/client';
import { useSearchTermParam } from '@/lib/list/useSearchTermParam';
import { ENDERECO_SEARCH_LIMIT, searchClienteIdsByEndereco } from './_lib/buscaPorEndereco';

// Stable empty reference so the `queryOverride` memo doesn't churn while no
// search results exist.
const NO_IDS: string[] = [];

function filtroCliente(field: 'nome' | 'telefone'): NonNullable<FieldConfig['tableFilter']> {
  const modo = (op: string): ClienteBuscaModo =>
    field === 'nome' ? 'nome' : op === 'endsWith' ? 'telefoneFim' : 'telefone';
  return {
    text: {
      allowSuffix: field === 'telefone',
      description:
        field === 'nome' ? 'Digite pelo menos 2 caracteres.' : 'Digite de 3 a 15 dígitos.',
      isValid: (term) => filtrosBuscaCliente(modo('contains'), term).length > 0,
    },
    toFilters: ({ op, value }) => {
      const filters = filtrosBuscaCliente(modo(op), value);
      return filters.length > 0 ? filters : [{ field, op: 'array-contains-any', value: [] }];
    },
    matches: (stored, { op, value }) => correspondeBuscaCliente(modo(op), stored, value),
  };
}

const FILTRO_NOME = filtroCliente('nome');
const FILTRO_TELEFONE = filtroCliente('telefone');

export default function ClientesPage() {
  const db = getFirebaseFirestore();
  const { allowed: canDelete, canDeleteNow } = useSavedDeletion();
  const { allowed: canReadOrders } = usePermission(PERM.pedido.read);
  // `enderecoInput` is the live text field; `enderecoTerm` is the committed
  // term (set on submit) that actually drives the search query.
  //
  // The committed term is URL- and session-backed rather than plain state, so
  // opening a cliente and coming back does not silently drop the search — the
  // detail page returns to the BARE list path. It cannot move into TableView's
  // `search` prop: this term resolves asynchronously into a capped id list, and
  // the table is unmounted entirely while that runs.
  const [enderecoTerm, setEnderecoTerm] = useSearchTermParam();
  const [enderecoInput, setEnderecoInput] = useState(enderecoTerm);

  const searching = enderecoTerm.trim().length > 0;

  const enderecoSearch = useQuery({
    queryKey: ['clientes', 'busca-endereco', enderecoTerm],
    queryFn: () => searchClienteIdsByEndereco(db, enderecoTerm),
    enabled: searching,
  });

  const matchedIds = enderecoSearch.data ?? NO_IDS;

  // When a search is active and matched clients, constrain the list to them.
  // `documentId() in [...]` is capped at 30 ids — the helper already trims.
  const queryOverride = useMemo(
    () =>
      searching && matchedIds.length > 0
        ? query(clienteCollection.ref(db, {}), where(documentId(), 'in', matchedIds))
        : undefined,
    [db, searching, matchedIds],
  );

  // Show the table for the normal list and for a search that matched. Hide
  // it while the search is loading, errored, or returned nothing.
  const showTable = !searching || (enderecoSearch.isSuccess && matchedIds.length > 0);

  function runSearch() {
    setEnderecoTerm(enderecoInput);
  }

  function clearSearch() {
    setEnderecoInput('');
    setEnderecoTerm('');
  }

  const actions: ActionConfig<Cliente>[] = [];
  if (canReadOrders) {
    for (const { id, label, path } of [
      { id: 'ver-pedidos', label: 'Ver pedidos do cliente', path: '/pedidos' },
      {
        id: 'ver-devolucoes',
        label: 'Ver devoluções do cliente',
        path: '/pedidos/entradas',
      },
    ]) {
      actions.push({
        id,
        label,
        requiresSelection: true,
        maxSelection: 1,
        run: ([cliente]) => {
          if (!cliente) return;
          const params = new URLSearchParams({
            clientePedidoOuterRef: `eq:documents/clientes/${cliente.id}`,
          });
          window.open(`${path}?${params}`, '_blank', 'noopener,noreferrer');
        },
      });
    }
  }
  if (canDelete) {
    actions.push({
      id: 'delete',
      label: 'Excluir',
      color: 'red',
      requiresSelection: true,
      refreshOnComplete: true,
      confirm: {
        title: 'Excluir clientes',
        message: 'Clientes excluídos não podem ser restaurados. Confirmar exclusão?',
      },
      run: async (rows) => {
        if (!canDeleteNow()) return;
        await Promise.all(rows.map((r) => deleteDoc(clienteCollection.docRef(db, {}, r.id))));
      },
    });
  }

  return (
    <Stack>
      <Group align="flex-end">
        <TextInput
          label="Buscar cliente por endereço"
          placeholder="Logradouro, bairro, cidade ou CEP"
          value={enderecoInput}
          onChange={(e) => setEnderecoInput(e.currentTarget.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') runSearch();
          }}
          rightSection={
            enderecoInput ? (
              <CloseButton aria-label="Limpar busca por endereço" onClick={clearSearch} />
            ) : undefined
          }
          style={{ flex: 1, maxWidth: 420 }}
        />
        <Button onClick={runSearch} disabled={!enderecoInput.trim()}>
          Buscar
        </Button>
        {searching && (
          <Button variant="default" onClick={clearSearch}>
            Limpar
          </Button>
        )}
      </Group>

      {searching && enderecoSearch.isLoading && (
        <Group gap="xs">
          <Loader size="sm" />
          <Text size="sm" c="dimmed">
            Buscando clientes por endereço…
          </Text>
        </Group>
      )}

      {enderecoSearch.isError && (
        <Alert color="red" title="Erro na busca por endereço">
          {enderecoSearch.error instanceof Error
            ? enderecoSearch.error.message
            : 'Falha ao buscar por endereço.'}
        </Alert>
      )}

      {searching && enderecoSearch.isSuccess && matchedIds.length === 0 && (
        <Alert color="gray" title="Nenhum resultado">
          Nenhum cliente encontrado para este endereço.
        </Alert>
      )}

      {searching && matchedIds.length >= ENDERECO_SEARCH_LIMIT && (
        <Alert color="yellow">
          Muitos endereços correspondem — exibindo os primeiros {ENDERECO_SEARCH_LIMIT} clientes.
        </Alert>
      )}

      {showTable && (
        <TableView<typeof clienteSchema>
          title="Clientes"
          schema={clienteSchema}
          collection={clienteCollection}
          db={db}
          meta={clienteMeta}
          rowHref={(id) => `/clientes/${id}`}
          rowLinkColumn="nome"
          queryOverride={queryOverride}
          renderNewButton={() => (
            <Button component={Link} href="/clientes/novo">
              Novo cliente
            </Button>
          )}
          copyHref="/clientes/novo"
          fields={{
            nome: { tableFilter: FILTRO_NOME },
            nomeBusca: { hidden: true },
            nomeBuscaFragmentos: { hidden: true },
            telefoneBuscaTermos: { hidden: true },
            telefoneGerenciado: { hidden: true },
            tipo: {
              renderCell: (value) =>
                value ? (
                  <Badge variant="light">
                    {TIPO_CLIENTE_LABELS[value as TipoCliente] ?? String(value)}
                  </Badge>
                ) : (
                  '—'
                ),
            },
            // LGPD: mask the document, hiding all but the trailing digits.
            cpf_cnpj: {
              renderCell: (value) => (value ? obscure(formatCpfCnpj(String(value))) : '—'),
            },
            telefone: {
              tableFilter: FILTRO_TELEFONE,
              renderCell: (value) => (value ? formatTelefone(String(value)) : '—'),
            },
          }}
          selectable
          actions={actions}
        />
      )}
    </Stack>
  );
}
