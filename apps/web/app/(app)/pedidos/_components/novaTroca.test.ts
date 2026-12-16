import { describe, expect, it, vi } from 'vitest';
import { ESTADO_PEDIDO } from '@delfrance/schemas';
import {
  integracaoPadraoTroca,
  carregarTroca,
  trocaAlterada,
  TrocaInvalidaError,
} from './novaTroca';

const item = {
  nomeDeVenda: 'Produto',
  quantidade: 2,
  precoDeVenda: 25,
  descontoUnitario: 3,
  sku: null,
};
const origin = {
  ehSaida: true,
  estado: ESTADO_PEDIDO.pago,
  numero: 'V1',
  clientePedidoOuterRef: 'documents/clientes/1',
  enderecoFiscalOuterRef: 'documents/clientes/1/endereco/a',
  freteInicial: {
    enderecoFreteOuterReference: 'documents/clientes/1/endereco/b',
    valorCobrado: 12,
  },
  marketplace: { tipo: 'amazon' },
  pagamentos: ['p'],
  itens: { p: [item, { ...item, quantidade: 1 }], NONE: [item] },
};

function load(...docs: (Record<string, unknown> | null)[]) {
  return carregarTroca(
    { getPedido: async (id) => docs[Number(id)] ?? null },
    docs.map((_, i) => String(i)),
  );
}

describe('Nova troca', () => {
  it('selects only an unambiguous active default', () => {
    const active = { id: 'a', data: { ativo: true, padrao: true } };
    const inactive = { id: 'b', data: { ativo: false, padrao: true } };
    const ordinary = { id: 'c', data: { ativo: true, padrao: false } };
    expect(integracaoPadraoTroca([])).toBeNull();
    expect(integracaoPadraoTroca([inactive, ordinary])).toBeNull();
    expect(integracaoPadraoTroca([inactive, ordinary, active])).toBe('documents/integracao/a');
    expect(integracaoPadraoTroca([active, { ...active, id: 'd' }])).toBeNull();
  });
  it('uses only a price list shared by all selected orders', async () => {
    const ref = 'documents/listaDePrecos/1';
    const a = { ...origin, listaDePrecosOuterRef: ref };
    const b = { ...origin, listaDePrecosOuterRef: 'listaDePrecos/1' };
    expect((await load(a)).defaults.listaDePrecosOuterRef).toBe(ref);
    expect(
      (await load(b, a, { ...origin, listaDePrecosOuterRef: '1' })).defaults.listaDePrecosOuterRef,
    ).toBe(ref);
    expect(
      (await load(a, b, { ...origin, listaDePrecosOuterRef: '11' })).defaults.listaDePrecosOuterRef,
    ).toBeNull();
    expect((await load(a, origin)).defaults.listaDePrecosOuterRef).toBeNull();
    expect((await load(origin, a)).defaults.listaDePrecosOuterRef).toBeNull();
  });
  it('preserves each line and the first fiscal address, without copying sale fields', async () => {
    const seed = await load(origin, {
      ...origin,
      numero: 'V2',
      clientePedidoOuterRef: '1',
      enderecoFiscalOuterRef: null,
    });
    expect(seed.title).toBe('Nova troca — V1, V2');
    expect(Object.keys(seed.defaults).sort()).toEqual([
      'clientePedidoOuterRef',
      'enderecoFiscalOuterRef',
      'itensDevolvidos',
      'listaDePrecosOuterRef',
    ]);
    expect(seed.defaults.clientePedidoOuterRef).toBe(origin.clientePedidoOuterRef);
    expect(seed.defaults.enderecoFiscalOuterRef).toBe(origin.enderecoFiscalOuterRef);
    for (const id of ['0', '1']) {
      expect(seed.defaults.itensDevolvidos?.[id]).toMatchObject(origin.itens);
    }
  });

  it.each([ESTADO_PEDIDO.pago, ESTADO_PEDIDO.estornadoParcialmente, ESTADO_PEDIDO.finalizado])(
    'accepts %s and falls back to shipping address',
    async (estado) => {
      const seed = await load({ ...origin, estado, enderecoFiscalOuterRef: null });
      expect(seed.defaults.enderecoFiscalOuterRef).toBe(
        origin.freteInicial.enderecoFreteOuterReference,
      );
    },
  );

  it('allows a single anonymous order only', async () => {
    const anonymous = { ...origin, clientePedidoOuterRef: null };
    expect((await load(anonymous)).defaults.clientePedidoOuterRef).toBeNull();
    await expect(load(anonymous, anonymous)).rejects.toThrow('mesmo cliente');
    await expect(load(origin, anonymous)).rejects.toThrow('mesmo cliente');
    await expect(load(origin, { ...origin, clientePedidoOuterRef: '10' })).rejects.toThrow(
      'mesmo cliente',
    );
  });

  it('rejects empty and duplicate selections before reading', async () => {
    const getPedido = vi.fn();
    for (const ids of [[], ['a', 'a'], [''], ['NONE'], ['a/b']])
      await expect(carregarTroca({ getPedido }, ids)).rejects.toThrow(TrocaInvalidaError);
    expect(getPedido).not.toHaveBeenCalled();
  });

  it('rejects the whole selection for one missing, ineligible or empty origin', async () => {
    for (const doc of [
      null,
      { ...origin, ehSaida: false },
      { ...origin, estado: ESTADO_PEDIDO.iniciado },
      { ...origin, itens: {} },
    ]) {
      await expect(load(origin, doc)).rejects.toThrow(TrocaInvalidaError);
    }
  });

  it('guards retained origins against drift without suppressing previous-return warnings', async () => {
    const seed = await load(origin, origin);
    const changed = (current: Record<string, unknown> | null) =>
      trocaAlterada(seed, {
        originIds: ['0'],
        originBaselines: new Map(current ? [['0', current]] : []),
      });
    expect(changed({ ...origin, entradasRelacionadas: ['e'] })).toBe(false);
    expect(changed(null)).toBe(true);
    expect(
      trocaAlterada(seed, {
        originIds: ['0', 'extra'],
        originBaselines: new Map([
          ['0', origin],
          ['extra', { ...origin, clientePedidoOuterRef: '10' }],
        ]),
      }),
    ).toBe(true);
    expect(changed({ ...origin, estado: ESTADO_PEDIDO.cancelado })).toBe(true);
    expect(changed({ ...origin, clientePedidoOuterRef: '10' })).toBe(true);
    expect(changed({ ...origin, integracaoPedidoOuterRef: 'documents/integracao/nova' })).toBe(
      true,
    );
    expect(changed({ ...origin, descontoTotal: 10 })).toBe(true);
    expect(changed({ ...origin, itens: { p: [item] } })).toBe(true);
  });
});
