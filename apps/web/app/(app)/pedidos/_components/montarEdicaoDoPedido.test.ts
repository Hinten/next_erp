import { describe, expect, it } from 'vitest';
import {
  PedidoConflictError,
  planejarCopiasDeEndereco,
  savePedido,
  type PedidoDataPort,
} from '@delfrance/data/pedido';
import { ESTADO_FRETE, ESTADO_PEDIDO, type Pedido } from '@delfrance/schemas';
import { montarEdicaoDoPedido } from './montarEdicaoDoPedido';

type Doc = Record<string, unknown>;

const ORIGEM = 'clientes/NAO_INFORMADO/enderecos/e1';
const COPIA = 'documents/clientes/novo/enderecos/copy';

const carregado: Doc = {
  clientePedidoOuterRef: null,
  estado: ESTADO_PEDIDO.aguardandoConfirmacaoDePagamento,
  freteInicial: {
    enderecoFreteOuterReference: `documents/${ORIGEM}`,
    estado: ESTADO_FRETE.iniciado,
    codRastreio: null,
    valorCobrado: 20,
  },
};
const freteCarregado = carregado.freteInicial as Doc;
/** The same pedido after its payment landed with the editor open. */
const pago: Doc = {
  ...carregado,
  estado: ESTADO_PEDIDO.pago,
  freteInicial: {
    ...freteCarregado,
    estado: ESTADO_FRETE.despachoAutorizado,
    codRastreio: 'BR1',
  },
};

/** Save the late cliente over `atual`, the stored pedido, seen live as `live`. */
async function salvarCliente(atual: Doc, over: { frete?: Doc; live?: Doc } = {}) {
  const docs = new Map<string, Doc>([
    ['pedidos/p1', atual],
    [ORIGEM, { cep: '01310100' }],
  ]);
  const port = {
    now: () => 1,
    async transact({ reads, apply }: Parameters<PedidoDataPort['transact']>[0]) {
      const ops = apply(new Map(reads.map((path) => [path, docs.get(path) ?? null])) as never);
      for (const op of ops as unknown as { path: string; data: Doc }[]) {
        docs.set(op.path, { ...docs.get(op.path), ...op.data });
      }
    },
  } as unknown as PedidoDataPort;
  const values = {
    ...carregado,
    clientePedidoOuterRef: 'documents/clientes/novo',
    ...(over.frete ? { freteInicial: over.frete } : {}),
  } as unknown as Pedido;
  const plan = planejarCopiasDeEndereco(values, () => 'copy');
  const edicao = montarEdicaoDoPedido({
    values,
    dirtyFields: { clientePedidoOuterRef: true, ...(over.frete ? { freteInicial: true } : {}) },
    loaded: carregado,
    live: over.live ?? atual,
    plan,
  });
  const resultado = await savePedido(port, {
    pedidoId: 'p1',
    ...edicao,
    enderecoCopyPlan: plan,
  }).then(
    () => null,
    (err: unknown) => err,
  );
  return { edicao, resultado, salvo: docs.get('pedidos/p1')! };
}

describe('montarEdicaoDoPedido — a cliente added while the pedido changed', () => {
  it('⭐ keeps the freight a payment advanced and rewrites only its address', async () => {
    const { resultado, salvo } = await salvarCliente(pago);
    expect(resultado).toBeNull();
    expect(salvo).toMatchObject({
      clientePedidoOuterRef: 'documents/clientes/novo',
      estado: ESTADO_PEDIDO.pago,
      hasUserInteraction: true,
      freteInicial: { ...(pago.freteInicial as Doc), enderecoFreteOuterReference: COPIA },
    });
  });

  it('conflicts when the change has not reached the editor yet', async () => {
    const { resultado, salvo } = await salvarCliente(pago, { live: carregado });
    expect(resultado).toBeInstanceOf(PedidoConflictError);
    expect(salvo).toBe(pago);
  });

  it('conflicts when the operator also edited the freight', async () => {
    const { edicao, resultado } = await salvarCliente(pago, {
      frete: { ...freteCarregado, valorCobrado: 30 },
    });
    expect(resultado).toBeInstanceOf(PedidoConflictError);
    expect(edicao.patch.freteInicial).toMatchObject({ valorCobrado: 30 });
  });

  it('conflicts when the stored delivery address is no longer the confirmed one', async () => {
    const outro = {
      ...carregado,
      freteInicial: {
        ...freteCarregado,
        enderecoFreteOuterReference: 'documents/clientes/NAO_INFORMADO/enderecos/e2',
      },
    };
    const { edicao, resultado, salvo } = await salvarCliente(outro);
    expect(resultado).toBeInstanceOf(PedidoConflictError);
    // Listed by the conflict dialog as a field "Salvar mesmo assim" overwrites.
    expect(edicao.patch).toHaveProperty('freteInicial');
    expect(salvo).toBe(outro);
  });
});
