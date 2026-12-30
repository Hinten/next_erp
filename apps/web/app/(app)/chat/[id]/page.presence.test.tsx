import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import type { ReactNode } from 'react';
import { MantineTestProvider } from '@/lib/testing/mantine';

const h = vi.hoisted(() => ({
  exists: false,
  snap: {} as { data: null; loading: boolean; error: undefined; fromCache?: boolean },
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
vi.mock('next/navigation', () => ({ useParams: () => ({ id: 'c1' }) }));
vi.mock('@/lib/firebase/client', () => ({ getFirebaseFirestore: () => ({}) }));
vi.mock('@/lib/data/conversaCollection', () => ({ conversaCollection: { docRef: () => ({}) } }));
vi.mock('@/lib/auth', () => ({ usePermission: () => ({ allowed: true }) }));
vi.mock('../_components/ChatInboxShell', () => ({
  ChatInboxShell: ({ children }: { children: ReactNode }) => <div>{children}</div>,
}));
vi.mock('../_components/ConversaContinuity', () => ({
  ConversaAliasRedirect: () => <p>alias</p>,
  ConversaContinuity: () => null,
}));
vi.mock('../_components/ConversaSidePanel', () => ({ ConversaSidePanel: () => null }));
vi.mock('../_components/actions/ConversaActionsMenu', () => ({ ConversaActionsMenu: () => null }));
vi.mock('../_components/MensagemThread', () => ({ MensagemThread: () => null }));
vi.mock('../_components/WhatsappModelosModal', () => ({ WhatsappModelosModal: () => null }));

import ConversaDetailPage from './page';

const show = () =>
  render(
    <MantineTestProvider>
      <ConversaDetailPage />
    </MantineTestProvider>,
  );

beforeEach(() => {
  h.exists = false;
  h.snap = { data: null, loading: false, error: undefined };
});

describe('/chat/[id] — is the conversa really missing?', () => {
  it('an empty cached snapshot does not start the "moved or missing" lookup', () => {
    h.snap.fromCache = true;
    show();
    expect(screen.queryByText('alias')).toBeNull();
  });

  it('absence confirmed by the server does', async () => {
    h.snap.fromCache = false;
    show();
    expect(await screen.findByText('alias')).toBeTruthy();
  });

  it('absence reported by a damaged cache is not', async () => {
    h.snap.fromCache = false;
    h.exists = true;
    show();
    expect(await screen.findByText(/este navegador não consegue abri-lo/)).toBeTruthy();
    expect(screen.queryByText('alias')).toBeNull();
  });
});
