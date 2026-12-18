/**
 * The browser origins allowed to call a server surface that `apps/web` reaches
 * cross-origin — the ONE allow-list rule (#821/T5) shared by every Cloud
 * Functions codebase that serves the web: `apps/functions` (the access callables,
 * the product assistant, the MCP console) and `apps/mercado-pago/functions` (the
 * `mercadoPagoApi` router that replaced the Mercado Pago App Hosting routes).
 *
 * Shared because the rule is a security decision, and the copies it replaces had
 * already drifted: the App Hosting `proxy.ts` files admit `apps/web`'s dev origin
 * whenever `NODE_ENV !== 'production'`, and nothing guarantees `NODE_ENV` on a
 * deployed function — so a port of that copy would have opened a production
 * function to `http://localhost:3000`. Here the dev origin is keyed on
 * `FUNCTIONS_EMULATOR`, which only the emulator sets.
 *
 * Pure: no logger, no `process.env` read of its own. The caller passes the
 * environment and the warning sink, so this stays importable from any server
 * codebase without dragging a runtime SDK along.
 *
 * ⚠️ Reached only through the `@delfrance/core/origins` subpath, never the root
 * barrel (`index.barrel.test.ts`) — a server concern no browser bundle needs.
 */

/** `apps/web`'s dev origin: `pnpm dev`, and the emulator e2e lane's `next start --port 3000`. */
export const ORIGEM_DEV_WEB = 'http://localhost:3000';

/** One origin exactly as a browser sends it: `scheme://host[:port]`, lowercase, nothing after. */
const ORIGEM_EXATA = /^https?:\/\/[a-z0-9.-]+(?::\d{1,5})?$/;

/**
 * The CSV in `ALLOWED_ADMIN_ORIGINS`, plus `apps/web`'s dev origin ONLY under the
 * functions emulator — where it just keeps the list non-empty, since the
 * emulator's `enableCors` debug feature then reflects ANY origin (an empty list
 * stays CORS-off even there). Unset in a deployed function ⇒ `[]` ⇒ no origin at
 * all (fail closed, as the old HTTP APIs' `proxy.ts` did in production).
 *
 * Only exact origins pass. `proxy.ts` matched entries literally, but the `cors`
 * middleware does not: a lone `*` becomes `Access-Control-Allow-Origin: *`. So
 * `*`, `null`, a path, a trailing slash or uppercase are dropped — each one
 * reported through `aoDescartar` — since none could ever equal a browser's
 * `Origin` anyway.
 */
export function adminOrigins(
  env: Readonly<Record<string, string | undefined>>,
  aoDescartar: (origin: string) => void = () => {},
): string[] {
  const origins: string[] = [];
  for (const entry of (env.ALLOWED_ADMIN_ORIGINS ?? '').split(',')) {
    const origin = entry.trim();
    if (!origin) continue;
    if (ORIGEM_EXATA.test(origin)) origins.push(origin);
    else aoDescartar(origin);
  }
  if (env.FUNCTIONS_EMULATOR === 'true' && !origins.includes(ORIGEM_DEV_WEB)) {
    origins.push(ORIGEM_DEV_WEB);
  }
  return origins;
}
