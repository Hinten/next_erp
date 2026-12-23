/**
 * Fixed Portuguese copy for the errors the sign-in and password-recovery
 * screens can show.
 *
 * The SDK's own `message` is never displayed: it is English, it carries the
 * raw error code, and it distinguishes "no such account" from "wrong password",
 * which a sign-in screen should not tell apart. Every credential failure
 * therefore reads the same. Keyed on `FirebaseError.code`, the stable part of
 * the error.
 */

/** Every code that means "these credentials did not sign anyone in". */
const CREDENTIAL_CODES: ReadonlySet<string> = new Set([
  'auth/invalid-credential',
  'auth/invalid-login-credentials',
  'auth/wrong-password',
  'auth/user-not-found',
  'auth/user-disabled',
  'auth/invalid-email',
  'auth/missing-password',
  'auth/missing-email',
]);

export const MENSAGEM_CREDENCIAIS_INVALIDAS = 'E-mail ou senha inválidos.';
export const MENSAGEM_MUITAS_TENTATIVAS =
  'Muitas tentativas. Aguarde alguns minutos e tente de novo.';
export const MENSAGEM_SEM_CONEXAO =
  'Não foi possível conectar. Verifique sua internet e tente de novo.';
export const MENSAGEM_LOGIN_GENERICA = 'Não foi possível entrar. Tente de novo.';
export const MENSAGEM_RECUPERACAO_EMAIL_INVALIDO = 'Informe um e-mail válido.';
export const MENSAGEM_RECUPERACAO_GENERICA = 'Não foi possível enviar o link. Tente de novo.';

/** What the login screen shows for a failed sign-in. */
export function mensagemErroLogin(code: string): string {
  if (CREDENTIAL_CODES.has(code)) return MENSAGEM_CREDENCIAIS_INVALIDAS;
  if (code === 'auth/too-many-requests') return MENSAGEM_MUITAS_TENTATIVAS;
  if (code === 'auth/network-request-failed') return MENSAGEM_SEM_CONEXAO;
  return MENSAGEM_LOGIN_GENERICA;
}

/**
 * What the recovery screen shows for a failed "send me a link", or `null` when
 * the failure must look exactly like success.
 *
 * `null` is for the codes that say whether the address has an account: the
 * screen then shows its neutral "if this e-mail is registered…" copy, the same
 * as for a link that really was sent. (With e-mail enumeration protection on in
 * the project, the service answers success for those itself; this keeps the
 * screen neutral where it is off.)
 */
export function mensagemErroRecuperacao(code: string): string | null {
  if (code === 'auth/user-not-found' || code === 'auth/user-disabled') return null;
  if (code === 'auth/invalid-email' || code === 'auth/missing-email') {
    return MENSAGEM_RECUPERACAO_EMAIL_INVALIDO;
  }
  if (code === 'auth/too-many-requests') return MENSAGEM_MUITAS_TENTATIVAS;
  if (code === 'auth/network-request-failed') return MENSAGEM_SEM_CONEXAO;
  return MENSAGEM_RECUPERACAO_GENERICA;
}
