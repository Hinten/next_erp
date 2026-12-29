import type { Firestore } from 'firebase-admin/firestore';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  MercadoLivreHttpError,
  MercadoLivreNetworkError,
  type MercadoLivreOAuthConfig,
  MercadoLivreReauthRequiredError,
  type TokenResponse,
} from '@delfrance/integrations-mercado-livre';
import type { TokenDuravel } from '@delfrance/schemas';

import {
  LOSER_REREAD_DELAY_MS,
  REFRESH_LEASE_TTL_MS,
  REFRESH_POLL_BUDGET_MS,
  REFRESH_POLL_INTERVAL_MS,
  REFRESH_SKEW_MS,
  type RefreshTurn,
  type TokenDuravelStore,
  createTokenDuravelStore,
  getOrRefreshAccessToken,
  getOrRefreshAccessTokenWithExpiry,
  tokenDuravelFromResponse,
} from './tokenStore';

const NOW = 1_000_000_000;
const HOUR = 3_600_000;
const config: MercadoLivreOAuthConfig = {
  clientId: 'c',
  clientSecret: 's',
  redirectUri: 'https://app/callback',
};

function tok(over: Partial<TokenDuravel> = {}): TokenDuravel {
  return {
    access_token: 'AT',
    refresh_token: 'RT',
    token_type: 'bearer',
    scope: '',
    expires_in: NOW + HOUR,
    user_id: null,
    expired: null,
    ...over,
  };
}

const RESP: TokenResponse = {
  access_token: 'AT2',
  token_type: 'bearer',
  expires_in: 21600,
  scope: 'offline_access read write',
  user_id: 7,
  refresh_token: 'RT2',
};

/**
 * Configurable in-memory store. `validSeq` feeds successive `loadValid` calls
 * (fast path, then the loser re-read); `latest` is what `loadLatest` returns
 * (the token whose refresh_token drives a refresh). `turns` feeds successive
 * `acquireRefresh` calls; past its end (and by default) the turn is ours.
 */
function fakeStore(opts: {
  valid?: TokenDuravel | null;
  validSeq?: (TokenDuravel | null)[];
  latest?: TokenDuravel | null;
  turns?: RefreshTurn[];
}): TokenDuravelStore & {
  persisted: TokenDuravel[];
  spent: string[];
  askedAt: number[];
  released: string[];
} {
  const persisted: TokenDuravel[] = [];
  const spent: string[] = [];
  const askedAt: number[] = [];
  const released: string[] = [];
  let i = 0;
  let turn = 0;
  return {
    persisted,
    spent,
    askedAt,
    released,
    async acquireRefresh(_owner, clock) {
      askedAt.push(clock());
      return opts.turns?.[turn++] ?? { kind: 'acquired' };
    },
    async commitRefresh(_owner, spentRefreshToken, fresh) {
      spent.push(spentRefreshToken);
      persisted.push(fresh);
      return fresh;
    },
    async releaseRefresh(owner) {
      released.push(owner);
    },
    async loadValid() {
      if (opts.validSeq) return opts.validSeq[i++] ?? null;
      return opts.valid ?? null;
    },
    async loadLatest() {
      return opts.latest ?? null;
    },
    async save(fresh) {
      persisted.push(fresh);
      return fresh;
    },
    // Not exercised here — `deleteAll` is a real-Firestore behaviour (it must
    // span both doc lineages), so it is proven in `tokenStore.firestore.test.ts`
    // and would only be mocked into agreement here.
    async deleteAll() {
      persisted.length = 0;
      return 0;
    },
    // Same: its query, its age limit and its precondition are Firestore behaviour.
    async discardRejected() {
      return false;
    },
  };
}

describe('tokenDuravelFromResponse', () => {
  it('maps a token response to an absolute ms-since-epoch expiry (−5s guard)', () => {
    expect(tokenDuravelFromResponse(RESP, NOW)).toEqual({
      access_token: 'AT2',
      refresh_token: 'RT2',
      token_type: 'bearer',
      scope: 'offline_access read write',
      expires_in: NOW + 21600 * 1000 - 5000,
      user_id: 7,
      expired: null,
    });
  });

  it('defaults scope to "" and user_id to null when ML omits them', () => {
    const t = tokenDuravelFromResponse(
      { access_token: 'A', token_type: 'bearer', expires_in: 100, refresh_token: 'R' },
      NOW,
    );
    expect(t.scope).toBe('');
    expect(t.user_id).toBeNull();
  });
});

