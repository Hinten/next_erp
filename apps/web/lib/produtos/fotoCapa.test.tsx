import type { ReactNode } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { renderHook, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider, useQueryClient } from '@tanstack/react-query';
import { FirebaseError } from 'firebase/app';
import type { Firestore } from 'firebase/firestore';
import { QUERY_DEFAULT_OPTIONS, QueryProvider } from '@/lib/query/QueryProvider';

/**
 * The one-shot cover ladder (`firstArquivoWithUrl`, behind `useProdutoFotoUrl`).
 *
 * A record the user may not read is an empty rung: the walk goes on, so the
 * cell shows the next candidate instead of no photo at all. Both halves are
 * pinned — what degrades, and what must still surface. A tolerance wider than
 * `permission-denied` would cache an outage as "Sem foto" for the whole
 * session (`staleTime: Infinity`).
 *
 * The same cache is why a walk that found nothing AND met a refusal rejects
 * instead of resolving `null`: "no photo" is kept for the session, "may not be
 * read" must be asked again. The remount tests pin both sides of that line,
 * against the app's own client defaults — where a refused walk must also run
 * once, not once per configured retry.
 */
const { reads, docs, failures } = vi.hoisted(() => ({
  reads: { current: [] as string[] },
  docs: { current: {} as Record<string, { url?: string | null } | undefined> },
  failures: { current: {} as Record<string, Error | undefined> },
}));

vi.mock('firebase/firestore', async () => {
  const actual = await vi.importActual<typeof import('firebase/firestore')>('firebase/firestore');
  return {
    ...actual,
    getDoc: async (ref: { id: string }) => {
      reads.current.push(ref.id);
      const failure = failures.current[ref.id];
      if (failure) throw failure;
      return { data: () => docs.current[ref.id] };
    },
  };
});

vi.mock('@delfrance/storage', () => ({
  arquivoCollection: { docRef: (_db: unknown, _scope: unknown, id: string) => ({ id }) },
}));

// Import AFTER the mocks are registered.
import { firstArquivoWithUrl, retryExceptRefusal, useProdutoFotoUrl } from './fotoCapa';

const db = {} as Firestore;
const LADDER = ['p1_200', 'p1_400', 'p1'] as const;
const denied = () => new FirebaseError('permission-denied', 'Missing or insufficient permissions.');

afterEach(() => {
  reads.current = [];
  docs.current = {};
  failures.current = {};
});

describe('firstArquivoWithUrl', () => {
  it('stops at the first rung that has a url and reads nothing below it', async () => {
    docs.current = {
      p1_200: { url: 'https://cdn.example/p1_200.jpg' },
      p1: { url: 'https://cdn.example/p1.jpg' },
    };
    await expect(firstArquivoWithUrl(db, LADDER)).resolves.toEqual({
      id: 'p1_200',
      url: 'https://cdn.example/p1_200.jpg',
    });
    expect(reads.current).toEqual(['p1_200']);
  });

  it('falls through a missing record and one without a usable url', async () => {
    docs.current = { p1_400: { url: '  ' }, p1: { url: 'https://cdn.example/p1.jpg' } };
    await expect(firstArquivoWithUrl(db, LADDER)).resolves.toEqual({
      id: 'p1',
      url: 'https://cdn.example/p1.jpg',
    });
    expect(reads.current).toEqual(['p1_200', 'p1_400', 'p1']);
  });

  it('treats a record that may not be read as an empty rung and goes on', async () => {
    failures.current = { p1_200: denied() };
    docs.current = { p1_400: { url: 'https://cdn.example/p1_400.jpg' } };
    await expect(firstArquivoWithUrl(db, LADDER)).resolves.toEqual({
      id: 'p1_400',
      url: 'https://cdn.example/p1_400.jpg',
    });
    expect(reads.current).toEqual(['p1_200', 'p1_400']);
  });

  it('resolves to null when no rung has a photo and none was refused', async () => {
    docs.current = { p1_400: { url: null } };
    await expect(firstArquivoWithUrl(db, LADDER)).resolves.toBeNull();
    expect(reads.current).toEqual(['p1_200', 'p1_400', 'p1']);
  });

  // "No photo" and "may not be read" are different answers: only the first is
  // one the caller may keep, so the second leaves as the refusal itself.
  it('rejects with the first refusal when the walk ends without a photo', async () => {
    const first = denied();
    failures.current = { p1_200: first, p1: denied() };
    await expect(firstArquivoWithUrl(db, LADDER)).rejects.toBe(first);
    // Every rung was still tried before giving up.
    expect(reads.current).toEqual(['p1_200', 'p1_400', 'p1']);
  });

  it('rejects when a single rung was refused and the others are merely missing', async () => {
    failures.current = { p1_400: denied() };
    await expect(firstArquivoWithUrl(db, LADDER)).rejects.toMatchObject({
      code: 'permission-denied',
    });
    expect(reads.current).toEqual(['p1_200', 'p1_400', 'p1']);
  });

  // The near-miss: any other failure is an outage, not an absent photo.
  it('rethrows every OTHER FirebaseError without reading the next rung', async () => {
    failures.current = { p1_200: new FirebaseError('unavailable', 'Backend unavailable') };
    docs.current = { p1_400: { url: 'https://cdn.example/p1_400.jpg' } };
    await expect(firstArquivoWithUrl(db, LADDER)).rejects.toThrow('Backend unavailable');
    expect(reads.current).toEqual(['p1_200']);
  });

  it('rethrows a non-Firebase error untouched', async () => {
    failures.current = { p1_200: new TypeError('boom') };
    await expect(firstArquivoWithUrl(db, LADDER)).rejects.toBeInstanceOf(TypeError);
  });

  // The code alone is not the test: an error that merely carries the same
  // `code` is not a FirebaseError, and stops the walk like any other failure.
  it('rethrows a non-Firebase error that carries the same code', async () => {
    const lookalike = Object.assign(new Error('not from the SDK'), { code: 'permission-denied' });
    failures.current = { p1_200: lookalike };
    docs.current = { p1_400: { url: 'https://cdn.example/p1_400.jpg' } };
    await expect(firstArquivoWithUrl(db, LADDER)).rejects.toBe(lookalike);
    expect(reads.current).toEqual(['p1_200']);
  });
});

