'use client';

import { IconSearch } from '@tabler/icons-react';
import { getFirebaseFirestore } from '@/lib/firebase/client';
import { PedidoBusca, type OpcaoBusca } from './PedidoBusca';
import { buscarPedidosPorReferencia, buscarSaidasPorRastreio } from './referenciaDevolucaoBusca';

const prefixoBusca = 'busca:';
const opcoes: readonly [OpcaoBusca<'busca'>] = [
  {
    value: 'busca',
    label: 'Busca geral',
    campo: 'Buscar pedidos',
    descricao: 'Número do pedido, código de rastreio, ID do envio ou código da devolução',
  },
];

interface Props {
  value: string;
  onChange: (value: string) => void;
  loading: boolean;
}

export const buscaPedidoSaida = {
  renderControl: ({ value, onChange, loading }: Props) => (
    <PedidoBusca
      nome="Buscar pedidos"
      opcoes={opcoes}
      icone={<IconSearch size={18} aria-hidden />}
      aplicada={
        value
          ? {
              modo: 'busca',
              termo: value.startsWith(prefixoBusca) ? value.slice(prefixoBusca.length) : value,
            }
          : null
      }
      loading={loading}
      onBuscar={(_modo, termo) => onChange(prefixoBusca + termo)}
      onLimpar={() => onChange('')}
    />
  ),
  formatChip: (value: string) =>
    value.startsWith(prefixoBusca)
      ? 'Busca · ' + value.slice(prefixoBusca.length)
      : 'Rastreio · ' + value,
  emptyMessage: 'Nenhuma saída encontrada. Confira a busca e os filtros ativos.',
  matchLabelColumn: 'numero',
  truncatedMessage: 'Resultados parciais. Digite mais caracteres do número do pedido.',
  resolveIds: (value: string) =>
    value.startsWith(prefixoBusca)
      ? buscarPedidosPorReferencia(getFirebaseFirestore(), true, value.slice(prefixoBusca.length))
      : buscarSaidasPorRastreio(getFirebaseFirestore(), value),
  toFilters: () => [],
};
