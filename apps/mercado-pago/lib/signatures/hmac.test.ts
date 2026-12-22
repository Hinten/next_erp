import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createHmac } from 'node:crypto';

import {
  SIGNATURE_ENFORCED_ENV,
  checkMpSignature,
  isMpSignatureEnforced,
  verifyHmac,
} from './hmac';

describe('verifyHmac', () => {
  const secret = 'partner-key';
  const payload = '{"code":3,"shop_id":42}';

  it('accepts a matching hex signature', () => {
    const sig = createHmac('sha256', secret).update(payload).digest('hex');
    expect(verifyHmac({ payload, signature: sig, secret })).toBe(true);
  });

  it('accepts a matching base64 signature', () => {
    const sig = createHmac('sha256', secret).update(payload).digest('base64');
    expect(verifyHmac({ payload, signature: sig, secret, encoding: 'base64' })).toBe(true);
  });

  it('rejects a wrong signature and a wrong secret', () => {
    const sig = createHmac('sha256', secret).update(payload).digest('hex');
    expect(verifyHmac({ payload, signature: 'deadbeef', secret })).toBe(false);
    expect(verifyHmac({ payload, signature: sig, secret: 'wrong' })).toBe(false);
  });
});

/* ---------------------------- checkMpSignature -------------------------- */

const WEBHOOK_SECRET = 'mp-webhook-secret';
const REQUEST_ID = 'req-abc-123';
const TS = '1700000000';
const DATA_ID = 'PAY-987';

/** Compute the manifest HMAC MP expects for a given data.id / request-id / ts. */
function mpManifestHmac(dataId: string, requestId: string, ts: string, secret: string): string {
  const manifest = `id:${dataId.toLowerCase()};request-id:${requestId};ts:${ts};`;
  return createHmac('sha256', secret).update(manifest).digest('hex');
}

function mpRequest(opts: {
  dataId?: string;
  signature?: string | null;
  requestId?: string | null;
  useQueryId?: boolean;
}): Request {
  const key = opts.useQueryId ? 'id' : 'data.id';
  const url = new URL('https://mp.example.com/api/webhooks/mercado-pago');
  if (opts.dataId !== undefined) url.searchParams.set(key, opts.dataId);
  const headers: Record<string, string> = {};
  if (opts.signature !== null && opts.signature !== undefined)
    headers['x-signature'] = opts.signature;
  if (opts.requestId !== null) headers['x-request-id'] = opts.requestId ?? REQUEST_ID;
  return new Request(url.toString(), { method: 'POST', headers });
}

const verdict = (req: Request) => checkMpSignature(req).verdict;

describe('isMpSignatureEnforced', () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it('enforces only on the exact value "1"', () => {
    vi.stubEnv(SIGNATURE_ENFORCED_ENV, '1');
    expect(isMpSignatureEnforced()).toBe(true);
    // Near misses stay report-only, like every other "1" flag in this app.
    for (const valor of ['', '0', 'true', ' 1']) {
      vi.stubEnv(SIGNATURE_ENFORCED_ENV, valor);
      expect(isMpSignatureEnforced(), JSON.stringify(valor)).toBe(false);
    }
  });
});

