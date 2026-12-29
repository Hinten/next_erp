/**
 * Firestore-backed Mercado Livre token store over the admin-only
 * `integracao/{integracaoId}/tokenDuravel` collection — the OLD Flutter wire
 * shape (#287: the migrated corpus stores the credential this way, on the same
 * ML application).
 *
 * ## Concurrency: one refresh at a time
 * ML refresh tokens are **single-use and rotate** on every refresh. This store used
 * to rely on that alone: two refreshes racing on the same `refresh_token` could not
 * both succeed, because ML would reject the second with `invalid_grant`. It does
 * not always. On 2026-12-25 two scheduled functions refreshed in the same second,
 * ML answered BOTH with a new pair, only the later pair worked, and the dead one
 * was saved last.
 *
 * So the refresh now runs under a **lease** stored on the `current` document (ADR
 * 0011, addendum of 2026-10: a lease is allowed around a non-idempotent external
 * act). An account that has only migrated documents gets its `current` from the first
 * caller that takes the turn. `getOrRefreshAccessToken` layers:
 *  - a **fast path** returning the newest still-valid token with no refresh;
 *  - **`acquireRefresh`**: one caller gets the turn; the others wait for its result
 *    (`REFRESH_POLL_BUDGET_MS`) and use it;
 *  - a **re-check** of the newest token once the turn is ours;
 *  - **`commitRefresh`**: the pair of the LATEST turn wins. A caller whose lease
 *    ran out and was taken over writes its pair only while nobody has replaced the
 *    `refresh_token` it spent, and leaves the new holder's lease in place, so that
 *    holder's own answer still overwrites it;
 *  - a **loser fallback**, kept for that same late caller: if our POST loses the race (`invalid_grant` / HTTP
 *    error), re-read the newest valid token the winner just wrote and use it —
 *    **twice**, the second time after `LOSER_REREAD_DELAY_MS`. The loser learns
 *    it lost *before* the winner finishes (rejecting a used token is cheaper for
 *    ML than minting and rotating a pair), so a single immediate re-read often
 *    beats the winner's `save()` and surfaces a spurious re-consent prompt.
 *
 * The OAuth refresh itself is deliberately **NOT** inside a Firestore transaction:
 * `runTransaction` retries its callback on contention, which would re-fire the
 * non-idempotent single-use refresh. The transactions here only take the turn,
 * write the result and give the turn back.
 *
 * ## A stored token can be dead before its clock says so
 * `expires_in` is only what ML promised when it issued the token. ML can refuse
 * the token earlier, and then the fast path would serve it to every caller until
 * that clock runs out (almost six hours on 2026-12-25). `discardRejected` is the
 * way out: a refused token is marked as expired, so the next call refreshes.
 *
 * Reads always take the newest token by `expires_in`, spanning both the
 * Flutter-written docs and this app's `current` doc, so migrated legacy rows and current credentials resolve through one query.
 */
import { randomUUID } from 'node:crypto';
import type { Firestore } from 'firebase-admin/firestore';
import { tokenDuravelCollection } from '@delfrance/data/admin/collections';
import {
  isFailedPrecondition,
  isGrpcStatusError,
  isNotFound,
} from '@delfrance/data/admin/grpcErrors';
import { TOKEN_DURAVEL_DOC_ID_ATUAL, type TokenDuravel } from '@delfrance/schemas';
import {
  MercadoLivreHttpError,
  MercadoLivreNetworkError,
  type MercadoLivreOAuthConfig,
  MercadoLivreReauthRequiredError,
  type TokenResponse,
  refreshAccessToken,
} from '@delfrance/integrations-mercado-livre';

/**
 * Fixed doc id for THIS app's `tokenDuravel` writes. Flutter uses auto-ids, so a
 * stable id never collides; reads never key by id (they sort by `expires_in`),
 * so co-existing lineages are fine. Shared through `@delfrance/schemas` because
 * the post-cutover history prune (#2248) must always keep this document.
 */
const CURRENT_DOC_ID = TOKEN_DURAVEL_DOC_ID_ATUAL;

/** Refresh a token this close to (or past) its expiry, never mid-flight. */
export const REFRESH_SKEW_MS = 60_000;

