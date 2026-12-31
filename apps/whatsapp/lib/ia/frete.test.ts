import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { CotacaoIndisponivelError } from '@delfrance/data/admin/atendimento-ia';
import { volumePadrao } from '@delfrance/schemas';
import { criarCotador } from './frete';

const pedido = {
  intFreteId: 'me',
  de: '04001000',
  para: '01310100',
  volume: volumePadrao(0.8, {
    dimensoes: { altura: 5, largura: 20, comprimento: 25 },
    embalagem: 'caixa',
    aviso: null,
  }),
};
const correios = { id: 1, name: 'Correios' };
const responder = (corpo: unknown, status = 200) =>
  vi.fn<typeof fetch>(
    async () => new Response(typeof corpo === 'string' ? corpo : JSON.stringify(corpo), { status }),
  );
const cotar = (fetchImpl: typeof fetch, token = async () => 'tok') =>
  criarCotador({ fetchImpl, token })(pedido);

beforeEach(() => {
  vi.stubEnv('MELHOR_ENVIO_PUBLIC_URL', 'https://me.example.com');
  vi.spyOn(console, 'error').mockImplementation(() => {});
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

it('asks for one package, with a token minted for the route', async () => {
  const fetchImpl = responder([]);
  const token = vi.fn(async () => 'tok');
  await cotar(fetchImpl, token);
  const url = 'https://me.example.com/api/internal/atendimento/cotar';
  expect(token).toHaveBeenCalledWith(url);
  const [chamada, init] = fetchImpl.mock.calls[0]!;
  expect(chamada).toBe(url);
  expect(init!.headers).toMatchObject({ Authorization: 'Bearer tok' });
  expect(JSON.parse(init!.body as string)).toEqual({
    intFreteId: 'me',
    from: { postal_code: '04001000' },
    to: { postal_code: '01310100' },
    package: { width: 20, height: 5, length: 25, weight: 0.8 },
    options: { receipt: false, own_hand: false },
  });
});

it('reads the price the store pays and the later deadline, and skips what has no price', async () => {
  const opcoes = [
    {
      id: 1,
      name: 'PAC',
      price: '30.00',
      custom_price: '25.30',
      delivery_time: 6,
      custom_delivery_time: 8,
      company: correios,
    },
    { id: 3, name: '.Package', price: 19.9, delivery_time: 4, company: { id: 2, name: 'Jadlog' } },
    { id: 4, name: 'Mini', price: '9.90', company: correios },
    { id: 2, name: 'SEDEX', error: 'Não atende o trecho', price: '1.00', company: correios },
    { id: 5, name: 'Ilegível', price: 'x', company: correios },
  ];
  expect(await cotar(responder(opcoes))).toEqual([
    { nome: 'Correios PAC', preco: 25.3, prazoDiasUteis: 8 },
    { nome: 'Jadlog Package', preco: 19.9, prazoDiasUteis: 4 },
    { nome: 'Correios Mini', preco: 9.9, prazoDiasUteis: null },
  ]);
});

it.each([
  ['a refusal', responder({ error: 'x' }, 403)],
  ['a page that is not JSON', responder('<html>')],
  ['another shape', responder({ data: [] })],
  ['a dropped connection', vi.fn(async () => Promise.reject(new TypeError('x', { cause: 'y' })))],
  ['a timeout', vi.fn(async () => Promise.reject(new DOMException('x', 'TimeoutError')))],
])('says it is unavailable on %s', (_, fetchImpl) =>
  expect(cotar(fetchImpl)).rejects.toThrow(CotacaoIndisponivelError),
);

it('says it is unavailable with no address or no identity', async () => {
  const fetchImpl = responder([]);
  await expect(cotar(fetchImpl, async () => Promise.reject(new Error('x')))).rejects.toThrow(
    CotacaoIndisponivelError,
  );
  vi.stubEnv('MELHOR_ENVIO_PUBLIC_URL', '');
  await expect(cotar(fetchImpl)).rejects.toThrow(CotacaoIndisponivelError);
  expect(fetchImpl).not.toHaveBeenCalled();
});

it('does not hide a bug of ours', async () => {
  const fetchImpl = vi.fn(async () => Promise.reject(new TypeError('x is not a function')));
  await expect(cotar(fetchImpl)).rejects.toThrow(TypeError);
});
