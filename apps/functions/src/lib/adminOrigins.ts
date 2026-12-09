/**
 * The browser origins allowed to call this codebase's `apps/web`-facing
 * callables (#2264): the access administration (`../access/accessApi.ts`) and the
 * product assistant (`../produtos/assistente/assistente.ts`). Both replaced HTTP
 * routes of the deleted `apps/integrations`, which sat behind ONE allow-list — the
 * #821/T5 matcher of its `proxy.ts` — so they share one list here too.
 */
import { logger } from 'firebase-functions';

/** `apps/web`'s dev origin: `pnpm dev`, and the emulator e2e lane's `next start --port 3000`. */
const DEV_ORIGIN = 'http://localhost:3000';

/** One origin exactly as a browser sends it: `scheme://host[:port]`, lowercase, nothing after. */
const EXACT_ORIGIN = /^https?:\/\/[a-z0-9.-]+(?::\d{1,5})?$/;

/**
 * The CSV in `ALLOWED_ADMIN_ORIGINS`, plus `apps/web`'s dev origin ONLY under the
 * functions emulator — where it just keeps the list non-empty, since the
 * emulator's `enableCors` debug feature then reflects ANY origin (an empty list
 * stays CORS-off even there). Unset in a deployed function ⇒ `[]` ⇒ no origin at
 * all (fail closed, as the old HTTP API's `proxy.ts` did in production).
 *
 * Only exact origins pass. `proxy.ts` matched entries literally, but `cors`
 * does not: a lone `*` becomes `Access-Control-Allow-Origin: *`. So `*`,
 * `null`, a path, a trailing slash or uppercase are dropped with a warning —
 * none could ever equal a browser's `Origin` anyway.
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
  const origins: string[] = [];
  for (const entry of (env.ALLOWED_ADMIN_ORIGINS ?? '').split(',')) {
    const origin = entry.trim();
    if (!origin) continue;
    if (EXACT_ORIGIN.test(origin)) origins.push(origin);
    else logger.warn('ALLOWED_ADMIN_ORIGINS: entrada ignorada, não é uma origem exata', { origin });
  }
  if (env.FUNCTIONS_EMULATOR === 'true' && !origins.includes(DEV_ORIGIN)) origins.push(DEV_ORIGIN);
  return origins;
}

/** Computed once per instance, so a dropped entry is warned about once — for every callable. */
export const ADMIN_ORIGINS = adminOrigins();
