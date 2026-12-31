import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { MelhorEnvioReauthRequiredError } from '@delfrance/integrations-freight-br';

const h = vi.hoisted(() => ({ verifyIdToken: vi.fn(), loadCtx: vi.fn(), calculate: vi.fn() }));

vi.mock('google-auth-library', () => ({
  OAuth2Client: class {
    verifyIdToken = h.verifyIdToken;
  },
}));
vi.mock('@/lib/firebase/admin', () => ({ getAdminFirestore: () => ({}) }));
vi.mock('@/lib/freight/melhorEnvio', async (importActual) => ({
  ...(await importActual<typeof import('@/lib/freight/melhorEnvio')>()),
  loadMelhorEnvioContext: h.loadCtx,
}));

const { POST } = await import('./route');

const URL_DA_ROTA = 'https://me.example.com/api/internal/atendimento/cotar';
const CONTA = 'whatsapp@example.iam.gserviceaccount.com';
const FUNCTIONS = 'functions@example.iam.gserviceaccount.com';
const corpo = {
  intFreteId: 'int-1',
  from: { postal_code: '01001000' },
  to: { postal_code: '20040002' },
  package: { width: 20, height: 20, length: 20, weight: 1 },
};
const chamar = (body: unknown = corpo, headers = { authorization: `Bearer ${'x'.repeat(40)}` }) =>
  POST(
    // Behind the platform's proxy the request carries an internal address.
    new Request('http://0.0.0.0:8080/x', { method: 'POST', body: JSON.stringify(body), headers }),
  );
const identidade = (email: string) => ({
  getPayload: () => ({
    email,
    email_verified: true,
    aud: URL_DA_ROTA,
    iss: 'https://accounts.google.com',
  }),
});

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubEnv('MELHOR_ENVIO_PUBLIC_URL', 'https://me.example.com/');
  vi.stubEnv('ATENDIMENTO_IA_SERVICE_ACCOUNTS', `${CONTA}, ${FUNCTIONS}`);
  h.verifyIdToken.mockResolvedValue(identidade(CONTA));
  h.loadCtx.mockResolvedValue({ api: { calculate: h.calculate } });
  h.calculate.mockResolvedValue([]);
});
afterEach(() => void vi.unstubAllEnvs());

it('quotes for each configured service, with the token minted for this address', async () => {
  const opcoes = [{ id: 1, name: 'PAC', price: '25.00', company: { id: 1, name: 'Correios' } }];
  h.calculate.mockResolvedValue(opcoes);
  for (const conta of [CONTA, FUNCTIONS]) {
    h.verifyIdToken.mockResolvedValue(identidade(conta));
    const res = await chamar();
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual(opcoes);
  }
  expect(h.verifyIdToken).toHaveBeenCalledWith(expect.objectContaining({ audience: URL_DA_ROTA }));
  expect(h.loadCtx).toHaveBeenCalledWith(expect.anything(), 'int-1');
});

it('refuses everyone else before reading anything', async () => {
  h.verifyIdToken.mockResolvedValue(identidade('outra@example.iam.gserviceaccount.com'));
  expect((await chamar()).status).toBe(403);
  expect((await chamar(corpo, { authorization: '' })).status).toBe(401);
  expect(h.loadCtx).not.toHaveBeenCalled();
});

it.each(['MELHOR_ENVIO_PUBLIC_URL', 'ATENDIMENTO_IA_SERVICE_ACCOUNTS'])(
  'is closed while %s is not set',
  async (variavel) => {
    vi.stubEnv(variavel, '');
    expect((await chamar()).status).toBe(401);
    expect(h.verifyIdToken).not.toHaveBeenCalled();
  },
);

it('answers a bad body and a dead account as calculate does', async () => {
  expect((await chamar({ ...corpo, intFreteId: 'a/b/c' })).status).toBe(400);
  h.calculate.mockRejectedValue(new MelhorEnvioReauthRequiredError('no_token', 'x'));
  expect((await chamar()).status).toBe(409);
});
