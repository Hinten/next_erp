import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createHmac } from 'node:crypto';
import { logger } from 'firebase-functions';

/**
 * `receiveMercadoPagoWebhook` exists for ONE reason: on plain Cloud Run the
 * `x-request-id` MP signs reaches the code, where App Hosting's edge strips it.
 * So what is asserted here is the part that lives only in this file — that the
 * Express → web `Request` rebuild hands the shared receiver everything the
 * signature covers (the header, the `data.id` query) plus the RAW body, that the
 * function is public and binds its secret, and that it is deployed under this
 * name. The receiver's own logic (verdicts, parse, enqueue, fallback) is covered
 * through the App Hosting route's suite, which calls the same function.
 *
 * `options.ts` (reached through `./index`) refuses to load without
 * `FUNCTIONS_REGION` and writes `MERCADO_PAGO_TASKS_REGION`; `tasksInvoker.ts`
 * reads `TASKS_INVOKER_SA` at module scope. All three are restored afterwards.
 */
const ENV_TOCADO = ['FUNCTIONS_REGION', 'MERCADO_PAGO_TASKS_REGION', 'TASKS_INVOKER_SA'] as const;
const envOriginal = Object.fromEntries(ENV_TOCADO.map((k) => [k, process.env[k]]));
process.env.FUNCTIONS_REGION = 'us-central1';
process.env.TASKS_INVOKER_SA = '1-compute@developer.gserviceaccount.com';

afterAll(() => {
  for (const k of ENV_TOCADO) {
    const v = envOriginal[k];
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
});

const h = vi.hoisted(() => ({
  enqueue: vi.fn(async (_payload: unknown) => {}),
  create: vi.fn(async () => {}),
}));

vi.mock('../../lib/payments/mpTasks', () => ({
  createMpTaskScheduler: () => ({ enqueue: h.enqueue }),
}));
vi.mock('./lib/admin', () => ({ getDb: () => ({ __fake: 'db' }) }));
vi.mock('@delfrance/data/admin/collections', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  notificacaoMercadoPagoCollection: {
    docRef: () => ({ create: h.create }),
    parse: (f: unknown) => f,
    newDocId: () => 'auto-id',
  },
}));

// Through `./index`, so the export under test is the one that DEPLOYS, defined
// after `options.ts` set the codebase's global options.
const { receiveMercadoPagoWebhook } = await import('./index');
const { paraRequestWeb } = await import('./receiveWebhook');
const { SEGREDOS_WEBHOOK } = await import('./secrets');

const WEBHOOK_SECRET = 'mp-webhook-secret';
const TS = '1700000000';

function assinatura(dataId: string, requestId: string): string {
  const manifest = `id:${dataId};request-id:${requestId};ts:${TS};`;
  return `ts=${TS},v1=${createHmac('sha256', WEBHOOK_SECRET).update(manifest).digest('hex')}`;
}

const corpoPagamento = JSON.stringify({
  id: 'notif-1',
  type: 'payment',
  live_mode: true,
  user_id: 55,
  data: { id: 987 },
});

interface FakeReq {
  method: string;
  originalUrl: string;
  url: string;
  headers: Record<string, string | string[] | undefined>;
  rawBody: Buffer | undefined;
  /** What the runtime's body parser produced — must never be what is read. */
  body: unknown;
}

function fakeReq(over: Partial<FakeReq> = {}): FakeReq {
  return {
    method: 'POST',
    originalUrl: '/?data.id=987&type=payment',
    url: '/?data.id=987&type=payment',
    headers: { 'content-type': 'application/json' },
    rawBody: Buffer.from(corpoPagamento),
    body: {},
    ...over,
  };
}

function fakeRes() {
  const r = {
    statusCode: 200,
    headersSent: false,
    cabecalhos: {} as Record<string, string>,
    corpo: undefined as unknown,
    status(code: number) {
      r.statusCode = code;
      return r;
    },
    set(nome: string, valor: string) {
      r.cabecalhos[nome.toLowerCase()] = valor;
      return r;
    },
    json(corpo: unknown) {
      r.corpo = corpo;
      r.headersSent = true;
      return r;
    },
    send(corpo: unknown) {
      r.corpo = corpo;
      r.headersSent = true;
      return r;
    },
    end() {
      r.headersSent = true;
      return r;
    },
    on() {
      return r;
    },
  };
  return r;
}

