import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { __resetAllReadCaches } from '@delfrance/data/admin/cache';
import type { Integracao } from '@delfrance/schemas';

// Mock the seams loadMercadoLivreContext touches so we exercise the resolver
// logic only — no Firestore, no network. The admin collection handle is faked
// (doc read + parse + merge); the token store + refresh are the ones from
// `./tokenStore`, injected so no real HTTP happens.
const h = vi.hoisted(() => ({
  docRefGet: vi.fn(),
  parseRead: vi.fn(),
  merge: vi.fn(),
  createTokenDuravelStore: vi.fn(),
  discardRejected: vi.fn(),
  getCachedAccessToken: vi.fn(),
  invalidateCachedAccessToken: vi.fn(),
  exchangeCode: vi.fn(),
}));

vi.mock('@delfrance/data/admin/collections', () => ({
  integracaoCollection: {
    docRef: () => ({ get: h.docRefGet }),
    parseRead: (...args: unknown[]) => h.parseRead(...args),
    docPath: (_ctx: unknown, id: string) => `integracao/${id}`,
    merge: (...args: unknown[]) => h.merge(...args),
  },
}));

vi.mock('./tokenStore', () => ({
  createTokenDuravelStore: (...args: unknown[]) => h.createTokenDuravelStore(...args),
  tokenDuravelFromResponse: (resp: { access_token: string }, now: number) => ({
    access_token: resp.access_token,
    refresh_token: 'RT',
    token_type: 'bearer',
    scope: '',
    expires_in: now + 1000,
    user_id: null,
    expired: null,
  }),
}));

vi.mock('./accessTokenCache', () => ({
  accessTokenScope: (_db: unknown, clientId: string, id: string) => [
    'project',
    'default',
    clientId,
    id,
  ],
  getCachedAccessToken: (...args: unknown[]) => h.getCachedAccessToken(...args),
  invalidateCachedAccessToken: (...args: unknown[]) => h.invalidateCachedAccessToken(...args),
}));

vi.mock('@delfrance/integrations-mercado-livre', async (importActual) => {
  const actual = await importActual<typeof import('@delfrance/integrations-mercado-livre')>();
  return {
    ...actual,
    exchangeCode: (...args: unknown[]) => h.exchangeCode(...args),
  };
});

const {
  loadMercadoLivreContext,
  mercadoLivreAccountBag,
  mercadoLivreRedirectUri,
  MercadoLivreContaNotConfiguredError,
  MercadoLivreConfigError,
} = await import('./mercadoLivre');

const db = {} as never;

beforeEach(() => {
  vi.clearAllMocks();
  // The conta cache is module-scope and every test here uses the id `int-1`,
  // so without this the first test's absent-document entry serves the rest.
  __resetAllReadCaches();
  h.createTokenDuravelStore.mockReturnValue({
    save: vi.fn(),
    discardRejected: h.discardRejected,
  });
  h.discardRejected.mockResolvedValue(false);
  h.getCachedAccessToken.mockResolvedValue('AT');
  vi.stubEnv('MERCADO_LIVRE_CLIENT_ID', 'cid');
  vi.stubEnv('MERCADO_LIVRE_CLIENT_SECRET', 'csecret');
  vi.stubEnv('MERCADO_LIVRE_PUBLIC_URL', 'http://localhost:3006');
});

afterEach(() => {
  __resetAllReadCaches();
  vi.unstubAllEnvs();
});

describe('mercadoLivreRedirectUri', () => {
  const CAMINHO = '/api/oauth/mercado-livre/callback';

  it('builds the callback URI from MERCADO_LIVRE_PUBLIC_URL', () => {
    vi.stubEnv('MERCADO_LIVRE_PUBLIC_URL', 'https://ml.example.com');
    expect(mercadoLivreRedirectUri()).toBe(`https://ml.example.com${CAMINHO}`);
  });

  it('strips a trailing slash so the URI matches the ML registration exactly', () => {
    vi.stubEnv('MERCADO_LIVRE_PUBLIC_URL', 'https://ml.example.com/');
    expect(mercadoLivreRedirectUri()).toBe(`https://ml.example.com${CAMINHO}`);
  });

  it('falls back to localhost when the origin is unset', () => {
    vi.stubEnv('MERCADO_LIVRE_PUBLIC_URL', undefined);
    expect(mercadoLivreRedirectUri()).toBe(`http://localhost:3006${CAMINHO}`);
  });

  it.each(['', '   '])('treats a blank origin (%j) as unset', (valor) => {
    // The old `??` guarded only undefined/null, so a blank env var produced
    // `base === ''` and sent the RELATIVE "/api/oauth/..." to ML as the
    // redirect_uri — a 400 at the token step that this app could not report.
    // Same `??`-versus-empty-string hole #887 fixed for *_TASKS_REGION.
    vi.stubEnv('MERCADO_LIVRE_PUBLIC_URL', valor);
    expect(mercadoLivreRedirectUri()).toBe(`http://localhost:3006${CAMINHO}`);
  });
});

describe('mercadoLivreAccountBag', () => {
  it('carries only user_id', () => {
    const bag = mercadoLivreAccountBag({
      user_id: 42,
      // Other channel fields must not leak into the Mercado Livre account bag.
      shop_id: 99,
      tabelaNormalOuterRef: 'listaDePrecos/normal',
    } as unknown as Integracao);
    expect(bag).toEqual({ user_id: 42 });
  });

  it('passes through a null user_id when the account has none set', () => {
    const bag = mercadoLivreAccountBag({ user_id: null } as unknown as Integracao);
    expect(bag).toEqual({ user_id: null });
  });
});

