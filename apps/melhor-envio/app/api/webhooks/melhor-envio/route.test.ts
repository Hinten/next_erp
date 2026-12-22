import { createHmac } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from 'vitest';

const h = vi.hoisted(() => ({
  enqueue: vi.fn(async (_payload: unknown) => {}),
  create: vi.fn(async () => {}),
  parse: vi.fn((value: unknown) => value),
  docRef: vi.fn(),
}));

vi.mock('@/lib/firebase/admin', () => ({
  getAdminApp: () => ({ __app: true }),
  getAdminFirestore: () => ({ __db: true }),
}));

vi.mock('@/lib/freight/meTasks', () => ({
  createMelhorEnvioTaskScheduler: () => ({ enqueue: h.enqueue }),
  isMelhorEnvioEnqueueError: (err: unknown) => err instanceof Error,
}));

vi.mock('@delfrance/data/admin/collections', () => ({
  notificacaoMelhorEnvioCollection: {
    parse: h.parse,
    docRef: (...args: unknown[]) => {
      h.docRef(...args);
      return { create: h.create };
    },
    newDocId: () => 'auto-id',
  },
  pedidoCollection: {},
}));

const { POST } = await import('./route');

const SECRET = 'me-webhook-secret';
const URL_WEBHOOK = 'http://localhost:3005/api/webhooks/melhor-envio';

type Encoding = 'base64' | 'hex';

function sign(raw: string, encoding: Encoding, secret = SECRET): string {
  return createHmac('sha256', secret).update(raw).digest(encoding);
}

/** Same length, one character changed; `a`/`b` are valid in both alphabets. */
function flipFirst(signature: string): string {
  return (signature.startsWith('a') ? 'b' : 'a') + signature.slice(1);
}

/** Signs in base64 by default: the shape of the example in ME's webhook doc. */
function req(
  body: unknown,
  opts: { sig?: string; raw?: string; encoding?: Encoding } = {},
): Request {
  const raw = opts.raw ?? JSON.stringify(body);
  const signature = opts.sig ?? sign(raw, opts.encoding ?? 'base64');
  return new Request(URL_WEBHOOK, {
    method: 'POST',
    body: raw,
    headers: { 'content-type': 'application/json', 'x-me-signature': signature },
  });
}

