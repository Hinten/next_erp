/**
 * The one place `apps/shopee` reads its **Shopee** configuration from the
 * environment.
 *
 * `@delfrance/integrations-shopee` deliberately never touches `process.env` —
 * every value it needs is a parameter — so this module is the boundary where
 * the environment becomes a typed config object.
 *
 * ⚠️ Not the app's only `process.env` reader, and the narrower claim is the
 * true one. In the Next runtime these modules read the environment directly and
 * none of them follows the rule below:
 *
 *  - `lib/firebase/admin.ts` — the Firebase credentials;
 *  - `proxy.ts` — the CORS allow-list;
 *  - `lib/shopee/shopeeTasks.ts` — `SHOPEE_TASKS_REGION`/`FUNCTIONS_REGION`
 *    (handed to `requireRegion`, which trims and THROWS on a blank value, so a
 *    copy of the guard here would be a second, drifting one) and
 *    `SHOPEE_TASKS_DISABLED` (an `=== '1'` opt-in, blank-safe by construction
 *    like `shopeeSandbox`);
 *  - `lib/shopee/notificacoes/orderBackfill.ts` —
 *    `SHOPEE_ORDER_BACKFILL_ENABLED`, the master flag of the step-4 order
 *    backfill, read as the sweep's FIRST statement. Same `=== '1'` opt-in, and
 *    deliberately NOT an `env.ts` export: it is a deploy-time switch read only
 *    by the nested functions codebase, not Shopee CONFIGURATION this app hands
 *    to the package, and the blank-guard rule below buys an `=== '1'`
 *    comparison nothing.
 *  - `lib/shopee/pedidos/arranjoAutomatico.ts` —
 *    `SHOPEE_ARRANJO_AUTOMATICO_DISABLED`, step 15b's automatic-arrange valve,
 *    read PER CALL. Opt-in-to-DISABLE (`=== '1'`; unset or blank leaves the
 *    arrange ON) and NOT an `env.ts` export, for the backfill flag's reason:
 *    only the nested functions codebase (its shipment arm, and the sweep below,
 *    which stops on it) ever loads it.
 *  - `lib/shopee/pedidos/arranjoAutomaticoSweep.ts` —
 *    `SHOPEE_ARRANJO_SWEEP_DISABLED`, the valve of step 15b's five-minute
 *    sweep, read per call as the tick's FIRST gate. Same polarity and same
 *    reason: only the functions codebase's `sweepShopeeAutoArrange` loads it.
 *  - `lib/shopee/estoque/constantesEstoque.ts` — the step-12 stock knobs
 *    (`SHOPEE_STOCK_*`), the app's **second `process.env` reader family**. It
 *    goes through `envInt`/`envFlag` from `@delfrance/data/admin/estoque`, which
 *    already treat a blank value as unset, so the rule below would buy it
 *    nothing; that file's own docblock states the split and is PATH-BOUND to
 *    `tools/deploy-env/preflight.mjs`.
 *  - `lib/shopee/precos/constantesPreco.ts` — the step-13 price knobs
 *    (`SHOPEE_PRICE_*`), the app's **third `process.env` reader family**, and
 *    the only file under `precos/` that reads the environment at all. Same
 *    `envInt` family and the same reason the rule below would buy it nothing;
 *    unlike the stock file it is NOT path-bound to the preflight, because no
 *    price queue rate is env-driven.
 *
 * The nested `functions/` codebase reads more of it still (`options.ts`,
 * `lib/admin.ts`, `tasksInvoker.ts`), which is why no count is stated here: a
 * number goes stale silently and the list is what a reader needs.
 *
 * Scoping the claim to the Shopee CONFIGURATION values is what makes that rule
 * enforceable here instead of an app-wide invariant those readers break.
 *
 * ## Every SHOPEE read is BLANK-GUARDED, never `??`
 *
 * `??` guards only `undefined`/`null`, so a variable declared and left empty
 * (`SHOPEE_PUBLIC_URL=`) reads as a present empty string. That is not a
 * theoretical hole in this repo: the same shape sent Melhor Envio a RELATIVE
 * `redirect_uri` (silently rejected as a mismatch) and left `*_TASKS_REGION`
 * blank in #887. Here it would build the consent URL with an empty callback and
 * the failure would surface at Shopee, not at boot. Blank is treated as unset.
 */
