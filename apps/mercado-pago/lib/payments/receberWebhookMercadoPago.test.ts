import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from 'vitest';
import { createHmac } from 'node:crypto';

// `receberWebhookMercadoPago`, end to end with the dependencies the receiver's
// hosts bind (the admin handle, the task scheduler, `console`). It was the App
// Hosting route's suite, kept when that route was retired: the public function
// `receiveMercadoPagoWebhook` (functions/src/receiveWebhook.test.ts) covers the
// Express bridge, this covers the receiver. The receiver enqueues via the task
// scheduler and (only on enqueue failure) persists via the admin handle. Mock the
// scheduler + admin + collections so its own logic (signature, parse, enqueue,
// fallback, ack) runs real.
const h = vi.hoisted(() => ({
  enqueue: vi.fn(async (_payload: unknown) => {}),
  create: vi.fn(async () => {}),
  docRef: vi.fn(),
  parse: vi.fn((f: unknown) => f),
  newDocId: vi.fn(() => 'auto-id'),
}));

vi.mock('@/lib/firebase/admin', () => ({ getAdminFirestore: () => ({}) }));

vi.mock('@/lib/payments/mpTasks', () => ({
  createMpTaskScheduler: () => ({ enqueue: h.enqueue }),
}));

vi.mock('@delfrance/data/admin/collections', () => ({
  notificacaoMercadoPagoCollection: {
    docRef: (...args: unknown[]) => {
      h.docRef(...args);
      return { create: h.create };
    },
    parse: h.parse,
    newDocId: h.newDocId,
  },
  metodoPagamentoCollection: {},
  credenciaisMetodoPgtoCollection: {},
}));

const { getAdminFirestore } = await import('@/lib/firebase/admin');
const { createMpTaskScheduler } = await import('@/lib/payments/mpTasks');
const { receberWebhookMercadoPago } = await import('./receptorWebhook');

async function POST(request: Request): Promise<Response> {
  const resposta = await receberWebhookMercadoPago(request, {
    db: getAdminFirestore,
    criarScheduler: createMpTaskScheduler,
    log: console,
  });
  return Response.json(resposta.body, { status: resposta.status });
}

const WEBHOOK_SECRET = 'mp-webhook-secret';
const TS = '1700000000';

function signature(dataId: string, requestId: string, secret: string): string {
  const manifest = `id:${dataId.toLowerCase()};request-id:${requestId};ts:${TS};`;
  const v1 = createHmac('sha256', secret).update(manifest).digest('hex');
  return `ts=${TS},v1=${v1}`;
}

function req(
  body: unknown,
  opts: { dataId?: string; headers?: Record<string, string> } = {},
): Request {
  const url = new URL('http://localhost:3007/api/webhooks/mercado-pago');
  if (opts.dataId) url.searchParams.set('data.id', opts.dataId);
  return new Request(url.toString(), {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...opts.headers },
    body: typeof body === 'string' ? body : JSON.stringify(body),
  });
}

const paymentBody = (over: Record<string, unknown> = {}) => ({
  id: 'notif-1',
  type: 'payment',
  live_mode: true,
  user_id: 55,
  data: { id: 987 },
  ...over,
});

/** The receiver's one info line (`signature ok`), muted and observed. */
let info: MockInstance;

beforeEach(() => {
  vi.clearAllMocks();
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  info = vi.spyOn(console, 'info').mockImplementation(() => {});
});

afterEach(() => {
  vi.unstubAllEnvs();
});

