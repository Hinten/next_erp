'use client';

import { useMemo } from 'react';
import Link from 'next/link';
import { Badge, Button, Group, Select, Text } from '@mantine/core';
import { PERM } from '@delfrance/auth';
import { buildQuery, orderByField } from '@delfrance/data';
import { useSnapshot } from '@delfrance/data/hooks';
import { usuarioMeta, usuarioSchema, type Usuario } from '@delfrance/schemas';
import { TableView, type FieldConfig, type VirtualColumn } from '@delfrance/ui';
import { cargoCollection } from '@/lib/data/cargoCollection';
import { usuarioCollection } from '@/lib/data/usuarioCollection';
import { getFirebaseFirestore } from '@/lib/firebase/client';
import { PermGate } from '../_components/PermGate';

function renderCollaborator(value: unknown) {
  return value === true ? 'Sim' : 'Não';
}

const fields: Record<string, FieldConfig> = {
  cargos: { hidden: true },
  ativo: {
    renderCell: (value) =>
      value === false ? (
        <Badge color="gray" variant="light">
          Inativo
        </Badge>
      ) : (
        <Badge color="green" variant="light">
          Ativo
        </Badge>
      ),
  },
  colaborador: { renderCell: renderCollaborator },
  jaFoiColaborador: { renderCell: renderCollaborator },
};

export default function UsuariosPage() {
  const db = getFirebaseFirestore();
  const cargosQuery = useMemo(
    () => buildQuery(cargoCollection.ref(db, {}), [orderByField('nome')]),
    [db],
  );
  const { data: cargos } = useSnapshot(cargosQuery);
  const columns = useMemo<VirtualColumn<Usuario>[]>(() => {
    const options = cargos?.map(({ id, data }) => ({ value: id, label: data.nome })) ?? [];
    const cargoNameById = new Map(options.map(({ value, label }) => [value, label]));
    return [
      {
        key: 'cargosExibidos',
        label: 'Cargos',
        dependsOn: ['cargos', 'isSuperUser'],
        renderCell: ({ data }) => {
          const ids = Array.isArray(data.cargos)
            ? data.cargos.filter((id) => typeof id === 'string')
            : [];
          return (
            <Group gap={4}>
              {ids.length === 0 && <Text c="dimmed">—</Text>}
              {ids.map((id) => (
                <Badge key={id} variant="light">
                  {cargoNameById.get(id) ?? id.slice(0, 6)}
                </Badge>
              ))}
              {data.isSuperUser === true && (
                <Badge color="red" variant="filled">
                  SU
                </Badge>
              )}
            </Group>
          );
        },
        filter: {
          field: 'cargos',
          kind: 'enum',
          options,
          renderFilter: ({ value, onChange }) => (
            <Select
              label="Cargos"
              placeholder="Todos os cargos"
              data={options}
              value={typeof value?.value === 'string' ? value.value : null}
              onChange={(id) => onChange(id ? { op: 'array-contains', value: id } : undefined)}
              searchable
              clearable
              nothingFoundMessage="Nenhum cargo encontrado"
              comboboxProps={{ withinPortal: false }}
            />
          ),
        },
      },
    ];
  }, [cargos]);

  return (
    <TableView
      title="Usuários"
      schema={usuarioSchema}
      collection={usuarioCollection}
      db={db}
      meta={usuarioMeta}
      fields={fields}
      virtualColumns={columns}
      rowHref={(id) => `/configuracoes/usuarios/${id}`}
      rowLinkColumn="nome"
      renderNewButton={() => (
        <PermGate
          bit={PERM.configuracoes.write}
          tooltipLabel="Sem permissão para criar usuários (requer configurações.write)."
          fallback={<Button disabled>Novo usuário</Button>}
        >
          <Button component={Link} href="/configuracoes/usuarios/novo">
            Novo usuário
          </Button>
        </PermGate>
      )}
    />
  );
}