/**
 * Wait between the loser fallback's two re-reads — long enough for the winner's
 * `save()` to commit. 250 ms is the old app's own value: its abandoned
 * (commented-out) transactional refresh waited exactly that before re-reading.
 *
 * ⚠️ Widening `REFRESH_SKEW_MS` is NOT an alternative to this — the window being
 * covered is the ML round-trip plus one Firestore write, not the expiry threshold.
 */
export const LOSER_REREAD_DELAY_MS = 250;

/**
 * How long a refresh turn counts before another caller may take it over.
 *
 * `REFRESH_POLL_BUDGET_MS` < this < `REFRESH_SKEW_MS`: a caller that waited its
 * whole budget never steals a live turn, and a crashed holder is replaced while the
 * old access token still has some life left. A holder that is merely slow can be
 * replaced too, and then two requests are open at once: `commitRefresh` settles which
 * pair stays. The slow request is deliberately not aborted. ML may already have
 * issued its pair, and if ML then refuses the second use of the same `refresh_token`,
 * that pair is the only one that works.
 */
export const REFRESH_LEASE_TTL_MS = 30_000;

/** Clock difference tolerated between instances when judging a stored lease. */
const REFRESH_LEASE_CLOCK_SLACK_MS = 5_000;

/** Pause between two looks at a refresh somebody else is running. */
export const REFRESH_POLL_INTERVAL_MS = 250;

/**
 * Total wait for somebody else's refresh, time spent in Firestore included; ML plus
 * the write takes about 1.5 s.
 */
export const REFRESH_POLL_BUDGET_MS = 5_000;

/** Real timer. `GetOrRefreshOpts.sleep` replaces it so tests never wait. */
const defaultSleep = (ms: number): Promise<void> =>
  new Promise((resolve) => setTimeout(resolve, ms));

/** Small guard subtracted from the computed expiry (mirrors the old app's -5s). */
const EXPIRY_GUARD_MS = 5_000;

/**
 * How old a stored token must be before a refusal may discard it.
 *
 * It limits the cost when the refusals are ML's own fault: if ML refuses every
 * token for a while, each fresh one is refused too, and without a limit every
 * failed call would spend one more single-use `refresh_token`. With it, a conta
 * asks for at most one early refresh per interval.
 */
export const REJECTED_TOKEN_MIN_AGE_MS = 2 * 60_000;

/** Deletes per batch in `deleteAll` — Firestore caps a batch at 500 writes. */
const DELETE_BATCH_SIZE = 450;

/**
 * Map a fresh ML `/oauth/token` response to the durable wire shape. `expires_in`
 * becomes an **absolute** ms-since-epoch expiry (`now + expires_in*1000 - 5s`),
 * matching Flutter's `dateTimeToJson` storage.
 */
export function tokenDuravelFromResponse(resp: TokenResponse, now: number): TokenDuravel {
  return {
    access_token: resp.access_token,
    refresh_token: resp.refresh_token,
    token_type: resp.token_type,
    scope: resp.scope ?? '',
    expires_in: now + resp.expires_in * 1000 - EXPIRY_GUARD_MS,
    user_id: resp.user_id ?? null,
    expired: null,
  };
}

export type RefreshTurn =
  /** The turn is ours: spend the newest `refresh_token`. */
  | { readonly kind: 'acquired' }
  /** Somebody else is refreshing. Nothing was written. */
  | { readonly kind: 'held' }
  /** Somebody else has just refreshed: use this token. */
  | { readonly kind: 'fresh'; readonly token: TokenDuravel };

/**
 * The lease on this credential, or `null`. ADR 0011's wrong-way default: a corrupt
 * lease, or one that expires further ahead than any holder could have written, is NO
 * lease. A damaged document must never freeze an account.
 */
function liveLeaseOwner(cred: TokenDuravel, now: number): string | null {
  const { refreshLeaseOwner: owner, refreshLeaseExpiraEm: expiraEm } = cred;
  if (typeof owner !== 'string' || owner === '') return null;
  if (typeof expiraEm !== 'number' || expiraEm <= now) return null;
  if (expiraEm > now + REFRESH_LEASE_TTL_MS + REFRESH_LEASE_CLOCK_SLACK_MS) return null;
  return owner;
}

