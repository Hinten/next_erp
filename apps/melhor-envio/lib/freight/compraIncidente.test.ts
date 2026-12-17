import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Firestore } from 'firebase-admin/firestore';
import {
  MelhorEnvioTimeoutError,
  type Order,
  type PedidoFreteIncidente,
} from '@delfrance/integrations-freight-br';
import { INTEGRACAO_FRETE, TIPO_INCIDENTE, TIPO_RESOLUCAO } from '@delfrance/schemas';
import { operarFreteIncidente } from './compraIncidente';
import { PrecoCarrinhoError, type Compra } from './freteIncidente';

const api = vi.hoisted(() => ({
  calculate: vi.fn(),
  addToCart: vi.fn(),
  addReverse: vi.fn(),
  removeFromCart: vi.fn(),
  getOrder: vi.fn(),
  checkout: vi.fn(),
  generate: vi.fn(),
  dace: vi.fn(),
  print: vi.fn(),
}));
vi.mock('./melhorEnvio', () => ({ loadMelhorEnvioContext: async () => ({ api }) }));

type Row = Record<string, unknown>;
const alvo = { pedidoId: 'p', incidenteId: 'i' };
const caminho = 'pedidos/p/incidentes/i';
const endereco = {
  nome: 'Ana',
  telefone: '5511987654321',
  email: 'a@example.org',
  cpf_cnpj: '11122233344',
  cep: '01234567',
  cidade: 'São Paulo',
  estado: 'SP',
  bairro: 'Centro',
  numero: '1',
  logradouro: 'Rua A',
};
const original = {
  enderecoFreteOuterReference: 'documents/clientes/c/enderecos/e',
  estado: 'entregue',
  printLabelId: 'out',
  codRastreio: 'ORIGINAL',
};
const rows = new Map<string, Row>();
const snapshot = (path: string) => ({
  data: () => structuredClone(rows.get(path)),
  updateTime: {
    version: rows.get(path)?.ultimaModificacao,
    isEqual(other: { version: unknown }) {
      return other.version === this.version;
    },
  },
  exists: rows.has(path),
  get: (key: string) => rows.get(path)?.[key],
});
const ref = (path: string) => ({ path, get: async () => snapshot(path) });
type Ref = ReturnType<typeof ref>;
const getAll = async (...refs: Ref[]) => refs.map((r) => snapshot(r.path));
const tx = {
  getAll,
  get: (r: Ref) => r.get(),
  set: (r: Ref, v: Row) => rows.set(r.path, v),
  delete: (r: Ref) => rows.delete(r.path),
  create: (r: Ref, v: Row) => {
    if (rows.has(r.path)) throw new Error('duplicate');
    rows.set(r.path, v);
  },
  update: (r: Ref, v: Row) => {
    for (const [key, value] of Object.entries(v)) {
      const parts = key.split('.');
      const leaf = parts.pop()!;
      let node = rows.get(r.path)!;
      for (const part of parts) node = node[part] as Row;
      node[leaf] = value;
    }
  },
};
const notas: { get: (k: string) => string }[] = [];
const db = {
  collection: (path: string) => ({
    doc: (id: string) => ref(path + '/' + id),
    get: async () => ({ docs: notas }),
  }),
  getAll,
  runTransaction: async (fn: (arg: typeof tx) => unknown) => fn(tx),
} as unknown as Firestore;
const chamar = (r: PedidoFreteIncidente) => operarFreteIncidente(db, r, 'operator', Date.now());
const pacote = { weight: 1, width: 15, length: 20, height: 10 };
let order: Order;
function frete() {
  return (rows.get(caminho)?.resolucao as { frete?: Row }).frete;
}
async function pedido(op: Compra['operacao'] = 'codigo'): Promise<Compra> {
  const base = { ...alvo, intFreteId: 'me', operacao: op };
  const r = await chamar({ ...base, acao: 'preparar' });
  if (r.tipo !== 'preparo') throw new Error('expected review');
  return {
    ...base,
    acao: 'comprar',
    confirmacao: op,
    versao: r.resumo.versao,
    preco: 20,
    agencia: null,
    servico: 1,
    dados: {
      itens: [{ linha: 0, quantidade: 1 }],
      volumes: [pacote],
      email: endereco.email,
      telefone: endereco.telefone,
      seguro: 25,
      chave: '',
      declaracao: op === 'reenvio',
    },
  };
}
beforeEach(() => {
  vi.resetAllMocks();
  rows.clear();
  notas.length = 0;
  rows.set('pedidos/p', {
    clientePedidoOuterRef: 'documents/clientes/c',
    freteInicial: structuredClone(original),
    itens: { a: [{ nomeDeVenda: 'Camisa', precoDeVenda: 25, quantidade: 2 }] },
  });
  rows.set(caminho, {
    tipo: TIPO_INCIDENTE.devolucao,
    resolucao: { tipo: TIPO_RESOLUCAO.etiquetaDeDevolucao },
  });
  rows.set('int_frete/me', {
    ativo: true,
    tipo: INTEGRACAO_FRETE.melhorEnvios,
    enderecoDeOrigem: { ...endereco, cep: '90123456', cidade: 'Porto Alegre', estado: 'RS' },
    filialIntegracaoFreteOuterRef: 'documents/filiais/f',
  });
  rows.set('filiais/f', { razaoSocial: 'Loja', cnpj: '12345678000100' });
  rows.set('clientes/c', endereco);
  rows.set('clientes/c/enderecos/e', endereco);
  order = {
    id: 'new',
    from: { postal_code: '01234567' },
    to: { postal_code: '90123456' },
    price: '20.00',
    service_id: 1,
    paid_at: null,
    generated_at: null,
    products: [{ name: 'Camisa', quantity: '1', unitary_value: '25.00' }],
  };
  api.calculate.mockResolvedValue([
    { id: 1, name: 'PAC', price: 20 },
    { id: 3, name: 'Outro', price: 30 },
  ]);
  api.addToCart.mockResolvedValue({ id: 'new' });
  api.addReverse.mockResolvedValue({ id: 'new' });
  api.getOrder.mockImplementation(async () => ({ ...order }));
  api.checkout.mockImplementation(async () => {
    expect(frete()?.printLabelId).toBe('new');
    order.paid_at = '2026-12-01';
  });
  api.generate.mockImplementation(async () => {
    order.generated_at = '2026-12-01';
    order.tracking = 'RET123';
  });
});
describe('incident purchases', () => {
  it('quotes and buys a partial code, keeps the original shipment, and refuses a second purchase', async () => {
    const r = await pedido();
    const result = await chamar(r);
    expect(result).toMatchObject({ codigo: 'RET123', gerado: true });
    expect(api.calculate).toHaveBeenCalledWith(
      expect.objectContaining({
        from: { postal_code: '01234567' },
        to: { postal_code: '90123456' },
      }),
    );
    expect(api.addReverse).toHaveBeenCalledWith(
      expect.objectContaining({
        from: expect.objectContaining({ name: 'Ana' }),
        to: expect.objectContaining({ name: 'Loja' }),
        new_sender_phone: '11987654321',
        package: pacote,
      }),
    );
    expect(api.addToCart).not.toHaveBeenCalled();
    expect(api.print).not.toHaveBeenCalled();
    expect(frete()).toMatchObject({
      ehReverso: true,
      codigoDevolucao: 'RET123',
      compraPendente: false,
    });
    expect(rows.get('pedidos/p')?.freteInicial).toEqual(original);
    await expect(chamar(r)).rejects.toThrow();
    await expect(chamar({ ...alvo, acao: 'imprimir' })).rejects.toThrow(/código/);
    expect(api.checkout).toHaveBeenCalledTimes(1);
  });
  it.each(['reenvio', 'devolucao'] as const)(
    'uses the correct physical sender for %s',
    async (op) => {
      if (op === 'reenvio')
        rows.set(caminho, {
          tipo: TIPO_INCIDENTE.troca,
          resolucao: { tipo: TIPO_RESOLUCAO.enviadoOutroItem },
        });
      if (op === 'reenvio') [order.from, order.to] = [order.to, order.from];
      const req = await pedido(op);
      await chamar(req);
      expect(api.addToCart).toHaveBeenCalledWith(
        expect.objectContaining({
          from: expect.objectContaining({ name: op === 'reenvio' ? 'Loja' : 'Ana' }),
          options: expect.objectContaining({ reverse: op === 'devolucao', non_commercial: true }),
        }),
      );
      expect(api.addReverse).not.toHaveBeenCalled();
      api.print.mockResolvedValue({ url: 'https://example.com/print' });
      await chamar({ ...alvo, acao: 'imprimir' });
      expect(api.print).toHaveBeenCalledWith(['new']);
    },
  );
  it('blocks wrong directions, stale addresses, excess quantities, invalid services and missing incidents', async () => {
    const req = await pedido();
    for (const patch of [
      { confirmacao: 'reenvio' as const },
      { operacao: 'reenvio' as const },
      { servico: 3 },
      { versao: 'old' },
      { dados: { ...req.dados, itens: [{ linha: 0, quantidade: 3 }] } },
    ])
      await expect(chamar({ ...req, ...patch })).rejects.toThrow();
    rows.delete(caminho);
    await expect(chamar(req)).rejects.toThrow(/não encontrado/);
    expect(api.checkout).not.toHaveBeenCalled();
  });
  it('requires actual cart price and contents before paying', async () => {
    const req = await pedido();
    order.from = { postal_code: '90123456' };
    await expect(chamar(req)).rejects.toThrow(/Origem/);
    order.from = { postal_code: '01234567', document: '12345678999' };
    await expect(chamar(req)).rejects.toThrow(/Documento/);
    order.from = { postal_code: '01234567' };
    order.price = '21';
    await expect(chamar(req)).rejects.toThrow(PrecoCarrinhoError);
    order.price = 'R$ 20';
    await expect(chamar(req)).rejects.toThrow(/ilegível/);
    order.price = '20';
    order.products = [];
    await expect(chamar(req)).rejects.toThrow(/parciais/);
    expect(api.checkout).not.toHaveBeenCalled();
    // Every refusal above came AFTER the insert: each unpaid item is dropped.
    expect(api.removeFromCart).toHaveBeenCalledTimes(5);
    expect(new Set(api.removeFromCart.mock.calls.map(([id]) => id))).toEqual(new Set(['new']));
  });
  it('refuses a cart above the confirmed price, names both prices and the insurance ME applied, and drops the unpaid item', async () => {
    const req = await pedido();
    Object.assign(order, { price: '23.50', insurance_value: '50.00' });
    const err = await chamar(req).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(PrecoCarrinhoError);
    const { message, detalhes } = err as PrecoCarrinhoError;
    expect(detalhes).toEqual({ precoCarrinho: 23.5, precoCotado: 20, seguroCarrinho: 50 });
    expect(message).toMatch(/cobra R\$\s23,50 no carrinho; a cotação confirmada era R\$\s20,00/);
    expect(message).toMatch(
      /Seguro aplicado pelo Melhor Envio: R\$\s50,00 \(informado: R\$\s25,00\)/,
    );
    expect(message).toMatch(/Nada foi pago\.$/);
    expect(api.removeFromCart).toHaveBeenCalledExactlyOnceWith('new');
    expect(api.checkout).not.toHaveBeenCalled();
    expect(frete()?.printLabelId).toBeUndefined();
  });
  it('near-miss: one cent above the ceiling is refused, and the insurance line is left out when ME kept ours', async () => {
    const req = await pedido();
    Object.assign(order, { price: 20.01, insurance_value: 25 });
    const err = await chamar(req).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(PrecoCarrinhoError);
    expect((err as Error).message).not.toMatch(/Seguro/);
    expect(api.checkout).not.toHaveBeenCalled();
  });
  it('pays a cheaper cart and records what was quoted and what is charged', async () => {
    const req = await pedido();
    api.calculate.mockResolvedValue([{ id: 1, name: 'PAC', price: '19.90' }]);
    order.price = 18.4;
    await chamar(req);
    expect(api.checkout).toHaveBeenCalledExactlyOnceWith(['new']);
    expect(frete()).toMatchObject({ custoCalculado: 19.9, custoFinal: 18.4 });
    // The binding keeps the CEILING the operator confirmed — the resume checks against it.
    expect(rows.get('etiquetasIncidentesME/new')).toMatchObject({ preco: 20 });
    expect(api.removeFromCart).not.toHaveBeenCalled();
  });
  it('refuses a re-quote above the ceiling before inserting anything', async () => {
    const req = await pedido();
    api.calculate.mockResolvedValue([{ id: 1, name: 'PAC', price: '20.01' }]);
    await expect(chamar(req)).rejects.toThrow(/preço mudou/);
    expect(api.addReverse).not.toHaveBeenCalled();
    expect(api.removeFromCart).not.toHaveBeenCalled();
  });
  it('buys at the cart price once the operator accepts it', async () => {
    const req = await pedido();
    order.price = '23.50';
    await expect(chamar(req)).rejects.toThrow(PrecoCarrinhoError);
    await chamar({ ...req, preco: 23.5 });
    expect(api.addReverse).toHaveBeenCalledTimes(2);
    expect(api.checkout).toHaveBeenCalledTimes(1);
    expect(frete()).toMatchObject({
      custoCalculado: 20,
      custoFinal: 23.5,
      codigoDevolucao: 'RET123',
    });
  });
  it('still reports the price refusal when dropping the item fails at Melhor Envio', async () => {
    const req = await pedido();
    order.price = '23.50';
    api.removeFromCart.mockRejectedValue(
      new MelhorEnvioTimeoutError('timeout', { operacao: 'removeFromCart', timeoutMs: 10_000 }),
    );
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    await expect(chamar(req)).rejects.toThrow(PrecoCarrinhoError);
    expect(warn).toHaveBeenCalledWith(
      '[frete-incidente] item não pago ficou no carrinho',
      'new',
      'timeout',
    );
    warn.mockRestore();
  });
  it('never drops the pedido’s own shipment from the cart', async () => {
    const req = await pedido();
    api.addReverse.mockResolvedValue({ id: 'out' });
    await expect(chamar(req)).rejects.toThrow(/Identificador de frete inválido/);
    expect(api.removeFromCart).not.toHaveBeenCalled();
  });
  it('blocks reuse of the original invoice and accepts a distinct valid key', async () => {
    rows.set(caminho, {
      tipo: TIPO_INCIDENTE.troca,
      resolucao: { tipo: TIPO_RESOLUCAO.enviadoOutroItem },
    });
    [order.from, order.to] = [order.to, order.from];
    const req = await pedido('reenvio');
    const chave = '35260514200166000187550010000000071000000011';
    notas.push({ get: () => chave });
    req.dados.declaracao = false;
    req.dados.chave = chave;
    await expect(chamar(req)).rejects.toThrow(/reutilize/);
    expect(api.addToCart).not.toHaveBeenCalled();
    req.dados.chave = '35260500012345678909550010000000091000000093';
    await chamar(req);
    expect(api.addToCart).toHaveBeenCalledWith(
      expect.objectContaining({
        options: expect.objectContaining({ invoice: { key: req.dados.chave } }),
      }),
    );
  });
  it('keeps the lease after a paid timeout and recovers the same order when it expires', async () => {
    const req = await pedido();
    api.checkout.mockImplementationOnce(async () => {
      order.paid_at = '2026-12-01';
      throw new MelhorEnvioTimeoutError('timeout', { operacao: 'checkout', timeoutMs: 60000 });
    });
    await expect(chamar(req)).rejects.toThrow(MelhorEnvioTimeoutError);
    const resume = { ...alvo, acao: 'retomar', confirmacao: 'codigo' } as const;
    await expect(chamar(resume)).rejects.toThrow(/andamento/);
    const claim = [...rows.entries()].find(([key]) => key.includes('/compraEtiqueta/'))![1];
    claim.leaseExpiraEmMs = Date.now() - 1;
    await chamar(resume);
    expect(api.checkout).toHaveBeenCalledTimes(1);
    expect(api.addReverse).toHaveBeenCalledTimes(1);
    expect(frete()?.codigoDevolucao).toBe('RET123');
  });
  it('fences a concurrent click and resumes generation on the same paid order', async () => {
    const req = await pedido();
    api.generate.mockImplementationOnce(async () => {
      await expect(chamar(req)).rejects.toThrow(/andamento/);
      throw new RangeError('interrupted');
    });
    await expect(chamar(req)).rejects.toThrow(/interrupted/);
    await chamar({ ...alvo, acao: 'retomar', confirmacao: 'codigo' });
    expect(api.addReverse).toHaveBeenCalledTimes(1);
    expect(api.checkout).toHaveBeenCalledTimes(1);
    expect(frete()?.codigoDevolucao).toBe('RET123');
  });
  it('uses only a delivered matching ME order for a full return', async () => {
    rows.get('pedidos/p')!.freteInicial = {
      ...original,
      externalOptionIntegracao: INTEGRACAO_FRETE.melhorEnvios,
      integracaoFreteOuterRef: 'documents/int_frete/me',
    };
    const req = await pedido();
    req.dados.itens[0]!.quantidade = 2;
    const entrega = { ...order, id: 'out', from: order.to, to: order.from };
    api.getOrder.mockResolvedValueOnce(entrega);
    await expect(chamar(req)).rejects.toThrow(/entrega/);
    expect(api.addReverse).not.toHaveBeenCalled();
    api.getOrder.mockResolvedValueOnce({ ...entrega, delivered_at: '2026-11-30' });
    order.products = [{ name: 'Camisa', quantity: 2, unitary_value: 25 }];
    await chamar(req);
    expect(api.addReverse).toHaveBeenCalledWith(expect.objectContaining({ order_id: 'out' }));
    expect(api.addReverse.mock.calls[0]?.[0]).not.toHaveProperty('from');
  });
  it('rejects a stale provider refresh if the incident changed during the fetch', async () => {
    await chamar(await pedido());
    api.getOrder.mockImplementationOnce(async () => {
      rows.get(caminho)!.ultimaModificacao = 1;
      return { ...order, tracking: 'stale' };
    });
    await expect(chamar({ ...alvo, acao: 'consultar' })).rejects.toThrow(/mudou/);
    expect(frete()?.codigoDevolucao).toBe('RET123');
  });
  it('recovers a delayed code without repeating checkout or creating a printable label', async () => {
    api.generate.mockImplementationOnce(async () => {
      order.generated_at = '2026-12-01';
    });
    await chamar(await pedido());
    expect(frete()?.codigoDevolucao).toBeFalsy();
    order.tracking = 'LATER';
    await chamar({ ...alvo, acao: 'consultar' });
    expect(frete()?.codigoDevolucao).toBe('LATER');
    expect(api.checkout).toHaveBeenCalledTimes(1);
  });
});