describe('checkMpSignature', () => {
  beforeEach(() => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
  });
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it('reports skip when the webhook secret is unset, even with no signature at all', () => {
    vi.stubEnv('MERCADO_PAGO_WEBHOOK_SECRET', '');
    expect(verdict(mpRequest({ dataId: DATA_ID, signature: null }))).toBe('skip');
  });

  it('reports whether x-request-id reached us, whatever the verdict', () => {
    vi.stubEnv('MERCADO_PAGO_WEBHOOK_SECRET', WEBHOOK_SECRET);
    const v1 = mpManifestHmac(DATA_ID, REQUEST_ID, TS, WEBHOOK_SECRET);
    const com = mpRequest({ dataId: DATA_ID, signature: `ts=${TS},v1=${v1}` });
    expect(checkMpSignature(com)).toEqual({ verdict: 'ok', hasRequestId: true });
    // What App Hosting delivers: MP signed WITH the request id, the edge stripped it.
    const semRid = mpRequest({ dataId: DATA_ID, requestId: null, signature: `ts=${TS},v1=${v1}` });
    expect(checkMpSignature(semRid)).toEqual({ verdict: 'mismatch', hasRequestId: false });
    vi.stubEnv('MERCADO_PAGO_WEBHOOK_SECRET', '');
    expect(checkMpSignature(semRid)).toEqual({ verdict: 'skip', hasRequestId: false });
  });

  it('accepts a valid x-signature when the secret is set (data.id in query)', () => {
    vi.stubEnv('MERCADO_PAGO_WEBHOOK_SECRET', WEBHOOK_SECRET);
    const v1 = mpManifestHmac(DATA_ID, REQUEST_ID, TS, WEBHOOK_SECRET);
    const req = mpRequest({ dataId: DATA_ID, signature: `ts=${TS},v1=${v1}` });
    expect(verdict(req)).toBe('ok');
  });

  it('lowercases an alphanumeric data.id before hashing', () => {
    vi.stubEnv('MERCADO_PAGO_WEBHOOK_SECRET', WEBHOOK_SECRET);
    // The header is computed over the lowercased id; the query carries mixed case.
    const v1 = mpManifestHmac('pay-987', REQUEST_ID, TS, WEBHOOK_SECRET);
    const req = mpRequest({ dataId: 'PAY-987', signature: `ts=${TS},v1=${v1}` });
    expect(verdict(req)).toBe('ok');
  });

  it('rejects an invalid v1 hash when the secret is set', () => {
    vi.stubEnv('MERCADO_PAGO_WEBHOOK_SECRET', WEBHOOK_SECRET);
    const req = mpRequest({ dataId: DATA_ID, signature: `ts=${TS},v1=deadbeefdeadbeef` });
    expect(verdict(req)).toBe('mismatch');
  });

  it('rejects a signature computed with the wrong secret', () => {
    vi.stubEnv('MERCADO_PAGO_WEBHOOK_SECRET', WEBHOOK_SECRET);
    const v1 = mpManifestHmac(DATA_ID, REQUEST_ID, TS, 'not-the-secret');
    const req = mpRequest({ dataId: DATA_ID, signature: `ts=${TS},v1=${v1}` });
    expect(verdict(req)).toBe('mismatch');
  });

  it('reports absent when the x-signature header is missing but a secret is set', () => {
    vi.stubEnv('MERCADO_PAGO_WEBHOOK_SECRET', WEBHOOK_SECRET);
    expect(verdict(mpRequest({ dataId: DATA_ID, signature: null }))).toBe('absent');
    // An EMPTY header value is absent too, not malformed.
    expect(verdict(mpRequest({ dataId: DATA_ID, signature: '' }))).toBe('absent');
  });

  it('reports malformed for a header missing ts or v1', () => {
    vi.stubEnv('MERCADO_PAGO_WEBHOOK_SECRET', WEBHOOK_SECRET);
    expect(verdict(mpRequest({ dataId: DATA_ID, signature: 'v1=abc' }))).toBe('malformed');
    expect(verdict(mpRequest({ dataId: DATA_ID, signature: `ts=${TS}` }))).toBe('malformed');
    expect(verdict(mpRequest({ dataId: DATA_ID, signature: 'garbage' }))).toBe('malformed');
  });

  it('tolerates spaces and reordered parts in the header', () => {
    vi.stubEnv('MERCADO_PAGO_WEBHOOK_SECRET', WEBHOOK_SECRET);
    const v1 = mpManifestHmac(DATA_ID, REQUEST_ID, TS, WEBHOOK_SECRET);
    const req = mpRequest({ dataId: DATA_ID, signature: `v1=${v1}, ts=${TS}` });
    expect(verdict(req)).toBe('ok');
  });

  /* --- absent fields: MP's doc says REMOVE the part, never keep it empty --- */

  /** HMAC of an exact manifest string, for the absent-field cases. */
  function hmacOf(manifest: string, secret = WEBHOOK_SECRET): string {
    return createHmac('sha256', secret).update(manifest).digest('hex');
  }

  it('drops the id part when data.id is absent, and rejects the empty-part near miss', () => {
    vi.stubEnv('MERCADO_PAGO_WEBHOOK_SECRET', WEBHOOK_SECRET);
    const sem = hmacOf(`request-id:${REQUEST_ID};ts:${TS};`);
    expect(verdict(mpRequest({ signature: `ts=${TS},v1=${sem}` }))).toBe('ok');
    // Near miss: the part kept with an empty value hashes differently.
    const vazio = hmacOf(`id:;request-id:${REQUEST_ID};ts:${TS};`);
    expect(verdict(mpRequest({ signature: `ts=${TS},v1=${vazio}` }))).toBe('mismatch');
  });

  it('drops the request-id part when x-request-id is absent, and rejects the empty-part near miss', () => {
    vi.stubEnv('MERCADO_PAGO_WEBHOOK_SECRET', WEBHOOK_SECRET);
    const sem = hmacOf(`id:${DATA_ID.toLowerCase()};ts:${TS};`);
    const req = (v1: string) =>
      mpRequest({ dataId: DATA_ID, requestId: null, signature: `ts=${TS},v1=${v1}` });
    expect(verdict(req(sem))).toBe('ok');
    const vazio = hmacOf(`id:${DATA_ID.toLowerCase()};request-id:;ts:${TS};`);
    expect(verdict(req(vazio))).toBe('mismatch');
  });

  it('keeps every part when it is present: a manifest that omits one is rejected', () => {
    vi.stubEnv('MERCADO_PAGO_WEBHOOK_SECRET', WEBHOOK_SECRET);
    const semId = hmacOf(`request-id:${REQUEST_ID};ts:${TS};`);
    const semRid = hmacOf(`id:${DATA_ID.toLowerCase()};ts:${TS};`);
    expect(verdict(mpRequest({ dataId: DATA_ID, signature: `ts=${TS},v1=${semId}` }))).toBe(
      'mismatch',
    );
    expect(verdict(mpRequest({ dataId: DATA_ID, signature: `ts=${TS},v1=${semRid}` }))).toBe(
      'mismatch',
    );
  });

  it('does not read the IPN ?id= param into the manifest (only data.id is in the template)', () => {
    vi.stubEnv('MERCADO_PAGO_WEBHOOK_SECRET', WEBHOOK_SECRET);
    // An IPN-shaped URL carries `?id=` and no `data.id`: the id part is absent.
    const sem = hmacOf(`request-id:${REQUEST_ID};ts:${TS};`);
    const comId = mpManifestHmac(DATA_ID, REQUEST_ID, TS, WEBHOOK_SECRET);
    const req = (v1: string) =>
      mpRequest({ dataId: DATA_ID, useQueryId: true, signature: `ts=${TS},v1=${v1}` });
    expect(verdict(req(sem))).toBe('ok');
    expect(verdict(req(comId))).toBe('mismatch');
  });
});