export interface TokenDuravelStore {
  /** Newest token with `expires_in > cutoff` (ms since epoch), or null. */
  loadValid(cutoff: number): Promise<TokenDuravel | null>;
  /** Newest token regardless of validity (its `refresh_token` drives a refresh). */
  loadLatest(): Promise<TokenDuravel | null>;
  /**
   * Persist the credential of a new consent. Unconditional on purpose: what the
   * operator has just authorised wins over whatever is stored. A refresh writes
   * through `commitRefresh` instead.
   */
  save(fresh: TokenDuravel): Promise<TokenDuravel>;
  /**
   * Ask for the turn to refresh. `cutoff` is the expiry a usable token must clear.
   * `clock` and not a timestamp: the lease is judged and issued at the moment it is
   * read, however long that read took.
   */
  acquireRefresh(owner: string, clock: () => number, cutoff: number): Promise<RefreshTurn>;
  /**
   * Write the pair ML issued for `spentRefreshToken`. While the turn is still
   * `owner`'s, it always writes and ends the turn. After a takeover it writes only
   * if `spentRefreshToken` is still the stored one, and the turn stays with its new
   * holder. Returns the credential to use: `fresh`, or the stored one that won.
   */
  commitRefresh(
    owner: string,
    spentRefreshToken: string,
    fresh: TokenDuravel,
    cutoff: number,
  ): Promise<TokenDuravel>;
  /** Give the turn back after a failed refresh. No-op when it is no longer ours. */
  releaseRefresh(owner: string): Promise<void>;
  /**
   * ML refused `rejectedToken`: mark it as expired at `now`, so the next call
   * refreshes instead of serving it again. Older credentials that still look valid
   * expire with it, just behind it, so they neither get served nor lend their spent
   * `refresh_token` to that refresh. Returns whether it was discarded.
   *
   * Does nothing when the newest valid token is a different one (a refresh
   * already replaced it), when that token is younger than
   * `REJECTED_TOKEN_MIN_AGE_MS`, or when another writer changes one of the
   * documents between the read and the write.
   */
  discardRejected(rejectedToken: string, now: number): Promise<boolean>;
  /**
   * Disconnect the account: delete **every** credential doc, returning how many
   * were removed.
   *
   * ⚠️ Deletes the whole collection, not `current`. Reads here span two
   * lineages — Flutter's auto-ids and this app's fixed `current` — and
   * `loadValid`/`loadLatest` take the newest by `expires_in` across both, so
   * removing only `current` would leave a live `refresh_token` on an account
   * we just reported as disconnected, and the next read would happily use it.
   *
   * The only caller today is the test-user mint flow (`testUsers.ts`), which
   * revokes the bootstrap conta once it has consumed one of its ten slots.
   */
  deleteAll(): Promise<number>;
}

export interface TokenDuravelStoreOptions {
  /** Evict derived access tokens after a credential changes in this process. */
  readonly onCredentialsChanged?: () => void;
}

