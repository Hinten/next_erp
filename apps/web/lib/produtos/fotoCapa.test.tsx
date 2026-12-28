import type { ReactNode } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { renderHook, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { FirebaseError } from 'firebase/app';
import type { Firestore } from 'firebase/firestore';

/**
 * The one-shot cover ladder (`firstArquivoWithUrl`, behind `useProdutoFotoUrl`).
 *
 * A record the user may not read is an empty rung: the walk goes on, so the
 * cell shows the next candidate instead of no photo at all. Both halves are
 * pinned — what degrades, and what must still surface. A tolerance wider than
 * `permission-denied` would cache an outage as "Sem foto" for the whole
 * session (`staleTime: Infinity`).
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
import { firstArquivoWithUrl, useProdutoFotoUrl } from './fotoCapa';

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

  it('resolves to null when every rung is refused or missing', async () => {
    failures.current = { p1_200: denied(), p1: denied() };
    await expect(firstArquivoWithUrl(db, LADDER)).resolves.toBeNull();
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

  it('reads nothing for a produto without candidates', () => {
    const { result } = renderHook(() => useProdutoFotoUrl(db, []), { wrapper: newWrapper() });
    expect(result.current).toEqual({ photo: null, resolved: true });
    expect(reads.current).toEqual([]);
  });
});
