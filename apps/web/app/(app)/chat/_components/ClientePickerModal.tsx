'use client';

import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import {
  Alert,
  Loader,
  Modal,
  Select,
  Stack,
  Text,
  TextInput,
  UnstyledButton,
} from '@mantine/core';
import { useDebouncedValue } from '@mantine/hooks';
import { execute } from 'firebase/firestore/pipelines';
import { buildPipeline, PIPELINE_ID_FIELD } from '@delfrance/data/pipeline-queries';
import { formatCPF, normalizeDocumento } from '@delfrance/core/documents';
import { formatTelefone } from '@delfrance/core/phone';
import { filtrosBuscaCliente } from '@/lib/clientes/busca';
import { clienteCollection } from '@/lib/data/clienteCollection';
import { lookupByValue } from '@/lib/data/lookupByValue';
import { getFirebaseFirestore } from '@/lib/firebase/client';

const LIMITE_CLIENTES = 15;
type Modo = 'auto' | 'telefoneFim' | 'cpf';

interface ClienteHit {
  id: string;
  nome: string;
  telefone: string | null;
}

/**
 * `documents/clientes/<id>` — the value `conversa.clienteOuterRef` carries, and
 * therefore the value the inbox filter matches on.
 *
 * This replaces the old `userCliente` → `usarioOuterRef` hop. That hop is why a
 * cliente with no linked `usuarios` doc used to be unselectable — which is now
 * the NORMAL case, since a marketplace buyer never logs in and #768 stopped
 * minting a usuario per contact.
 */
function clienteOuterRefFor(clienteId: string): string {
  return `documents/clientes/${clienteId}`;
}

function buscaCliente(modo: Modo, term: string) {
  if (modo === 'cpf') {
    const cpf = normalizeDocumento(term);
    return /^\d{11}$/.test(cpf) ? { cpf } : null;
  }
  const field = modo === 'telefoneFim' ? modo : /^\+?[\d\s().-]+$/.test(term) ? 'telefone' : 'nome';
  const filters = filtrosBuscaCliente(field, term);
  return filters.length > 0 ? { filters } : null;
}

function clienteHit(id: string, nome: unknown, telefone: unknown): ClienteHit {
  return {
    id,
    nome: typeof nome === 'string' && nome.trim() ? nome : '(sem nome)',
    telefone: typeof telefone === 'string' && telefone ? telefone : null,
  };
}

async function searchClientes(
  busca: NonNullable<ReturnType<typeof buscaCliente>>,
): Promise<ClienteHit[]> {
  const db = getFirebaseFirestore();
  if (busca.cpf !== undefined) {
    // A one-shot pipeline, never a `getDocs`: on Firestore Enterprise a Listen
    // `in` walks the whole `clientes` collection whatever index exists
    // (`lib/data/lookupByValue.ts`). Its rows are raw, which keeps the legacy
    // masked spelling this lookup also accepts.
    const rows = await lookupByValue(db, {
      source: { collection: clienteCollection },
      where: { field: 'cpf_cnpj', op: 'in', value: [busca.cpf, formatCPF(busca.cpf)] },
      limit: LIMITE_CLIENTES,
    });
    return rows.map((r) => clienteHit(r.id, r.data.nome, r.data.telefone));
  }
  const snap = await execute(
    buildPipeline(db, {
      collection: clienteCollection.resolvePath({}),
      filters: busca.filters,
      orderBy: [
        { field: 'ultimaModificacao', direction: 'desc' },
        { field: '__name__', direction: 'asc' },
      ],
      select: ['nome', 'telefone'],
      limit: LIMITE_CLIENTES,
    }),
  );
  return snap.results.flatMap((row) => {
    const id = row.get(PIPELINE_ID_FIELD);
    return typeof id === 'string' ? [clienteHit(id, row.get('nome'), row.get('telefone'))] : [];
  });
}