export function createTokenDuravelStore(
  db: Firestore,
  integracaoId: string,
  opts: TokenDuravelStoreOptions = {},
): TokenDuravelStore {
  const ctx = { integracaoId };
  const coll = tokenDuravelCollection.ref(db, ctx);

  function parse(doc: FirebaseFirestore.QueryDocumentSnapshot): TokenDuravel {
    return tokenDuravelCollection.parseRead(
      doc.data(),
      tokenDuravelCollection.docPath(ctx, doc.id),
    );
  }

  const newestFirst = (query: FirebaseFirestore.Query) =>
    query.orderBy('expires_in', 'desc').limit(1);

  async function newest(query: FirebaseFirestore.Query): Promise<TokenDuravel | null> {
    const snap = await newestFirst(query).get();
    const d = snap.docs[0];
    return d ? parse(d) : null;
  }

  const currentRef = () => tokenDuravelCollection.docRef(db, ctx, CURRENT_DOC_ID);
  const currentPath = tokenDuravelCollection.docPath(ctx, CURRENT_DOC_ID);

  return {
    loadValid: (cutoff: number) => newest(coll.where('expires_in', '>', cutoff)),
    loadLatest: () => newest(coll),
    async save(fresh: TokenDuravel): Promise<TokenDuravel> {
      await currentRef().set(tokenDuravelCollection.parse(fresh));
      opts.onCredentialsChanged?.();
      return fresh;
    },
    // Class A: every verdict comes from this transaction's own reads. Two callers
    // reading the same version are settled by the transaction (the loser re-runs and
    // finds the lease); a caller arriving later is stopped by the lease itself.
    async acquireRefresh(owner, clock, cutoff): Promise<RefreshTurn> {
      const claimAt = (now: number) =>
        tokenDuravelCollection.parseMerge({
          refreshLeaseOwner: owner,
          refreshLeaseExpiraEm: now + REFRESH_LEASE_TTL_MS,
        });
      return db.runTransaction(async (tx): Promise<RefreshTurn> => {
        // The clock is read AFTER each read, and again when the transaction retries.
        // With an older time, a lease taken meanwhile would seem to end too far ahead,
        // count as corrupt, and be taken over while its holder is still refreshing.
        const snap = await tx.get(currentRef());
        if (!snap.exists) {
          // Only migrated auto-id documents, or none at all. Every caller must look
          // for the lease in the same place, so the newest migrated credential is
          // copied to `current` together with it. The copy holds the same tokens, so
          // it does not matter which of the two a later read picks.
          const migrated = (await tx.get(newestFirst(coll))).docs[0];
          // No credential: the caller finds that out when it looks for one to spend.
          if (migrated === undefined) return { kind: 'acquired' };
          // Copied as stored. `parse` would throw on an odd legacy shape that every
          // read here accepts, and the account could then never refresh.
          tx.set(currentRef(), { ...migrated.data(), ...claimAt(clock()) });
          return { kind: 'acquired' };
        }
        const stored = tokenDuravelCollection.parseRead(snap.data(), currentPath);
        if (stored.expires_in > cutoff) return { kind: 'fresh', token: stored };
        const now = clock();
        const holder = liveLeaseOwner(stored, now);
        if (holder !== null && holder !== owner) return { kind: 'held' };
        tx.update(currentRef(), claimAt(now));
        return { kind: 'acquired' };
      });
    },
    // Class C: the pair comes from the network, so it cannot be re-derived here. The
    // guards are identities, never a clock: whose turn it is, and which token was spent.
    async commitRefresh(owner, spentRefreshToken, fresh, cutoff): Promise<TokenDuravel> {
      const winner = await db.runTransaction(async (tx): Promise<TokenDuravel> => {
        const snap = await tx.get(currentRef());
        const stored = snap.exists
          ? tokenDuravelCollection.parseRead(snap.data(), currentPath)
          : null;
        // Still the latest turn, even if the lease has run out. Whatever an earlier
        // holder wrote meanwhile is older: ML keeps only the last pair it issued.
        // A new consent (`save`) drops the lease, so it never gets here. `null` means
        // the document was deleted meanwhile: taking the turn always leaves one.
        if (stored === null || stored.refreshLeaseOwner === owner) {
          // A full overwrite: it also drops the lease fields.
          tx.set(currentRef(), tokenDuravelCollection.parse(fresh));
          return fresh;
        }
        // `expires_in > cutoff` too: when the token we spent came from a migrated
        // auto-id document, `current` is just an older credential to replace.
        if (stored.refresh_token !== spentRefreshToken && stored.expires_in > cutoff) {
          return stored;
        }
        // Taken over, but the new holder has not written. Keep our pair in case ML
        // refuses theirs, and keep THEIR lease so that a success still replaces it.
        tx.set(
          currentRef(),
          tokenDuravelCollection.parse({
            ...fresh,
            refreshLeaseOwner: stored.refreshLeaseOwner ?? null,
            refreshLeaseExpiraEm: stored.refreshLeaseExpiraEm ?? null,
          }),
        );
        return fresh;
      });
      opts.onCredentialsChanged?.();
      return winner;
    },
    // Class A: clears the lease only when the stored one is still ours.
    async releaseRefresh(owner): Promise<void> {
      const clear = tokenDuravelCollection.parseMerge({
        refreshLeaseOwner: null,
        refreshLeaseExpiraEm: null,
      });
      await db.runTransaction(async (tx) => {
        const snap = await tx.get(currentRef());
        if (!snap.exists) return;
        const stored = tokenDuravelCollection.parseRead(snap.data(), currentPath);
        if (stored.refreshLeaseOwner === owner) tx.update(currentRef(), clear);
      });
    },
    async discardRejected(rejectedToken: string, now: number): Promise<boolean> {
      // Every credential still valid by its clock, across both lineages.
      const snap = await coll.where('expires_in', '>', now).orderBy('expires_in', 'desc').get();
      const doc = snap.docs[0];
      if (doc === undefined || parse(doc).access_token !== rejectedToken) return false;
      if (now - doc.updateTime.toMillis() < REJECTED_TOKEN_MIN_AGE_MS) return false;
      // `now`, not 0, and one millisecond less for each older document: the refused
      // one must stay the NEWEST, because `loadLatest` picks the refresh_token to
      // spend by this same field. One batch, so the order is never half written.
      // The preconditions keep a refresh or a reconnect that lands in between.
      const batch = db.batch();
      snap.docs.forEach((d, i) => {
        batch.update(d.ref, { expires_in: now - i }, { lastUpdateTime: d.updateTime });
      });
      try {
        await batch.commit();
      } catch (err) {
        if (isFailedPrecondition(err) || isNotFound(err)) return false;
        throw err;
      }
      return true;
    },
    async deleteAll(): Promise<number> {
      // Read the ids rather than deleting by known id: `current` is only OUR
      // lineage, and a Flutter-written auto-id left behind is a live credential.
      // `select()` keeps this to document names — the token bodies are never
      // materialized just to delete them.
      // Fence both existing loads and reads that race a partial deletion.
      opts.onCredentialsChanged?.();
      try {
        const snap = await coll.select().get();
        if (snap.empty) return 0;
        // Chunked because a Firestore batch caps at 500 writes. Flutter appends an
        // auto-id doc per connect and never prunes, so the count is unbounded in
        // principle — and a partial delete here is precisely the outcome this
        // function exists to prevent.
        for (let i = 0; i < snap.docs.length; i += DELETE_BATCH_SIZE) {
          const batch = db.batch();
          for (const doc of snap.docs.slice(i, i + DELETE_BATCH_SIZE)) batch.delete(doc.ref);
          await batch.commit();
        }
        return snap.size;
      } finally {
        opts.onCredentialsChanged?.();
      }
    },
  };
}

