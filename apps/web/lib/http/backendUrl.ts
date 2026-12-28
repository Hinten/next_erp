/**
 * Which backend URL a page may send the operator's ID token to.
 *
 * Every channel client reads its base URL from a `NEXT_PUBLIC_*_URL` variable
 * that is inlined at BUILD time, and falls back to the sibling app's local dev
 * port when the variable is missing. Every call carries the operator's Firebase
 * ID token in the `Authorization` header, so a production build missing one
 * variable would send that token to a plain-http address. This is the one rule
 * that refuses it, shared by all eight clients.
 *
 * It deliberately keys on the PAGE's protocol rather than on `NODE_ENV`: local
 * development and CI's e2e lanes both serve the app over plain http with no
 * `NEXT_PUBLIC_*_URL` set, and must keep reaching `localhost`.
 */

/** Why a page has no usable backend URL. */
export type MotivoBackendIndisponivel =
  /** The page is `https:` and the backend URL is plain `http:` — the token would travel in clear. */
  | 'inseguro'
  /** The configured value is not an `http(s)` URL at all. */
  | 'url-invalida';

export type BackendResolvido =
  | { readonly ok: true; readonly baseUrl: string }
  | { readonly ok: false; readonly motivo: MotivoBackendIndisponivel };

/**
 * Which backend URL this page may talk to, or why none.
 *
 * - an unset (or blank) variable falls back to `urlPadrao`;
 * - an `https:` page and an `http:` backend is REFUSED (`inseguro`);
 * - an `http:` page may talk to either (local dev, and CI's e2e build);
 * - anything that is not an absolute `http(s)` URL is REFUSED (`url-invalida`).
 *
 * Pure: the page protocol is a parameter, so the rule is testable without a
 * browser.
 */
export function resolverBackend(
  protocoloDaPagina: string,
  urlConfigurada: string | undefined,
  urlPadrao: string,
): BackendResolvido {
  const baseUrl =
    urlConfigurada === undefined || urlConfigurada.trim() === ''
      ? urlPadrao
      : urlConfigurada.trim();
  let url: URL;
  try {
    url = new URL(baseUrl);
  } catch (err) {
    // The WHATWG URL parser throws exactly a TypeError on an unparseable input.
    if (err instanceof TypeError) return { ok: false, motivo: 'url-invalida' };
    throw err;
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') {
    return { ok: false, motivo: 'url-invalida' };
  }
  if (protocoloDaPagina === 'https:' && url.protocol === 'http:') {
    return { ok: false, motivo: 'inseguro' };
  }
  return { ok: true, baseUrl };
}

/** Variables already reported, so one misconfigured build logs once, not per component. */
const reportadas = new Set<string>();

/**
 * {@link resolverBackend} for THIS page, for the clients whose hook answers
 * `Client | null`: the base URL, or `null` when there is none this page may use.
 *
 * `null` is what those hooks already answer while logged out, and every caller
 * treats it as "no client yet" — its buttons stay disabled. That is the right
 * failure here too: no request is made. The reason goes to the console, once
 * per variable, naming the variable to set.
 *
 * ⚠️ `urlConfigurada` must be passed as the literal `process.env.NEXT_PUBLIC_…`
 * expression at the call site: Next inlines only that exact form, so a lookup by
 * `nomeDaVariavel` here would read `undefined` in every browser.
 *
 * Reads `window`, so call it only once a user exists — which never happens
 * during the server pass over a client component.
 */
export function baseUrlDoBackend(
  nomeDaVariavel: string,
  urlConfigurada: string | undefined,
  urlPadrao: string,
): string | null {
  const backend = resolverBackend(window.location.protocol, urlConfigurada, urlPadrao);
  if (backend.ok) return backend.baseUrl;
  if (!reportadas.has(nomeDaVariavel)) {
    reportadas.add(nomeDaVariavel);
    console.error(
      backend.motivo === 'inseguro'
        ? `[backend] ${nomeDaVariavel} is missing or plain http on an https page; its client is disabled. Set it to the backend's https address and rebuild.`
        : `[backend] ${nomeDaVariavel} is not an http(s) URL; its client is disabled. Set it to the backend's https address and rebuild.`,
    );
  }
  return null;
}
