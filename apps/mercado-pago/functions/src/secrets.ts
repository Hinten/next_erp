import type { CloudEvent, CloudFunction } from 'firebase-functions/v2';

/**
 * The Secret Manager secrets this codebase's functions bind — the one list to
 * read before a deploy, since a declared secret that does not exist fails the
 * whole codebase's deploy.
 *
 * ⭐ They are the App Hosting backend's OWN secrets, not copies: one value, one
 * secret, one place to rotate. The SDK's `secrets: ['X']` option can only bind a
 * secret NAMED like the env var (`X` ← `X`), and Firebase wants an env var name
 * shaped like `MERCADO_PAGO_CLIENT_ID`, while these secrets are kebab-case
 * (`mercado-pago-client-id`, wired in `apphosting.yaml`). So each binding names
 * both sides and `vincularSegredos` writes them into the function's manifest
 * entry — `{ key, secret }`, a pair the SDK's manifest type declares and
 * firebase-tools reads as `secret || key`, granting the runtime service account
 * access to `secret`. `secrets.test.ts` pins every pair against `apphosting.yaml`,
 * so the two surfaces cannot drift onto different secrets.
 *
 * `SEGREDOS_MERCADO_PAGO` — the task and the sweep. Both reach Mercado Pago with a
 * connected account's token, and `loadMercadoPagoContext` reads the app-wide OAuth
 * config (`mercadoPagoOAuthConfig`) on EVERY call, refresh or not — so a function
 * without these two throws `MercadoPagoConfigError` before it can fetch a single
 * payment. That is exactly what happened on the first real payment in production
 * (2026-12-16): the receiver acked 200, the task crashed three times and was
 * persisted `failed`, and the pedido never moved. Nothing before that had bound
 * them; App Hosting has them, the functions did not, and no test asked.
 */

/** One binding: the env var the code reads ← the Secret Manager secret that fills it. */
export interface VinculoSegredo {
  /** The env var name the code reads (`process.env[key]`). */
  readonly key: string;
  /** The Secret Manager secret id in the deploy project. */
  readonly secret: string;
}

export const SEGREDOS_MERCADO_PAGO: readonly VinculoSegredo[] = [
  { key: 'MERCADO_PAGO_CLIENT_ID', secret: 'mercado-pago-client-id' },
  { key: 'MERCADO_PAGO_CLIENT_SECRET', secret: 'mercado-pago-client-secret' },
];

/**
 * `receiveMercadoPagoWebhook` alone: the key MP signs `x-signature` with. The
 * receiver never calls the MP API, so it binds neither client credential.
 */
export const SEGREDOS_WEBHOOK: readonly VinculoSegredo[] = [
  { key: 'MERCADO_PAGO_WEBHOOK_SECRET', secret: 'mercado-pago-webhook-secret' },
];

/**
 * `mercadoPagoApi` — the HTTP API + OAuth callback that replaced the App Hosting
 * routes. It reaches Mercado Pago with a connected account's token (conta, links,
 * the OAuth exchange), so it needs the client pair, and it signs and verifies the
 * OAuth `state` (oauth/start + callback), so it needs the state HMAC key.
 */
export const SEGREDOS_API: readonly VinculoSegredo[] = [
  ...SEGREDOS_MERCADO_PAGO,
  { key: 'MERCADO_PAGO_STATE_SECRET', secret: 'mercado-pago-state-secret' },
];

/** Any function the SDK built — each carries the manifest entry the deploy reads. */
type FuncaoComManifesto = Pick<CloudFunction<CloudEvent<unknown>>, '__endpoint'>;

/**
 * Bind `vinculos` to `fn` by writing them into its manifest entry. Use this
 * INSTEAD of the SDK's `secrets:` option (it replaces whatever that set), on the
 * function the SDK just returned:
 *
 * ```ts
 * export const f = vincularSegredos(onSchedule({ … }, handler), SEGREDOS_MERCADO_PAGO);
 * ```
 *
 * (The example names a scheduler on purpose: a CALL of the task trigger in any
 * source file, a comment included, enrols it in `tasks-invoker-inventory.test.js`.)
 */
export function vincularSegredos<F extends FuncaoComManifesto>(
  fn: F,
  vinculos: readonly VinculoSegredo[],
): F {
  const endpoint: FuncaoComManifesto['__endpoint'] = fn.__endpoint;
  endpoint.secretEnvironmentVariables = vinculos.map(({ key, secret }) => ({ key, secret }));
  return fn;
}