export interface GetOrRefreshOpts {
  /** The time this call starts at; from there the clock advances with real time. */
  readonly now?: number;
  readonly skewMs?: number;
  /** Injectable for tests; defaults to the real ML refresh. */
  readonly refresh?: (
    config: MercadoLivreOAuthConfig,
    refreshToken: string,
  ) => Promise<TokenResponse>;
  /** Injectable for tests; defaults to a real timer. */
  readonly sleep?: (ms: number) => Promise<void>;
}

/** Derived credential fields; refresh tokens never cross this boundary. */
export interface AccessTokenWithExpiry {
  readonly accessToken: string;
  /** Absolute milliseconds since epoch, including the durable expiry guard. */
  readonly expiresAt: number;
}

function accessTokenWithExpiry(token: TokenDuravel): AccessTokenWithExpiry {
  return { accessToken: token.access_token, expiresAt: token.expires_in };
}

/**
 * The live access token for a connected account: the newest valid one, or a
 * freshly refreshed one. Concurrency-safe per the module docstring. Throws
 * `MercadoLivreReauthRequiredError` when there is no usable credential and no
 * concurrent refresh produced one (the account must reconnect via OAuth).
 */
export async function getOrRefreshAccessToken(
  store: TokenDuravelStore,
  config: MercadoLivreOAuthConfig,
  opts: GetOrRefreshOpts = {},
): Promise<string> {
  return (await getOrRefreshAccessTokenWithExpiry(store, config, opts)).accessToken;
}