async function chamar(req: FakeReq) {
  const res = fakeRes();
  await (receiveMercadoPagoWebhook as unknown as (q: unknown, s: unknown) => Promise<void>)(
    req,
    res,
  );
  return res;
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.spyOn(logger, 'info').mockImplementation(() => {});
  vi.spyOn(logger, 'warn').mockImplementation(() => {});
  vi.spyOn(logger, 'error').mockImplementation(() => {});
  vi.stubEnv('MERCADO_PAGO_WEBHOOK_SECRET', WEBHOOK_SECRET);
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe('receiveMercadoPagoWebhook', () => {
  it('verifies a signed notification: x-request-id and the data.id query survive the rebuild', async () => {
    const res = await chamar(
      fakeReq({
        headers: {
          'content-type': 'application/json',
          'x-signature': assinatura('987', 'rid-1'),
          'x-request-id': 'rid-1',
        },
      }),
    );
    expect(res.statusCode).toBe(200);
    expect(res.corpo).toEqual({ received: true });
    expect(logger.info).toHaveBeenCalledWith('[mercado-pago/webhook] signature ok', {
      verdict: 'ok',
      enforced: false,
      hasRequestId: true,
    });
    expect(h.enqueue).toHaveBeenCalledOnce();
  });

  it('parses the RAW body, never the runtime-parsed req.body', async () => {
    const res = await chamar(fakeReq({ body: { type: 'payment', data: { id: 1 } } }));
    expect(res.statusCode).toBe(200);
    expect(h.enqueue.mock.calls[0]![0]).toMatchObject({
      id: 'notif-1',
      paymentId: '987',
      topic: 'payment',
      collectorUserId: 55,
    });
  });

  it('ENFORCED: rejects a bad signature with 401 and enqueues nothing', async () => {
    vi.stubEnv('MERCADO_PAGO_WEBHOOK_SIGNATURE_ENFORCED', '1');
    const res = await chamar(
      fakeReq({
        headers: { 'x-signature': `ts=${TS},v1=deadbeef`, 'x-request-id': 'rid-1' },
      }),
    );
    expect(res.statusCode).toBe(401);
    expect(res.corpo).toEqual({ error: 'assinatura inválida' });
    expect(h.enqueue).not.toHaveBeenCalled();
  });

  it('ENFORCED: a forged webhook body (signature over another id) is rejected with 401', async () => {
    vi.stubEnv('MERCADO_PAGO_WEBHOOK_SIGNATURE_ENFORCED', '1');
    const res = await chamar(
      fakeReq({
        headers: {
          'content-type': 'application/json',
          // A genuine-looking signature, but for a different payment id.
          'x-signature': assinatura('111', 'rid-1'),
          'x-request-id': 'rid-1',
        },
      }),
    );
    expect(res.statusCode).toBe(401);
    expect(h.enqueue).not.toHaveBeenCalled();
  });

  it("ENFORCED: MP's unsigned feed body is acked 200 and never enqueued", async () => {
    vi.stubEnv('MERCADO_PAGO_WEBHOOK_SIGNATURE_ENFORCED', '1');
    const res = await chamar(
      fakeReq({
        originalUrl: '/?topic=payment&id=987654321',
        url: '/?topic=payment&id=987654321',
        headers: { 'content-type': 'application/json', 'user-agent': 'go-loco/restful' },
        rawBody: Buffer.from(
          JSON.stringify({
            resource: 'https://api.mercadopago.com/v1/payments/987654321',
            topic: 'payment',
          }),
        ),
      }),
    );
    expect(res.statusCode).toBe(200);
    expect(res.corpo).toEqual({ received: true });
    expect(h.enqueue).not.toHaveBeenCalled();
    expect(logger.warn).not.toHaveBeenCalled();
    expect(logger.info).toHaveBeenCalledOnce();
    expect(logger.info).toHaveBeenCalledWith('[mercado-pago/webhook] feed', {
      formato: 'feed',
      topic: 'payment',
      resource: '/v1/payments/:id',
    });
    expect(JSON.stringify(vi.mocked(logger.info).mock.calls)).not.toMatch(/987|654|321/);
  });

  it('ENFORCED near miss: resource AND data.id unsigned is a webhook → 401', async () => {
    vi.stubEnv('MERCADO_PAGO_WEBHOOK_SIGNATURE_ENFORCED', '1');
    const res = await chamar(
      fakeReq({
        rawBody: Buffer.from(
          JSON.stringify({
            resource: 'https://api.mercadopago.com/v1/payments/987',
            topic: 'payment',
            data: { id: 987 },
          }),
        ),
      }),
    );
    expect(res.statusCode).toBe(401);
    expect(h.enqueue).not.toHaveBeenCalled();
  });

  it('answers 405 to anything but POST, without touching the receiver', async () => {
    const res = await chamar(fakeReq({ method: 'GET', rawBody: undefined }));
    expect(res.statusCode).toBe(405);
    expect(res.cabecalhos.allow).toBe('POST');
    expect(h.enqueue).not.toHaveBeenCalled();
    expect(logger.warn).not.toHaveBeenCalled();
  });

  it('answers 5xx (so MP redelivers) only when the enqueue AND a transient persist fail', async () => {
    h.enqueue.mockRejectedValueOnce(new Error('enqueue down'));
    h.create.mockRejectedValueOnce(new Error('firestore down'));
    const res = await chamar(fakeReq());
    expect(res.statusCode).toBe(500);
  });

  it('an enqueue failure alone is persisted for the sweep and still acks 200', async () => {
    h.enqueue.mockRejectedValueOnce(new Error('enqueue down'));
    const res = await chamar(fakeReq());
    expect(res.statusCode).toBe(200);
    expect(h.create).toHaveBeenCalledOnce();
  });
});

describe('paraRequestWeb', () => {
  it('appends a repeated header instead of keeping only one value', () => {
    const req = paraRequestWeb(
      fakeReq({ headers: { 'x-repetido': ['a', 'b'] } }) as unknown as Parameters<
        typeof paraRequestWeb
      >[0],
    );
    expect(req.headers.get('x-repetido')).toBe('a, b');
  });
});

describe('receiveMercadoPagoWebhook declared options', () => {
  const endpoint = (receiveMercadoPagoWebhook as unknown as { __endpoint: Record<string, unknown> })
    .__endpoint;

  it('is public — MP cannot present a Google identity token', () => {
    expect((endpoint.httpsTrigger as { invoker?: string[] }).invoker).toEqual(['public']);
  });

  it("binds App Hosting's own webhook secret into the env var the signature check reads", () => {
    expect(endpoint.secretEnvironmentVariables).toEqual([
      { key: 'MERCADO_PAGO_WEBHOOK_SECRET', secret: 'mercado-pago-webhook-secret' },
    ]);
    expect(endpoint.secretEnvironmentVariables).toEqual([...SEGREDOS_WEBHOOK]);
  });

  it('deploys in the codebase region set by options.ts', () => {
    expect(endpoint.region).toEqual(['us-central1']);
  });
});