describe('getOrRefreshAccessToken', () => {
  it('fast path: returns the newest valid token without refreshing', async () => {
    const refresh = vi.fn();
    const store = fakeStore({ valid: tok({ access_token: 'live' }) });
    const at = await getOrRefreshAccessToken(store, config, { now: NOW, refresh });
    expect(at).toBe('live');
    expect(refresh).not.toHaveBeenCalled();
  });

  it('refreshes with the latest refresh_token and persists the rotated token', async () => {
    const refresh = vi.fn(async () => RESP);
    const store = fakeStore({
      valid: null,
      latest: tok({ refresh_token: 'RT-old', expires_in: NOW - 1000 }),
    });
    const at = await getOrRefreshAccessToken(store, config, { now: NOW, refresh });
    expect(refresh).toHaveBeenCalledWith(config, 'RT-old');
    expect(at).toBe('AT2');
    expect(store.persisted).toHaveLength(1);
    expect(store.persisted[0]!.refresh_token).toBe('RT2');
    expect(store.persisted[0]!.expires_in).toBe(NOW + 21600 * 1000 - 5000);
  });

  it('does not re-POST when a concurrent refresh already made the latest token valid', async () => {
    const refresh = vi.fn();
    const store = fakeStore({
      valid: null, // fast path missed it (raced)
      latest: tok({ access_token: 'other-fresh', expires_in: NOW + HOUR }),
    });
    const at = await getOrRefreshAccessToken(store, config, { now: NOW, refresh });
    expect(refresh).not.toHaveBeenCalled();
    expect(at).toBe('other-fresh');
  });

  it('throws reauth-required when there is no credential at all', async () => {
    const store = fakeStore({ valid: null, latest: null });
    await expect(getOrRefreshAccessToken(store, config, { now: NOW })).rejects.toBeInstanceOf(
      MercadoLivreReauthRequiredError,
    );
  });

  it('"one wins": on invalid_grant (lost the single-use race) it uses the winner\'s token', async () => {
    const refresh = vi.fn(async () => {
      throw new MercadoLivreReauthRequiredError('refresh_failed', 'refresh token already used');
    });
    const store = fakeStore({
      validSeq: [null, tok({ access_token: 'winner' })], // fast path null, then winner's token
      latest: tok({ refresh_token: 'RT-used', expires_in: NOW - 1000 }),
    });
    const at = await getOrRefreshAccessToken(store, config, { now: NOW, refresh });
    expect(at).toBe('winner');
  });

  it('re-reads after a transient HTTP error and uses the winner', async () => {
    const refresh = vi.fn(async () => {
      throw new MercadoLivreHttpError('rate limited', 429, {});
    });
    const store = fakeStore({
      validSeq: [null, tok({ access_token: 'winner2' })],
      latest: tok({ expires_in: NOW - 1000 }),
    });
    const at = await getOrRefreshAccessToken(store, config, { now: NOW, refresh });
    expect(at).toBe('winner2');
  });

  it('re-raises reauth-required when the refresh failed and no winner appeared', async () => {
    const refresh = vi.fn(async () => {
      throw new MercadoLivreReauthRequiredError('refresh_failed', 'dead');
    });
    const store = fakeStore({ validSeq: [null, null], latest: tok({ expires_in: NOW - 1000 }) });
    await expect(
      // `sleep` stubbed out: the loser fallback backs off before its second
      // re-read, and this path is the one that always reaches it.
      getOrRefreshAccessToken(store, config, { now: NOW, refresh, sleep: async () => undefined }),
    ).rejects.toBeInstanceOf(MercadoLivreReauthRequiredError);
  });

  /**
   * The loser's re-read races the winner's `save()`, and loses it more often
   * than not: ML rejects our used `refresh_token` faster than it mints and
   * rotates a pair for the winner. One immediate read is therefore not enough.
   */
  describe('loser fallback backoff', () => {
    it("re-reads again after the backoff when the winner's write lands late", async () => {
      const sleep = vi.fn(async () => undefined);
      const refresh = vi.fn(async () => {
        throw new MercadoLivreReauthRequiredError('refresh_failed', 'refresh token already used');
      });
      const store = fakeStore({
        // fast path null, immediate re-read still null (write in flight), then it lands
        validSeq: [null, null, tok({ access_token: 'late-winner' })],
        latest: tok({ refresh_token: 'RT-used', expires_in: NOW - 1000 }),
      });
      const at = await getOrRefreshAccessToken(store, config, { now: NOW, refresh, sleep });
      expect(at).toBe('late-winner');
      expect(sleep).toHaveBeenCalledExactlyOnceWith(LOSER_REREAD_DELAY_MS);
    });

    it('does not wait when the immediate re-read already finds the winner', async () => {
      const sleep = vi.fn(async () => undefined);
      const refresh = vi.fn(async () => {
        throw new MercadoLivreHttpError('rate limited', 429, {});
      });
      const store = fakeStore({
        validSeq: [null, tok({ access_token: 'winner' })],
        latest: tok({ expires_in: NOW - 1000 }),
      });
      const at = await getOrRefreshAccessToken(store, config, { now: NOW, refresh, sleep });
      expect(at).toBe('winner');
      expect(sleep).not.toHaveBeenCalled();
    });

    it('re-raises the ORIGINAL error after one backoff when both re-reads are empty', async () => {
      const sleep = vi.fn(async () => undefined);
      const dead = new MercadoLivreReauthRequiredError('refresh_failed', 'dead');
      const refresh = vi.fn(async () => {
        throw dead;
      });
      const store = fakeStore({
        validSeq: [null, null, null],
        latest: tok({ expires_in: NOW - 1000 }),
      });
      await expect(
        getOrRefreshAccessToken(store, config, { now: NOW, refresh, sleep }),
      ).rejects.toBe(dead);
      expect(sleep).toHaveBeenCalledExactlyOnceWith(LOSER_REREAD_DELAY_MS);
    });
  });
});

