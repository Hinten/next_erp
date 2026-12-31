/**
 * `createTokenDuravelStore` against a REAL Firestore (the emulator lane).
 *
 * `tokenStore.test.ts` already covers `getOrRefreshAccessToken`'s branching
 * against an in-memory `fakeStore` whose `loadValid` replays a scripted
 * `validSeq` array. That is a good test of the LOGIC — but the sequence is the
 * test telling itself what the race looked like, and the Firestore-backed store
 * that has to actually produce it (`createTokenDuravelStore`) has no test at
 * all. This file covers exactly that gap and nothing else: the store's real
 * query/write semantics, and the "one refresh at a time" turn under real
 * transactions rather than a scripted array.
 *
 * Deliberately NOT re-tested here (tokenStore.test.ts owns them, with no
 * Firestore needed): `tokenDuravelFromResponse` mapping, the fast path, the
 * no-credential throw, the two-re-read backoff call counts.
 *
 * ⚠️ `db` comes from the PRODUCTION accessor `getAdminFirestore()`, never a
 * local copy — that puts the project/database wiring itself under test. In the
 * emulator a mis-targeted database silently exists and auto-creates (unlike
 * production, where `(default)` fails every op with `5 NOT_FOUND`), so every
 * `it` below carries at least one POSITIVE existence assertion. A file made
 * only of "empty"/"not found" assertions passes identically against the wrong
 * database.
 */
import { randomUUID } from 'node:crypto';
import type { MercadoLivreOAuthConfig, TokenResponse } from '@delfrance/integrations-mercado-livre';
import { MercadoLivreReauthRequiredError } from '@delfrance/integrations-mercado-livre';
import type { TokenDuravel } from '@delfrance/schemas';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { __resetAllReadCaches } from '@delfrance/data/admin/cache';
import {
  __setAccessTokenCacheClockForTests,
  accessTokenScope,
  getCachedAccessToken,
  invalidateCachedAccessToken,
} from './accessTokenCache';

import { getAdminFirestore } from '@/lib/firebase/admin';

import {
  REFRESH_LEASE_TTL_MS,
  REFRESH_SKEW_MS,
  REJECTED_TOKEN_MIN_AGE_MS,
  createTokenDuravelStore,
  getOrRefreshAccessToken,
} from './tokenStore';

const EMULATED = Boolean(process.env.FIRESTORE_EMULATOR_HOST);

/** Fixed clock: every `now`/`expires_in` below is derived from it. */
const NOW = 1_700_000_000_000;
const CUTOFF = NOW + REFRESH_SKEW_MS;

const config: MercadoLivreOAuthConfig = {
  clientId: 'test-client',
  clientSecret: 'test-secret',
  redirectUri: 'https://example.invalid/callback',
};

function tok(over: Partial<TokenDuravel> = {}): TokenDuravel {
  return {
    access_token: 'AT',
    refresh_token: 'RT',
    token_type: 'bearer',
    scope: '',
    expires_in: NOW + 3_600_000,
    user_id: null,
    expired: null,
    ...over,
  };
}

function tokenResponse(over: Partial<TokenResponse> = {}): TokenResponse {
  return {
    access_token: 'AT-fresh',
    token_type: 'bearer',
    // 6h — comfortably above REFRESH_SKEW_MS, so the rotated token is `valid`
    // against the pre-POST cutoff the loser re-reads with.
    expires_in: 21_600,
    scope: 'offline_access read write',
    user_id: 7,
    refresh_token: 'RT-rotated',
    ...over,
  };
}

/** A fresh, never-before-used account id — perfect isolation, no teardown. */
function newIntegracaoId(): string {
  return `int${randomUUID().replace(/-/g, '')}`;
}

/**
 * The raw `integracao/{id}/tokenDuravel` collection, UNCONVERTED. Used to seed
 * shapes the strict write-parser would reject — notably the Flutter-written
 * auto-id docs and a doc missing `expires_in`. Same idea as the raw Admin-SDK
 * seeding in apps/functions' storage suite.
 */
function rawColl(integracaoId: string) {
  return getAdminFirestore().collection('integracao').doc(integracaoId).collection('tokenDuravel');
}

afterEach(() => {
  vi.useRealTimers();
  __resetAllReadCaches();
  __setAccessTokenCacheClockForTests();
});

