import { fireEvent, render, screen } from '@testing-library/react';
import { FirebaseError } from 'firebase/app';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { MantineTestProvider } from '@/lib/testing/mantine';
import RecoverPage from './page';

const { sendReset } = vi.hoisted(() => ({ sendReset: vi.fn() }));

vi.mock('firebase/auth', () => ({ sendPasswordResetEmail: sendReset }));
vi.mock('@/lib/firebase/client', () => ({ getFirebaseAuth: () => ({}) }));

const NEUTRAL = 'Se este e-mail estiver cadastrado, enviaremos um link para redefinir a senha.';

beforeEach(() => {
  sendReset.mockReset().mockResolvedValue(undefined);
});

function submitRecovery() {
  render(
    <MantineTestProvider>
      <RecoverPage />
    </MantineTestProvider>,
  );
  fireEvent.change(screen.getByLabelText(/^E-mail/), { target: { value: 'user@example.com' } });
  fireEvent.click(screen.getByRole('button', { name: 'Enviar link' }));
}

function rejectWith(code: string) {
  sendReset.mockRejectedValueOnce(new FirebaseError(code, `Firebase: Error (${code}).`));
}

describe('Password recovery', () => {
  it('shows the neutral confirmation once the link is sent', async () => {
    submitRecovery();

    expect(await screen.findByText(NEUTRAL)).toBeDefined();
    expect(sendReset).toHaveBeenCalledExactlyOnceWith({}, 'user@example.com');
  });

  it.each(['auth/user-not-found', 'auth/user-disabled'])(
    'shows the very same confirmation for %s, with no error',
    async (code) => {
      rejectWith(code);
      submitRecovery();

      expect(await screen.findByText(NEUTRAL)).toBeDefined();
      expect(screen.queryByRole('button', { name: 'Enviar link' })).toBeNull();
      expect(document.body.textContent).not.toContain('auth/');
    },
  );

  // The near-miss: a failure that says nothing about the account is still an
  // error, with the form kept — otherwise a link that was never sent reads as sent.
  it.each([
    ['auth/too-many-requests', 'Muitas tentativas. Aguarde alguns minutos e tente de novo.'],
    [
      'auth/network-request-failed',
      'Não foi possível conectar. Verifique sua internet e tente de novo.',
    ],
    ['auth/internal-error', 'Não foi possível enviar o link. Tente de novo.'],
  ])('reports %s with fixed copy and keeps the form', async (code, message) => {
    rejectWith(code);
    submitRecovery();

    expect(await screen.findByText(message)).toBeDefined();
    expect(screen.queryByText(NEUTRAL)).toBeNull();
    expect(screen.getByRole('button', { name: 'Enviar link' })).toBeDefined();
    expect(document.body.textContent).not.toContain('auth/');
    expect(document.body.textContent).not.toContain('Firebase');
  });
});
