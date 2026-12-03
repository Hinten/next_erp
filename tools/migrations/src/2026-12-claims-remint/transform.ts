import type { UserRecord } from 'firebase-admin/auth';
import { prepareClaims } from '@delfrance/data/admin/cargo-claims';
import { SUPERUSER_MASK, type Cargo, type Usuario } from '@delfrance/schemas';
import { LEGACY_PERM_CODES } from '../2026-12-acesso-legado/tabelaLegado';

/**
 * #173's bulk claims re-mint — the pure half. The derivation is NOT written
 * here: it is `prepareClaims` (`@delfrance/data/admin/cargo-claims`), the same
 * function the cargo editor's access operations mint with, so a re-minted user
 * and a user later touched by a cargo edit can never disagree. This module adds
 * only what a one-time pass over IMPORTED accounts needs on top of it.
 */

export type UsuarioAcesso = Pick<
  Usuario,
  'cargos' | 'ativo' | 'colaborador' | 'isSuperUser' | 'externalId'
>;

/**
 * An Auth account with no `usuarios` document: no cargo, no superuser — the
 * projection is empty, so any stale `permissions`/`su`/`d_*` claim is REMOVED
 * rather than left standing. `effectiveUsuarioPermissoes` maps it to `0n`.
 */
export const SEM_USUARIO: UsuarioAcesso = {
  cargos: [],
  ativo: true,
  colaborador: false,
  isSuperUser: false,
  externalId: null,
};

const CODIGOS_LEGADOS = new Set(LEGACY_PERM_CODES.map((row) => row.code));

/**
 * Drop the legacy per-code claims (`p8: 3`, `1hp: 1`, …) an imported account
 * may still carry. Nothing reads them any more — the generated rules read
 * `d_*` — and they count against Firebase's 1000-byte claims limit.
 *
 * Matches the EXACT legacy code set, never a pattern: a key this repo or a
 * future feature mints (`d_pedido`, `permissions`, a tenant claim) is kept.
 * `su` is not in the set: `prepareClaims` re-projects it.
 */
export function stripLegacyClaims(claims: Record<string, unknown> | undefined): {
  claims: Record<string, unknown>;
  removidas: string[];
} {
  const kept: Record<string, unknown> = {};
  const removidas: string[] = [];
  for (const [key, value] of Object.entries(claims ?? {})) {
    if (CODIGOS_LEGADOS.has(key)) removidas.push(key);
    else kept[key] = value;
  }
  return { claims: kept, removidas: removidas.sort() };
}

export interface PlanoClaims {
  claims: Record<string, unknown>;
  /** `true` = the account already carries exactly these claims; no write. */
  unchanged: boolean;
  removidas: string[];
  /** Cargo ids the user lists that resolve to no `cargos` document (contribute 0n). */
  cargosAusentes: string[];
}

/**
 * The claims one account should carry. The ceiling is `SUPERUSER_MASK`: this
 * pass acts as the system, not as an operator, so it may mint anything a
 * cargo grants — including `su` for a superuser, which `prepareClaims` refuses
 * under any narrower ceiling.
 *
 * Throws what `prepareClaims` throws (`AccessError` `CLAIMS_TOO_LARGE` when the
 * result exceeds 1000 bytes); `migrate.ts` reports that per account.
 */
export function planejarClaims(
  usuario: UsuarioAcesso | null,
  cargos: Map<string, Pick<Cargo, 'permissoes'>>,
  account: Pick<UserRecord, 'disabled' | 'customClaims'>,
): PlanoClaims {
  const user = usuario ?? SEM_USUARIO;
  const { claims: semLegado, removidas } = stripLegacyClaims(account.customClaims);
  const prepared = prepareClaims(
    user,
    cargos,
    { disabled: account.disabled, customClaims: semLegado },
    SUPERUSER_MASK,
  );
  return {
    claims: prepared.claims,
    // A strip alone is still a change: `prepareClaims` compared against the
    // already-stripped claims, so it cannot see the keys it never received.
    unchanged: prepared.unchanged && removidas.length === 0,
    removidas,
    cargosAusentes: user.cargos.filter((id) => !cargos.has(id)),
  };
}
