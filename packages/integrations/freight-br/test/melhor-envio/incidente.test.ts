import { expect, it, vi } from 'vitest';
import { createMelhorEnvioApi, montarReversa, pedidoFreteIncidenteSchema } from '../../src';
const dados = {
  itens: [{ linha: 0, quantidade: 1 }],
  email: 'a@example.com',
  telefone: '11999999999',
  volumes: [{ weight: 1, height: 10, length: 20, width: 15 }],
  seguro: 25,
  chave: '',
  declaracao: false,
};
const cart = {
  service: 1,
  from: { name: 'Cliente' },
  to: { name: 'Loja' },
  products: [{ name: 'Produto' }],
};
it('sends only reverse fields to the dedicated cart, and requests a PDF declaration', async () => {
  const fetchImpl = vi.fn(async (_url: RequestInfo | URL, _init?: RequestInit) =>
    Response.json({ id: 'r1', url: 'https://example.com/dace' }),
  );
  const api = createMelhorEnvioApi({
    fetchImpl,
    userAgent: 'Test',
    baseUrl: 'https://example.com',
    getAccessToken: async () => 'token',
  });
  await api.addReverse(montarReversa(cart, dados, 'original'));
  expect(fetchImpl.mock.calls[0]?.[0]).toBe('https://example.com/api/v2/me/cart/reverse');
  expect(JSON.parse(String(fetchImpl.mock.calls[0]?.[1]?.body))).toEqual({
    service: 1,
    order_id: 'original',
    insurance_value: 25,
    new_sender_mail: dados.email,
    new_sender_phone: dados.telefone,
    package: dados.volumes[0],
    options: { receipt: false, own_hand: false },
  });
  expect(montarReversa(cart, dados, null)).toMatchObject(cart);
  expect(await api.dace('r1')).toEqual({ url: 'https://example.com/dace' });
  expect(fetchImpl.mock.calls[1]?.[0]).toBe('https://example.com/api/v2/me/imprimir/dace/pdf/r1');
});
it('rejects non-Correios services, multiple boxes and caller-supplied cart payloads', () => {
  expect(() => montarReversa({ ...cart, service: 3 }, dados, null)).toThrow();
  expect(() =>
    montarReversa(cart, { ...dados, volumes: [...dados.volumes, ...dados.volumes] }, null),
  ).toThrow();
  const req = {
    pedidoId: 'p',
    incidenteId: 'i',
    acao: 'comprar',
    operacao: 'codigo',
    confirmacao: 'codigo',
    intFreteId: 'me',
    preco: 12,
    servico: 1,
    agencia: null,
    dados,
    versao: 'v',
  };
  expect(pedidoFreteIncidenteSchema.safeParse(req).success).toBe(true);
  for (const patch of [
    { cartPayload: cart },
    { printLabelId: 'other' },
    { pedidoId: 'a/b' },
    { confirmacao: null },
    { dados: { ...dados, itens: [] } },
  ])
    expect(pedidoFreteIncidenteSchema.safeParse({ ...req, ...patch }).success).toBe(false);
});