describe.skipIf(!EMULATED)('createTokenDuravelStore (Firestore emulator)', () => {
  it('A1: successive saves collapse onto the single `current` doc', async () => {
    const integracaoId = newIntegracaoId();
    const store = createTokenDuravelStore(getAdminFirestore(), integracaoId);

    await store.save(tok({ access_token: 'AT-1', refresh_token: 'RT-1' }));
    await store.save(tok({ access_token: 'AT-2', refresh_token: 'RT-2' }));

    const snap = await rawColl(integracaoId).get();
    expect(snap.docs.map((d) => d.id)).toEqual(['current']);
    expect(snap.docs[0]?.data()).toMatchObject({ access_token: 'AT-2', refresh_token: 'RT-2' });

    // ...and the store reads back what it wrote (read-your-own-write through a
    // query, not just a doc get).
    const latest = await store.loadLatest();
    expect(latest?.access_token).toBe('AT-2');
  });

  it('A2: reads span BOTH doc lineages — a Flutter auto-id doc can outrank `current`', async () => {
    const integracaoId = newIntegracaoId();
    const store = createTokenDuravelStore(getAdminFirestore(), integracaoId);

    // This app's lineage: the fixed `current` doc.
    await store.save(tok({ access_token: 'AT-current', expires_in: NOW + 3_600_000 }));
    // The legacy Flutter app's lineage: an auto-id doc, written straight to the
    // same collection, with a LATER expiry. It must win — the reads are ordered
    // by `expires_in`, never by doc id.
    await rawColl(integracaoId).add(
      tok({ access_token: 'AT-flutter', expires_in: NOW + 7_200_000 }),
    );

    expect((await store.loadLatest())?.access_token).toBe('AT-flutter');
    expect((await store.loadValid(CUTOFF))?.access_token).toBe('AT-flutter');
  });

  it('A2b: deleteAll clears BOTH lineages, leaving no readable credential', async () => {
    const integracaoId = newIntegracaoId();
    const store = createTokenDuravelStore(getAdminFirestore(), integracaoId);

    // Exactly the A2 arrangement — the shape that makes a `current`-only delete
    // look like it worked while a legacy-shaped refresh_token from the migrated
    // corpus survives it. The risk is a STORED credential outliving the
    // disconnect, not a live app holding one — there is no dual run (root
    // `CLAUDE.md` rule 8). Cross-reference #829.
    await store.save(tok({ access_token: 'AT-current' }));
    await rawColl(integracaoId).add(tok({ access_token: 'AT-flutter-1' }));
    await rawColl(integracaoId).add(tok({ access_token: 'AT-flutter-2' }));
    // POSITIVE assertion first: prove the docs are really there, on the database
    // under test, before asserting they are gone.
    expect((await rawColl(integracaoId).get()).size).toBe(3);

    const removed = await store.deleteAll();

    expect(removed).toBe(3);
    expect((await rawColl(integracaoId).get()).empty).toBe(true);
    // The store must now read as disconnected through its own API, not just at
    // the raw collection — this is what the conta panel renders.
    expect(await store.loadLatest()).toBeNull();
    expect(await store.loadValid(CUTOFF)).toBeNull();
    await expect(getOrRefreshAccessToken(store, config, { now: NOW })).rejects.toBeInstanceOf(
      MercadoLivreReauthRequiredError,
    );
  });

  it('A2c: deleteAll on an account with no credential is a no-op, not a throw', async () => {
    // The mint flow calls this after persisting both users; a conta that was
    // never connected must not turn that into a failure.
    const integracaoId = newIntegracaoId();
    const store = createTokenDuravelStore(getAdminFirestore(), integracaoId);

    await expect(store.deleteAll()).resolves.toBe(0);
  });

  it('A2b: `loadValid` is a STRICT `>` — a token expiring exactly at the cutoff is not valid', async () => {
    const integracaoId = newIntegracaoId();
    const store = createTokenDuravelStore(getAdminFirestore(), integracaoId);

    await store.save(tok({ access_token: 'AT-boundary', expires_in: CUTOFF }));

    expect(await store.loadValid(CUTOFF)).toBeNull();
    // Positive counterpart: one millisecond past the cutoff and it IS returned,
    // which proves the null above is the boundary and not an empty collection.
    expect((await store.loadValid(CUTOFF - 1))?.access_token).toBe('AT-boundary');
  });

  it('A3: a doc MISSING `expires_in` is invisible to both reads', async () => {
    const integracaoId = newIntegracaoId();
    const store = createTokenDuravelStore(getAdminFirestore(), integracaoId);

    // Flutter serializes with `includeIfNull: false`, so an absent field is a
    // reachable production shape. Real Firestore excludes docs that lack the
    // `orderBy` field entirely; an in-memory fake that sorts on `?? 0` would
    // happily return this one.
    await rawColl(integracaoId).add({
      access_token: 'AT-no-expiry',
      refresh_token: 'RT-no-expiry',
      token_type: 'bearer',
      scope: '',
    });
    await store.save(tok({ access_token: 'AT-good' }));

    expect((await store.loadLatest())?.access_token).toBe('AT-good');
    expect((await store.loadValid(CUTOFF))?.access_token).toBe('AT-good');
  });

  it('A6: a rotated token is committed and visible to the NEXT call, which takes the fast path', async () => {
    const integracaoId = newIntegracaoId();
    const db = getAdminFirestore();
    const store = createTokenDuravelStore(db, integracaoId);

    await store.save(tok({ access_token: 'AT-stale', refresh_token: 'RT-0', expires_in: NOW - 1 }));

    const refresh = vi.fn(async () => tokenResponse());

    const first = await getOrRefreshAccessToken(store, config, { now: NOW, refresh });
    expect(first).toBe('AT-fresh');

    // A brand-new store instance, to be sure nothing is memoized in the closure.
    const second = await getOrRefreshAccessToken(
      createTokenDuravelStore(db, integracaoId),
      config,
      { now: NOW, refresh },
    );

    expect(second).toBe('AT-fresh');
    // The point: the second call did NOT refresh. That is only true if the
    // rotated token was committed AND visible to a `where`+`orderBy`+`limit`
    // query — not merely present in some in-process array.
    expect(refresh).toHaveBeenCalledTimes(1);

    const stored = await rawColl(integracaoId).doc('current').get();
    expect(stored.exists).toBe(true);
    expect(stored.data()).toMatchObject({
      access_token: 'AT-fresh',
      refresh_token: 'RT-rotated',
    });
  });

  it.each(['current', 'migrated'])(
    'A7: two concurrent refreshes of a `%s` credential — ONE request to ML, and both callers get its token',
    async (docId) => {
      const integracaoId = newIntegracaoId();
      const db = getAdminFirestore();
      await rawColl(integracaoId)
        .doc(docId)
        .set(tok({ access_token: 'AT-stale', refresh_token: 'RT-0', expires_in: NOW - 1 }));

      // What ML really did on 2026-12-25: every POST of the same refresh_token is
      // accepted, each with its own pair, and only the last pair issued works. So a
      // second POST is the bug itself, not a harmless loser.
      let releaseMl!: () => void;
      const mlAnswers = new Promise<void>((resolve) => {
        releaseMl = resolve;
      });
      let issued = 0;
      const refresh = vi.fn(async (_cfg: MercadoLivreOAuthConfig, refreshToken: string) => {
        expect(refreshToken).toBe('RT-0');
        issued += 1;
        const n = issued;
        // Both callers are here: nobody is waiting, so nobody would release ML.
        if (n === 2) releaseMl();
        await mlAnswers;
        return tokenResponse({ access_token: `AT-${n}`, refresh_token: `RT-${n}` });
      });
      // ML answers only after the OTHER caller was told to wait, so the overlap is a
      // fact of this test and not a matter of scheduling.
      const sleep = vi.fn(async () => {
        releaseMl();
        await new Promise((resolve) => setTimeout(resolve, 20));
      });
      const opts = { now: NOW, refresh, sleep };
      // `REFRESH_POLL_BUDGET_MS` counts real time, Firestore included, and the emulator
      // can hold the losing transaction for longer than that (9 s measured). The waiter
      // would then give up on its first look, before `sleep` lets ML answer. Only `Date`
      // stops: the timers, the transactions and their contention stay real.
      vi.useFakeTimers({ toFake: ['Date'] });

      const tokens = await Promise.all([
        getOrRefreshAccessToken(createTokenDuravelStore(db, integracaoId), config, opts),
        getOrRefreshAccessToken(createTokenDuravelStore(db, integracaoId), config, opts),
      ]);

      expect(sleep).toHaveBeenCalled();
      expect(refresh).toHaveBeenCalledTimes(1);
      expect(tokens).toEqual(['AT-1', 'AT-1']);
      const stored = (await rawColl(integracaoId).doc('current').get()).data();
      expect(stored).toMatchObject({ access_token: 'AT-1', refresh_token: 'RT-1' });
      // The commit is a full overwrite: no lease survives it.
      expect(stored).not.toHaveProperty('refreshLeaseOwner');
      expect(stored).not.toHaveProperty('refreshLeaseExpiraEm');
    },
  );

  describe('A11: the refresh turn', () => {
    const stale = tok({ access_token: 'AT-stale', refresh_token: 'RT-0', expires_in: NOW - 1 });

    async function comCredencial(lease: Record<string, unknown> = {}, docId = 'current') {
      const integracaoId = newIntegracaoId();
      const store = createTokenDuravelStore(getAdminFirestore(), integracaoId);
      await rawColl(integracaoId)
        .doc(docId)
        .set({ ...stale, ...lease });
      const current = async () => (await rawColl(integracaoId).doc('current').get()).data();
      return { integracaoId, store, current };
    }

    it('only one of many simultaneous callers gets it', async () => {
      const { store, current } = await comCredencial();
      const donos = ['a', 'b', 'c', 'd'];

      const turns = await Promise.all(donos.map((o) => store.acquireRefresh(o, () => NOW, CUTOFF)));

      const vencedores = donos.filter((_, i) => turns[i]?.kind === 'acquired');
      expect(vencedores).toHaveLength(1);
      expect(turns.filter((t) => t.kind === 'held')).toHaveLength(3);
      expect(await current()).toMatchObject({
        refreshLeaseOwner: vencedores[0],
        refreshLeaseExpiraEm: NOW + REFRESH_LEASE_TTL_MS,
      });
    });

    it('can be taken over exactly when the lease expires, never before', async () => {
      const { store } = await comCredencial({
        refreshLeaseOwner: 'parado',
        refreshLeaseExpiraEm: NOW + 1_000,
      });
      expect((await store.acquireRefresh('novo', () => NOW + 999, CUTOFF)).kind).toBe('held');
      expect((await store.acquireRefresh('novo', () => NOW + 1_000, CUTOFF)).kind).toBe('acquired');
    });

    it.each([
      ['no owner', { refreshLeaseOwner: null, refreshLeaseExpiraEm: NOW + 10_000 }],
      ['no expiry', { refreshLeaseOwner: 'x', refreshLeaseExpiraEm: null }],
      [
        'an expiry no holder could have written',
        { refreshLeaseOwner: 'x', refreshLeaseExpiraEm: NOW + 3_600_000 },
      ],
    ])('reads a damaged lease (%s) as no lease', async (_nome, lease) => {
      const { store } = await comCredencial(lease);
      expect((await store.acquireRefresh('novo', () => NOW, CUTOFF)).kind).toBe('acquired');
    });

    it('hands over the token a refresh has just written instead of the turn', async () => {
      const { store } = await comCredencial();
      await store.save(tok({ access_token: 'AT-new' }));
      expect(await store.acquireRefresh('novo', () => NOW, CUTOFF)).toMatchObject({
        kind: 'fresh',
        token: { access_token: 'AT-new' },
      });
    });

    describe('an account with migrated documents only', () => {
      async function soMigrados(...docs: Record<string, unknown>[]) {
        const integracaoId = newIntegracaoId();
        const store = createTokenDuravelStore(getAdminFirestore(), integracaoId);
        for (const d of docs) await rawColl(integracaoId).add(d);
        const current = async () => (await rawColl(integracaoId).doc('current').get()).data();
        return { integracaoId, store, current };
      }

      it('gives one caller the turn, with the newest credential copied to `current`', async () => {
        const older = { ...stale, refresh_token: 'RT-older', expires_in: NOW - 5_000 };
        const { integracaoId, store, current } = await soMigrados(older, stale);
        const donos = ['a', 'b', 'c', 'd'];

        const turns = await Promise.all(
          donos.map((o) => store.acquireRefresh(o, () => NOW, CUTOFF)),
        );

        const vencedores = donos.filter((_, i) => turns[i]?.kind === 'acquired');
        expect(vencedores).toHaveLength(1);
        expect(turns.filter((t) => t.kind === 'held')).toHaveLength(3);
        expect(await current()).toEqual({
          ...stale,
          refreshLeaseOwner: vencedores[0],
          refreshLeaseExpiraEm: NOW + REFRESH_LEASE_TTL_MS,
        });
        // The migrated documents stay as they were.
        expect((await rawColl(integracaoId).get()).size).toBe(3);
        expect((await store.loadLatest())?.refresh_token).toBe('RT-0');
      });

      it('still gets its turn from a shape the write schema would refuse', async () => {
        const { store, current } = await soMigrados({ ...stale, scope: null });
        expect((await store.acquireRefresh('a', () => NOW, CUTOFF)).kind).toBe('acquired');
        expect(await current()).toMatchObject({ refresh_token: 'RT-0', scope: null });
      });

      it('can try again after a failed refresh', async () => {
        const { store, current } = await soMigrados(stale);
        await store.acquireRefresh('a', () => NOW, CUTOFF);
        await store.releaseRefresh('a');
        expect(await current()).toMatchObject({ refresh_token: 'RT-0', refreshLeaseOwner: null });
        expect((await store.acquireRefresh('b', () => NOW, CUTOFF)).kind).toBe('acquired');
      });

      it('writes nothing when there is no credential at all', async () => {
        const { store, current } = await soMigrados();
        expect((await store.acquireRefresh('a', () => NOW, CUTOFF)).kind).toBe('acquired');
        expect(await current()).toBeUndefined();
      });
    });

    // A is slow, its lease runs out and B takes over: both spend RT-0 at ML.
    describe.each(['current', 'migrated'])(
      'two open requests after a takeover (`%s` credential)',
      (docId) => {
        const pairA = tok({ access_token: 'AT-A', refresh_token: 'RT-A' });
        const pairB = tok({ access_token: 'AT-B', refresh_token: 'RT-B' });

        async function takenOver() {
          const ctx = await comCredencial({}, docId);
          const later = NOW + REFRESH_LEASE_TTL_MS;
          expect((await ctx.store.acquireRefresh('A', () => NOW, CUTOFF)).kind).toBe('acquired');
          expect((await ctx.store.acquireRefresh('B', () => later, CUTOFF)).kind).toBe('acquired');
          return ctx;
        }

        it('B answers first: A cannot overwrite it, and uses it', async () => {
          const { store, current } = await takenOver();
          expect((await store.commitRefresh('B', 'RT-0', pairB, CUTOFF)).access_token).toBe('AT-B');
          expect((await store.commitRefresh('A', 'RT-0', pairA, CUTOFF)).access_token).toBe('AT-B');
          expect(await current()).toEqual(pairB);
        });

        it('A answers first: B still replaces it, because ML issued B’s pair last', async () => {
          const { store, current } = await takenOver();
          expect((await store.commitRefresh('A', 'RT-0', pairA, CUTOFF)).access_token).toBe('AT-A');
          // The turn is still B's, so nobody else starts a third request.
          expect(await current()).toMatchObject({ ...pairA, refreshLeaseOwner: 'B' });

          expect((await store.commitRefresh('B', 'RT-0', pairB, CUTOFF)).access_token).toBe('AT-B');
          expect(await current()).toEqual(pairB);
        });

        it.each(['before', 'after'])(
          'ML refuses B: A’s pair stays (B fails %s it)',
          async (when) => {
            const { store, current } = await takenOver();
            if (when === 'before') await store.releaseRefresh('B');
            await store.commitRefresh('A', 'RT-0', pairA, CUTOFF);
            if (when === 'after') await store.releaseRefresh('B');

            expect(await current()).toMatchObject({ ...pairA, refreshLeaseOwner: null });
            expect((await store.loadValid(CUTOFF))?.access_token).toBe('AT-A');
          },
        );
      },
    );

    it('a new consent wins over the refresh that was running', async () => {
      const { store, current } = await comCredencial();
      await store.acquireRefresh('A', () => NOW, CUTOFF);
      const consent = tok({ access_token: 'AT-consent', refresh_token: 'RT-consent' });
      await store.save(consent);

      const used = await store.commitRefresh('A', 'RT-0', tok({ access_token: 'AT-A' }), CUTOFF);

      expect(used.access_token).toBe('AT-consent');
      expect(await current()).toEqual(consent);
    });

    it('replaces an older `current` when the spent token came from a migrated document', async () => {
      const { integracaoId, store, current } = await comCredencial();
      await rawColl(integracaoId).add(
        tok({ access_token: 'AT-flutter', refresh_token: 'RT-flutter', expires_in: NOW + 1_000 }),
      );
      const refresh = vi.fn(async () => tokenResponse());

      expect(await getOrRefreshAccessToken(store, config, { now: NOW, refresh })).toBe('AT-fresh');

      expect(refresh).toHaveBeenCalledExactlyOnceWith(config, 'RT-flutter');
      expect(await current()).toMatchObject({ access_token: 'AT-fresh' });
    });

    it('is given back by its holder only', async () => {
      const { store, current } = await comCredencial();
      await store.acquireRefresh('dono', () => NOW, CUTOFF);

      await store.releaseRefresh('outro');
      expect((await store.acquireRefresh('novo', () => NOW, CUTOFF)).kind).toBe('held');

      await store.releaseRefresh('dono');
      expect(await current()).toMatchObject({
        refresh_token: 'RT-0',
        refreshLeaseOwner: null,
        refreshLeaseExpiraEm: null,
      });
      expect((await store.acquireRefresh('novo', () => NOW, CUTOFF)).kind).toBe('acquired');
    });
  });

  it('A8: concurrent saves do not throw — the store is deliberately precondition-free', async () => {
    const integracaoId = newIntegracaoId();
    const store = createTokenDuravelStore(getAdminFirestore(), integracaoId);

    // `save` is a bare `.set()` on a fixed doc id: no transaction, no
    // `lastUpdateTime` precondition, last writer wins. That is deliberate: it
    // stores a NEW CONSENT, and what the operator has just authorised must win
    // over whatever is there. A refresh writes through `commitRefresh`.
    await Promise.all([
      store.save(tok({ access_token: 'AT-a', refresh_token: 'RT-a' })),
      store.save(tok({ access_token: 'AT-b', refresh_token: 'RT-b' })),
    ]);

    const snap = await rawColl(integracaoId).get();
    expect(snap.docs.map((d) => d.id)).toEqual(['current']);
    expect(['AT-a', 'AT-b']).toContain(snap.docs[0]?.data().access_token);
  });

  describe('A10: a token ML refused before its expiry', () => {
    // Age is measured against the document's REAL server `updateTime`, so these
    // cases run on the wall clock instead of the fixed NOW.
    const later = () => Date.now() + REJECTED_TOKEN_MIN_AGE_MS + 5_000;
    const live = (over: Partial<TokenDuravel> = {}) =>
      tok({ access_token: 'AT-refused', expires_in: Date.now() + 6 * 3_600_000, ...over });

    it('stops being served, and the next call refreshes with its refresh_token', async () => {
      const integracaoId = newIntegracaoId();
      const store = createTokenDuravelStore(getAdminFirestore(), integracaoId);
      await store.save(live({ refresh_token: 'RT-0' }));
      const now = later();
      const refresh = vi.fn(async () => tokenResponse());
      const opts = { now, refresh };
      // The outage this fixes: by its own clock the token still looks good.
      expect(await getOrRefreshAccessToken(store, config, opts)).toBe('AT-refused');

      expect(await store.discardRejected('AT-refused', now)).toBe(true);

      expect(await getOrRefreshAccessToken(store, config, opts)).toBe('AT-fresh');
      expect(refresh).toHaveBeenCalledExactlyOnceWith(config, 'RT-0');
      expect((await rawColl(integracaoId).doc('current').get()).data()).toMatchObject({
        access_token: 'AT-fresh',
        refresh_token: 'RT-rotated',
      });
    });

    it('is left alone when a refresh already replaced it', async () => {
      const integracaoId = newIntegracaoId();
      const store = createTokenDuravelStore(getAdminFirestore(), integracaoId);
      await store.save(live({ access_token: 'AT-replacement' }));

      expect(await store.discardRejected('AT-refused', later())).toBe(false);
      expect((await store.loadValid(later()))?.access_token).toBe('AT-replacement');
    });

    it('is left alone while it is younger than the minimum age', async () => {
      const integracaoId = newIntegracaoId();
      const store = createTokenDuravelStore(getAdminFirestore(), integracaoId);
      await store.save(live());

      expect(await store.discardRejected('AT-refused', Date.now())).toBe(false);
      expect((await store.loadValid(Date.now()))?.access_token).toBe('AT-refused');
    });

    it('is discarded in the legacy lineage too, where the newest document is not `current`', async () => {
      const integracaoId = newIntegracaoId();
      const store = createTokenDuravelStore(getAdminFirestore(), integracaoId);
      const legacy = await rawColl(integracaoId).add(live({ refresh_token: 'RT-legacy' }));
      const now = later();

      expect(await store.discardRejected('AT-refused', now)).toBe(true);
      expect((await legacy.get()).data()?.expires_in).toBe(now);
      expect((await store.loadLatest())?.refresh_token).toBe('RT-legacy');
    });

    // The A2 arrangement: an older credential that still looks valid by its clock.
    it.each([
      ['`current`', 'a migrated document'],
      ['a migrated document', '`current`'],
    ])('stays the newest when it is %s and %s still looks valid', async (recusado) => {
      const integracaoId = newIntegracaoId();
      const store = createTokenDuravelStore(getAdminFirestore(), integracaoId);
      const now = later();
      const newest = live({ refresh_token: 'RT-newest' });
      const older = live({
        access_token: 'AT-older',
        refresh_token: 'RT-older',
        expires_in: now + 3_600_000,
      });
      const [current, migrated] = recusado === '`current`' ? [newest, older] : [older, newest];
      await store.save(current);
      await rawColl(integracaoId).add(migrated);

      expect(await store.discardRejected('AT-refused', now)).toBe(true);

      // The older token is not served, and its spent refresh_token is not used.
      expect(await store.loadValid(now)).toBeNull();
      const refresh = vi.fn(async () => tokenResponse());
      expect(await getOrRefreshAccessToken(store, config, { now, refresh })).toBe('AT-fresh');
      expect(refresh).toHaveBeenCalledExactlyOnceWith(config, 'RT-newest');
      expect((await store.loadLatest())?.access_token).toBe('AT-fresh');
    });

    it('many callers refused at once discard it once', async () => {
      const integracaoId = newIntegracaoId();
      const store = createTokenDuravelStore(getAdminFirestore(), integracaoId);
      await store.save(live());
      const now = later();

      const results = await Promise.all(
        Array.from({ length: 4 }, () => store.discardRejected('AT-refused', now)),
      );

      // One write at most per read of the same version; the others lose the
      // precondition or already see the discarded document. None of them throws.
      expect(results.filter(Boolean)).toHaveLength(1);
      expect(await store.loadValid(now)).toBeNull();
    });
  });

  it('A9: cached tokens follow committed reconnects and credential deletion', async () => {
    __setAccessTokenCacheClockForTests(() => NOW);
    const integracaoId = newIntegracaoId();
    const db = getAdminFirestore();
    const scope = accessTokenScope(db, config.clientId, integracaoId);
    const store = createTokenDuravelStore(db, integracaoId, {
      onCredentialsChanged: () => invalidateCachedAccessToken(scope),
    });
    const loadValid = vi.spyOn(store, 'loadValid');
    await store.save(tok({ access_token: 'before-reconnect' }));
    expect(await getCachedAccessToken(scope, store, config)).toBe('before-reconnect');
    expect(await getCachedAccessToken(scope, store, config)).toBe('before-reconnect');
    expect(loadValid).toHaveBeenCalledTimes(1);

    await store.save(tok({ access_token: 'after-reconnect' }));
    expect(await getCachedAccessToken(scope, store, config)).toBe('after-reconnect');
    expect(loadValid).toHaveBeenCalledTimes(2);
    expect((await rawColl(integracaoId).doc('current').get()).data()?.access_token).toBe(
      'after-reconnect',
    );

    expect(await store.deleteAll()).toBe(1);
    await expect(getCachedAccessToken(scope, store, config)).rejects.toBeInstanceOf(
      MercadoLivreReauthRequiredError,
    );
  });
});
