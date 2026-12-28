import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FirebaseError } from 'firebase/app';

/**
 * `clearFirestoreLocalCache` against a stubbed SDK: what is asserted here is
 * the ORDER the SDK requires, that no refusal can stop a sign-out, and the
 * cross-tab signal. The real IndexedDB behaviour is the SDK's own.
 */
const sdk = vi.hoisted(() => ({
  calls: [] as string[],
  initializeFirestore: vi.fn(),
  terminate: vi.fn(),
  clearIndexedDbPersistence: vi.fn(),
  waitForPendingWrites: vi.fn(),
}));

vi.mock('firebase/app', async (importOriginal) => ({
  ...(await importOriginal<typeof import('firebase/app')>()),
  getApps: () => [{ name: 'test-app' }],
}));

vi.mock('firebase/firestore', () => ({
  initializeFirestore: sdk.initializeFirestore,
  terminate: sdk.terminate,
  clearIndexedDbPersistence: sdk.clearIndexedDbPersistence,
  waitForPendingWrites: sdk.waitForPendingWrites,
  connectFirestoreEmulator: vi.fn(),
  persistentLocalCache: vi.fn(() => ({})),
  persistentMultipleTabManager: vi.fn(() => ({})),
}));

/** In-memory stand-in for the browser channel: records what was posted. */
class FakeChannel {
  static instances: FakeChannel[] = [];
  onmessage: ((event: { data: unknown }) => void) | null = null;
  readonly posted: unknown[] = [];
  constructor(readonly name: string) {
    FakeChannel.instances.push(this);
  }
  postMessage(data: unknown) {
    this.posted.push(data);
  }
}

async function loadClient() {
  vi.resetModules();
  return import('./client');
}

beforeEach(() => {
  sdk.calls.length = 0;
  FakeChannel.instances = [];
  let n = 0;
  sdk.initializeFirestore.mockReset().mockImplementation(() => ({ instance: (n += 1) }));
  sdk.terminate.mockReset().mockImplementation(() => {
    sdk.calls.push('terminate');
    return Promise.resolve();
  });
  sdk.clearIndexedDbPersistence.mockReset().mockImplementation(() => {
    sdk.calls.push('clear');
    return Promise.resolve();
  });
  sdk.waitForPendingWrites.mockReset().mockResolvedValue(undefined);
  vi.stubGlobal('BroadcastChannel', FakeChannel);
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('clearFirestoreLocalCache', () => {
  it('terminates the instance, then clears its cache, and reports it cleared', async () => {
    const client = await loadClient();
    const db = client.getFirebaseFirestore();

    await expect(client.clearFirestoreLocalCache()).resolves.toBe(true);

    expect(sdk.calls).toEqual(['terminate', 'clear']);
    expect(sdk.terminate).toHaveBeenCalledWith(db);
    expect(sdk.clearIndexedDbPersistence).toHaveBeenCalledWith(db);
  });

  it('drops the singleton, so the next caller gets a fresh instance', async () => {
    const client = await loadClient();
    const before = client.getFirebaseFirestore();
    // The near-miss: without a clear, the singleton is handed out again.
    expect(client.getFirebaseFirestore()).toBe(before);

    await client.clearFirestoreLocalCache();

    const after = client.getFirebaseFirestore();
    expect(after).not.toBe(before);
    expect(sdk.initializeFirestore).toHaveBeenCalledTimes(2);
  });

  it('answers false, without throwing, when Firestore refuses the clear', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    sdk.clearIndexedDbPersistence.mockRejectedValue(
      new FirebaseError('failed-precondition', 'held by another client'),
    );
    const client = await loadClient();
    const before = client.getFirebaseFirestore();

    await expect(client.clearFirestoreLocalCache()).resolves.toBe(false);

    expect(client.getFirebaseFirestore()).not.toBe(before);
  });

  it('lets a failure that is not a Firestore refusal surface, and still drops the singleton', async () => {
    sdk.clearIndexedDbPersistence.mockRejectedValue(new TypeError('not a firestore error'));
    const client = await loadClient();
    const before = client.getFirebaseFirestore();

    await expect(client.clearFirestoreLocalCache()).rejects.toBeInstanceOf(TypeError);

    expect(client.getFirebaseFirestore()).not.toBe(before);
  });

  it('stops waiting at the deadline when the delete never settles', async () => {
    vi.useFakeTimers();
    sdk.clearIndexedDbPersistence.mockImplementation(() => new Promise<void>(() => undefined));
    const client = await loadClient();
    client.getFirebaseFirestore();

    let settled: boolean | 'pending' = 'pending';
    void client.clearFirestoreLocalCache().then((cleared) => {
      settled = cleared;
    });

    await vi.advanceTimersByTimeAsync(client.FIRESTORE_CACHE_CLEAR_TIMEOUT_MS - 1);
    expect(settled).toBe('pending');
    await vi.advanceTimersByTimeAsync(1);
    expect(settled).toBe(false);
  });
});

describe('hasUnsentFirestoreWrites', () => {
  it('answers false once Firestore confirms nothing is waiting to be sent', async () => {
    const client = await loadClient();
    const db = client.getFirebaseFirestore();

    await expect(client.hasUnsentFirestoreWrites()).resolves.toBe(false);

    expect(sdk.waitForPendingWrites).toHaveBeenCalledWith(db);
  });

  it('answers true when a queued change is still not acknowledged at the deadline', async () => {
    vi.useFakeTimers();
    sdk.waitForPendingWrites.mockImplementation(() => new Promise<void>(() => undefined));
    const client = await loadClient();

    let answer: boolean | 'pending' = 'pending';
    void client.hasUnsentFirestoreWrites().then((unsent) => {
      answer = unsent;
    });

    await vi.advanceTimersByTimeAsync(client.FIRESTORE_UNSENT_WRITES_TIMEOUT_MS - 1);
    expect(answer).toBe('pending');
    await vi.advanceTimersByTimeAsync(1);
    expect(answer).toBe(true);
  });

  // The near-miss: a change that is merely on its way is not "unsent".
  it('answers false for a change acknowledged just inside the deadline', async () => {
    vi.useFakeTimers();
    let acknowledge: () => void = () => undefined;
    sdk.waitForPendingWrites.mockImplementation(
      () =>
        new Promise<void>((resolve) => {
          acknowledge = resolve;
        }),
    );
    const client = await loadClient();

    const answer = client.hasUnsentFirestoreWrites();
    await vi.advanceTimersByTimeAsync(client.FIRESTORE_UNSENT_WRITES_TIMEOUT_MS - 1);
    acknowledge();

    await expect(answer).resolves.toBe(false);
  });

  it('answers true when Firestore cannot say', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    sdk.waitForPendingWrites.mockRejectedValue(new FirebaseError('failed-precondition', 'x'));
    const client = await loadClient();

    await expect(client.hasUnsentFirestoreWrites()).resolves.toBe(true);
  });

  it('lets a failure that is not a Firestore one surface', async () => {
    sdk.waitForPendingWrites.mockRejectedValue(new TypeError('not a firestore error'));
    const client = await loadClient();

    await expect(client.hasUnsentFirestoreWrites()).rejects.toBeInstanceOf(TypeError);
  });
});

