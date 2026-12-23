import { logger } from 'firebase-functions';
import { onRequest, type Response as FunctionsResponse } from 'firebase-functions/v2/https';
import { adminOrigins } from '@delfrance/core/origins';
import { ROTA_LINK_PAGAMENTO } from '@delfrance/schemas';

import { getConta } from '../../lib/http/conta';
import { postLinksCancelar } from '../../lib/http/linksCancelar';
import { postLinksCriar } from '../../lib/http/linksCriar';
import { postLinksSincronizar } from '../../lib/http/linksSincronizar';
import { getOauthCallback } from '../../lib/http/oauthCallback';
import { getOauthStart } from '../../lib/http/oauthStart';
import { enviarResposta, paraRequestWeb } from './http';
import { SEGREDOS_API, vincularSegredos } from './secrets';

/**
 * `mercadoPagoApi` — the Mercado Pago HTTP API that `apps/web` calls, plus the
 * OAuth callback Mercado Pago redirects to, as ONE public gen2 HTTP function. It
 * replaced the `mercado-pago` App Hosting backend (whose Next routes served the
 * same handlers from `lib/http/`), freeing an App Hosting slot.
 *
 * Every path, method, status code and error body `apps/web` can produce is the
 * App Hosting one (the unreachable differences are listed below), so `apps/web`
 * changes only `NEXT_PUBLIC_MERCADO_PAGO_URL`, and the OAuth `redirect_uri`
 * (`MERCADO_PAGO_PUBLIC_URL` + `/api/oauth/mercado-pago/callback`) keeps its
 * path — `MERCADO_PAGO_PUBLIC_URL` becomes this function's root URL.
 *
 * - **Auth** stays per route, in the handlers: the Bearer Firebase ID token +
 *   PERM mask (`verifyCaller`) on `/api/payments/*`, the signed single-use
 *   `state` on the callback. Hence `invoker: 'public'`: a browser presents no
 *   Google identity token, and MP's redirect certainly does not.
 * - **CORS** is the answer the deleted Next `proxy.ts` gave, re-implemented in
 *   `aplicarCors` and fed the SHARED allow-list (`@delfrance/core/origins`):
 *   exact `ALLOWED_ADMIN_ORIGINS` entries, the web dev origin only under the
 *   functions emulator — never the old proxy's `NODE_ENV` key. Hand-rolled, not the SDK's `cors` option, because that one
 *   cannot set `Access-Control-Max-Age`: every Bearer call would pay a fresh
 *   preflight. The allow-origin header is set BEFORE dispatch, so even the
 *   runtime's 500 for an unclassified throw reaches the browser as an HTTP error.
 * - **Contract differences** from the Next routes, none reachable from
 *   `apps/web` (`client.ts` strips a trailing slash and sends only GET/POST with
 *   a `JSON.stringify` body): a trailing slash is a 404 rather than Next's 308, a
 *   HEAD is a 405, and a POST whose body is not valid JSON is rejected by the
 *   functions framework's body parser with its own 400, before this code runs and
 *   so without CORS headers, rather than `lerCorpo`'s `LINK_BODY_INVALIDO`.
 * - **Resources** mirror the App Hosting backend (512 MiB, 1 vCPU, concurrency
 *   80, up to 20 instances) and its 300 s request ceiling: `links/criar` makes
 *   sequential Mercado Pago POSTs. Never `gcf_gen1`/fractional CPU — that forces
 *   concurrency 1.
 */

type Handler = (req: Request) => Promise<Response>;

interface Rota {
  readonly metodo: 'GET' | 'POST';
  readonly handler: Handler;
  /** Extra response headers this route always carries. */
  readonly cabecalhos?: Readonly<Record<string, string>>;
}

/** The OAuth callback URL path — `mercadoPagoRedirectUri()` appends exactly this. */
export const CAMINHO_CALLBACK_OAUTH = '/api/oauth/mercado-pago/callback';

