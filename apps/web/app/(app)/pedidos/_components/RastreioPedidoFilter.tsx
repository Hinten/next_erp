'use client';

import { IconTruck } from '@tabler/icons-react';
import { getFirebaseFirestore } from '@/lib/firebase/client';
import { PedidoBusca, type OpcaoBusca } from './PedidoBusca';
import { buscarSaidasPorRastreio } from './referenciaDevolucaoBusca';

const opcoes: readonly [OpcaoBusca<'rastreio'>] = [
  {
    value: 'rastreio',
    label: 'Rastreio',
    campo: 'Rastreio do pedido',
    placeholder: 'Código de rastreio ou ID do envio',
  },
];

interface Props {
  value: string;
  onChange: (value: string) => void;
  loading: boolean;
}

export const buscaRastreioPedido = {
  renderControl: ({ value, onChange, loading }: Props) => (
    <PedidoBusca
      nome="Rastreio do pedido"
      opcoes={opcoes}
      icone={<IconTruck size={18} aria-hidden />}
      aplicada={value ? { modo: 'rastreio', termo: value } : null}
      loading={loading}
      onBuscar={(_modo, termo) => onChange(termo)}
      onLimpar={() => onChange('')}
    />
  ),
  formatChip: (value: string) => 'Rastreio · ' + value,
  emptyMessage:
    'Nenhum pedido com este rastreio. Use o código completo e confira os filtros ativos.',
  resolveIds: (value: string) => buscarSaidasPorRastreio(getFirebaseFirestore(), value),
  toFilters: () => [],
};
