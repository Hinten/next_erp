import type { Integracao, Pedido } from '@delfrance/schemas';
import { integracaoCollection } from '@/lib/data/integracaoCollection';

export type NovoPedidoDefaults = Pick<
  Pedido,
  'integracaoPedidoOuterRef' | 'operacaoPedidoOuterRef' | 'listaDePrecosOuterRef'
>;

export function novoPedidoDefaults(
  rows: readonly {
    id: string;
    data: Pick<
      Integracao,
      'padrao' | 'operacaoOuterRef' | 'operacaoDevolucaoOuterRef' | 'tabelaNormalOuterRef'
    >;
  }[],
  ehSaida: boolean,
  operacoes: readonly { ref: { path: string } }[],
): NovoPedidoDefaults {
  const padrao = rows.find(({ data }) => data.padrao);
  const operacao = ehSaida ? padrao?.data.operacaoOuterRef : padrao?.data.operacaoDevolucaoOuterRef;
  return {
    integracaoPedidoOuterRef: padrao
      ? `documents/${integracaoCollection.resolvePath({})}/${padrao.id}`
      : null,
    operacaoPedidoOuterRef:
      operacao && operacoes.some(({ ref }) => `documents/${ref.path}` === operacao)
        ? operacao
        : null,
    listaDePrecosOuterRef: padrao?.data.tabelaNormalOuterRef ?? null,
  };
}