describe('retryExceptRefusal', () => {
  const offline = new FirebaseError('unavailable', 'Backend unavailable');

  it('never retries a refusal, whatever the client is configured to do', () => {
    expect(retryExceptRefusal(true)(0, denied())).toBe(false);
    expect(retryExceptRefusal(5)(0, denied())).toBe(false);
    expect(retryExceptRefusal(undefined)(0, denied())).toBe(false);
    const base = vi.fn(() => true);
    expect(retryExceptRefusal(base)(0, denied())).toBe(false);
    expect(base).not.toHaveBeenCalled();
  });

  // The near-misses: everything else is the client's own answer, unchanged.
  it('leaves every other FirebaseError to the client', () => {
    expect(retryExceptRefusal(1)(0, offline)).toBe(true);
    expect(retryExceptRefusal(1)(1, offline)).toBe(false);
    expect(retryExceptRefusal(true)(9, offline)).toBe(true);
    expect(retryExceptRefusal(false)(0, offline)).toBe(false);
  });

  it('leaves a non-Firebase error that carries the same code to the client', () => {
    const lookalike = Object.assign(new Error('not from the SDK'), { code: 'permission-denied' });
    expect(retryExceptRefusal(1)(0, lookalike)).toBe(true);
  });

  it('hands a function its own arguments and returns its answer', () => {
    const base = vi.fn((failureCount: number) => failureCount < 2);
    expect(retryExceptRefusal(base)(1, offline)).toBe(true);
    expect(retryExceptRefusal(base)(2, offline)).toBe(false);
    expect(base).toHaveBeenLastCalledWith(2, offline);
  });

  it("falls back to the library's three retries for a client that sets none", () => {
    expect(retryExceptRefusal(undefined)(2, offline)).toBe(true);
    expect(retryExceptRefusal(undefined)(3, offline)).toBe(false);
  });
});

