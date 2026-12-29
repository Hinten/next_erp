import { describe, expect, it } from 'vitest';
import {
  MENSAGEM_CREDENCIAIS_INVALIDAS,
  MENSAGEM_LOGIN_GENERICA,
  MENSAGEM_MUITAS_TENTATIVAS,
  MENSAGEM_RECUPERACAO_EMAIL_INVALIDO,
  MENSAGEM_RECUPERACAO_GENERICA,
  MENSAGEM_SEM_CONEXAO,
  mensagemErroLogin,
  mensagemErroRecuperacao,
} from './authErrorMessage';

describe('mensagemErroLogin', () => {
  it.each([
    'auth/invalid-credential',
    'auth/invalid-login-credentials',
    'auth/wrong-password',
    'auth/user-not-found',
    'auth/user-disabled',
    'auth/invalid-email',
    'auth/missing-password',
  ])('answers the one credential message for %s', (code) => {
    expect(mensagemErroLogin(code)).toBe(MENSAGEM_CREDENCIAIS_INVALIDAS);
  });

  it('never tells an unknown account from a wrong password', () => {
    expect(mensagemErroLogin('auth/user-not-found')).toBe(mensagemErroLogin('auth/wrong-password'));
  });

  // The near-misses: failures that are NOT about the credentials keep their own
  // text, or an operator on a dead connection would be told to retype a password.
  it('keeps a rate limit, a dead connection and an unknown failure apart', () => {
    expect(mensagemErroLogin('auth/too-many-requests')).toBe(MENSAGEM_MUITAS_TENTATIVAS);
    expect(mensagemErroLogin('auth/network-request-failed')).toBe(MENSAGEM_SEM_CONEXAO);
    expect(mensagemErroLogin('auth/internal-error')).toBe(MENSAGEM_LOGIN_GENERICA);
    expect(mensagemErroLogin('')).toBe(MENSAGEM_LOGIN_GENERICA);
    expect(
      new Set([
        MENSAGEM_CREDENCIAIS_INVALIDAS,
        MENSAGEM_MUITAS_TENTATIVAS,
        MENSAGEM_SEM_CONEXAO,
        MENSAGEM_LOGIN_GENERICA,
      ]).size,
    ).toBe(4);
  });

  it('never echoes the code it was given', () => {
    for (const code of ['auth/wrong-password', 'auth/too-many-requests', 'auth/whatever']) {
      expect(mensagemErroLogin(code)).not.toContain('auth/');
    }
  });
});

describe('mensagemErroRecuperacao', () => {
  it.each(['auth/user-not-found', 'auth/user-disabled'])(
    'answers null for %s, so the screen shows its neutral copy',
    (code) => {
      expect(mensagemErroRecuperacao(code)).toBeNull();
    },
  );

  // The near-miss: only the account-existence codes are hidden. A real failure
  // must still be shown, or a link that was never sent would read as sent.
  it('still reports the failures that say nothing about the account', () => {
    expect(mensagemErroRecuperacao('auth/invalid-email')).toBe(MENSAGEM_RECUPERACAO_EMAIL_INVALIDO);
    expect(mensagemErroRecuperacao('auth/too-many-requests')).toBe(MENSAGEM_MUITAS_TENTATIVAS);
    expect(mensagemErroRecuperacao('auth/network-request-failed')).toBe(MENSAGEM_SEM_CONEXAO);
    expect(mensagemErroRecuperacao('auth/internal-error')).toBe(MENSAGEM_RECUPERACAO_GENERICA);
  });
});
