import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MantineTestProvider } from '@/lib/testing/mantine';

const mocks = vi.hoisted(() => ({
  signOutAndClearLocalData: vi.fn(),
}));

vi.mock('@/lib/auth', () => ({
  useAuth: () => ({ user: { email: 'operadora@example.com' }, loading: false }),
}));
vi.mock('@/lib/auth/signOut', () => ({
  signOutAndClearLocalData: mocks.signOutAndClearLocalData,
}));

import { UserMenu } from './UserMenu';

const DIALOG = 'Há alterações que ainda não foram enviadas';

async function clickSair() {
  render(<UserMenu />, { wrapper: MantineTestProvider });
  fireEvent.click(screen.getByRole('button', { name: /operadora@example\.com/ }));
  fireEvent.click(await screen.findByRole('menuitem', { name: 'Sair' }));
}

beforeEach(() => {
  mocks.signOutAndClearLocalData.mockReset().mockResolvedValue('signed-out');
});

afterEach(cleanup);

describe('UserMenu sign-out', () => {
  it('signs out without a question when nothing is waiting to be sent', async () => {
    await clickSair();

    await waitFor(() => expect(mocks.signOutAndClearLocalData).toHaveBeenCalledTimes(1));
    expect(mocks.signOutAndClearLocalData).toHaveBeenCalledWith({ discardUnsentChanges: false });
    expect(screen.queryByText(DIALOG)).toBeNull();
  });

  it('asks before discarding changes that have not reached the server', async () => {
    mocks.signOutAndClearLocalData.mockResolvedValue('unsent-changes');

    await clickSair();

    expect(await screen.findByText(DIALOG)).toBeTruthy();
    // Asking is all it did: the only attempt so far is the one that stopped.
    expect(mocks.signOutAndClearLocalData).toHaveBeenCalledTimes(1);
  });

  it('keeps the session when the operator chooses to stay', async () => {
    mocks.signOutAndClearLocalData.mockResolvedValue('unsent-changes');
    await clickSair();

    fireEvent.click(await screen.findByRole('button', { name: 'Continuar conectado' }));

    await waitFor(() => expect(screen.queryByText(DIALOG)).toBeNull());
    expect(mocks.signOutAndClearLocalData).toHaveBeenCalledTimes(1);
  });

  it('signs out, discarding them, only when the operator says so', async () => {
    mocks.signOutAndClearLocalData.mockResolvedValueOnce('unsent-changes');
    await clickSair();

    fireEvent.click(await screen.findByRole('button', { name: 'Sair e descartar' }));

    await waitFor(() => expect(mocks.signOutAndClearLocalData).toHaveBeenCalledTimes(2));
    expect(mocks.signOutAndClearLocalData).toHaveBeenLastCalledWith({ discardUnsentChanges: true });
    await waitFor(() => expect(screen.queryByText(DIALOG)).toBeNull());
  });
});
