/**
 * The Secret Manager secrets this codebase's functions bind — the one list to
 * read before a deploy, since a declared secret that does not exist fails the
 * whole codebase's deploy.
 *
 * `SEGREDOS_MERCADO_PAGO` — the task and the sweep. Both reach Mercado Pago with a
 * connected account's token, and `loadMercadoPagoContext` reads the app-wide OAuth config (`mercadoPagoOAuthConfig`)
 * on EVERY call, refresh or not — so a function without these two throws
 * `MercadoPagoConfigError` before it can fetch a single payment. That is exactly
 * what happened on the first real payment in production (2026-12-16): the receiver
 * acked 200, the task crashed three times and was persisted `failed`, and the
 * pedido never moved. Nothing before that had bound them; App Hosting has them,
 * the functions did not, and no test asked.
 *
 * ⚠️ A firebase-functions secret binds the Secret Manager secret of the SAME name
 * as the env var, so these must exist UPPER_SNAKE in the project. The App Hosting
 * backend reads its copies under its own names (`apphosting.yaml`), so a rotation
 * updates both.
 */
export const SEGREDOS_MERCADO_PAGO: readonly string[] = [
  'MERCADO_PAGO_CLIENT_ID',
  'MERCADO_PAGO_CLIENT_SECRET',
];

/**
 * `receiveMercadoPagoWebhook` alone: the key MP signs `x-signature` with. Same
 * value as the App Hosting backend's `mercado-pago-webhook-secret`, under this
 * UPPER_SNAKE name for the same reason as above — a Reset in the Mercado Pago
 * panel updates both. The receiver never calls the MP API, so it binds neither
 * client credential.
 */
export const SEGREDO_WEBHOOK = 'MERCADO_PAGO_WEBHOOK_SECRET';
