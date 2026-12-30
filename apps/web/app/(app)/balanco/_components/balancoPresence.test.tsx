import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MantineTestProvider } from '@/lib/testing/mantine';

const h = vi.hoisted(() => ({
  exists: false,
  snap: {} as { data: null | undefined; loading: boolean; error: undefined; fromCache?: boolean },
}));

vi.mock('firebase/firestore', async (importOriginal) => ({
  ...(await importOriginal<typeof import('firebase/firestore')>()),
  waitForPendingWrites: () => Promise.resolve(),
  runTransaction: (_db: unknown, fn: (tx: unknown) => Promise<unknown>) =>
    fn({ get: () => Promise.resolve({ exists: () => h.exists }) }),
}));
vi.mock('@delfrance/data/hooks', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@delfrance/data/hooks')>()),
  useDocSnapshot: () => h.snap,
}));
vi.mock('@/lib/firebase/client', () => ({ getFirebaseFirestore: () => ({}) }));
vi.mock('@/lib/data/balancoCollection', () => ({ balancoCollection: { docRef: () => ({}) } }));
vi.mock('@/lib/auth', () => ({
  useAuth: () => ({ user: { uid: 'u1' } }),
  usePermission: () => ({ allowed: true, loading: false }),
}));

import { BalancoContagemScreen } from './BalancoContagemScreen';
import { BalancoRevisaoScreen } from './BalancoRevisaoScreen';

beforeEach(() => {
  h.exists = false;
  h.snap = { data: null, loading: false, error: undefined };
});

describe.each([
  ['contagem', BalancoContagemScreen],
  ['revisão', BalancoRevisaoScreen],
])('balanço — %s', (_nome, Screen) => {
  const show = () =>
    render(
      <QueryClientProvider client={new QueryClient()}>
        <MantineTestProvider>
          <Screen balancoId="b1" />
        </MantineTestProvider>
      </QueryClientProvider>,
    );

  it('an empty cached snapshot is not "não encontrado"', () => {
    h.snap.fromCache = true;
    show();
    expect(screen.queryByText('Balanço não encontrado.')).toBeNull();
  });

  it('absence confirmed by the server is', async () => {
    h.snap.fromCache = false;
    show();
    expect(await screen.findByText('Balanço não encontrado.')).toBeTruthy();
  });

  it('absence reported by a damaged cache is not', async () => {
    h.snap.fromCache = false;
    h.exists = true;
    show();
    expect(await screen.findByText(/este navegador não consegue abri-lo/)).toBeTruthy();
    expect(screen.queryByText('Balanço não encontrado.')).toBeNull();
  });
});
