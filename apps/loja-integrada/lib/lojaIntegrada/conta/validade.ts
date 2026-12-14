/**
 * The expiry date an operator types when saving or renewing a Personal Token,
 * checked BEFORE anything else happens: a bad date makes no Loja Integrada call
 * and no read of the credential.
 *
 * The date is copied from the painel, never computed: Loja Integrada shows it,
 * and nothing else tells us when the token lapses. It is stored as 23:59:59 in
 * São Paulo on that civil day (`fimDoDiaNoFuso`), so it reads back as the same
 * date in the panel, the aviso and the sweep.
 *
 * The accepted window — today to today + 120 days, São Paulo civil dates — is
 * `janelaDeValidadeTokenLi` in `@delfrance/schemas`, the SAME function the
 * panel's date picker uses for its bounds. This module only turns it into a
 * verdict with a `code` and a pt-BR sentence.
 *
 * `null` is the operator's explicit "o token não expira" (the painel shows the
 * token with no expiry): accepted as is, with no window, and stored as
 * `tokenExpiraEmMs: null`. It is never turned into a date, and an empty date is
 * never turned into it — the body schema refuses a missing `expiraEm`.
 *
 * Next-free and clock-free: `agoraMs` is a parameter.
 */
import { fimDoDiaNoFuso } from '@delfrance/core/datetime';
import { CODIGO_ERRO_LI, FUSO_FISCAL, janelaDeValidadeTokenLi } from '@delfrance/schemas';

/** An expiry the route accepts, with the instant it is stored as. */
export interface ValidadeAceita {
  readonly ok: true;
  /** The civil date, exactly as received; `null` for "o token não expira". */
  readonly expiraEm: string | null;
  /**
   * ms — 23:59:59 São Paulo on that day: the stored `tokenExpiraEmMs`. `null`
   * exactly when `expiraEm` is.
   */
  readonly tokenExpiraEmMs: number | null;
}

/** A date the route refuses (422), with the `code` the panel keys its copy on. */
export interface ValidadeRecusada {
  readonly ok: false;
  readonly code:
    | typeof CODIGO_ERRO_LI.validadeInvalida
    | typeof CODIGO_ERRO_LI.validadePassada
    | typeof CODIGO_ERRO_LI.validadeDistante;
  readonly motivo: string;
}

export type ValidadeDoToken = ValidadeAceita | ValidadeRecusada;

/**
 * - not a real `YYYY-MM-DD` date (`2026-02-30`, `31/12/2026`, `''`) →
 *   `LI_VALIDADE_INVALIDA`;
 * - before today in São Paulo → `LI_VALIDADE_PASSADA`;
 * - after today + 120 days → `LI_VALIDADE_DISTANTE` (a typo in the year — the
 *   help documents three months; a token with no expiry is `null`, below);
 * - otherwise accepted, both ends inclusive;
 * - `null` ("o token não expira") → accepted with no check: no window applies
 *   to a token with no expiry.
 *
 * The comparisons are on strings: both sides are `YYYY-MM-DD` with a four-digit
 * year (`fimDoDiaNoFuso` refuses any other shape first), so string order is
 * calendar order.
 */
export function validarDataDeValidade(expiraEm: string | null, agoraMs: number): ValidadeDoToken {
  if (expiraEm === null) return { ok: true, expiraEm: null, tokenExpiraEmMs: null };
  const tokenExpiraEmMs = fimDoDiaNoFuso(expiraEm, FUSO_FISCAL);
  if (tokenExpiraEmMs === null) {
    return {
      ok: false,
      code: CODIGO_ERRO_LI.validadeInvalida,
      motivo: 'A validade do token precisa ser uma data real (AAAA-MM-DD).',
    };
  }
  const { desde, ate } = janelaDeValidadeTokenLi(agoraMs);
  if (expiraEm < desde) {
    return {
      ok: false,
      code: CODIGO_ERRO_LI.validadePassada,
      motivo: `A validade do token (${expiraEm}) já passou: o mínimo é hoje, ${desde}.`,
    };
  }
  if (expiraEm > ate) {
    return {
      ok: false,
      code: CODIGO_ERRO_LI.validadeDistante,
      motivo:
        `A validade do token (${expiraEm}) passa do máximo de ${ate}. Confira o ano; ` +
        'se o painel mostra o token sem vencimento, marque "O token não expira".',
    };
  }
  return { ok: true, expiraEm, tokenExpiraEmMs };
}
