/**
 * The Secret Manager secrets every function in this codebase binds.
 *
 * Both functions reach Mercado Pago with a connected account's token, and
 * `loadMercadoPagoContext` reads the app-wide OAuth config (`mercadoPagoOAuthConfig`)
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
