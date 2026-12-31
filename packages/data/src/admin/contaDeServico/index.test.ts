import { expect, it, vi } from 'vitest';
import { checkServiceIdentity } from '.';

const audience = 'https://frete.example.invalid/api/internal/x';
const conta = 'loja@example.iam.gserviceaccount.com';
const outra = 'functions@example.iam.gserviceaccount.com';
const boa = {
  email: conta,
  email_verified: true,
  aud: audience,
  iss: 'https://accounts.google.com',
};

function checar(
  identidade: object | undefined | Error,
  { serviceAccounts = [conta, outra], authorization = `Bearer ${'x'.repeat(25)}` } = {},
) {
  const verifyIdToken = vi.fn(async () => {
    if (identidade instanceof Error) throw identidade;
    return { getPayload: () => identidade as typeof boa };
  });
  const request = new Request(audience, { method: 'POST', headers: { authorization } });
  return checkServiceIdentity(request, { audience, serviceAccounts, verifyIdToken });
}

it('accepts any of the accounts', async () => {
  expect(await checar(boa)).toBe(200);
  expect(await checar({ ...boa, email: outra })).toBe(200);
});

it.each([
  ['another account', { ...boa, email: 'x@example.iam.gserviceaccount.com' }],
  ['no e-mail', { ...boa, email: undefined }],
  ['an e-mail nobody verified', { ...boa, email_verified: false }],
  ['another address', { ...boa, aud: `${audience}/y` }],
  ['another issuer', { ...boa, iss: 'https://example.invalid' }],
  ['no identity', undefined],
  ['a bad signature', new TypeError('bad')],
])('refuses %s', async (_, identidade) => expect(await checar(identidade)).toBe(403));

it('is closed until it is configured, and to a request with no token', async () => {
  expect(await checar(boa, { serviceAccounts: [] })).toBe(401);
  // A person's address is not a service.
  expect(await checar(boa, { serviceAccounts: ['maria@example.invalid', ''] })).toBe(401);
  expect(await checar(boa, { authorization: 'x' })).toBe(401);
});
