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

type ModoToolbar = Extract<Modo, 'busca' | 'nfe'>;

const opcoes: readonly [OpcaoBusca<ModoToolbar>, ...OpcaoBusca<ModoToolbar>[]] = [
  {
    value: 'busca',
    label: 'Busca geral',
    campo: 'Buscar entradas',
    descricao:
      'Número da entrada, pedido de origem, código de rastreio, ID do envio ou código da devolução',
  },
  {
    value: 'nfe',
    label: modos.nfe,
    campo: 'NF-e de origem',
    placeholder: 'NF-e da venda: número ou chave de 44 dígitos',
    numerico: true,
  },
];

interface Props {
  value: string;
  onChange: (value: string) => void;
  loading: boolean;
}

function ReferenciaDevolucaoFilter({ value, onChange, loading }: Props) {
  const referencia = value ? lerReferencia(value) : null;
  return (
    <PedidoBusca
      nome="Buscar entradas"
      opcoes={opcoes}
      aplicada={
        referencia
          ? { modo: referencia.modo === 'nfe' ? 'nfe' : 'busca', termo: referencia.termo }
          : null
      }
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
    return modos[modo] + (modo === 'nfe' || modo === 'pedido' ? ' de origem · ' : ' · ') + termo;
  },
  emptyMessage: 'Nenhuma devolução encontrada. Confira a busca e os filtros ativos.',
  matchLabelColumn: 'numero',
  truncatedMessage:
    'Resultados parciais. Digite mais caracteres do número da entrada ou do pedido de origem.',
  resolveIds: (value: string) => buscarDevolucoes(getFirebaseFirestore(), value),
  toFilters: () => [],
};
