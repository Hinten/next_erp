import { verifyHmac } from '@delfrance/data/admin/signatures';

export { verifyHmac, type HmacVerifyInput } from '@delfrance/data/admin/signatures';

/**
 * Parse Mercado Pago's `x-signature` header — a comma-separated key/value list
 * `ts=<unix-ts>,v1=<hex-hmac>` (order not guaranteed, stray spaces tolerated).
 * Returns the `ts` and `v1` parts (either may be `null` when absent).
 */
function parseXSignature(header: string): { ts: string | null; v1: string | null } {
  let ts: string | null = null;
  let v1: string | null = null;
  for (const part of header.split(',')) {
    const eq = part.indexOf('=');
    if (eq < 0) continue;
    const key = part.slice(0, eq).trim();
    const value = part.slice(eq + 1).trim();
    if (key === 'ts') ts = value || null;
    else if (key === 'v1') v1 = value || null;
  }
  return { ts, v1 };
}

/**
 * What checking a notification's `x-signature` found:
 * - `skip`      — no `MERCADO_PAGO_WEBHOOK_SECRET` configured, nothing to check;
 * - `ok`        — the HMAC matches;
 * - `absent`    — the request carries no `x-signature` header;
 * - `malformed` — the header lacks its `ts` or `v1` part;
 * - `mismatch`  — the HMAC does not match (wrong secret, or a manifest input
 *                 changed in transit — see `hasRequestId`).
 */
export type MpSignatureVerdict = 'ok' | 'skip' | 'absent' | 'malformed' | 'mismatch';

export interface MpSignatureCheck {
  verdict: MpSignatureVerdict;
  /**
   * Whether the request reached us carrying `x-request-id`. MP always sends it
   * and signs it, but Firebase App Hosting's edge STRIPS it before the container
   * sees it (proven 2026-12-16 with signed probes: a request sent with the header
   * verifies only against a manifest WITHOUT it). While this is false on every
   * request, a real MP signature can never come out `ok` on App Hosting. The
   * edge drops every header whose name STARTS WITH `x-request-id`; plain Cloud
   * Run keeps it, which is why `receiveMercadoPagoWebhook` (functions) exists.
   */
  hasRequestId: boolean;
}

/**
 * Env flag that turns the signature check from report-only into a gate: `"1"`
 * rejects every verdict other than `ok`/`skip` with 401; anything else (unset
 * included) only logs the verdict. Read on every request — a console var on App
 * Hosting (where it must stay unset), `.env.deploy.<projectId>` on the function.
 */
export const SIGNATURE_ENFORCED_ENV = 'MERCADO_PAGO_WEBHOOK_SIGNATURE_ENFORCED';

export function isMpSignatureEnforced(): boolean {
  return process.env[SIGNATURE_ENFORCED_ENV] === '1';
}

/**
 * Check a Mercado Pago webhook `x-signature` (secret + manifest HMAC).
 *
 * MP does NOT sign the request BODY; instead it signs a manifest built from the
 * `data.id` query param, the `x-request-id` header and the signature `ts`:
 *   `id:<data.id lowercased>;request-id:<x-request-id>;ts:<ts>;`
 * hashed HMAC-SHA256 with the app's webhook secret, hex-encoded, compared
 * against the header's `v1` part.
 *
 * Per MP's Webhooks doc ("Validate notification origin", re-read 2026-12-14):
 * when `data.id` or `x-request-id` is absent, its part is REMOVED from the
 * manifest — not kept with an empty value (`id:;` hashes to a different
 * digest). Only the `data.id` query param counts: the legacy IPN form's `?id=`
 * is not part of the template, and MP states IPN cannot be validated with the
 * secret at all.
 *
 * This only REPORTS: the caller decides what a verdict means. The receiver
 * rejects on it only when `isMpSignatureEnforced()`, and otherwise logs it —
 * the real security anchor is that the task handler re-fetches the payment from
 * the MP API with the account's own token before mutating anything (#531), so a
 * forged notification can at most make us re-read a real payment of ours.
 * Without `MERCADO_PAGO_WEBHOOK_SECRET` the verdict is `skip`. MP's manifest
 * never includes the body.
 */
export function checkMpSignature(req: Request): MpSignatureCheck {
  const requestId = req.headers.get('x-request-id') || null;
  const hasRequestId = requestId !== null;
  const secret = process.env.MERCADO_PAGO_WEBHOOK_SECRET;
  if (!secret) return { verdict: 'skip', hasRequestId };

  const header = req.headers.get('x-signature');
  if (!header) return { verdict: 'absent', hasRequestId };
  const { ts, v1 } = parseXSignature(header);
  if (!ts || !v1) return { verdict: 'malformed', hasRequestId };

  // MP puts the resource id in the `data.id` query param; an alphanumeric value
  // must be lowercased before hashing.
  const dataId = new URL(req.url).searchParams.get('data.id')?.toLowerCase() || null;
  const manifest =
    (dataId === null ? '' : `id:${dataId};`) +
    (requestId === null ? '' : `request-id:${requestId};`) +
    `ts:${ts};`;

  const valid = verifyHmac({
    payload: manifest,
    signature: v1,
    secret,
    algorithm: 'sha256',
    encoding: 'hex',
  });
  return { verdict: valid ? 'ok' : 'mismatch', hasRequestId };
}