import {
  ShopeeConfigError,
  type ShopeeHosts,
  resolveShopeeHosts,
} from '@delfrance/integrations-shopee';
import { fetchDeEgressoShopee } from './core/egressoShopee';

/**
 * ⚠️ ONE class, re-exported rather than redeclared.
 *
 * A second app-local `ShopeeConfigError` would not be `instanceof` the
 * package's, and `respond.ts` / the OAuth callback both branch on exactly that
 * — so the two copies would map to different HTTP statuses and different
 * redirect slugs depending on which module happened to throw. The package's
 * class already means "OUR misconfiguration", which is precisely what a missing
 * env var is.
 */
export { ShopeeConfigError };

/**
 * The resolved Shopee configuration for this backend.
 *
 * ⚠️ `hosts` rather than the flat `apiHost` / `authHost` pair: `resolveShopeeHosts`
 * already returns the four strings (including the two consent bases) as one
 * value, and copying two of them out would be a second source of truth for the
 * host — the exact drift `hosts.ts` warns about, since a token minted against
 * one API host may not be honoured by another.
 */
export interface ShopeeConfig {
  readonly partnerId: number;
  readonly partnerKey: string;
  readonly hosts: ShopeeHosts;
  readonly redirectUri: string;
  readonly sandbox: boolean;
  /**
   * Override for the `get_variations` path, or `null` for the built-in default.
   * See {@link shopeeVariationsPath}.
   */
  readonly variationsPath: string | null;
  /**
   * The transport for EVERY Shopee call, already bound to the static-egress
   * proxy when {@link shopeeEgressProxyUrl} is set (#1531). Pass it on to every
   * package config: the package makes `fetch` required, so a config that drops
   * it does not compile.
   */
  readonly fetch: typeof globalThis.fetch;
}

/**
 * Trimmed value, or `null` when unset OR blank. Every `SHOPEE_*` read goes
 * through here except `shopeeSandbox` below, whose `=== '1'` is blank-safe by
 * construction (a blank value is production, which is the intended default).
 */
function envValue(name: string): string | null {
  const raw = process.env[name]?.trim();
  return raw != null && raw.length > 0 ? raw : null;
}

function stripTrailingSlash(value: string): string {
  return value.replace(/\/+$/, '');
}

/**
 * Whether to talk to Shopee's sandbox.
 *
 * ⚠️ **OPT-IN**, exactly `'1'` — the OPPOSITE polarity of `MELHOR_ENVIO_SANDBOX`
 * (which is sandbox unless you opt out). Production here reuses the live legacy
 * Flutter application's registered Shopee app, so an unset or typo'd value on a
 * deployed backend must mean PRODUCTION. `'true'`, `'yes'`, `'0'` and `''` are
 * all production; `.env.example` ships `SHOPEE_SANDBOX=1` so local dev is not.
 */
export function shopeeSandbox(): boolean {
  return process.env.SHOPEE_SANDBOX === '1';
}

/**
 * The four Shopee hosts.
 *
 * Precedence is override > flag > documented default, and the two overrides are
 * independent: `SHOPEE_API_HOST` alone leaves the consent host on its default,
 * which is the shape a proxied API egress will need (master plan P2).
 */
export function shopeeHosts(): ShopeeHosts {
  const apiHost = envValue('SHOPEE_API_HOST');
  const authHost = envValue('SHOPEE_AUTH_HOST');
  return resolveShopeeHosts({
    sandbox: shopeeSandbox(),
    ...(apiHost !== null ? { apiHost } : {}),
    ...(authHost !== null ? { authHost } : {}),
  });
}

