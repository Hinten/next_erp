/**
 * The credential panel's form logic, as pure functions: what each write sends,
 * whether it may be sent yet, and what the operator is told when it succeeds.
 * Kept out of the component so every boundary is pinned without rendering it.
 *
 * ## The version every write carries
 *
 * Both `PUT`s send `versaoEsperada` — the `versaoCredencialUs` of the LAST
 * status the panel holds (the status read, or the previous write's answer). The
 * route compares it with the stored credential and answers 409
 * `LI_CREDENCIAL_ALTERADA` on a mismatch, before any call to Loja Integrada:
 * two operators saving different tokens for one conta must not both see
 * "salvo" (root `CLAUDE.md` rule 7, tier 3). `null` means "I saw no token", and
 * is what a first save sends.
 *
 * ## The token
 *
 * Trimmed at both ENDS only — a paste often carries a trailing line break or a
 * space. Whitespace INSIDE is left alone: the backend refuses it as malformed
 * (`LI_TOKEN_INVALIDO`), and the backend is the authority on what a Personal
 * Token looks like. The route's schema trims the same way, so the two can never
 * disagree about where the token ends.
 *
 * ⚠️ One shape check DOES live here: the length bound. The route's strict body
 * schema caps the trimmed token at `MAX_TOKEN_LI` and refuses anything longer
 * BEFORE its own token check runs, as a 400 `LI_CORPO_INVALIDO` — whose copy
 * says "reload the page, call support", which is wrong for a bad paste. So the
 * field refuses it first ({@link bloqueioDoTokenLi}), with the same bound.
 *
 * ## The expiry: a date, or "o token não expira" — always said explicitly
 *
 * Loja Integrada's help documents a Personal Token as lasting three months, but
 * a painel can show a token with NO expiry. The operator then ticks "O token não
 * expira", and the write sends `expiraEm: null`. ⚠️ An EMPTY date field is never
 * read as "não expira": it keeps the buttons disabled (`sem-data`), and the body
 * builders answer `null` (nothing to send) rather than a `null` date — so a
 * forgotten field can never pass as a token that does not expire.
 */
import {
  type CorpoRenovarValidadeLi,
  type CorpoSalvarCredencialLi,
  type JanelaDeValidadeTokenLi,
  MAX_TOKEN_LI,
  type RespostaCredencialLojaIntegrada,
  SITUACAO_VALIDADE_TOKEN_LI,
  type StatusContaLojaIntegrada,
} from '@delfrance/schemas';

import { dataCivilParaExibicao } from './expiracao';

/** A `YYYY-MM-DD` civil date, the only shape the date picker hands over. */
const DATA_CIVIL = /^\d{4}-\d{2}-\d{2}$/;

/**
 * Whether `expiraEm` is a civil date inside the window the route accepts
 * (`janelaDeValidadeTokenLi`, both ends inclusive). Four-digit-year `YYYY-MM-DD`
 * strings compare in calendar order, so a string comparison is exact here.
 */
export function dataNaJanela(expiraEm: string, janela: JanelaDeValidadeTokenLi): boolean {
  return DATA_CIVIL.test(expiraEm) && expiraEm >= janela.desde && expiraEm <= janela.ate;
}

/** What is wrong with the text in the token field, before anything is sent. */
export type BloqueioDoTokenLi =
  /** Nothing but whitespace in the token field. */
  | 'sem-token'
  /** Longer than `MAX_TOKEN_LI` once trimmed — the route refuses the whole body. */
  | 'token-longo';

/** Why a write cannot be sent yet — each one keeps its button disabled. */
export type BloqueioDoFormularioLi =
  /** The status has not loaded: there is no version to send. */
  | 'sem-status'
  | BloqueioDoTokenLi
  /** No expiry date picked, and "O token não expira" not ticked either. */
  | 'sem-data'
  /** A date outside today..today + 120 days (São Paulo). */
  | 'data-fora-da-janela'
  /** A renewal with no stored token to renew. */
  | 'sem-credencial';

/**
 * The token field's verdict, measured the way the route measures it (trimmed at
 * both ends, then `1..MAX_TOKEN_LI`). The panel calls this on every keystroke and
 * keeps ONLY the verdict: the token itself never enters React state.
 */
export function bloqueioDoTokenLi(token: string): BloqueioDoTokenLi | null {
  const aparado = token.trim();
  if (aparado === '') return 'sem-token';
  if (aparado.length > MAX_TOKEN_LI) return 'token-longo';
  return null;
}

/** What the token field says under a `token-longo` verdict. */
export const MENSAGEM_TOKEN_LONGO =
  `O texto colado tem mais de ${String(MAX_TOKEN_LI)} caracteres: longo demais para um ` +
  'Personal Token. Copie de novo só o token no painel da Loja Integrada.';

/** The expiry part of the form: the date field and the "O token não expira" checkbox. */
export interface ValidadeDoFormularioLi {
  /**
   * The "O token não expira" checkbox. Ticked ⇒ the write sends `expiraEm: null`
   * and the date field plays no part (the panel disables and empties it).
   */
  readonly naoExpira: boolean;
  /** The date field, `YYYY-MM-DD`; `null` while empty — NEVER read as "não expira". */
  readonly expiraEm: string | null;
}

