import { beforeEach, afterEach, describe, expect, it, vi } from 'vitest';

const { verify, db } = vi.hoisted(() => ({ verify: vi.fn(), db: vi.fn() }));
vi.mock('google-auth-library', () => ({
  OAuth2Client: class {
    verifyIdToken = verify;
  },
}));
vi.mock('@/lib/firebase/admin', () => ({ getAdminFirestore: db, getAdminAuth: vi.fn() }));
vi.mock('@/lib/marketplace/core/mercadoLivre', () => ({ loadMercadoLivreContext: vi.fn() }));
const { POST } = await import('./route');
const audience = 'https://ml.example.invalid/api/internal/mcp/preflight';
const email = 'mcp@example.iam.gserviceaccount.com';
const identity = { email, email_verified: true, aud: audience, iss: 'https://accounts.google.com' };
const payload = {
  uid: 'operator',
  integracaoId: 'account',
  consulta: { tipo: 'guia', chartId: '501' },
};
function request(body: unknown = payload) {
  return new Request(audience, {
    method: 'POST',
    headers: { authorization: 'Bearer ' + 'x'.repeat(25) },
    body: JSON.stringify(body),
  });
}
describe('internal preflight authentication', () => {
  beforeEach(() => {
    vi.stubEnv('ERP_MCP_ENABLED', '1');
    vi.stubEnv('ERP_MCP_UID', 'operator');
    vi.stubEnv('ERP_MCP_ML_URL', audience);
    vi.stubEnv('ERP_MCP_ML_SERVICE_ACCOUNT', email);
    verify.mockResolvedValue({ getPayload: () => identity });
  });
  afterEach(() => {
    expect(db).not.toHaveBeenCalled();
    vi.resetAllMocks();
    vi.unstubAllEnvs();
  });
  it('defaults to disabled and rejects requests without a service ID token', async () => {
    expect((await POST(new Request(audience))).status).toBe(401);
    vi.stubEnv('ERP_MCP_ENABLED', undefined);
    expect((await POST(request())).status).toBe(401);
    expect(verify).not.toHaveBeenCalled();
  });
  it.each([
    { email: 'admin@example.iam.gserviceaccount.com' },
    { email_verified: false },
    { aud: 'other' },
    { iss: 'https://tokens.example.invalid' },
  ])('requires exact service identity %j', async (patch) => {
    verify.mockResolvedValue({ getPayload: () => ({ ...identity, ...patch }) });
    expect((await POST(request())).status).toBe(403);
    expect(verify).toHaveBeenCalledWith({ audience, idToken: 'x'.repeat(25) });
  });
  it('rejects a malformed or invalidly signed identity', async () => {
    verify.mockRejectedValue(new TypeError('bad token'));
    expect((await POST(request())).status).toBe(403);
  });
  it('rejects impersonation, path injection and unsupported writes before loading Firestore', async () => {
    expect((await POST(request({ ...payload, uid: 'other' }))).status).toBe(403);
    expect((await POST(request({ ...payload, integracaoId: 'a/b/c' }))).status).toBe(422);
    expect(
      (await POST(request({ ...payload, consulta: { tipo: 'delete', chartId: '501' } }))).status,
    ).toBe(422);
  });
});
