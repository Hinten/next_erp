'use client';

import Link from 'next/link';
import { Badge, Button } from '@mantine/core';
import { PERM } from '@delfrance/auth';
import { cargoMeta, cargoSchema, decodePermissoes, type Cargo } from '@delfrance/schemas';
import { TableView, type VirtualColumn } from '@delfrance/ui';
import { cargoCollection } from '@/lib/data/cargoCollection';
import { getFirebaseFirestore } from '@/lib/firebase/client';
import { PermGate } from '../_components/PermGate';

function countBits(b: bigint): number {
  let n = 0;
  let v = b;
  while (v > 0n) {
    if (v & 1n) n++;
    v >>= 1n;
  }
  return n;
}

const columns: VirtualColumn<Cargo>[] = [
  {
    key: 'permissoesCount',
    label: 'Permissões',
    dependsOn: ['permissoes'],
    renderCell: ({ data }) => (
      <Badge variant="light">{countBits(decodePermissoes(data))} permissões</Badge>
    ),
  },
];

export default function CargosPage() {
  return (
    <TableView
      title="Cargos"
      schema={cargoSchema}
      collection={cargoCollection}
      db={getFirebaseFirestore()}
      meta={cargoMeta}
      fields={{ permissoes: { hidden: true } }}
      virtualColumns={columns}
      rowHref={(id) => `/configuracoes/cargos/${id}`}
      rowLinkColumn="nome"
      renderNewButton={() => (
        <PermGate
          bit={PERM.configuracoes.write}
          tooltipLabel="Sem permissão para criar cargos (requer configurações.write)."
          fallback={<Button disabled>Novo cargo</Button>}
        >
          <Button component={Link} href="/configuracoes/cargos/novo">
            Novo cargo
          </Button>
        </PermGate>
      )}
    />
  );
}
