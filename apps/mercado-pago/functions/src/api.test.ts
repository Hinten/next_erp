import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ROTA_LINK_PAGAMENTO } from '@delfrance/schemas';

/**
 * `mercadoPagoApi` replaced the `mercado-pago` App Hosting backend, so what is
 * asserted here is the part `apps/web` and Mercado Pago would notice: every path
 * that backend served still reaches its handler with the same request, unknown paths and
 * wrong methods answer instead of hanging, the OAuth callback keeps its 307 and
 * gains no-store / no-referrer, the browser preflight is answered for an allowed
 * origin only, and the deployed function is public, full-CPU and bound to the
 * three secrets its handlers read. The handlers' own behaviour is
 * `lib/http/*.test.ts`.
 *
 * `options.ts` (through `./index`) refuses to load without `FUNCTIONS_REGION` and
 * writes `MERCADO_PAGO_TASKS_REGION`; `tasksInvoker.ts` reads `TASKS_INVOKER_SA`;
 * the allow-list is read from `ALLOWED_ADMIN_ORIGINS` at module load. All four are
 * restored afterwards.
 */
const ENV_TOCADO = [
  'FUNCTIONS_REGION',
  'MERCADO_PAGO_TASKS_REGION',
  'TASKS_INVOKER_SA',
  'ALLOWED_ADMIN_ORIGINS',
] as const;
const envOriginal = Object.fromEntries(ENV_TOCADO.map((k) => [k, process.env[k]]));
process.env.FUNCTIONS_REGION = 'us-central1';
process.env.TASKS_INVOKER_SA = '1-compute@developer.gserviceaccount.com';
const ORIGEM_WEB = 'https://erp.example';
process.env.ALLOWED_ADMIN_ORIGINS = ORIGEM_WEB;

