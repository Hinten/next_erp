import { listaDePrecosCollection } from '@/lib/data/listaDePrecosCollection';
import { integracaoCollection } from '@/lib/data/integracaoCollection';
import { operacaoCollection } from '@/lib/data/operacaoCollection';
import { idFromRefOrNull, type Pedido } from '@delfrance/schemas';
import {
  remotelyChangedFields,
  type DevolucaoSavePrepared,
  type PedidoDevolucaoDataPort,
} from '@delfrance/data/pedido';
import {
  buildItensDevolvidos,
  clonePedidoItems,
  isReturnableOrigin,
  NONE_KEY,
} from './tabs/devolucaoForm';

export class TrocaInvalidaError extends Error {}

function sharedRef(refs: unknown[], path: string) {
  const id = idFromRefOrNull(refs[0]);
  return id && refs.every((ref) => idFromRefOrNull(ref) === id) ? `documents/${path}/${id}` : null;
}

function clientesIncompativeis(refs: unknown[]) {
  const first = idFromRefOrNull(refs[0]);
  return refs.length > 1 && (!first || refs.some((ref) => idFromRefOrNull(ref) !== first));
}

export async function carregarTroca(
  port: Pick<PedidoDevolucaoDataPort, 'getPedido'>,
  ids: string[],
) {
  if (
    !ids.length ||
    ids.some(
      (id) =>
        !id.trim() || id.includes('/') || id === NONE_KEY || Object.hasOwn(Object.prototype, id),
    ) ||
    new Set(ids).size !== ids.length
  ) {
    throw new TrocaInvalidaError('Selecione pedidos válidos e sem repetição.');
  }
  // getPedido reads through the pedido converter, unlike projected TableView rows.
  const origins = await Promise.all(
    ids.map(async (id) => {
      const pedido = (await port.getPedido(id)) as Pedido | null;
      if (!pedido) throw new TrocaInvalidaError(`Pedido ${id} não encontrado. Confira a seleção.`);
      const label = pedido.numero ?? id;
      if (!isReturnableOrigin(pedido, id, new Set())) {
        throw new TrocaInvalidaError(
          `Pedido ${label} não permite troca. Selecione saídas pagas, estornadas parcialmente ou finalizadas.`,
        );
      }
      const rows = clonePedidoItems(pedido, id);
      if (!rows.some((row) => row.quantidade > 0))
        throw new TrocaInvalidaError(`Pedido ${label} sem itens para devolver. Confira a seleção.`);
      return { id, pedido, label, rows };
    }),
  );
  const first = origins[0]!.pedido;
  const cliente = first.clientePedidoOuterRef;
  if (clientesIncompativeis(origins.map(({ pedido }) => pedido.clientePedidoOuterRef))) {
    throw new TrocaInvalidaError(
      'Selecione pedidos do mesmo cliente. Para pedidos sem cliente, faça uma troca por vez.',
    );
  }
  return {
    title: `Nova troca — ${origins.map((o) => o.label).join(', ')}`,
    originals: new Map(origins.map((o) => [o.id, o.pedido])),
    defaults: {
      listaDePrecosOuterRef: sharedRef(
        origins.map(({ pedido }) => pedido.listaDePrecosOuterRef),
        listaDePrecosCollection.resolvePath({}),
      ),
      integracaoPedidoOuterRef: sharedRef(
        origins.map(({ pedido }) => pedido.integracaoPedidoOuterRef),
        integracaoCollection.resolvePath({}),
      ),
      operacaoPedidoOuterRef: sharedRef(
        origins.map(({ pedido }) => pedido.operacaoPedidoOuterRef),
        operacaoCollection.resolvePath({}),
      ),
      clientePedidoOuterRef: cliente,
      enderecoFiscalOuterRef: cliente
        ? (first.enderecoFiscalOuterRef ?? first.freteInicial?.enderecoFreteOuterReference ?? null)
        : null,
      itensDevolvidos: buildItensDevolvidos(origins.flatMap((o) => o.rows)),
    },
  };
}

export type NovaTrocaSeed = Awaited<ReturnType<typeof carregarTroca>>;

// Compare only origins still in the form. The save transaction takes over from
// these fresh baselines, including changes while the dialogs are open.
export function trocaAlterada(
  seed: NovaTrocaSeed,
  prepared: Pick<DevolucaoSavePrepared, 'originIds' | 'originBaselines'>,
) {
  // The operator can add more origins from the Devolução tab.
  if (
    clientesIncompativeis(
      prepared.originIds.map((id) => prepared.originBaselines.get(id)?.clientePedidoOuterRef),
    )
  )
    return true;
  return prepared.originIds.some((id) => {
    const current = prepared.originBaselines.get(id);
    const original = seed.originals.get(id);
    if (!current || !isReturnableOrigin(current as Pedido, id, new Set())) return true;
    return (
      original &&
      remotelyChangedFields(original, current).some((field) =>
        [
          'ehSaida',
          'estado',
          'itens',
          'integracaoPedidoOuterRef',
          'operacaoPedidoOuterRef',
          'descontoTotal',
          'listaDePrecosOuterRef',
          'clientePedidoOuterRef',
          'enderecoFiscalOuterRef',
          'freteInicial',
        ].includes(field),
      )
    );
  });
}
