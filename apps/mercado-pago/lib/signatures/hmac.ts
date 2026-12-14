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
 * Verify a Mercado Pago webhook `x-signature` (secret + manifest HMAC).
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
 * Policy (mirrors the ML route's "obscure URL + refetch" stance, hardened one
 * notch): validate ONLY when `MERCADO_PAGO_WEBHOOK_SECRET` is configured. When
 * it is set and the signature is missing/invalid → reject (`false`). When it is
 * unset → skip the check (`true`): the receiver still re-fetches the payment
 * from the MP API before mutating anything (#531), which is the real security
 * anchor. `rawBody` is accepted for call-site symmetry but unused — MP's
 * manifest never includes the body.
 */
export function verifyMpSignature(req: Request, _rawBody?: string): boolean {
  const secret = process.env.MERCADO_PAGO_WEBHOOK_SECRET;
  if (!secret) return true; // not configured → skip; the refetch is the anchor

  const header = req.headers.get('x-signature');
  if (!header) return false;
  const { ts, v1 } = parseXSignature(header);
  if (!ts || !v1) return false;

  const requestId = req.headers.get('x-request-id') || null;
  // MP puts the resource id in the `data.id` query param; an alphanumeric value
  // must be lowercased before hashing.
  const dataId = new URL(req.url).searchParams.get('data.id')?.toLowerCase() || null;
  const manifest =
    (dataId === null ? '' : `id:${dataId};`) +
    (requestId === null ? '' : `request-id:${requestId};`) +
    `ts:${ts};`;

  return verifyHmac({
    payload: manifest,
    signature: v1,
    secret,
    algorithm: 'sha256',
    encoding: 'hex',
  });
}