let info: MockInstance<typeof console.info>;

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubEnv('MELHOR_ENVIO_CLIENT_SECRET', SECRET);
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  info = vi.spyOn(console, 'info').mockImplementation(() => {});
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe('POST /api/webhooks/melhor-envio', () => {
  it('returns 500 when the webhook secret is not configured', async () => {
    vi.stubEnv('MELHOR_ENVIO_CLIENT_SECRET', '');
    const res = await POST(req({ event: 'order.posted', data: { id: 'lbl-1' } }));
    expect(res.status).toBe(500);
  });

  it('returns 401 for a missing or invalid signature', async () => {
    const raw = JSON.stringify({ event: 'order.posted', data: { id: 'lbl-1' } });
    const missing = await POST(
      new Request(URL_WEBHOOK, {
        method: 'POST',
        body: raw,
        headers: { 'content-type': 'application/json' },
      }),
    );
    expect(missing.status).toBe(401);

    const invalid = await POST(req({}, { sig: 'deadbeef' }));
    expect(invalid.status).toBe(401);
    expect(h.enqueue).not.toHaveBeenCalled();
    expect(info).not.toHaveBeenCalled();
  });

  describe('X-ME-Signature encoding (base64 only)', () => {
    const BODY = { event: 'order.posted', data: { id: 'lbl-1', status: 'posted' } };
    const RAW = JSON.stringify(BODY);
    const OTHER_RAW = JSON.stringify({ ...BODY, data: { ...BODY.data, status: 'delivered' } });
    // base64 is the doc example's shape: 44 characters, `=`-padded.
    const SHAPE = { base64: /^[A-Za-z0-9+/]{43}=$/, hex: /^[0-9a-f]{64}$/ } as const;

    it('accepts a base64-signed body and logs nothing about the signature', async () => {
      const sig = sign(RAW, 'base64');
      expect(sig).toMatch(SHAPE.base64);

      const res = await POST(req(BODY, { sig }));
      expect(res.status).toBe(200);
      expect(h.enqueue).toHaveBeenCalledOnce();
      expect(info).not.toHaveBeenCalled();
    });

    // Production settled the encoding (75 of 75 deliveries were base64, none
    // hex), so the #2443 hex fallback is gone: the RIGHT digest of the RIGHT
    // body, made with the RIGHT secret, is refused when it arrives as hex.
    it('rejects a correctly keyed HMAC of the same body when it is hex-encoded', async () => {
      const sig = sign(RAW, 'hex');
      expect(sig).toMatch(SHAPE.hex);
      expect(Buffer.from(sig, 'hex').equals(Buffer.from(sign(RAW, 'base64'), 'base64'))).toBe(true);

      const res = await POST(req(BODY, { sig }));
      expect(res.status).toBe(401);
      expect(h.enqueue).not.toHaveBeenCalled();
    });

    it('rejects a base64 signature made with the wrong secret', async () => {
      const res = await POST(req(BODY, { sig: sign(RAW, 'base64', 'not-the-secret') }));
      expect(res.status).toBe(401);
      expect(h.enqueue).not.toHaveBeenCalled();
    });

    it('rejects a valid base64 signature of a DIFFERENT body (near-miss)', async () => {
      const sig = sign(OTHER_RAW, 'base64');
      expect(sig).not.toBe(sign(RAW, 'base64'));

      const res = await POST(req(BODY, { sig }));
      expect(res.status).toBe(401);
      expect(h.enqueue).not.toHaveBeenCalled();

      // The same signature still opens the body it was made for.
      const own = await POST(req(null, { raw: OTHER_RAW, sig }));
      expect(own.status).toBe(200);
    });

    it.each([
      ['base64 missing its last data character', sign(RAW, 'base64').slice(0, -2) + '='],
      ['base64 with one character flipped', flipFirst(sign(RAW, 'base64'))],
      ['hex missing its last character', sign(RAW, 'hex').slice(0, -1)],
      ['hex with one character flipped', flipFirst(sign(RAW, 'hex'))],
      ['hex digest re-encoded as base64 text', Buffer.from(sign(RAW, 'hex')).toString('base64')],
      ['64 characters valid in both alphabets', 'A'.repeat(64)],
      ['neither encoding', 'not a signature!'],
      ['a lone padding character', '='],
    ])('rejects a malformed value without throwing: %s', async (_label, sig) => {
      const res = await POST(req(BODY, { sig }));
      expect(res.status).toBe(401);
      expect(h.enqueue).not.toHaveBeenCalled();
    });
  });

  it('keeps invalid JSON as a deterministic 400', async () => {
    const raw = '{not-json';
    const res = await POST(req(null, { raw }));
    expect(res.status).toBe(400);
    expect(h.enqueue).not.toHaveBeenCalled();
  });

  it.each([null, { ping: true }])('acks irrelevant JSON without enqueueing', async (body) => {
    const res = await POST(req(body));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, received: true });
    expect(h.enqueue).not.toHaveBeenCalled();
  });

  it('enqueues a normalized payload and acks without a Firestore write', async () => {
    const res = await POST(
      req({
        event: 'order.posted',
        data: { id: 'lbl-1', status: 'posted', tracking: 'ME123BR' },
      }),
    );
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, received: true });
    expect(h.enqueue).toHaveBeenCalledWith(
      expect.objectContaining({
        labelId: 'lbl-1',
        event: 'order.posted',
        providerStatus: 'posted',
        tracking: 'ME123BR',
      }),
    );
    expect(h.create).not.toHaveBeenCalled();
  });

  it('persists for the sweep when enqueue fails and still acks', async () => {
    h.enqueue.mockRejectedValueOnce(new Error('cloudtasks permission denied'));
    const res = await POST(req({ event: 'order.posted', data: { id: 'lbl-1', status: 'posted' } }));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, received: true });
    expect(h.create).toHaveBeenCalledOnce();
    expect(h.parse.mock.calls[0]![0]).toMatchObject({
      labelId: 'lbl-1',
      providerStatus: 'posted',
      status: 'failed',
    });
  });

  it('propagates only when enqueue and transient persistence both fail', async () => {
    h.enqueue.mockRejectedValueOnce(new Error('enqueue down'));
    h.create.mockRejectedValueOnce(new Error('firestore down'));
    await expect(
      POST(req({ event: 'order.posted', data: { id: 'lbl-1', status: 'posted' } })),
    ).rejects.toThrow('firestore down');
  });

  it('acks a deterministic validation failure in the fallback', async () => {
    const { ZodError } = await import('zod');
    h.enqueue.mockRejectedValueOnce(new Error('enqueue down'));
    h.parse.mockImplementationOnce(() => {
      throw new ZodError([]);
    });
    const res = await POST(req({ event: 'order.posted', data: { id: 'lbl-1', status: 'posted' } }));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, received: true });
  });
});
