import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MantineTestProvider } from '@/lib/testing/mantine';

const h = vi.hoisted(() => ({
  snap: {} as { data: null | undefined; loading: boolean; error: undefined; fromCache?: boolean },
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

  it('absence confirmed by the server is', () => {
    h.snap.fromCache = false;
    show();
    expect(screen.getByText('Balanço não encontrado.')).toBeTruthy();
  });
});
