import { beforeEach, describe, expect, it, vi } from 'vitest';
import { renderHook, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { initializeApp } from 'firebase/app';
import { getFirestore } from 'firebase/firestore';

const { getDocsMock, getDocMock, whereOpMock } = vi.hoisted(() => ({
  getDocsMock: vi.fn(),
  getDocMock: vi.fn(),
  whereOpMock: vi.fn(),
}));

beforeEach(() => {
  getDocsMock.mockReset();
  getDocMock.mockReset();
  whereOpMock.mockReset();
});

vi.mock('@/lib/firebase/client', () => ({ getFirebaseFirestore: () => db }));
vi.mock('@/lib/data/clienteCollection', () => ({
  clienteCollection: {
    ref: () => ({ __ref: true }),
    docRef: (_db: unknown, _ctx: unknown, id: string) => ({ __docRef: id }),
  },
}));
vi.mock('@delfrance/data', async (importActual) => {
  const actual = await importActual<typeof import('@delfrance/data')>();
  return {
    ...actual,
    buildQuery: (ref: unknown) => ref,
    whereOp: (...args: Parameters<typeof actual.whereOp>) => {
      whereOpMock(...args);
      return actual.whereOp(...args);
    },
  };
});
vi.mock('firebase/firestore', async (importActual) => {
  const actual = await importActual<typeof import('firebase/firestore')>();
  return { ...actual, getDocs: getDocsMock, getDoc: getDocMock };
});

import { clienteUserRefCandidates, useClienteLink } from './useClienteLink';

const db = getFirestore(
  initializeApp({ projectId: 'demo-cliente-link' }, 'cliente-link-test'),
  'default',
);

describe('clienteUserRefCandidates', () => {
  it('returns null for an anonymous conversa (no usarioOuterRef)', () => {
    expect(clienteUserRefCandidates(null)).toBeNull();
    expect(clienteUserRefCandidates(undefined)).toBeNull();
    expect(clienteUserRefCandidates('')).toBeNull();
  });

  const QUATRO = ['documents/usuarios/U1', 'usuarios/U1', 'documents/user/U1', 'user/U1'];

  it.each(QUATRO)('EQUAL: %s yields all four stored userCliente spellings of U1 (#1173)', (ref) => {
    expect(clienteUserRefCandidates(ref)).toEqual(QUATRO);
  });

  it('⚠️ NEAR-MISS: the uid is not case-folded — `user/u1` queries u1, never U1', () => {
    expect(clienteUserRefCandidates('documents/user/u1')).toEqual([
      'documents/usuarios/u1',
      'usuarios/u1',
      'documents/user/u1',
      'user/u1',
    ]);
  });

  it.each(['documents/clientes/U1', 'clientes/c1/user/U1', 'U1'])(
    '⚠️ NEAR-MISS: %s names no usuario ⇒ null (no query)',
    (ref) => {
      expect(clienteUserRefCandidates(ref)).toBeNull();
    },
  );
});

function wrapper() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return function Wrapper({ children }: { children: React.ReactNode }) {
    return <QueryClientProvider client={client}>{children}</QueryClientProvider>;
  };
}

describe('useClienteLink', () => {
  it('surfaces a query failure as "error" (never "not-found", which would offer "Criar cliente")', async () => {
    getDocsMock.mockRejectedValueOnce(new Error('permission-denied'));
    const { result } = renderHook(() => useClienteLink(null, 'documents/usuarios/abc123'), {
      wrapper: wrapper(),
    });
    await waitFor(() => expect(result.current.status).toBe('error'));
  });

  it('resolves to "not-found" when the query returns no cliente', async () => {
    getDocsMock.mockResolvedValueOnce({ docs: [] });
    const { result } = renderHook(() => useClienteLink(null, 'documents/usuarios/abc123'), {
      wrapper: wrapper(),
    });
    await waitFor(() => expect(result.current.status).toBe('not-found'));
  });

  it('resolves to "found" with the cliente id + nome', async () => {
    getDocsMock.mockResolvedValueOnce({
      docs: [{ id: 'cli1', data: () => ({ nome: 'Ana' }) }],
    });
    const { result } = renderHook(() => useClienteLink(null, 'documents/usuarios/abc123'), {
      wrapper: wrapper(),
    });
    await waitFor(() => expect(result.current.status).toBe('found'));
    expect(result.current).toMatchObject({ status: 'found', clienteId: 'cli1', nome: 'Ana' });
  });

  it('queries a legacy `documents/user/<uid>` thread with every stored spelling and finds its cliente', async () => {
    getDocsMock.mockResolvedValueOnce({
      docs: [{ id: 'cli1', data: () => ({ nome: 'Ana' }) }],
    });
    const { result } = renderHook(() => useClienteLink(null, 'documents/user/U1'), {
      wrapper: wrapper(),
    });
    await waitFor(() => expect(result.current.status).toBe('found'));
    expect(whereOpMock).toHaveBeenCalledWith('userCliente', 'in', [
      'documents/usuarios/U1',
      'usuarios/U1',
      'documents/user/U1',
      'user/U1',
    ]);
  });

  it('is "error" — never "no-user" or "not-found" — for a ref that names no usuario', () => {
    const { result } = renderHook(() => useClienteLink(null, 'documents/clientes/c1/user/U1'), {
      wrapper: wrapper(),
    });
    expect(result.current.status).toBe('error');
    expect(getDocsMock).not.toHaveBeenCalled();
  });

  it('is "no-user" for an anonymous conversa without hitting Firestore', () => {
    const { result } = renderHook(() => useClienteLink(null, null), { wrapper: wrapper() });
    expect(result.current.status).toBe('no-user');
    expect(getDocsMock).not.toHaveBeenCalled();
  });
});

