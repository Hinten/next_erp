/**
 * The browser origins allowed to call this codebase's `apps/web`-facing
 * callables (#2264): the access administration (`../access/accessApi.ts`) and the
 * product assistant (`../produtos/assistente/assistente.ts`). Both replaced HTTP
 * routes of the deleted `apps/integrations`, which sat behind ONE allow-list — the
 * #821/T5 matcher of its `proxy.ts` — so they share one list here too.
 */
import { logger } from 'firebase-functions';
import { adminOrigins as origensPermitidas } from '@delfrance/core/origins';

/**
 * The rule itself — the `ALLOWED_ADMIN_ORIGINS` CSV, exact origins only, the web
 * dev origin under the functions emulator only — is SHARED with
 * `apps/mercado-pago/functions` through `@delfrance/core/origins`; this binds it
 * to this process's environment and to the functions logger for the dropped
 * entries.
 *
 * Read once, at module load, into {@link ADMIN_ORIGINS}, the `cors` option. That
 * option is not part of the deploy manifest — the installed firebase-functions
 * resolves it per request — so the analysis-time environment is irrelevant; the
 * runtime one arrives through `.env.deploy[.<project-id>]` (DEPLOY.md), and a
 * change needs a redeploy.
 */
export function adminOrigins(
  env: Readonly<Record<string, string | undefined>> = process.env,
): string[] {
  return origensPermitidas(env, (origin) =>
    logger.warn('ALLOWED_ADMIN_ORIGINS: entrada ignorada, não é uma origem exata', { origin }),
  );
}

/** Computed once per instance, so a dropped entry is warned about once — for every callable. */
export const ADMIN_ORIGINS = adminOrigins();