afterAll(() => {
  for (const k of ENV_TOCADO) {
    const v = envOriginal[k];
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
});

const h = vi.hoisted(() => ({
  getConta: vi.fn(),
  getOauthStart: vi.fn(),
  postLinksCriar: vi.fn(),
  postLinksCancelar: vi.fn(),
  postLinksSincronizar: vi.fn(),
  getOauthCallback: vi.fn(),
}));

vi.mock('../../lib/http/conta', () => ({ getConta: h.getConta }));
vi.mock('../../lib/http/oauthStart', () => ({ getOauthStart: h.getOauthStart }));
vi.mock('../../lib/http/linksCriar', () => ({ postLinksCriar: h.postLinksCriar }));
vi.mock('../../lib/http/linksCancelar', () => ({ postLinksCancelar: h.postLinksCancelar }));
vi.mock('../../lib/http/linksSincronizar', () => ({
  postLinksSincronizar: h.postLinksSincronizar,
}));
vi.mock('../../lib/http/oauthCallback', () => ({ getOauthCallback: h.getOauthCallback }));
vi.mock('./lib/admin', () => ({ getDb: () => ({ __fake: 'db' }) }));

// Through `./index`, so the export under test is the one that DEPLOYS.
const { mercadoPagoApi } = await import('./index');
const { CABECALHOS_PREFLIGHT, CAMINHO_CALLBACK_OAUTH, ROTAS_API, rotearMercadoPagoApi } =
  await import('./api');
const { SEGREDOS_API } = await import('./secrets');
const { mercadoPagoRedirectUri } = await import('../../lib/payments/mercadoPago');

const BASE = 'https://mercadopagoapi-1.us-central1.run.app';

const ROTAS = [
  { caminho: '/api/payments/mercado-pago/conta', metodo: 'GET', handler: h.getConta },
  { caminho: '/api/payments/mercado-pago/oauth/start', metodo: 'GET', handler: h.getOauthStart },
  { caminho: ROTA_LINK_PAGAMENTO.criar, metodo: 'POST', handler: h.postLinksCriar },
  { caminho: ROTA_LINK_PAGAMENTO.cancelar, metodo: 'POST', handler: h.postLinksCancelar },
  { caminho: ROTA_LINK_PAGAMENTO.sincronizar, metodo: 'POST', handler: h.postLinksSincronizar },
  { caminho: '/api/oauth/mercado-pago/callback', metodo: 'GET', handler: h.getOauthCallback },
] as const;

beforeEach(() => {
  vi.clearAllMocks();
});
afterEach(() => {
  vi.unstubAllEnvs();
});

describe('rotearMercadoPagoApi', () => {
  it('serves exactly the six App Hosting routes', () => {
    expect(Object.keys(ROTAS_API).sort()).toEqual(ROTAS.map((r) => r.caminho).sort());
  });

  it("the preflight admits every route's method (#1680)", () => {
    // Read from ROTAS_API itself, not this file's table: a PUT/DELETE route added
    // there without widening Allow-Methods is refused by the browser at preflight.
    const permitidos = (CABECALHOS_PREFLIGHT['Access-Control-Allow-Methods'] ?? '').split(', ');
    for (const { metodo } of Object.values(ROTAS_API)) expect(permitidos).toContain(metodo);
  });

  it.each(ROTAS)(
    '$metodo $caminho → its handler, same request in, same response out',
    async ({ caminho, metodo, handler }) => {
      const resposta = Response.json({ ok: caminho }, { status: 201 });
      handler.mockResolvedValue(resposta);
      const req = new Request(`${BASE}${caminho}?metodoId=m1`, { method: metodo });

      const r = await rotearMercadoPagoApi(req);

      expect(handler).toHaveBeenCalledExactlyOnceWith(req);
      for (const outro of ROTAS)
        if (outro.handler !== handler) expect(outro.handler).not.toHaveBeenCalled();
      expect(r.status).toBe(201);
      expect(await r.json()).toEqual({ ok: caminho });
    },
  );

  it('answers 404 with an { error } body to an unknown path — no handler runs', async () => {
    for (const caminho of [
      '/',
      '/api/health',
      '/api/webhooks/mercado-pago',
      `${ROTA_LINK_PAGAMENTO.criar}/`,
    ]) {
      const r = await rotearMercadoPagoApi(new Request(`${BASE}${caminho}`, { method: 'POST' }));
      expect(r.status).toBe(404);
      expect(await r.json()).toEqual({ error: expect.any(String) });
    }
    for (const { handler } of ROTAS) expect(handler).not.toHaveBeenCalled();
  });

  it('answers 405 with Allow to the wrong method on a known path', async () => {
    const r = await rotearMercadoPagoApi(
      new Request(`${BASE}${ROTA_LINK_PAGAMENTO.criar}`, { method: 'GET' }),
    );
    expect(r.status).toBe(405);
    expect(r.headers.get('allow')).toBe('POST');
    expect(await r.json()).toEqual({ error: expect.any(String) });
    expect(h.postLinksCriar).not.toHaveBeenCalled();
  });

  it('keeps the callback 307 + Location and adds no-store / no-referrer', async () => {
    h.getOauthCallback.mockResolvedValue(
      Response.redirect('https://web.example/pagamentos/mercado-pago/m1?mp=connected', 307),
    );
    const r = await rotearMercadoPagoApi(
      new Request(`${BASE}${CAMINHO_CALLBACK_OAUTH}?code=c&state=s`),
    );
    expect(r.status).toBe(307);
    expect(r.headers.get('location')).toBe(
      'https://web.example/pagamentos/mercado-pago/m1?mp=connected',
    );
    expect(r.headers.get('cache-control')).toBe('private, no-store');
    expect(r.headers.get('referrer-policy')).toBe('no-referrer');
  });

  it('the callback path is the one the OAuth redirect_uri points at', () => {
    vi.stubEnv('MERCADO_PAGO_PUBLIC_URL', `${BASE}/`);
    expect(mercadoPagoRedirectUri()).toBe(`${BASE}${CAMINHO_CALLBACK_OAUTH}`);
  });

  it('propagates an unclassified handler error (rule 6) instead of masking it', async () => {
    const erro = new TypeError('boom');
    h.getConta.mockRejectedValue(erro);
    await expect(
      rotearMercadoPagoApi(new Request(`${BASE}/api/payments/mercado-pago/conta`)),
    ).rejects.toBe(erro);
  });
});

/** The slice of an Express request the SDK's CORS middleware and the bridge read. */
function fakeReq(over: {
  method: string;
  url: string;
  headers?: Record<string, string>;
  rawBody?: Buffer;
}) {
  return {
    method: over.method,
    originalUrl: over.url,
    url: over.url,
    headers: over.headers ?? {},
    rawBody: over.rawBody,
    body: {},
  };
}

/** An Express-ish response that records what the middleware + bridge wrote. */
function fakeRes() {
  const cabecalhos = new Map<string, string | number | readonly string[]>();
  // The SDK resolves a CORS-wrapped call on the response's `finish` (a preflight
  // never reaches the handler), so `end` must emit it like a real response.
  const aoTerminar: Array<() => void> = [];
  const r = {
    statusCode: 200,
    headersSent: false,
    corpo: undefined as Buffer | undefined,
    cabecalhos,
    status(code: number) {
      r.statusCode = code;
      return r;
    },
    setHeader(nome: string, valor: string | number | readonly string[]) {
      cabecalhos.set(nome.toLowerCase(), valor);
      return r;
    },
    getHeader(nome: string) {
      return cabecalhos.get(nome.toLowerCase());
    },
    removeHeader(nome: string) {
      cabecalhos.delete(nome.toLowerCase());
    },
    /** What the runtime's error handler answers an unhandled throw with. */
    send(corpo: string) {
      return r.end(Buffer.from(corpo));
    },
    end(corpo?: Buffer) {
      r.corpo = corpo;
      r.headersSent = true;
      for (const cb of aoTerminar.splice(0)) cb();
      return r;
    },
    on(evento: string, cb: () => void) {
      if (evento === 'finish') aoTerminar.push(cb);
      return r;
    },
  };
  return r;
}

async function chamar(req: ReturnType<typeof fakeReq>) {
  const res = fakeRes();
  await (mercadoPagoApi as unknown as (q: unknown, s: unknown) => Promise<void>)(req, res);
  expect(res.headersSent).toBe(true);
  return res;
}

describe('mercadoPagoApi (the deployed function)', () => {
  it('serves a call end to end: allow-origin set, status/headers/body verbatim', async () => {
    h.getConta.mockResolvedValue(Response.json({ connected: false, me: null }));
    const res = await chamar(
      fakeReq({
        method: 'GET',
        url: '/api/payments/mercado-pago/conta?metodoId=m1',
        headers: { origin: ORIGEM_WEB, authorization: 'Bearer t' },
      }),
    );
    expect(res.statusCode).toBe(200);
    expect(res.cabecalhos.get('access-control-allow-origin')).toBe(ORIGEM_WEB);
    expect(res.cabecalhos.get('content-type')).toContain('application/json');
    expect(JSON.parse(res.corpo!.toString('utf8'))).toEqual({ connected: false, me: null });
    const req = h.getConta.mock.calls[0]![0] as Request;
    expect(new URL(req.url).searchParams.get('metodoId')).toBe('m1');
    expect(req.headers.get('authorization')).toBe('Bearer t');
  });

  it('hands a POST its RAW body', async () => {
    h.postLinksCancelar.mockResolvedValue(Response.json({ linkId: 'l1', status: 'cancelado' }));
    const corpo = '{"pedidoId":"p1","linkId":"l1"}';
    await chamar(
      fakeReq({
        method: 'POST',
        url: ROTA_LINK_PAGAMENTO.cancelar,
        headers: { origin: ORIGEM_WEB, 'content-type': 'application/json' },
        rawBody: Buffer.from(corpo),
      }),
    );
    const req = h.postLinksCancelar.mock.calls[0]![0] as Request;
    expect(await req.text()).toBe(corpo);
  });

  it('answers the preflight of an allowed origin like proxy.ts did, cached a day', async () => {
    const res = await chamar(
      fakeReq({
        method: 'OPTIONS',
        url: ROTA_LINK_PAGAMENTO.criar,
        headers: {
          origin: ORIGEM_WEB,
          'access-control-request-method': 'POST',
          'access-control-request-headers': 'authorization, content-type',
        },
      }),
    );
    expect(res.statusCode).toBe(204);
    expect(res.corpo).toBeUndefined();
    expect(Object.fromEntries(res.cabecalhos)).toEqual({
      vary: 'Origin',
      'access-control-allow-origin': ORIGEM_WEB,
      'access-control-allow-methods': 'GET, POST, OPTIONS',
      'access-control-allow-headers': 'authorization, content-type',
      'access-control-max-age': '86400',
    });
    for (const { handler } of ROTAS) expect(handler).not.toHaveBeenCalled();
  });

  it('never grants a foreign origin — nor localhost, whatever NODE_ENV says', async () => {
    vi.stubEnv('NODE_ENV', 'development');
    for (const origin of ['https://evil.example', 'http://localhost:3000', 'null']) {
      const preflight = await chamar(
        fakeReq({
          method: 'OPTIONS',
          url: ROTA_LINK_PAGAMENTO.criar,
          headers: { origin, 'access-control-request-method': 'POST' },
        }),
      );
      expect(preflight.statusCode).toBe(204);
      expect(Object.fromEntries(preflight.cabecalhos)).toEqual({ vary: 'Origin' });

      h.getConta.mockResolvedValue(Response.json({ connected: false, me: null }));
      const chamada = await chamar(
        fakeReq({ method: 'GET', url: '/api/payments/mercado-pago/conta', headers: { origin } }),
      );
      expect(chamada.cabecalhos.has('access-control-allow-origin')).toBe(false);
    }
    for (const { handler } of ROTAS)
      if (handler !== h.getConta) expect(handler).not.toHaveBeenCalled();
  });

  it('keeps the allow-origin on the runtime 500 of an unclassified throw', async () => {
    h.getConta.mockRejectedValue(new TypeError('boom'));
    const res = await chamar(
      fakeReq({
        method: 'GET',
        url: '/api/payments/mercado-pago/conta',
        headers: { origin: ORIGEM_WEB },
      }),
    );
    expect(res.statusCode).toBe(500);
    expect(res.cabecalhos.get('access-control-allow-origin')).toBe(ORIGEM_WEB);
  });

  it('appends a handler Vary to the CORS one and keeps every Set-Cookie', async () => {
    const headers = new Headers({ vary: 'Accept' });
    headers.append('set-cookie', 'a=1');
    headers.append('set-cookie', 'b=2');
    h.getConta.mockResolvedValue(new Response('{}', { headers }));
    const res = await chamar(fakeReq({ method: 'GET', url: '/api/payments/mercado-pago/conta' }));
    expect(res.cabecalhos.get('vary')).toBe('Origin, Accept');
    expect(res.cabecalhos.get('set-cookie')).toEqual(['a=1', 'b=2']);
  });

  it('writes nothing of a response whose body stream fails — the runtime 500 stays plain', async () => {
    const corpo = new ReadableStream({
      pull(c) {
        c.error(new TypeError('stream'));
      },
    });
    h.getConta.mockResolvedValue(
      new Response(corpo, { status: 201, headers: { 'content-type': 'application/json' } }),
    );
    const res = await chamar(fakeReq({ method: 'GET', url: '/api/payments/mercado-pago/conta' }));
    expect(res.statusCode).toBe(500);
    expect(res.cabecalhos.has('content-type')).toBe(false);
  });

  it.each([
    '//evil.example/api/payments/mercado-pago/conta',
    '/\\evil.example/api/payments/mercado-pago/conta',
    '\\\\evil.example/api/payments/mercado-pago/conta',
    '\\/evil.example/api/payments/mercado-pago/conta',
  ])('routes %j by its whole path, never by a fake host', async (url) => {
    // WHATWG reads `\` as `/` for `https:`, so the backslash spellings are the
    // same protocol-relative trap as `//`.
    const res = await chamar(fakeReq({ method: 'GET', url }));
    expect(res.statusCode).toBe(404);
    expect(h.getConta).not.toHaveBeenCalled();
  });

  it('is public, full-CPU, and binds the client pair + the state key', () => {
    const endpoint = (
      mercadoPagoApi as unknown as {
        __endpoint: {
          httpsTrigger?: { invoker?: unknown };
          cpu?: unknown;
          concurrency?: unknown;
          availableMemoryMb?: unknown;
          timeoutSeconds?: unknown;
          maxInstances?: unknown;
          secretEnvironmentVariables?: unknown;
        };
      }
    ).__endpoint;
    expect(endpoint.httpsTrigger?.invoker).toEqual(['public']);
    expect(endpoint.cpu).toBe(1);
    expect(endpoint.concurrency).toBe(80);
    expect(endpoint.availableMemoryMb).toBe(512);
    expect(endpoint.timeoutSeconds).toBe(300);
    expect(endpoint.maxInstances).toBe(20);
    expect(endpoint.secretEnvironmentVariables).toEqual(SEGREDOS_API);
    expect(SEGREDOS_API.map((s) => s.secret)).toEqual([
      'mercado-pago-client-id',
      'mercado-pago-client-secret',
      'mercado-pago-state-secret',
    ]);
  });
});