export interface EntradaDoFormularioLi extends ValidadeDoFormularioLi {
  /** {@link bloqueioDoTokenLi} of the field — never the token itself. */
  readonly bloqueioDoToken: BloqueioDoTokenLi | null;
  readonly janela: JanelaDeValidadeTokenLi;
  /** The last status the panel holds; `undefined` while it loads or after it failed. */
  readonly status: StatusContaLojaIntegrada | undefined;
}

/** What is wrong with the expiry part, or `null`: "não expira" needs no date. */
function bloqueioDaValidade(
  e: ValidadeDoFormularioLi & { readonly janela: JanelaDeValidadeTokenLi },
): BloqueioDoFormularioLi | null {
  if (e.naoExpira) return null;
  if (e.expiraEm === null) return 'sem-data';
  if (!dataNaJanela(e.expiraEm, e.janela)) return 'data-fora-da-janela';
  return null;
}

/** Why "Validar e salvar" is disabled, or `null` when it may be sent. */
export function bloqueioAoSalvar(e: EntradaDoFormularioLi): BloqueioDoFormularioLi | null {
  if (e.status === undefined) return 'sem-status';
  if (e.bloqueioDoToken !== null) return e.bloqueioDoToken;
  return bloqueioDaValidade(e);
}

/**
 * Why "Só atualizar a validade" is disabled, or `null`. The token field plays
 * no part: a renewal re-validates the STORED token, which nobody can paste
 * again (Loja Integrada shows it once).
 */
export function bloqueioAoRenovar(
  e: Omit<EntradaDoFormularioLi, 'bloqueioDoToken'>,
): BloqueioDoFormularioLi | null {
  if (e.status === undefined) return 'sem-status';
  if (!e.status.configurado || e.status.versaoCredencialUs === null) return 'sem-credencial';
  return bloqueioDaValidade(e);
}

/**
 * The `expiraEm` a write sends: `null` when "O token não expira" is ticked, the
 * picked date otherwise — and `undefined` when there is neither, so an empty
 * date field can never go out as "não expira".
 */
function expiraEmDoEnvio(v: ValidadeDoFormularioLi): string | null | undefined {
  if (v.naoExpira) return null;
  return v.expiraEm === null ? undefined : v.expiraEm;
}

/**
 * The save body, exactly the route's three keys: the token trimmed at both
 * ends, the picked date (or `null` for "o token não expira"), and the version of
 * the status the operator saw. `null` — nothing to send — when the form has
 * neither a date nor "não expira".
 */
export function montarCorpoSalvar(
  token: string,
  validade: ValidadeDoFormularioLi,
  status: StatusContaLojaIntegrada,
): CorpoSalvarCredencialLi | null {
  const expiraEm = expiraEmDoEnvio(validade);
  if (expiraEm === undefined) return null;
  return { token: token.trim(), expiraEm, versaoEsperada: status.versaoCredencialUs };
}

/**
 * The renewal body, or `null` when there is no stored credential to renew (its
 * version is never `null` on the wire: there is always a token to renew), or
 * when the form has neither a date nor "não expira". A renewal moves the stored
 * token between a date and no expiry, either way.
 */
export function montarCorpoRenovar(
  validade: ValidadeDoFormularioLi,
  status: StatusContaLojaIntegrada,
): CorpoRenovarValidadeLi | null {
  if (!status.configurado || status.versaoCredencialUs === null) return null;
  const expiraEm = expiraEmDoEnvio(validade);
  if (expiraEm === undefined) return null;
  return { expiraEm, versaoEsperada: status.versaoCredencialUs };
}

/**
 * A write's answer as the status the panel caches — `reconexaoResolvida` is
 * about the write, not the conta, so it is dropped. The next write then carries
 * THIS answer's version, which is the credential's version now.
 */
export function statusDaResposta(r: RespostaCredencialLojaIntegrada): StatusContaLojaIntegrada {
  return {
    configurado: r.configurado,
    expiraEm: r.expiraEm,
    diasParaExpirar: r.diasParaExpirar,
    situacaoValidade: r.situacaoValidade,
    atualizadoEmMs: r.atualizadoEmMs,
    versaoCredencialUs: r.versaoCredencialUs,
    reconexaoPendente: r.reconexaoPendente,
  };
}

/** `' A reconexão pendente foi resolvida.'` when the write closed the park's aviso. */
function sufixoReconexao(r: RespostaCredencialLojaIntegrada): string {
  return r.reconexaoResolvida ? ' A reconexão pendente foi resolvida.' : '';
}

/**
 * `' Validade até 31/12/2026.'`, `' O token não expira.'` for a token saved with
 * no expiry, or nothing when the answer carries neither.
 */
function ateADataDe(r: RespostaCredencialLojaIntegrada): string {
  if (r.situacaoValidade === SITUACAO_VALIDADE_TOKEN_LI.naoExpira) return ' O token não expira.';
  return r.expiraEm === null ? '' : ` Validade até ${dataCivilParaExibicao(r.expiraEm)}.`;
}

/** What a successful save says. */
export function mensagemSalvo(r: RespostaCredencialLojaIntegrada): string {
  return `Token validado e salvo.${ateADataDe(r)}${sufixoReconexao(r)}`;
}

/** What a successful renewal says. */
export function mensagemRenovado(r: RespostaCredencialLojaIntegrada): string {
  return `Token salvo revalidado na Loja Integrada.${ateADataDe(r)}${sufixoReconexao(r)}`;
}

/** What a successful removal says. */
export const MENSAGEM_REMOVIDO =
  'Token removido. A conta fica sem credencial até um novo Personal Token ser salvo.';