describe('receberWebhookMercadoPago', () => {
  it('enqueues a well-formed payment notification and acks 200 without a Firestore write', async () => {
    vi.stubEnv('MERCADO_PAGO_WEBHOOK_SECRET', ''); // signature skipped
    const res = await POST(req(paymentBody()));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ received: true });
    expect(h.enqueue).toHaveBeenCalledOnce();
    // the lean payload is enqueued
    expect(h.enqueue.mock.calls[0]![0]).toMatchObject({
      id: 'notif-1',
      paymentId: '987',
      topic: 'payment',
      collectorUserId: 55,
      liveMode: true,
    });
    expect(h.create).not.toHaveBeenCalled(); // happy path writes nothing
  });

  it('acks without enqueuing on noise (missing topic/id) and on bad JSON', async () => {
    vi.stubEnv('MERCADO_PAGO_WEBHOOK_SECRET', '');
    const noise = await POST(req({ type: 'payment' })); // no payment id
    expect(noise.status).toBe(200);
    expect(await noise.json()).toEqual({ received: true });
    expect((await POST(req('{not json'))).status).toBe(200);
    expect(h.enqueue).not.toHaveBeenCalled();
    expect(h.create).not.toHaveBeenCalled();
  });

  it('falls back to persisting the notification as failed when the enqueue fails, still acks 200', async () => {
    vi.stubEnv('MERCADO_PAGO_WEBHOOK_SECRET', '');
    h.enqueue.mockRejectedValueOnce(new Error('permission denied on cloudtasks.enqueue'));
    const res = await POST(req(paymentBody({ id: 'notif-9' })));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ received: true });
    expect(h.create).toHaveBeenCalledOnce();
    expect(h.parse.mock.calls[0]![0]).toMatchObject({ id: 'notif-9', status: 'failed' });
  });

  it('propagates a 5xx only when BOTH the enqueue and a TRANSIENT persist fallback fail', async () => {
    vi.stubEnv('MERCADO_PAGO_WEBHOOK_SECRET', '');
    h.enqueue.mockRejectedValueOnce(new Error('enqueue down'));
    h.create.mockRejectedValueOnce(new Error('firestore down'));
    await expect(POST(req(paymentBody()))).rejects.toThrow('firestore down');
  });

  it('drops (acks 200, never 5xx-loops) when the enqueue fails and the persist is a deterministic validation error', async () => {
    vi.stubEnv('MERCADO_PAGO_WEBHOOK_SECRET', '');
    const { ZodError } = await import('zod');
    h.enqueue.mockRejectedValueOnce(new Error('enqueue down'));
    h.parse.mockImplementationOnce(() => {
      throw new ZodError([]);
    });
    const res = await POST(req(paymentBody()));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ received: true });
  });

  /* ------------------------------- signature ----------------------------- */

  it('accepts and enqueues when a valid x-signature is present and the secret is set', async () => {
    vi.stubEnv('MERCADO_PAGO_WEBHOOK_SECRET', WEBHOOK_SECRET);
    const res = await POST(
      req(paymentBody(), {
        dataId: '987',
        headers: {
          'x-signature': signature('987', 'rid-1', WEBHOOK_SECRET),
          'x-request-id': 'rid-1',
        },
      }),
    );
    expect(res.status).toBe(200);
    expect(h.enqueue).toHaveBeenCalledOnce();
  });

  it('ENFORCED: rejects with 401 (no enqueue) when the signature is invalid', async () => {
    vi.stubEnv('MERCADO_PAGO_WEBHOOK_SECRET', WEBHOOK_SECRET);
    vi.stubEnv('MERCADO_PAGO_WEBHOOK_SIGNATURE_ENFORCED', '1');
    const res = await POST(
      req(paymentBody(), {
        dataId: '987',
        headers: { 'x-signature': `ts=${TS},v1=deadbeef`, 'x-request-id': 'rid-1' },
      }),
    );
    expect(res.status).toBe(401);
    expect(h.enqueue).not.toHaveBeenCalled();
    expect(console.warn).toHaveBeenCalledWith(
      '[mercado-pago/webhook] signature mismatch — rejected',
      expect.objectContaining({ verdict: 'mismatch', enforced: true }),
    );
  });

  it('ENFORCED: rejects with 401 when the x-signature header is absent', async () => {
    vi.stubEnv('MERCADO_PAGO_WEBHOOK_SECRET', WEBHOOK_SECRET);
    vi.stubEnv('MERCADO_PAGO_WEBHOOK_SIGNATURE_ENFORCED', '1');
    const res = await POST(req(paymentBody(), { dataId: '987' }));
    expect(res.status).toBe(401);
    expect(h.enqueue).not.toHaveBeenCalled();
  });

  it('ENFORCED: still accepts a valid signature, and skips the check without a secret', async () => {
    vi.stubEnv('MERCADO_PAGO_WEBHOOK_SIGNATURE_ENFORCED', '1');
    vi.stubEnv('MERCADO_PAGO_WEBHOOK_SECRET', WEBHOOK_SECRET);
    const valida = await POST(
      req(paymentBody(), {
        dataId: '987',
        headers: {
          'x-signature': signature('987', 'rid-1', WEBHOOK_SECRET),
          'x-request-id': 'rid-1',
        },
      }),
    );
    expect(valida.status).toBe(200);
    vi.stubEnv('MERCADO_PAGO_WEBHOOK_SECRET', '');
    const semSegredo = await POST(req(paymentBody(), { dataId: '987' }));
    expect(semSegredo.status).toBe(200);
    expect(h.enqueue).toHaveBeenCalledTimes(2);
  });

  it('REPORT-ONLY (flag unset): the App Hosting case — x-request-id stripped — is logged and still enqueued', async () => {
    vi.stubEnv('MERCADO_PAGO_WEBHOOK_SECRET', WEBHOOK_SECRET);
    // MP signed WITH its request id; the edge delivered the request without it.
    const assinado = signature('987', 'rid-1', WEBHOOK_SECRET);
    const res = await POST(
      req(paymentBody(), { dataId: '987', headers: { 'x-signature': assinado } }),
    );
    expect(res.status).toBe(200);
    expect(h.enqueue).toHaveBeenCalledOnce();
    expect(console.warn).toHaveBeenCalledWith(
      '[mercado-pago/webhook] signature mismatch — accepted (not enforced)',
      {
        verdict: 'mismatch',
        enforced: false,
        hasRequestId: false,
        headerNames: ['content-type', 'x-signature'],
      },
    );
    // Header NAMES only: the signature value never reaches the log.
    expect(JSON.stringify(vi.mocked(console.warn).mock.calls)).not.toContain(assinado);
  });

  it('REPORT-ONLY: logs an absent signature and accepts it', async () => {
    vi.stubEnv('MERCADO_PAGO_WEBHOOK_SECRET', WEBHOOK_SECRET);
    const res = await POST(req(paymentBody(), { dataId: '987' }));
    expect(res.status).toBe(200);
    expect(h.enqueue).toHaveBeenCalledOnce();
    expect(console.warn).toHaveBeenCalledWith(
      '[mercado-pago/webhook] signature absent — accepted (not enforced)',
      expect.objectContaining({ verdict: 'absent', enforced: false }),
    );
  });

  it('REPORT-ONLY: a flag value other than "1" does not enforce (near miss)', async () => {
    vi.stubEnv('MERCADO_PAGO_WEBHOOK_SECRET', WEBHOOK_SECRET);
    vi.stubEnv('MERCADO_PAGO_WEBHOOK_SIGNATURE_ENFORCED', 'true');
    const res = await POST(
      req(paymentBody(), {
        dataId: '987',
        headers: { 'x-signature': `ts=${TS},v1=deadbeef`, 'x-request-id': 'rid-1' },
      }),
    );
    expect(res.status).toBe(200);
    expect(h.enqueue).toHaveBeenCalledOnce();
  });

  it('logs a valid signature at info level, without header names', async () => {
    vi.stubEnv('MERCADO_PAGO_WEBHOOK_SECRET', WEBHOOK_SECRET);
    await POST(
      req(paymentBody(), {
        dataId: '987',
        headers: {
          'x-signature': signature('987', 'rid-1', WEBHOOK_SECRET),
          'x-request-id': 'rid-1',
        },
      }),
    );
    expect(info).toHaveBeenCalledWith('[mercado-pago/webhook] signature ok', {
      verdict: 'ok',
      enforced: false,
      hasRequestId: true,
    });
    expect(console.warn).not.toHaveBeenCalled();
  });

  /* ------------------------------ unsigned feed ---------------------------- */

  const feedBody = {
    resource: 'https://api.mercadopago.com/v1/payments/987654321',
    topic: 'payment',
  };

  it('ENFORCED: acks an unsigned feed body with 200, enqueues nothing, logs ONE id-free line', async () => {
    vi.stubEnv('MERCADO_PAGO_WEBHOOK_SECRET', WEBHOOK_SECRET);
    vi.stubEnv('MERCADO_PAGO_WEBHOOK_SIGNATURE_ENFORCED', '1');
    // MP's IPN shape: the payment id rides the query too — still never enqueued.
    const res = await POST(
      req(feedBody, { dataId: '987654321', headers: { 'user-agent': 'go-loco/restful' } }),
    );
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ received: true });
    expect(h.enqueue).not.toHaveBeenCalled();
    expect(h.create).not.toHaveBeenCalled();
    // Decided before the signature verdict: no signature line at all.
    expect(console.warn).not.toHaveBeenCalled();
    expect(info).toHaveBeenCalledOnce();
    expect(info).toHaveBeenCalledWith('[mercado-pago/webhook] feed', {
      formato: 'feed',
      topic: 'payment',
      resource: '/v1/payments/:id',
    });
    expect(JSON.stringify(info.mock.calls)).not.toMatch(/987|654|321/);
  });

  it('whitelists the feed topic in the log line', async () => {
    vi.stubEnv('MERCADO_PAGO_WEBHOOK_SECRET', WEBHOOK_SECRET);
    vi.stubEnv('MERCADO_PAGO_WEBHOOK_SIGNATURE_ENFORCED', '1');
    const res = await POST(req({ resource: '/merchant_orders/4242', topic: 'weird<topic>' }));
    expect(res.status).toBe(200);
    expect(info).toHaveBeenCalledWith('[mercado-pago/webhook] feed', {
      formato: 'feed',
      topic: 'outro',
      resource: '/merchant_orders/:id',
    });
  });

  it('REPORT-ONLY: a feed body is acked and NOT enqueued even with the id in the query', async () => {
    vi.stubEnv('MERCADO_PAGO_WEBHOOK_SECRET', '');
    const res = await POST(req(feedBody, { dataId: '987654321' }));
    expect(res.status).toBe(200);
    expect(h.enqueue).not.toHaveBeenCalled();
  });

  it('ENFORCED near miss: a body with BOTH resource and data.id is a webhook → unsigned still 401', async () => {
    vi.stubEnv('MERCADO_PAGO_WEBHOOK_SECRET', WEBHOOK_SECRET);
    vi.stubEnv('MERCADO_PAGO_WEBHOOK_SIGNATURE_ENFORCED', '1');
    const res = await POST(req({ ...feedBody, data: { id: 987654321 } }, { dataId: '987654321' }));
    expect(res.status).toBe(401);
    expect(h.enqueue).not.toHaveBeenCalled();
    expect(info).not.toHaveBeenCalledWith('[mercado-pago/webhook] feed', expect.anything());
  });

  it('ENFORCED: an unparseable body is not a feed — unsigned it still gets 401', async () => {
    vi.stubEnv('MERCADO_PAGO_WEBHOOK_SECRET', WEBHOOK_SECRET);
    vi.stubEnv('MERCADO_PAGO_WEBHOOK_SIGNATURE_ENFORCED', '1');
    const res = await POST(req('{"resource":"/v1/payments/1","topic":"payment"'));
    expect(res.status).toBe(401);
  });

  it('logs nothing about the signature when no secret is configured', async () => {
    vi.stubEnv('MERCADO_PAGO_WEBHOOK_SECRET', '');
    const res = await POST(req(paymentBody(), { dataId: '987' }));
    expect(res.status).toBe(200);
    expect(info).not.toHaveBeenCalled();
    expect(console.warn).not.toHaveBeenCalled();
  });
});