describe('useProdutoFotoUrl', () => {
  /** One client per test: `retry: false` so a failed read settles at once. */
  function newWrapper() {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    return function Wrapper({ children }: { children: ReactNode }) {
      return <QueryClientProvider client={client}>{children}</QueryClientProvider>;
    };
  }

  it('shows the next candidate when the best one may not be read', async () => {
    const wrapper = newWrapper();
    failures.current = { p1_200: denied() };
    docs.current = { p1: { url: 'https://cdn.example/p1.jpg' } };
    const { result } = renderHook(() => useProdutoFotoUrl(db, LADDER), { wrapper });
    await waitFor(() => expect(result.current.resolved).toBe(true));
    expect(result.current.photo).toEqual({ id: 'p1', url: 'https://cdn.example/p1.jpg' });
  });

  it('settles with no photo, as before, when the read fails for another reason', async () => {
    const wrapper = newWrapper();
    failures.current = { p1_200: new FirebaseError('unavailable', 'Backend unavailable') };
    docs.current = { p1: { url: 'https://cdn.example/p1.jpg' } };
    const { result } = renderHook(() => useProdutoFotoUrl(db, LADDER), { wrapper });
    await waitFor(() => expect(result.current.resolved).toBe(true));
    // The failed query surfaces as "resolved, no photo" — and never reached the
    // lower rung that would have answered.
    expect(result.current.photo).toBeNull();
    expect(reads.current).toEqual(['p1_200']);
  });

  it('settles with no photo when every rung is refused', async () => {
    const wrapper = newWrapper();
    failures.current = { p1_200: denied(), p1_400: denied(), p1: denied() };
    const { result } = renderHook(() => useProdutoFotoUrl(db, LADDER), { wrapper });
    await waitFor(() => expect(result.current.resolved).toBe(true));
    expect(result.current.photo).toBeNull();
  });

  describe('on a second mount, with the app defaults', () => {
    /**
     * The APP's defaults (plus `retryDelay: 0`), on ONE client shared by both
     * mounts — the answer under test is what that client keeps between them.
     */
    function newSharedWrapper() {
      const client = new QueryClient({
        defaultOptions: {
          ...QUERY_DEFAULT_OPTIONS,
          queries: { ...QUERY_DEFAULT_OPTIONS.queries, retryDelay: 0 },
        },
      });
      return function Wrapper({ children }: { children: ReactNode }) {
        return <QueryClientProvider client={client}>{children}</QueryClientProvider>;
      };
    }

    it('reads again after a walk that was refused, and shows the photo', async () => {
      const wrapper = newSharedWrapper();
      failures.current = { p1_200: denied(), p1_400: denied(), p1: denied() };
      const first = renderHook(() => useProdutoFotoUrl(db, LADDER), { wrapper });
      await waitFor(() => expect(first.result.current.resolved).toBe(true));
      expect(first.result.current.photo).toBeNull();
      // ONE walk: the app's `retry: 1` does not ask a refused ladder twice.
      expect(reads.current).toEqual(['p1_200', 'p1_400', 'p1']);
      first.unmount();

      // The same records can now be read (another user, or a permission granted).
      reads.current = [];
      failures.current = {};
      docs.current = { p1_200: { url: 'https://cdn.example/p1_200.jpg' } };
      const second = renderHook(() => useProdutoFotoUrl(db, LADDER), { wrapper });
      await waitFor(() =>
        expect(second.result.current.photo).toEqual({
          id: 'p1_200',
          url: 'https://cdn.example/p1_200.jpg',
        }),
      );
      expect(reads.current).toEqual(['p1_200']);
    });

    // The near-misses: an answer that IS a fact about the records stays cached.
    it('keeps a lower rung that answered, without reading again', async () => {
      const wrapper = newSharedWrapper();
      failures.current = { p1_200: denied() };
      docs.current = { p1: { url: 'https://cdn.example/p1.jpg' } };
      const first = renderHook(() => useProdutoFotoUrl(db, LADDER), { wrapper });
      await waitFor(() => expect(first.result.current.photo?.id).toBe('p1'));
      first.unmount();

      reads.current = [];
      const second = renderHook(() => useProdutoFotoUrl(db, LADDER), { wrapper });
      expect(second.result.current).toEqual({
        photo: { id: 'p1', url: 'https://cdn.example/p1.jpg' },
        resolved: true,
      });
      await Promise.resolve();
      expect(reads.current).toEqual([]);
    });

    it('keeps "no photo" when no rung was refused, without reading again', async () => {
      const wrapper = newSharedWrapper();
      const first = renderHook(() => useProdutoFotoUrl(db, LADDER), { wrapper });
      await waitFor(() => expect(first.result.current.resolved).toBe(true));
      expect(first.result.current.photo).toBeNull();
      first.unmount();

      reads.current = [];
      const second = renderHook(() => useProdutoFotoUrl(db, LADDER), { wrapper });
      expect(second.result.current).toEqual({ photo: null, resolved: true });
      await Promise.resolve();
      expect(reads.current).toEqual([]);
    });

    // A refused walk leaves the cell as a rejected query, and that is quiet
    // only while nothing reports query errors app-wide. A global handler added
    // to the app's client would notify once per photo cell: it trips here.
    it('runs under an app client that reports no query error by itself', () => {
      const { result } = renderHook(() => useQueryClient(), { wrapper: QueryProvider });
      expect(result.current.getQueryCache().config.onError).toBeUndefined();
      expect(result.current.getQueryCache().config.onSettled).toBeUndefined();
      expect(result.current.getDefaultOptions().queries?.throwOnError).toBeUndefined();
    });

    // The near-miss of the single walk: only a refusal skips the retry. Any
    // other failure is still asked again, as often as the app's client says.
    it('still retries a read that failed for another reason', async () => {
      const wrapper = newSharedWrapper();
      failures.current = { p1_200: new FirebaseError('unavailable', 'Backend unavailable') };
      const { result } = renderHook(() => useProdutoFotoUrl(db, LADDER), { wrapper });
      await waitFor(() => expect(result.current.resolved).toBe(true));
      expect(result.current.photo).toBeNull();
      expect(reads.current).toEqual(['p1_200', 'p1_200']);
    });
  });

  it('reads nothing for a produto without candidates', () => {
    const { result } = renderHook(() => useProdutoFotoUrl(db, []), { wrapper: newWrapper() });
    expect(result.current).toEqual({ photo: null, resolved: true });
    expect(reads.current).toEqual([]);
  });
});