/**
 * Override for the taxonomy `get_variations` API path, or `null` when unset.
 *
 * ## Why this variable exists at all
 *
 * The `get_variations` documentation page contradicts ITSELF: its `path`, `url`
 * and `test_url` fields all say `/api/v2/product/get_variation_tree`, while all
 * four of its own samples call `/api/v2/product/get_variations`. SETTLED on BR
 * production (2026-11-04): the package defaults to `get_variation_tree`, the
 * path BR serves and the legacy app signs.
 *
 * ⚠️ A wrong path answers HTTP 404 `error_not_found` on BR — the gateway's
 * route-not-served shape (`ShopeeOperacaoNaoServidaError`), not a sign error.
 * The variable stays as an escape hatch, flipped with an environment variable
 * rather than a code change (the technique `hosts.ts` uses for its host
 * contradictions; an App Hosting value still takes effect only on the next
 * rollout), because the SG sandbox staging runs on (`SHOPEE_SANDBOX=1`) was
 * never captured for this operation.
 *
 * ⚠️ Blank-guarded, and SHAPE-agnostic on purpose. This module answers "what
 * did the operator type"; the package's `normalizeApiPath` decides whether that
 * is a usable API path (bare path, leading `/`, no host, no query) and raises
 * `ShopeeConfigError` naming this variable when it is not. Validating it here
 * as well would be a second, drifting copy of that rule — and the package's is
 * the one that runs for every caller, not only for callers who came through
 * `apps/shopee`.
 */
export function shopeeVariationsPath(): string | null {
  return envValue('SHOPEE_VARIATIONS_PATH');
}

/**
 * The OAuth redirect target, absolute.
 *
 * It must match a redirect URL whose DOMAIN is registered on the Shopee app.
 * The localhost default keeps local dev working; a deployed backend with a
 * blank `SHOPEE_PUBLIC_URL` therefore fails at Shopee rather than at boot,
 * which is why the callback's failure log echoes this value.
 */
export function shopeeRedirectUri(): string {
  const base = stripTrailingSlash(envValue('SHOPEE_PUBLIC_URL') ?? 'http://localhost:3009');
  return `${base}/api/oauth/shopee/callback`;
}

/**
 * The push callback URL **exactly as registered with Shopee**, or `null` when
 * unset/blank (the receiver answers 503 — the verifier never runs unconfigured).
 *
 * ⚠️ **Deliberately NOT slash-stripped**, unlike {@link shopeeRedirectUri} and
 * {@link webBase}. This string goes INSIDE the push HMAC base string
 * (`callback_url + '|' + raw_body`), so normalizing it here would silently
 * change every digest we compute and make every genuine push fail
 * verification — with nothing in the failure pointing at a trailing slash.
 * `pushSignature.test.ts` pins that a trailing slash changes the digest.
 *
 * ⚠️ One URL per backend: `guide 18`'s Push Mechanism page takes a single
 * scalar `callback_url` per App, with no per-shop addressing. Registering it is
 * a separate, human step (#1534) — this variable only says what we will sign.
 *
 * ⚠️ WHICH url string Shopee actually signs (configured vs received, scheme,
 * port, trailing slash) is undocumented — `guide 18` says only "URL". The
 * receiver logs configured-vs-received on its first deliveries so the answer
 * comes from live traffic rather than from a guess.
 */
export function shopeePushCallbackUrl(): string | null {
  return envValue('SHOPEE_PUSH_CALLBACK_URL');
}

/**
 * The HMAC key behind every inbound push's `Authorization` header — the
 * console's **Push Partner Key** — or `null` when unset/blank (the receiver
 * answers 503).
 *
 * ⚠️⚠️ **It is NOT `SHOPEE_PARTNER_KEY`, and it must never fall back to it.**
 * `guide 18` says "Retrieve your partner key from your App details", but the
 * live app's Push Mechanism page shows a separate **Live Push Partner Key**,
 * and BR production proved the difference on 2026-12-13: with the callback url
 * byte-exact (`urlConfigurada` equal to the registered url), the console's
 * Verify push answered **401** — the digest computed with the API partner key
 * did not match. The API partner key still signs every API call and the OAuth
 * exchange (`shopeeConfig().partnerKey`); this one only verifies pushes.
 *
 * Why no fallback: a backend missing this value must say so (503 naming
 * `SHOPEE_PUSH_PARTNER_KEY`), not verify against the wrong key and answer 401
 * to every genuine push — that 401 reads as a URL or signature problem, the
 * exact misdirection this variable exists to remove. If an app's push key ever
 * equals its partner key (the sandbox test app verified pushes with the test
 * partner key on 2026-09-09), set this variable to that value explicitly.
 *
 * ⚠️ Never logged and never quoted in an error message: it is a credential.
 */
export function shopeePushPartnerKey(): string | null {
  return envValue('SHOPEE_PUSH_PARTNER_KEY');
}