/**
 * Cliente search modal for the inbox "Cliente" filter.
 *
 * Picking a cliente emits `documents/clientes/<id>` — the value
 * `conversa.clienteOuterRef` carries — and EVERY hit is selectable. The old
 * version resolved the cliente's linked `usuarios` doc and disabled any cliente
 * without one; after #768 that describes every marketplace buyer, who never logs
 * in and no longer gets a synthetic usuario. Disabling them hid exactly the
 * customers this filter is most useful for.
 */
export function ClientePickerModal({
  opened,
  onClose,
  onSelect,
}: {
  opened: boolean;
  onClose: () => void;
  onSelect: (clienteRef: string, nome: string) => void;
}) {
  const [term, setTerm] = useState('');
  const [modo, setModo] = useState<Modo>('auto');
  const trimmed = term.trim();
  const [debounced] = useDebouncedValue(trimmed, 300);
  const busca = opened && trimmed === debounced ? buscaCliente(modo, debounced) : null;
  const enabled = busca !== null;

  const { data, isFetching, isError } = useQuery({
    queryKey: ['clientePicker', modo, busca],
    queryFn: () => (busca === null ? Promise.resolve([]) : searchClientes(busca)),
    enabled,
    staleTime: modo === 'cpf' ? 0 : 30_000,
    gcTime: modo === 'cpf' ? 0 : 5 * 60_000,
  });

  function fechar() {
    setTerm('');
    setModo('auto');
    onClose();
  }

  return (
    <Modal opened={opened} onClose={fechar} title="Filtrar por cliente" size="md">
      <Stack gap="sm">
        <Select
          label="Buscar por"
          data={[
            { value: 'auto', label: 'Nome ou telefone' },
            { value: 'telefoneFim', label: 'Telefone termina com' },
            { value: 'cpf', label: 'CPF' },
          ]}
          allowDeselect={false}
          value={modo}
          onChange={(value) => {
            if (value === 'cpf' || modo === 'cpf') setTerm('');
            setModo(value === 'cpf' || value === 'telefoneFim' ? value : 'auto');
          }}
        />
        <TextInput
          data-autofocus
          label="Termo da busca"
          placeholder={
            modo === 'cpf'
              ? 'CPF completo'
              : modo === 'telefoneFim'
                ? 'Últimos dígitos'
                : 'Nome ou telefone…'
          }
          description={
            modo === 'cpf'
              ? 'Digite os 11 dígitos do CPF.'
              : modo === 'telefoneFim'
                ? 'Digite de 3 a 15 dígitos.'
                : 'Digite pelo menos 2 caracteres do nome ou 3 dígitos do telefone.'
          }
          value={term}
          onChange={(e) => setTerm(e.currentTarget.value)}
          onBlur={() => setTerm(trimmed)}
        />

        {enabled && isError && <Alert color="red">Não foi possível buscar clientes.</Alert>}

        {enabled && isFetching && (
          <Text c="dimmed" size="sm" ta="center">
            <Loader size="xs" /> Buscando…
          </Text>
        )}

        {enabled && !isFetching && !isError && data?.length === 0 && (
          <Text c="dimmed" size="sm" ta="center" py="sm">
            Nenhum cliente encontrado.
          </Text>
        )}

        <Stack gap={2}>
          {enabled &&
            !isError &&
            data?.map((hit) => (
              <UnstyledButton
                key={hit.id}
                onClick={() => {
                  onSelect(clienteOuterRefFor(hit.id), hit.nome);
                  fechar();
                }}
                p="xs"
                style={(theme) => ({
                  borderRadius: theme.radius.sm,
                  cursor: 'pointer',
                })}
              >
                <Text size="sm" fw={500} lineClamp={1}>
                  {hit.nome}
                </Text>
                <Text size="xs" c="dimmed">
                  {hit.telefone ? formatTelefone(hit.telefone) : 'sem telefone'}
                </Text>
              </UnstyledButton>
            ))}
        </Stack>
      </Stack>
    </Modal>
  );
}