describe('cross-tab signal', () => {
  it('tells the other tabs once the cache is gone, on one channel per page', async () => {
    const client = await loadClient();
    client.getFirebaseFirestore();
    expect(FakeChannel.instances).toHaveLength(1);
    expect(FakeChannel.instances[0]?.name).toBe(client.FIRESTORE_CACHE_CHANNEL);
    expect(FakeChannel.instances[0]?.posted).toEqual([]);

    await client.clearFirestoreLocalCache();
    client.getFirebaseFirestore();

    expect(FakeChannel.instances).toHaveLength(1);
    expect(FakeChannel.instances[0]?.posted).toEqual(['cleared']);
  });

  it('tells the other tabs even when the clear was refused', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    sdk.terminate.mockRejectedValue(new FirebaseError('unavailable', 'x'));
    const client = await loadClient();

    await expect(client.clearFirestoreLocalCache()).resolves.toBe(false);

    expect(FakeChannel.instances[0]?.posted).toEqual(['cleared']);
  });

  it('reloads this tab when ANOTHER tab reports the cache gone', async () => {
    const reload = vi.fn();
    vi.stubGlobal('window', { location: { reload } });
    const client = await loadClient();
    client.getFirebaseFirestore();
    // The near-miss: holding the channel open reloads nothing by itself.
    expect(reload).not.toHaveBeenCalled();

    FakeChannel.instances[0]?.onmessage?.({ data: 'cleared' });

    expect(reload).toHaveBeenCalledTimes(1);
  });

  it('works without a channel where the browser has none', async () => {
    vi.stubGlobal('BroadcastChannel', undefined);
    const client = await loadClient();

    await expect(client.clearFirestoreLocalCache()).resolves.toBe(true);
    expect(FakeChannel.instances).toHaveLength(0);
  });
});
