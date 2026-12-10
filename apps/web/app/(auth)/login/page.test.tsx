import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { FirebaseError } from 'firebase/app';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MantineTestProvider } from '@/lib/testing/mantine';
import LoginPage from './page';

const { replace, signIn } = vi.hoisted(() => ({ replace: vi.fn(), signIn: vi.fn() }));

vi.mock('next/navigation', () => ({ useRouter: () => ({ replace }) }));
vi.mock('firebase/auth', () => ({ signInWithEmailAndPassword: signIn }));
vi.mock('@/lib/firebase/client', () => ({ getFirebaseAuth: () => ({}) }));

const originalUrl = window.location.href;
const destination = '/clientes?q=Ana%20Maria&tipo=pf#lista';

beforeEach(() => {
  replace.mockReset();
  signIn.mockReset().mockResolvedValue(undefined);
});

afterEach(() => {
  window.history.replaceState(null, '', originalUrl);
});

function renderLogin(next?: string) {
  const query = next === undefined ? '' : `?${new URLSearchParams({ next })}`;
  window.history.replaceState(null, '', `/login${query}`);
  render(
    <MantineTestProvider>
      <LoginPage />
    </MantineTestProvider>,
  );
  fireEvent.change(screen.getByLabelText(/^E-mail/), { target: { value: 'user@example.com' } });
  fireEvent.change(screen.getByLabelText(/^Senha/), { target: { value: 'test-password' } });
}

function submitLogin() {
  fireEvent.click(screen.getByRole('button', { name: 'Entrar' }));
}

describe('Login redirect', () => {
  it('returns to the protected page with its query and fragment', async () => {
    renderLogin(destination);
    submitLogin();

    await waitFor(() => expect(replace).toHaveBeenCalledExactlyOnceWith(destination));
  });

  it.each([
    undefined,
    '',
    'https://example.com/clientes',
    '//example.com/clientes',
    '/\\example.com/clientes',
    '/clientes/..//example.com',
    'javascript:alert(1)',
    '/clientes/..',
    '/login/#form',
    '/clientes/../recuperar?email=user@example.com',
  ])('returns to /inicio for an absent or invalid destination (%s)', async (next) => {
    renderLogin(next);
    submitLogin();

    await waitFor(() => expect(replace).toHaveBeenCalledExactlyOnceWith('/inicio'));
  });

  it('keeps the destination when sign-in fails and the user retries', async () => {
    signIn.mockRejectedValueOnce(
      new FirebaseError('auth/invalid-credential', 'Credenciais inválidas'),
    );
    renderLogin(destination);
    submitLogin();

    expect(await screen.findByText('Credenciais inválidas')).toBeDefined();
    expect(replace).not.toHaveBeenCalled();

    submitLogin();
    await waitFor(() => expect(replace).toHaveBeenCalledExactlyOnceWith(destination));
  });
});
