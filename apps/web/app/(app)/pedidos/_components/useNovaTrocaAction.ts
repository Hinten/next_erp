'use client';

import { useRouter } from 'next/navigation';
import type { Pedido } from '@delfrance/schemas';
import type { ActionConfig } from '@delfrance/ui';

export function useNovaTrocaAction(): ActionConfig<Pedido> {
  const router = useRouter();
  return {
    id: 'nova-troca',
    label: 'Nova troca',
    requiresSelection: true,
    run: (rows) => {
      if (!rows.length) return;
      const params = new URLSearchParams();
      for (const row of rows) params.append('trocaDe', row.id);
      router.push(`/pedidos/novo?${params}`);
    },
  };
}
