export const LEGAL_FIELDS = [
  { key: 'LEGAL_CONTROLLER_NAME', label: 'Controlador' },
  { key: 'LEGAL_CONTROLLER_CNPJ', label: 'CNPJ' },
  { key: 'LEGAL_PRIVACY_EMAIL', label: 'Contato para privacidade' },
] as const;

export type LegalFieldKey = (typeof LEGAL_FIELDS)[number]['key'];

export interface LegalConfig {
  values: Record<LegalFieldKey, string | null>;
  showMissing: boolean;
}

/**
 * The public controller identity shown on the legal pages, from the three
 * `LEGAL_*` variables. Blank or whitespace-only counts as missing, with no
 * legacy fallback. Missing fields are omitted independently in production; with
 * `NODE_ENV=development` each one is named in a visible notice instead.
 *
 * Pure: the caller passes the environment. The `(legal)` pages pass
 * `process.env` while `next build` prerenders them, so the values are the BUILD
 * environment's, frozen into static HTML — changing one needs a web rebuild and
 * rollout (#2264). Under `next dev` each request renders afresh.
 */
export function readLegalConfig(
  env: Partial<Record<LegalFieldKey | 'NODE_ENV', string | undefined>>,
): LegalConfig {
  return {
    values: {
      LEGAL_CONTROLLER_NAME: env.LEGAL_CONTROLLER_NAME?.trim() || null,
      LEGAL_CONTROLLER_CNPJ: env.LEGAL_CONTROLLER_CNPJ?.trim() || null,
      LEGAL_PRIVACY_EMAIL: env.LEGAL_PRIVACY_EMAIL?.trim() || null,
    },
    showMissing: env.NODE_ENV === 'development',
  };
}
