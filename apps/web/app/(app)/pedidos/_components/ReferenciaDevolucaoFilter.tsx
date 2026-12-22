'use client';

import { getFirebaseFirestore } from '@/lib/firebase/client';
import { PedidoBusca, type OpcaoBusca } from './PedidoBusca';
import {
  buscarDevolucoes,
  erroReferencia,
  lerReferencia,
  modos,
  type Modo,
} from './referenciaDevolucaoBusca';

const opcoes: readonly [OpcaoBusca<Modo>, ...OpcaoBusca<Modo>[]] = [
  {
    value: 'pedido',
    label: modos.pedido,
    campo: 'Pedido de origem',
    placeholder: 'Pedido da venda: VEN-42 ou ID do marketplace',
  },
  {
    value: 'nfe',
    label: modos.nfe,
    campo: 'NF-e de origem',
    placeholder: 'NF-e da venda: número ou chave de 44 dígitos',
    numerico: true,
  },
  {
    value: 'transporte',
    label: modos.transporte,
    campo: 'Rastreio da venda ou da devolução',
    placeholder: 'Rastreio ou ID do envio, da venda ou da devolução',
  },
];

interface Props {
  value: string;
  onChange: (value: string) => void;
  loading: boolean;
}

function ReferenciaDevolucaoFilter({ value, onChange, loading }: Props) {
  return (
    <PedidoBusca
      nome="Referência da devolução"
      opcoes={opcoes}
      aplicada={value ? lerReferencia(value) : null}
      loading={loading}
      validar={erroReferencia}
      onBuscar={(modo, termo) => onChange(modo + ':' + termo)}
      onLimpar={() => onChange('')}
    />
  );
}

export const buscaReferenciaDevolucao = {
  renderControl: (props: Props) => <ReferenciaDevolucaoFilter {...props} />,
  formatChip: (value: string) => {
    const { modo, termo } = lerReferencia(value);
    // A tracking code can belong to the sale or to the return itself.
    return modos[modo] + (modo === 'transporte' ? ' · ' : ' de origem · ') + termo;
  },
  emptyMessage: 'Nenhuma devolução encontrada. Confira a busca e os filtros ativos.',
  resolveIds: (value: string) => buscarDevolucoes(getFirebaseFirestore(), value),
  toFilters: () => [],
};