/**
 * The partner credentials plus the resolved hosts and redirect URI.
 *
 * ⚠️ `partnerId` is parsed with `/^\d+$/` **and** `Number.isSafeInteger`, never
 * `parseInt`. `parseInt('123abc')` answers `123` and `Number('')` answers `0`,
 * and a truncated partner id signs cleanly — the only symptom is `error_sign`
 * on every call, with nothing in the message pointing at the env var.
 *
 * ⚠️ The messages name the VARIABLE and never its value: `SHOPEE_PARTNER_KEY`
 * is the HMAC secret of every API call. It does NOT verify inbound pushes —
 * that is {@link shopeePushPartnerKey}.
 */
export function shopeeConfig(): ShopeeConfig {
  const partnerIdRaw = envValue('SHOPEE_PARTNER_ID');
  if (partnerIdRaw === null) {
    throw new ShopeeConfigError('SHOPEE_PARTNER_ID não configurado no ambiente.');
  }
  if (!/^\d+$/.test(partnerIdRaw)) {
    throw new ShopeeConfigError('SHOPEE_PARTNER_ID deve conter apenas dígitos.');
  }
  const partnerId = Number(partnerIdRaw);
  if (!Number.isSafeInteger(partnerId) || partnerId <= 0) {
    throw new ShopeeConfigError('SHOPEE_PARTNER_ID deve ser um inteiro positivo.');
  }

  const partnerKey = envValue('SHOPEE_PARTNER_KEY');
  if (partnerKey === null) {
    throw new ShopeeConfigError('SHOPEE_PARTNER_KEY não configurado no ambiente.');
  }

  return {
    partnerId,
    partnerKey,
    hosts: shopeeHosts(),
    redirectUri: shopeeRedirectUri(),
    sandbox: shopeeSandbox(),
    variationsPath: shopeeVariationsPath(),
    fetch: fetchDeEgressoShopee(shopeeEgressProxyUrl()),
  };
}

/**
 * The static-egress forward proxy every Shopee call goes through, as a
 * normalised origin (`http://10.8.4.2:3128`), or `null` when unset or blank —
 * the direct path (#1531, runbook `apps/shopee/EGRESS.md`).
 *
 * ⚠️ Read by DOT ACCESS, not through `envValue`: the functions bundle INLINES
 * this value at build time (`functions/build.mjs` `define`, together with the
 * VPC network and subnet it must agree with), and esbuild can only replace a
 * static member expression. On App Hosting it is a plain runtime read.
 *
 * ⚠️ A value that is not a bare `http(s)://host[:port]` origin THROWS rather
 * than falling back to the direct path: with the PII Necessity Declaration ON,
 * the direct path is refused by Shopee anyway, and a typo should name the
 * variable here instead of surfacing as Shopee errors on every call. The
 * messages never echo the value, which may carry proxy credentials.
 */
export function shopeeEgressProxyUrl(): string | null {
  const raw = process.env.SHOPEE_EGRESS_PROXY_URL?.trim();
  if (raw == null || raw.length === 0) return null;
  let url: URL;
  try {
    url = new URL(raw);
  } catch (err) {
    if (err instanceof TypeError) {
      throw new ShopeeConfigError('SHOPEE_EGRESS_PROXY_URL não é uma URL válida.');
    }
    throw err;
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new ShopeeConfigError('SHOPEE_EGRESS_PROXY_URL deve usar http:// ou https://.');
  }
  if (url.pathname !== '/' || url.search !== '' || url.hash !== '') {
    throw new ShopeeConfigError(
      'SHOPEE_EGRESS_PROXY_URL deve ser só a origem do proxy (esquema, host e porta), sem caminho nem consulta.',
    );
  }
  return url.href.replace(/\/$/, '');
}

/**
 * The HMAC key behind the signed OAuth `state`, or `null` when unset.
 *
 * `null` rather than a throw because the two callers answer differently: the
 * authenticated `oauth/start` route returns a 500 naming the variable, while
 * the public callback has no caller to tell and redirects with `reason=config`.
 */
export function shopeeStateSecret(): string | null {
  return envValue('SHOPEE_STATE_SECRET');
}

/** Origin of `apps/web`, where the OAuth callback sends the browser back. */
export function webBase(): string {
  return stripTrailingSlash(envValue('WEB_APP_URL') ?? 'http://localhost:3000');
}
