import { act, fireEvent, render, screen } from '@testing-library/react';
import { FirebaseError } from 'firebase/app';
import type { User } from 'firebase/auth';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AuthContext, type AuthState } from '@/lib/auth/AuthProvider';
import { MantineTestProvider } from '@/lib/testing/mantine';
import LoginPage from './page';

const { replace, signIn } = vi.hoisted(() => ({ replace: vi.fn(), signIn: vi.fn() }));

vi.mock('next/navigation', () => {
  const router = { replace };
  return { useRouter: () => router };
});
vi.mock('firebase/auth', () => ({ signInWithEmailAndPassword: signIn }));
vi.mock('@/lib/firebase/client', () => ({ getFirebaseAuth: () => ({}) }));

const originalUrl = window.location.href;
const destination = '/clientes?q=Ana%20Maria&tipo=pf#lista';
const restoringSession: AuthState = { user: null, loading: true };
const signedOut: AuthState = { user: null, loading: false };
const signedIn: AuthState = { user: { uid: 'user-1' } as User, loading: false };

beforeEach(() => {
  replace.mockReset();
  signIn.mockReset().mockResolvedValue(undefined);
});

afterEach(() => {
  window.history.replaceState(null, '', originalUrl);
});

function loginWithAuth(auth: AuthState) {
  return (
    <AuthContext.Provider value={auth}>
      <MantineTestProvider>
        <LoginPage />
      </MantineTestProvider>
    </AuthContext.Provider>
  );
}

function renderLogin(next?: string, auth = signedOut) {
  const query = next === undefined ? '' : `?${new URLSearchParams({ next })}`;
  window.history.replaceState(null, '', `/login${query}`);
  const { rerender } = render(loginWithAuth(auth));
  return (state: AuthState) => rerender(loginWithAuth(state));
}

function fillLogin() {
  fireEvent.change(screen.getByLabelText(/^E-mail/), { target: { value: 'user@example.com' } });
  fireEvent.change(screen.getByLabelText(/^Senha/), { target: { value: 'test-password' } });
}

function submitLogin() {
  fireEvent.click(screen.getByRole('button', { name: 'Entrar' }));
}

describe('Login redirect', () => {
  it('returns a restored session to the protected page with its query and fragment', () => {
    const updateAuth = renderLogin(destination, restoringSession);
    expect(replace).not.toHaveBeenCalled();

    updateAuth(signedIn);

    expect(replace).toHaveBeenCalledExactlyOnceWith(destination);
    expect(screen.queryByLabelText(/^E-mail/)).toBeNull();
    expect(signIn).not.toHaveBeenCalled();
  });

  it('keeps the form visible and enables sign-in once auth resolves without a user', () => {
    const updateAuth = renderLogin(undefined, restoringSession);
    const button = screen.getByRole('button', { name: 'Entrar' });
    expect(button).toHaveProperty('disabled', true);
    fireEvent.submit(button.closest('form')!);
    expect(signIn).not.toHaveBeenCalled();

    updateAuth(signedOut);

    expect(button).toHaveProperty('disabled', false);
    expect(replace).not.toHaveBeenCalled();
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
  ])('returns to /inicio for an absent or invalid destination (%s)', (next) => {
    renderLogin(next, signedIn);

    expect(replace).toHaveBeenCalledExactlyOnceWith('/inicio');
    expect(signIn).not.toHaveBeenCalled();
  });

  it('keeps the destination when sign-in fails and the user retries', async () => {
    signIn.mockRejectedValueOnce(
      new FirebaseError('auth/invalid-credential', 'Firebase: Error (auth/invalid-credential).'),
    );
    const updateAuth = renderLogin(destination);
    fillLogin();
    submitLogin();

    expect(await screen.findByText('E-mail ou senha inválidos.')).toBeDefined();
    expect(replace).not.toHaveBeenCalled();

    await act(async () => {
      submitLogin();
    });
    expect(signIn).toHaveBeenCalledTimes(2);
    expect(replace).not.toHaveBeenCalled();

    updateAuth(signedIn);
    expect(replace).toHaveBeenCalledExactlyOnceWith(destination);
  });
});

describe('Login error text', () => {
  async function failWith(code: string) {
    signIn.mockRejectedValueOnce(new FirebaseError(code, `Firebase: Error (${code}).`));
    renderLogin();
    fillLogin();
    submitLogin();
    return (await screen.findByRole('alert')).textContent;
  }

  it.each(['auth/user-not-found', 'auth/wrong-password', 'auth/invalid-credential'])(
    'shows the same fixed message for %s, never the raw one',
    async (code) => {
      const text = await failWith(code);
      expect(text).toBe('E-mail ou senha inválidos.');
      expect(text).not.toContain('auth/');
      expect(text).not.toContain('Firebase');
    },
  );

  it('says so when the failure is a rate limit, not the credentials', async () => {
    expect(await failWith('auth/too-many-requests')).toBe(
      'Muitas tentativas. Aguarde alguns minutos e tente de novo.',
    );
  });

  it('says so when the failure is the connection, not the credentials', async () => {
    expect(await failWith('auth/network-request-failed')).toBe(
      'Não foi possível conectar. Verifique sua internet e tente de novo.',
    );
  });
});