describe('useClienteLink — the direct clienteOuterRef path', () => {
  it.each(['documents/usuarios/cli9', 'a/b/clientes/cli9', 'clientes', ''])(
    'rejects %j without a direct or legacy read',
    (ref) => {
      const { result } = renderHook(() => useClienteLink(ref, 'documents/usuarios/abc123'), {
        wrapper: wrapper(),
      });
      expect(result.current.status).toBe('error');
      expect(getDocMock).not.toHaveBeenCalled();
      expect(getDocsMock).not.toHaveBeenCalled();
    },
  );

  it('does not expose a cached legacy result when the direct ref becomes invalid', async () => {
    getDocsMock.mockResolvedValueOnce({ docs: [{ id: 'cli1', data: () => ({ nome: 'Ana' }) }] });
    const { result, rerender } = renderHook(
      ({ ref }: { ref: string | null }) => useClienteLink(ref, 'documents/usuarios/abc123'),
      {
        wrapper: wrapper(),
        initialProps: { ref: null as string | null },
      },
    );
    await waitFor(() => expect(result.current.status).toBe('found'));
    getDocsMock.mockClear();
    rerender({ ref: 'documents/produtos/cli1' });
    expect(result.current.status).toBe('error');
    expect(getDocMock).not.toHaveBeenCalled();
    expect(getDocsMock).not.toHaveBeenCalled();
  });

  it('reads the cliente doc directly, with no usuarios hop and no query', async () => {
    getDocMock.mockResolvedValueOnce({
      exists: () => true,
      id: 'cli9',
      data: () => ({ nome: 'Bia' }),
    });
    const { result } = renderHook(() => useClienteLink('documents/clientes/cli9', null), {
      wrapper: wrapper(),
    });
    await waitFor(() => expect(result.current.status).toBe('found'));
    expect(result.current).toMatchObject({ status: 'found', clienteId: 'cli9', nome: 'Bia' });
    // A getDoc, not a where(...in...) — so this path needs no composite index.
    expect(getDocsMock).not.toHaveBeenCalled();
  });

  it('PREFERS the direct ref when a doc carries both fields', async () => {
    // Not hypothetical, and the reason the order matters: ML conversa doc ids
    // are byte-exact legacy digests, so the first post-cutover redelivery
    // `merge()`s onto the Flutter-written doc — and a merge does not clear
    // `usarioOuterRef`. Those docs carry both, and only the direct ref is right.
    getDocMock.mockResolvedValueOnce({
      exists: () => true,
      id: 'cli9',
      data: () => ({ nome: 'Bia' }),
    });
    const { result } = renderHook(
      () => useClienteLink('documents/clientes/cli9', 'documents/usuarios/abc123'),
      { wrapper: wrapper() },
    );
    await waitFor(() => expect(result.current.status).toBe('found'));
    expect(result.current).toMatchObject({ clienteId: 'cli9' });
    expect(getDocsMock).not.toHaveBeenCalled();
  });

  it('is "not-found" when the direct ref dangles', async () => {
    getDocMock.mockResolvedValueOnce({ exists: () => false });
    const { result } = renderHook(() => useClienteLink('documents/clientes/gone', null), {
      wrapper: wrapper(),
    });
    await waitFor(() => expect(result.current.status).toBe('not-found'));
  });

  it('still falls back to the usuarios hop for a legacy conversa', async () => {
    getDocsMock.mockResolvedValueOnce({ docs: [{ id: 'cli1', data: () => ({ nome: 'Ana' }) }] });
    const { result } = renderHook(() => useClienteLink(null, 'documents/usuarios/abc123'), {
      wrapper: wrapper(),
    });
    await waitFor(() => expect(result.current.status).toBe('found'));
    expect(result.current).toMatchObject({ clienteId: 'cli1' });
    expect(getDocMock).not.toHaveBeenCalled();
  });
});