/** The same uncached refresh algorithm, projecting only safe-to-cache fields. */
export async function getOrRefreshAccessTokenWithExpiry(
  store: TokenDuravelStore,
  config: MercadoLivreOAuthConfig,
  opts: GetOrRefreshOpts = {},
): Promise<AccessTokenWithExpiry> {
  const startedAt = Date.now();
  const now = opts.now ?? startedAt;
  const clock = () => now + Math.max(0, Date.now() - startedAt);
  const cutoff = now + (opts.skewMs ?? REFRESH_SKEW_MS);
  const refresh = opts.refresh ?? refreshAccessToken;
  const sleep = opts.sleep ?? defaultSleep;

  const valid = await store.loadValid(cutoff);
  if (valid) return accessTokenWithExpiry(valid);

  const owner = randomUUID();
  const winner = await waitForTurn(store, owner, clock, cutoff, sleep);
  if (winner) return accessTokenWithExpiry(winner);

  const latest = await store.loadLatest();
  if (!latest) {
    throw new MercadoLivreReauthRequiredError(
      'no_token',
      'Conta Mercado Livre não conectada. Conecte via OAuth primeiro.',
    );
  }
  // A concurrent refresh may have landed between the fast path and this read —
  // honor it instead of POSTing again.
  if (latest.expires_in > cutoff) {
    await giveTurnBack(store, owner);
    return accessTokenWithExpiry(latest);
  }

  let resp: TokenResponse;
  try {
    resp = await refresh(config, latest.refresh_token);
  } catch (err) {
    // First of all, so the callers waiting for us do not wait for the lease to
    // expire. Any failure, a bug included: the turn is over either way.
    await giveTurnBack(store, owner);
    // Another instance may have rotated the token after our lease ran out, so our
    // POST got invalid_grant / an HTTP error. That winner just wrote a fresh token:
    // re-read and use it. Only re-raise when there is genuinely no valid credential.
    if (err instanceof MercadoLivreReauthRequiredError || err instanceof MercadoLivreHttpError) {
      // Two reads, not one. The first costs nothing when the winner's write has
      // already landed; the second covers the likelier ordering, where it had
      // not — our rejection came back before the winner finished minting. The
      // cutoff stays the PRE-POST value: conservative (the winner's token must
      // clear the full skew measured from the original `now`) and deterministic.
      const early = await store.loadValid(cutoff);
      if (early) return accessTokenWithExpiry(early);
      await sleep(LOSER_REREAD_DELAY_MS);
      const late = await store.loadValid(cutoff);
      if (late) return accessTokenWithExpiry(late);
    }
    throw err;
  }
  const fresh = tokenDuravelFromResponse(resp, now);
  return accessTokenWithExpiry(
    await store.commitRefresh(owner, latest.refresh_token, fresh, cutoff),
  );
}

/**
 * Wait until the refresh turn is ours (`null`) or somebody else's refresh produced a
 * usable token. When the budget runs out while the turn is still taken, it fails as a
 * NETWORK error: nothing is wrong with the credential, every caller already treats
 * that class as "try again", and asking the operator to reconnect would be false.
 */
async function waitForTurn(
  store: TokenDuravelStore,
  owner: string,
  clock: () => number,
  cutoff: number,
  sleep: (ms: number) => Promise<void>,
): Promise<TokenDuravel | null> {
  const deadline = clock() + REFRESH_POLL_BUDGET_MS;
  for (;;) {
    const turn = await store.acquireRefresh(owner, clock, cutoff);
    if (turn.kind === 'fresh') return turn.token;
    if (turn.kind === 'acquired') return null;
    if (clock() >= deadline) {
      throw new MercadoLivreNetworkError(
        'O token do Mercado Livre está sendo renovado por outro processo. Tente novamente.',
      );
    }
    await sleep(REFRESH_POLL_INTERVAL_MS);
  }
}

/** Release after a failure, never hiding that failure behind a Firestore one. */
async function giveTurnBack(store: TokenDuravelStore, owner: string): Promise<void> {
  try {
    await store.releaseRefresh(owner);
  } catch (err) {
    if (!isGrpcStatusError(err)) throw err;
    console.warn('[mercado-livre] renovação do token: falha ao liberar a vez; ela vence sozinha', {
      grpcCode: err.code,
    });
  }
}