describe('getOrRefreshAccessToken — one refresh at a time', () => {
  const EXPIRED = tok({ access_token: 'dead', refresh_token: 'RT0', expires_in: NOW - 1 });
  const held: RefreshTurn = { kind: 'held' };

  // Only the wall clock is fake, and only `pass` moves it.
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'], now: NOW });
  });
  afterEach(() => {
    vi.useRealTimers();
  });
  const pass = (ms: number) => {
    vi.setSystemTime(Date.now() + ms);
  };

  it('keeps the budget below the lease and the lease below the refresh margin', () => {
    expect(REFRESH_POLL_BUDGET_MS).toBeLessThan(REFRESH_LEASE_TTL_MS);
    expect(REFRESH_LEASE_TTL_MS).toBeLessThan(REFRESH_SKEW_MS);
  });

  it("waits for somebody else's refresh and uses its token without a POST", async () => {
    const refresh = vi.fn(async () => RESP);
    const sleep = vi.fn(async (ms: number) => pass(ms));
    const store = fakeStore({
      latest: EXPIRED,
      turns: [held, held, { kind: 'fresh', token: tok({ access_token: 'theirs' }) }],
    });

    const at = await getOrRefreshAccessToken(store, config, { now: NOW, refresh, sleep });

    expect(at).toBe('theirs');
    expect(refresh).not.toHaveBeenCalled();
    expect(sleep.mock.calls).toEqual([[REFRESH_POLL_INTERVAL_MS], [REFRESH_POLL_INTERVAL_MS]]);
    // The clock moves with the wait, so an abandoned lease is seen to expire.
    expect(store.askedAt).toEqual([
      NOW,
      NOW + REFRESH_POLL_INTERVAL_MS,
      NOW + 2 * REFRESH_POLL_INTERVAL_MS,
    ]);
  });

  it('takes the turn when the other refresh gives it back', async () => {
    const refresh = vi.fn(async () => RESP);
    const store = fakeStore({ latest: EXPIRED, turns: [held, { kind: 'acquired' }] });

    const at = await getOrRefreshAccessToken(store, config, {
      now: NOW,
      refresh,
      sleep: async () => undefined,
    });

    expect(at).toBe('AT2');
    expect(refresh).toHaveBeenCalledExactlyOnceWith(config, 'RT0');
    expect(store.spent).toEqual(['RT0']);
  });

  it('gives up as a NETWORK error, never as "reconnect the account"', async () => {
    const refresh = vi.fn(async () => RESP);
    const sleep = vi.fn(async (ms: number) => pass(ms));
    const store = fakeStore({ latest: EXPIRED, turns: Array.from({ length: 100 }, () => held) });

    await expect(
      getOrRefreshAccessToken(store, config, { now: NOW, refresh, sleep }),
    ).rejects.toBeInstanceOf(MercadoLivreNetworkError);

    expect(refresh).not.toHaveBeenCalled();
    expect(sleep).toHaveBeenCalledTimes(REFRESH_POLL_BUDGET_MS / REFRESH_POLL_INTERVAL_MS);
  });

  it('counts the time spent in Firestore, not only its own pauses', async () => {
    const fake = fakeStore({ latest: EXPIRED, turns: Array.from({ length: 100 }, () => held) });
    const store: TokenDuravelStore = {
      ...fake,
      loadValid: async () => {
        pass(6_000);
        return null;
      },
      acquireRefresh: async (...args) => {
        pass(1_000);
        return fake.acquireRefresh(...args);
      },
    };
    const sleep = vi.fn(async (ms: number) => pass(ms));

    await expect(
      getOrRefreshAccessToken(store, config, { now: NOW, sleep }),
    ).rejects.toBeInstanceOf(MercadoLivreNetworkError);

    // 1 s per look plus 250 ms per pause: the 5 s budget ends at the fifth look.
    expect(fake.askedAt.map((t) => t - NOW)).toEqual([7_000, 8_250, 9_500, 10_750, 12_000]);
  });

  describe('the lease against a slow read', () => {
    type Tx = {
      get: () => Promise<{ exists: boolean; data: () => TokenDuravel }>;
      update: ReturnType<typeof vi.fn>;
    };
    /** `attempts` > 1 replays the callback, as Firestore does after a conflict. */
    function storeOver(stored: () => TokenDuravel, readMs: number, attempts = 1) {
      const update = vi.fn();
      const tx: Tx = {
        get: async () => {
          pass(readMs);
          return { exists: true, data: stored };
        },
        update,
      };
      const db = {
        collection: () => ({ doc: () => ({}) }),
        runTransaction: async (run: (t: Tx) => Promise<unknown>) => {
          for (let i = 1; i < attempts; i += 1) await run(tx);
          return run(tx);
        },
      } as unknown as Firestore;
      return { store: createTokenDuravelStore(db, 'i1'), update };
    }

    it('respects a lease somebody took while the read was running', async () => {
      const { store, update } = storeOver(
        () => ({
          ...EXPIRED,
          refreshLeaseOwner: 'other',
          refreshLeaseExpiraEm: NOW + 6_000 + REFRESH_LEASE_TTL_MS,
        }),
        6_000,
      );

      expect(await store.acquireRefresh('me', Date.now, NOW + REFRESH_SKEW_MS)).toEqual(held);
      expect(update).not.toHaveBeenCalled();
    });

    it('issues its own lease from the attempt that commits', async () => {
      const { store, update } = storeOver(() => EXPIRED, 10_000, 2);

      const turn = await store.acquireRefresh('me', Date.now, NOW + REFRESH_SKEW_MS);

      expect(turn).toEqual({ kind: 'acquired' });
      expect(update).toHaveBeenLastCalledWith(expect.anything(), {
        refreshLeaseOwner: 'me',
        refreshLeaseExpiraEm: NOW + 20_000 + REFRESH_LEASE_TTL_MS,
      });
    });
  });

  it('gives the turn back when the refresh fails, before the loser fallback waits', async () => {
    const store = fakeStore({ latest: EXPIRED });
    const failure = new MercadoLivreReauthRequiredError('refresh_failed', 'invalid_grant');
    const sleep = vi.fn(async () => {
      expect(store.released).toHaveLength(1);
    });

    await expect(
      getOrRefreshAccessToken(store, config, {
        now: NOW,
        sleep,
        refresh: async () => {
          throw failure;
        },
      }),
    ).rejects.toBe(failure);

    expect(sleep).toHaveBeenCalledTimes(1);
    expect(store.released).toHaveLength(1);
  });

  it("a Firestore failure while giving the turn back does not hide ML's error", async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const failure = new MercadoLivreReauthRequiredError('refresh_failed', 'invalid_grant');
    const store: TokenDuravelStore = {
      ...fakeStore({ latest: EXPIRED }),
      releaseRefresh: async () => {
        throw Object.assign(new Error('unavailable'), { code: 14 });
      },
    };

    await expect(
      getOrRefreshAccessToken(store, config, {
        now: NOW,
        sleep: async () => undefined,
        refresh: async () => {
          throw failure;
        },
      }),
    ).rejects.toBe(failure);
    expect(warn).toHaveBeenCalledTimes(1);
    warn.mockRestore();
  });
});

