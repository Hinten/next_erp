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
  NativeSelect,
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
import { buscarIds } from './_lib/buscarIds';
import {
  colunaDocumento,
  filtroDocumentoIndexado,
  identificarBusca,
  filtroDocumento,
  lerBusca,
  type ModoBusca,
} from './_lib/buscaCliente';
import { ENDERECO_SEARCH_LIMIT } from './_lib/buscaPorEndereco';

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
  const [term, setTerm] = useSearchTermParam();
  const [draft, setDraft] = useState(() => lerBusca(term));
  const { input, modo } = draft;
  const committed = lerBusca(term);
  const busca = identificarBusca(committed.input, committed.modo, canReadOrders);
  const searching = busca.value.length > 0;
  const blocked = !canReadOrders && (busca.tipo === 'Pedido' || busca.tipo === 'Rastreio');
  const search = useQuery({
    queryKey: ['clientes', 'busca', busca],
    queryFn: () => buscarIds(db, busca),
    enabled: searching && !blocked,
  });
  const matchedIds = blocked ? NO_IDS : (search.data ?? NO_IDS);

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
  const showTable = !searching || (search.isSuccess && matchedIds.length > 0);

  function runSearch() {
    setTerm((modo === 'Inteligente' ? '' : modo + ':') + input.trim());
  }

  function clearSearch() {
    setDraft(lerBusca(''));
    setTerm('');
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
        <NativeSelect
          label="Modo de busca"
          data={['Inteligente', 'Endereço', 'Rastreio']}
          value={modo}
          onChange={(e) => setDraft({ input, modo: e.currentTarget.value as ModoBusca })}
        />
        <TextInput
          label="Buscar cliente"
          placeholder={
            modo === 'Endereço'
              ? 'Logradouro, bairro, cidade ou CEP'
              : modo === 'Rastreio'
                ? 'Código de envio ou devolução'
                : 'Endereço, CPF/CNPJ, e-mail, pedido ou rastreio'
          }
          value={input}
          onChange={(e) => setDraft({ modo, input: e.currentTarget.value })}
          onKeyDown={(e) => {
            if (e.key === 'Enter') runSearch();
          }}
          rightSection={
            input ? <CloseButton aria-label="Limpar busca" onClick={clearSearch} /> : undefined
          }
          style={{ flex: 1, maxWidth: 500 }}
        />
        <Button onClick={runSearch} disabled={!input.trim()}>
          Buscar
        </Button>
        {searching && (
          <Button variant="default" onClick={clearSearch}>
            Limpar
          </Button>
        )}
      </Group>

      {input.trim() && (
        <Text size="sm" c="dimmed" aria-live="polite">
          Buscar por {identificarBusca(input, modo, canReadOrders).tipo}
        </Text>
      )}
      {blocked && (
        <Alert color="yellow">
          Para buscar por pedido ou rastreio, é necessário ter permissão para ler pedidos.
        </Alert>
      )}
      {searching && !blocked && search.isLoading && (
        <Group gap="xs">
          <Loader size="sm" />
          <Text size="sm" c="dimmed">
            Buscando clientes…
          </Text>
        </Group>
      )}

      {!blocked && search.isError && (
        <Alert color="red" title="Erro na busca">
          {search.error instanceof Error ? search.error.message : 'Falha ao buscar clientes.'}
        </Alert>
      )}

      {searching && !blocked && search.isSuccess && matchedIds.length === 0 && (
        <Alert color="gray" title="Nenhum resultado">
          {busca.tipo === 'Endereço'
            ? 'Nenhum cliente encontrado para este endereço.'
            : 'Nenhum cliente encontrado.'}
        </Alert>
      )}

      {searching && matchedIds.length >= ENDERECO_SEARCH_LIMIT && (
        <Alert color="yellow">Exibindo os primeiros {ENDERECO_SEARCH_LIMIT} clientes.</Alert>
      )}

      {showTable && (
        <TableView<typeof clienteSchema>
          key={queryOverride ? 'local' : 'indexed'}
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
              tableFilter: colunaDocumento,
              textFilter: {
                smart: queryOverride ? filtroDocumento : filtroDocumentoIndexado,
                isValid: (term) => term.trim().length > 0,
                description: 'CPF ou CNPJ completo usa igualdade. Parte do documento usa Contém.',
              },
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