describe('loadMercadoLivreContext', () => {
  it('throws ContaNotConfigured when the integração doc is missing', async () => {
    h.docRefGet.mockResolvedValue({ exists: false });
    await expect(loadMercadoLivreContext(db, 'int-1')).rejects.toBeInstanceOf(
      MercadoLivreContaNotConfiguredError,
    );
  });

  it('throws ContaNotConfigured when the doc is not a Mercado Livre tipo', async () => {
    h.docRefGet.mockResolvedValue({ exists: true, data: () => ({}) });
    h.parseRead.mockReturnValue({ tipo: 5 }); // shopee
    await expect(loadMercadoLivreContext(db, 'int-1')).rejects.toBeInstanceOf(
      MercadoLivreContaNotConfiguredError,
    );
  });

  it('throws ConfigError when the app-wide ML credentials are absent from env', async () => {
    h.docRefGet.mockResolvedValue({ exists: true, data: () => ({}) });
    h.parseRead.mockReturnValue({ tipo: 1 });
    vi.stubEnv('MERCADO_LIVRE_CLIENT_ID', '');
    await expect(loadMercadoLivreContext(db, 'int-1')).rejects.toBeInstanceOf(
      MercadoLivreConfigError,
    );
  });

  it('resolveChannelContext packs the typed account bag off the parsed conta', async () => {
    h.docRefGet.mockResolvedValue({ exists: true, data: () => ({}) });
    h.parseRead.mockReturnValue({
      tipo: 1,
      user_id: 7,
      shop_id: 123, // some other channel's field — must not leak into the bag
    });

    const ctx = await loadMercadoLivreContext(db, 'int-1');
    const channelCtx = await ctx.resolveChannelContext(1_000);

    // ⚠️ Destructured so the `toEqual` below stays EXHAUSTIVE over the data half
    // — that is what catches `shop_id` leaking into the bag. Comparing the
    // whole object would need the function listed too, and
    // `expect.any(Function)` would quietly accept a new stray field beside it.
    const { getAccessToken, invalidateAccessToken, ...dados } = channelCtx;

    expect(dados).toEqual({
      integracaoId: 'int-1',
      accessToken: 'AT',
      account: { user_id: 7 },
    });
    // The live getter checks the cache and expiry again for each operation.
    expect(await getAccessToken()).toBe('AT');
    expect(h.getCachedAccessToken).toHaveBeenCalledTimes(2);
    await invalidateAccessToken('AT');
    expect(h.invalidateCachedAccessToken).toHaveBeenCalledWith(
      ['project', 'default', 'cid', 'int-1'],
      'AT',
    );
  });

  describe('invalidateAccessToken (ML refused the token)', () => {
    const SCOPE = ['project', 'default', 'cid', 'int-1'];

    async function refusedToken() {
      h.docRefGet.mockResolvedValue({ exists: true, data: () => ({}) });
      h.parseRead.mockReturnValue({ tipo: 1, user_id: 7 });
      const ctx = await loadMercadoLivreContext(db, 'int-1');
      return ctx.resolveChannelContext(1_000);
    }

    it('discards the stored credential too, and says so without the token', async () => {
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
      h.discardRejected.mockResolvedValue(true);
      const channelCtx = await refusedToken();

      await channelCtx.invalidateAccessToken('AT-refused');

      expect(h.discardRejected).toHaveBeenCalledExactlyOnceWith('AT-refused', expect.any(Number));
      // Evicted on BOTH sides of the discard: a caller that re-read the stored
      // token in between must not keep it in memory.
      expect(h.invalidateCachedAccessToken.mock.calls).toEqual([
        [SCOPE, 'AT-refused'],
        [SCOPE, 'AT-refused'],
      ]);
      expect(warn).toHaveBeenCalledTimes(1);
      expect(warn.mock.calls[0]?.[1]).toEqual({ integracaoId: 'int-1' });
      expect(JSON.stringify(warn.mock.calls)).not.toContain('AT-refused');
      warn.mockRestore();
    });

    it('stays silent when the stored credential is no longer that token', async () => {
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
      const channelCtx = await refusedToken();

      await channelCtx.invalidateAccessToken('AT-old');

      expect(h.invalidateCachedAccessToken).toHaveBeenCalledTimes(1);
      expect(warn).not.toHaveBeenCalled();
      warn.mockRestore();
    });

    it("does not replace ML's 401 with a Firestore failure, but lets a bug through", async () => {
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
      const channelCtx = await refusedToken();

      h.discardRejected.mockRejectedValueOnce(
        Object.assign(new Error('unavailable'), { code: 14 }),
      );
      await expect(channelCtx.invalidateAccessToken('AT')).resolves.toBeUndefined();
      expect(warn).toHaveBeenCalledTimes(1);

      const bug = new TypeError('bug');
      h.discardRejected.mockRejectedValueOnce(bug);
      await expect(channelCtx.invalidateAccessToken('AT')).rejects.toBe(bug);
      warn.mockRestore();
    });
  });

  it('exchangeAndPersist denormalizes user_id onto the integração doc', async () => {
    h.docRefGet.mockResolvedValue({ exists: true, data: () => ({}) });
    h.parseRead.mockReturnValue({ tipo: 1, user_id: null });
    h.exchangeCode.mockResolvedValue({ access_token: 'AT2', user_id: 55 });

    const ctx = await loadMercadoLivreContext(db, 'int-1');
    await ctx.exchangeAndPersist('the-code');

    expect(h.merge).toHaveBeenCalledWith(db, {}, 'int-1', { user_id: 55 });
  });
});