describe('getOrRefreshAccessTokenWithExpiry', () => {
  it('projects exactly the access token and absolute expiry from a stored credential', async () => {
    const value = tok({ access_token: 'live', expires_in: NOW + HOUR });
    expect(
      await getOrRefreshAccessTokenWithExpiry(fakeStore({ valid: value }), config, {
        now: NOW,
      }),
    ).toEqual({ accessToken: 'live', expiresAt: NOW + HOUR });
  });

  it('projects the guarded absolute expiry after persisting a refresh', async () => {
    const store = fakeStore({ latest: tok({ expires_in: NOW - 1 }) });
    expect(
      await getOrRefreshAccessTokenWithExpiry(store, config, {
        now: NOW,
        refresh: async () => RESP,
      }),
    ).toEqual({ accessToken: 'AT2', expiresAt: NOW + RESP.expires_in * 1000 - 5000 });
    expect(store.persisted).toHaveLength(1);
  });

  it('projects the winning credential without retaining its refresh token', async () => {
    const winner = tok({ access_token: 'winner', expires_in: NOW + HOUR });
    const store = fakeStore({ validSeq: [null, winner], latest: tok({ expires_in: NOW - 1 }) });
    expect(
      await getOrRefreshAccessTokenWithExpiry(store, config, {
        now: NOW,
        refresh: async () => {
          throw new MercadoLivreReauthRequiredError('refresh_failed', 'already used');
        },
      }),
    ).toEqual({ accessToken: 'winner', expiresAt: NOW + HOUR });
  });
});
