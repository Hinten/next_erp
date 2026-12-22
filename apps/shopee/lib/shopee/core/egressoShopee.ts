/**
 * The transport of every Shopee Open Platform call this app makes (#1531).
 *
 * Since 2026-10-16 Shopee's IP Address Whitelist is the app's **PII Necessity
 * Declaration** (announcement 1594, `guide 718`): with it ON, buyer name,
 * address and CPF come back unmasked — and EVERY OpenAPI call from an IP the app
 * did not declare is refused, not just the PII-bearing ones. App Hosting and
 * Cloud Functions both leave from Cloud Run's rotating pool, so both surfaces
 * reach Shopee through ONE forward proxy on a VM that owns a reserved static
 * IPv4 (master plan §2.2 option D; the runbook is `apps/shopee/EGRESS.md`).
 * They reach that proxy by its INTERNAL address over Direct VPC egress with
 * `PRIVATE_RANGES_ONLY`, so Firestore, Google APIs and everything else keep the
 * default path.
 *
 * - No proxy configured → a LATE-BOUND `globalThis.fetch`, which is exactly the
 *   behaviour before this module (staging and its sandbox test app, local dev).
 *   Late-bound on purpose: it reads `globalThis.fetch` per call, as the
 *   package's old `c.fetch ?? globalThis.fetch` default did per client, so a
 *   test's `vi.stubGlobal('fetch', …)` and the capture script's guard still
 *   take effect.
 * - A proxy configured → undici's own `fetch` with a `ProxyAgent` dispatcher,
 *   per request and for these calls ONLY — never the process-wide
 *   `NODE_USE_ENV_PROXY`, which would also tunnel the Admin SDK's traffic.
 *
 * ⚠️ undici's `fetch` and its `ProxyAgent` come from the SAME package on
 * purpose. Node's built-in `fetch` is a different undici copy (Node 24.22
 * bundles 7.30.x); handing it a dispatcher from the npm copy works only while
 * both agree on the internal handler API — exactly the coupling this must not
 * depend on.
 *
 * ⚠️ An `https://` target crosses the proxy as a CONNECT tunnel: TLS runs end to
 * end from this process to Shopee, so the proxy learns the host name and
 * nothing else — not the `access_token` in the query, not a buyer's address in
 * a response body.
 */
import { ProxyAgent, fetch as undiciFetch } from 'undici';

type EntradaUndici = Parameters<typeof undiciFetch>[0];
type InitUndici = NonNullable<Parameters<typeof undiciFetch>[1]>;

/** `globalThis.fetch`, read at CALL time rather than captured. */
const fetchDireto: typeof globalThis.fetch = (input, init) => globalThis.fetch(input, init);

/**
 * One agent per process and proxy URL: the agent is the connection pool to the
 * proxy, so building one per call would open a fresh TCP connection each time.
 */
let memo: { readonly url: string; readonly fetch: typeof globalThis.fetch } | null = null;

/**
 * A multipart body, serialised by the undici copy that OWNS Node's global
 * `FormData`.
 *
 * ⚠️ Measured, not assumed (`egressoShopee.test.ts`): npm undici's `fetch` does
 * not recognise Node's built-in `FormData` — it is the OTHER copy's class — and
 * sends it as the string `[object FormData]` with `text/plain`. That would
 * break `upload_image` and `upload_invoice_doc` (the NF-e upload) the moment
 * the proxy is on. The built-in `Response` serialises it exactly as the direct
 * path would, boundary included; the bytes and that `content-type` then cross
 * the npm copy as plain data. Every other body the package sends (a JSON
 * string) needs nothing.
 */
async function initParaUndici(init: RequestInit | undefined): Promise<InitUndici | undefined> {
  if (!(init?.body instanceof FormData)) return init as InitUndici | undefined;
  const serializado = new Response(init.body);
  const cabecalhos: Record<string, string> = Object.fromEntries(new Headers(init.headers));
  const tipo = serializado.headers.get('content-type');
  if (tipo !== null) cabecalhos['content-type'] = tipo;
  return {
    ...(init as InitUndici),
    headers: cabecalhos,
    body: new Uint8Array(await serializado.arrayBuffer()),
  };
}

function criarFetchPeloProxy(proxyUrl: string): typeof globalThis.fetch {
  const dispatcher = new ProxyAgent(proxyUrl);
  return async (input, init) => {
    // The package hands its transport a URL STRING, always (`call.ts`). A
    // `Request` would carry its own method, headers and body, which a
    // field-by-field copy into undici's init could silently drop.
    if (typeof input !== 'string' && !(input instanceof URL)) {
      throw new TypeError(
        'O transporte da Shopee recebe uma URL (string ou URL), nunca um Request.',
      );
    }
    const resposta = await undiciFetch(input as EntradaUndici, {
      ...(await initParaUndici(init)),
      dispatcher,
    });
    // The same WHATWG `Response` surface (status, headers, text, json,
    // arrayBuffer, clone) from the other undici copy; nothing downstream tests
    // `instanceof Response`.
    return resposta as unknown as Response;
  };
}

/**
 * The `fetch` every Shopee client config in this app carries.
 *
 * @param proxyUrl the validated proxy origin from `shopeeEgressProxyUrl()`
 *   (`lib/shopee/env.ts`, the one reader of the variable), or `null` for the
 *   direct path.
 */
export function fetchDeEgressoShopee(proxyUrl: string | null): typeof globalThis.fetch {
  if (proxyUrl === null) return fetchDireto;
  if (memo === null || memo.url !== proxyUrl) {
    memo = { url: proxyUrl, fetch: criarFetchPeloProxy(proxyUrl) };
  }
  return memo.fetch;
}