/** Every route the retired App Hosting backend served (bar its health check and the webhook). */
export const ROTAS_API: Readonly<Record<string, Rota>> = {
  '/api/payments/mercado-pago/conta': { metodo: 'GET', handler: getConta },
  '/api/payments/mercado-pago/oauth/start': { metodo: 'GET', handler: getOauthStart },
  [ROTA_LINK_PAGAMENTO.criar]: { metodo: 'POST', handler: postLinksCriar },
  [ROTA_LINK_PAGAMENTO.cancelar]: { metodo: 'POST', handler: postLinksCancelar },
  [ROTA_LINK_PAGAMENTO.sincronizar]: { metodo: 'POST', handler: postLinksSincronizar },
  [CAMINHO_CALLBACK_OAUTH]: {
    metodo: 'GET',
    handler: getOauthCallback,
    // The callback URL carries a live `code` and the `state`: never cache the
    // redirect, and never leak the URL as a Referer to the page it redirects to.
    cabecalhos: { 'Cache-Control': 'private, no-store', 'Referrer-Policy': 'no-referrer' },
  },
};

/**
 * Dispatch one web `Request` to its route: an unknown path is a 404 `{ error }`,
 * a known path with the wrong method a 405 with `Allow`. Unclassified errors from
 * a handler propagate (root CLAUDE.md rule 6) and the runtime answers 500.
 */
export async function rotearMercadoPagoApi(req: Request): Promise<Response> {
  const rota = ROTAS_API[new URL(req.url).pathname];
  if (!rota) return Response.json({ error: 'Rota não encontrada.' }, { status: 404 });
  if (req.method !== rota.metodo) {
    return Response.json(
      { error: 'Método não permitido.' },
      { status: 405, headers: { Allow: rota.metodo } },
    );
  }
  const resposta = await rota.handler(req);
  if (!rota.cabecalhos) return resposta;
  // `Response.redirect` hands back immutable headers — copy rather than mutate.
  const headers = new Headers(resposta.headers);
  for (const [nome, valor] of Object.entries(rota.cabecalhos)) headers.set(nome, valor);
  return new Response(resposta.body, { status: resposta.status, headers });
}

/** The deleted `proxy.ts`'s preflight answer: our two methods, our two headers, cached a day. */
export const CABECALHOS_PREFLIGHT: Readonly<Record<string, string>> = {
  'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
  'Access-Control-Allow-Headers': 'authorization, content-type',
  'Access-Control-Max-Age': '86400',
};

/**
 * Write the CORS headers for one request onto the Express response, BEFORE
 * dispatch: `Vary: Origin` always, the allow-origin only for an origin in the
 * allow-list (echoed exactly — never `*`, never a foreign one), the preflight
 * headers only on an allowed OPTIONS. Returns whether the request was a preflight,
 * which is then answered 204 with no handler run.
 */
export function aplicarCors(
  metodo: string,
  origem: string | string[] | undefined,
  permitidas: ReadonlySet<string>,
  res: Pick<FunctionsResponse, 'setHeader'>,
): boolean {
  res.setHeader('Vary', 'Origin');
  const permitida = typeof origem === 'string' && permitidas.has(origem) ? origem : null;
  if (permitida) res.setHeader('Access-Control-Allow-Origin', permitida);
  if (metodo !== 'OPTIONS') return false;
  if (permitida)
    for (const [nome, valor] of Object.entries(CABECALHOS_PREFLIGHT)) res.setHeader(nome, valor);
  return true;
}

/**
 * The origins allowed to call this API from a browser. Read once per instance
 * (an `ALLOWED_ADMIN_ORIGINS` change needs a redeploy, like every function env);
 * at deploy analysis the variable is absent and the set empty, which is fine —
 * it is read only at request time and is not part of the manifest.
 */
const ORIGENS: ReadonlySet<string> = new Set(
  adminOrigins(process.env, (origin) =>
    logger.warn('ALLOWED_ADMIN_ORIGINS: entrada ignorada, não é uma origem exata', { origin }),
  ),
);

export const mercadoPagoApi = vincularSegredos(
  onRequest(
    {
      invoker: 'public',
      memory: '512MiB',
      cpu: 1,
      concurrency: 80,
      maxInstances: 20,
      timeoutSeconds: 300,
    },
    async (req, res) => {
      if (aplicarCors(req.method, req.headers.origin, ORIGENS, res)) {
        res.status(204).end();
        return;
      }
      await enviarResposta(await rotearMercadoPagoApi(paraRequestWeb(req)), res);
    },
  ),
  SEGREDOS_API,
);
