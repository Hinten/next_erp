import { afterEach, describe, expect, it, vi } from 'vitest';

import { mockFetch } from '../_helpers/mockFetch';
import { createFreightHttpClient } from '../../src/http-client/client';
import {
  FreightAuthError,
  FreightBadRequestError,
  FreightCompraEmAndamentoError,
  FreightEtiquetaDesvinculadaError,
  FreightHttpError,
  FreightLabelTerminalError,
  FreightNetworkError,
  FreightNotFoundError,
  FreightPrecoCarrinhoError,
  FreightReauthRequiredError,
  FreightServerError,
  FreightSubstituicaoRecusadaError,
  FreightValidationError,
} from '../../src/http-client/errors';

function client(fetchImpl: typeof globalThis.fetch) {
  return createFreightHttpClient({
    baseUrl: 'http://localhost:3001/',
    getAuthToken: async () => 'id-token',
    fetch: fetchImpl,
  });
}

describe('FreightHttpClient happy paths', () => {
  it('oauthStart GETs with Bearer and returns the authorize URL', async () => {
    const fetchMock = mockFetch(
      async () =>
        new Response(JSON.stringify({ authorizeUrl: 'https://sandbox/oauth/authorize?x' }), {
          status: 200,
        }),
    );
    const out = await client(fetchMock).oauthStart('int-1');
    expect(out.authorizeUrl).toContain('/oauth/authorize');
    const [url, init] = fetchMock.mock.calls[0]!;
    expect(url).toBe('http://localhost:3001/api/freight/melhor-envio/oauth/start?intFreteId=int-1');
    expect((init?.headers as Record<string, string>).Authorization).toBe('Bearer id-token');
  });

  it('calculate POSTs { intFreteId, ...req }', async () => {
    const fetchMock = mockFetch(async () => new Response(JSON.stringify([]), { status: 200 }));
    await client(fetchMock).calculate('int-1', {
      from: { postal_code: '01001000' },
      to: { postal_code: '20040002' },
      package: { width: 20, height: 20, length: 20, weight: 1 },
    });
    const [url, init] = fetchMock.mock.calls[0]!;
    expect(url).toBe('http://localhost:3001/api/freight/melhor-envio/calculate');
    const sent = JSON.parse(init?.body as string);
    expect(sent.intFreteId).toBe('int-1');
    expect(sent.from.postal_code).toBe('01001000');
  });

  it('conta returns connection status', async () => {
    const body = { connected: true, me: { firstname: 'Magno' }, balance: { balance: 10 } };
    const fetchMock = mockFetch(async () => new Response(JSON.stringify(body), { status: 200 }));
    const out = await client(fetchMock).conta('int-1');
    expect(out.connected).toBe(true);
    expect(out.me?.firstname).toBe('Magno');
    expect(out.balance?.balance).toBe(10);
  });

  it('agencias GETs the service + sender location and returns the agencies', async () => {
    const body = { agencies: [{ id: 195, name: 'JADLOG CAXIAS DO SUL' }] };
    const fetchMock = mockFetch(async () => new Response(JSON.stringify(body), { status: 200 }));
    const out = await client(fetchMock).agencias('int-1', {
      service: 3,
      state: 'RS',
      city: 'Caxias do Sul',
    });
    expect(out.agencies[0]!.id).toBe(195);
    const u = new URL(String(fetchMock.mock.calls[0]![0]));
    expect(u.pathname).toBe('/api/freight/melhor-envio/agencias');
    expect(u.searchParams.get('intFreteId')).toBe('int-1');
    expect(u.searchParams.get('service')).toBe('3');
    expect(u.searchParams.get('state')).toBe('RS');
    expect(u.searchParams.get('city')).toBe('Caxias do Sul');
  });

  it("servicos GETs the account's services with Bearer and returns them", async () => {
    const body = {
      servicos: [
        { id: 1, name: 'Econômico', company: { id: 1, name: 'Transportadora A' } },
        { id: 3, name: 'Expresso', company: { id: 2, name: 'Transportadora B' } },
      ],
    };
    const fetchMock = mockFetch(async () => new Response(JSON.stringify(body), { status: 200 }));

    const out = await client(fetchMock).servicos('int 1&x=y');

    expect(out).toEqual(body);
    const [url, init] = fetchMock.mock.calls[0]!;
    const u = new URL(String(url));
    expect(u.pathname).toBe('/api/freight/melhor-envio/servicos');
    // Encoded, so an odd id reaches the route as ONE param — never a second one.
    expect(u.searchParams.get('intFreteId')).toBe('int 1&x=y');
    expect([...u.searchParams.keys()]).toEqual(['intFreteId']);
    expect(init?.method).toBe('GET');
    expect((init?.headers as Record<string, string>).Authorization).toBe('Bearer id-token');
  });
});

describe('FreightHttpClient error mapping', () => {
  const cases: Array<[number, unknown, new (...a: never[]) => Error]> = [
    [401, { error: 'sem token' }, FreightAuthError],
    [403, { error: 'sem permissão' }, FreightAuthError],
    [404, { error: 'não encontrado' }, FreightNotFoundError],
    [409, { error: 'reconecte', code: 'ME_REAUTH' }, FreightReauthRequiredError],
    [500, { error: 'boom' }, FreightServerError],
  ];

  for (const [status, body, Ctor] of cases) {
    it(`maps ${status} → ${Ctor.name}`, async () => {
      const fetchMock = mockFetch(async () => new Response(JSON.stringify(body), { status }));
      const err = await client(fetchMock)
        .conta('int-1')
        .catch((e: unknown) => e);
      expect(err).toBeInstanceOf(Ctor);
    });
  }

  it('maps 422 → FreightValidationError carrying the errors map', async () => {
    const body = { error: 'inválido', errors: { 'to.postal_code': ['obrigatório'] } };
    const fetchMock = mockFetch(async () => new Response(JSON.stringify(body), { status: 422 }));
    const err = await client(fetchMock)
      .calculate('int-1', { from: { postal_code: 'a' }, to: { postal_code: 'b' } })
      .catch((e: unknown) => e);
    expect(err).toBeInstanceOf(FreightValidationError);
    expect((err as FreightValidationError).errors['to.postal_code']).toEqual(['obrigatório']);
  });

  describe('servicos when the route is absent', () => {
    afterEach(() => {
      vi.restoreAllMocks();
    });

    it("an older backend's HTML 404 is FreightNotFoundError — the caller's feature probe", async () => {
      // The browser calls the DEPLOYED backend, and one that predates the route
      // answers with the framework's not-found PAGE, not our JSON envelope.
      vi.spyOn(console, 'error').mockImplementation(() => undefined);
      const fetchMock = mockFetch(
        async () =>
          new Response('<!DOCTYPE html><html>404: This page could not be found.</html>', {
            status: 404,
            headers: { 'content-type': 'text/html' },
          }),
      );

      const err = await client(fetchMock)
        .servicos('int-1')
        .catch((e: unknown) => e);

      expect(err).toBeInstanceOf(FreightNotFoundError);
    });

    it('near-miss: an account that needs reconnecting stays FreightReauthRequiredError', async () => {
      const body = { error: 'Conta não conectada.', code: 'ME_REAUTH', reason: 'no_token' };
      const fetchMock = mockFetch(async () => new Response(JSON.stringify(body), { status: 409 }));

      const err = await client(fetchMock)
        .servicos('int-1')
        .catch((e: unknown) => e);

      expect(err).toBeInstanceOf(FreightReauthRequiredError);
      expect(err).not.toBeInstanceOf(FreightNotFoundError);
    });
  });

  it('wraps a fetch network failure in FreightNetworkError', async () => {
    const fetchMock = mockFetch(async () => {
      throw new TypeError('failed to fetch');
    });
    const err = await client(fetchMock)
      .conta('int-1')
      .catch((e: unknown) => e);
    expect(err).toBeInstanceOf(FreightNetworkError);
  });

  it('maps 409 ME_LABEL_TERMINAL → FreightLabelTerminalError (not reauth)', async () => {
    const body = { error: 'cancelada', code: 'ME_LABEL_TERMINAL', reason: 'canceled' };
    const fetchMock = mockFetch(async () => new Response(JSON.stringify(body), { status: 409 }));
    const err = await client(fetchMock)
      .comprar('int-1', 'ped-1', { service: 3 })
      .catch((e: unknown) => e);
    expect(err).toBeInstanceOf(FreightLabelTerminalError);
    expect((err as FreightLabelTerminalError).reason).toBe('canceled');
  });

  describe("the incident buy's price refusal", () => {
    async function incidenteCom(body: unknown): Promise<unknown> {
      const fetchMock = mockFetch(async () => new Response(JSON.stringify(body), { status: 409 }));
      return client(fetchMock)
        .incidente({ pedidoId: 'p', incidenteId: 'i', acao: 'consultar' })
        .catch((e: unknown) => e);
    }

    it('409 ME_INCIDENTE with the cart price → FreightPrecoCarrinhoError, still a bad request', async () => {
      const err = await incidenteCom({
        error: 'O Melhor Envio cobra mais.',
        code: 'ME_INCIDENTE',
        precoCarrinho: 23.5,
        precoCotado: 20,
        seguroCarrinho: 50,
      });
      expect(err).toBeInstanceOf(FreightPrecoCarrinhoError);
      expect(err).toBeInstanceOf(FreightBadRequestError);
      expect(err).toMatchObject({
        message: 'O Melhor Envio cobra mais.',
        precoCarrinho: 23.5,
        precoCotado: 20,
        seguroCarrinho: 50,
      });
    });

    it.each([
      ['no price (any other incident refusal)', { error: 'x', code: 'ME_INCIDENTE' }],
      ['a stringified price', { error: 'x', code: 'ME_INCIDENTE', precoCarrinho: '23.50' }],
      ['a zero price', { error: 'x', code: 'ME_INCIDENTE', precoCarrinho: 0 }],
    ])('near-miss: %s stays a plain FreightBadRequestError', async (_, body) => {
      const err = await incidenteCom(body);
      expect(err).toBeInstanceOf(FreightBadRequestError);
      expect(err).not.toBeInstanceOf(FreightPrecoCarrinhoError);
    });
  });

  describe("the comprar claim's typed answers (#1677)", () => {
    async function comprarCom(status: number, body: unknown): Promise<unknown> {
      const fetchMock = mockFetch(async () => new Response(JSON.stringify(body), { status }));
      return client(fetchMock)
        .comprar('int-1', 'ped-1', { service: 3 })
        .catch((e: unknown) => e);
    }

    it('423 ME_COMPRA_EM_ANDAMENTO → FreightCompraEmAndamentoError, still a FreightHttpError', async () => {
      const err = await comprarCom(423, {
        error: 'Outra compra … está em andamento.',
        code: 'ME_COMPRA_EM_ANDAMENTO',
        leaseExpiraEmMs: 1_780_000_360_000,
      });
      expect(err).toBeInstanceOf(FreightCompraEmAndamentoError);
      // ⚠️ A subclass: every caller narrowing on the base keeps working.
      expect(err).toBeInstanceOf(FreightHttpError);
      const e = err as FreightCompraEmAndamentoError;
      expect(e.status).toBe(423);
      expect(e.leaseExpiraEmMs).toBe(1_780_000_360_000);
      expect(e.message).toBe('Outra compra … está em andamento.');
    });

    it('a 423 whose lease is not a finite number keeps the class, with a null lease', async () => {
      const err = await comprarCom(423, {
        error: 'x',
        code: 'ME_COMPRA_EM_ANDAMENTO',
        leaseExpiraEmMs: 'logo',
      });
      expect((err as FreightCompraEmAndamentoError).leaseExpiraEmMs).toBeNull();
    });

    it('near-miss: a 423 without the code stays a plain FreightServerError', async () => {
      const err = await comprarCom(423, { error: 'locked' });
      expect(err).toBeInstanceOf(FreightServerError);
      expect(err).not.toBeInstanceOf(FreightCompraEmAndamentoError);
    });

    it('412 ME_ETIQUETA_DESVINCULADA → FreightEtiquetaDesvinculadaError naming the paid label', async () => {
      const err = await comprarCom(412, {
        error: 'A etiqueta L1 foi comprada e PAGA…',
        code: 'ME_ETIQUETA_DESVINCULADA',
        printLabelId: 'L1',
        printUrl: 'https://sandbox.melhorenvio.com.br/imprimir/L1',
      });
      expect(err).toBeInstanceOf(FreightEtiquetaDesvinculadaError);
      expect(err).toBeInstanceOf(FreightHttpError);
      expect(err).toMatchObject({
        status: 412,
        printLabelId: 'L1',
        printUrl: 'https://sandbox.melhorenvio.com.br/imprimir/L1',
      });
    });

    it('near-miss: any other 412 (the frete moved BEFORE checkout) stays a FreightServerError', async () => {
      const err = await comprarCom(412, { error: 'frete mudou', code: 'ME_FRETE_ALTERADO' });
      expect(err).toBeInstanceOf(FreightServerError);
      expect(err).not.toBeInstanceOf(FreightEtiquetaDesvinculadaError);
    });

    it('near-miss: the in-progress code on another status is NOT the in-progress class', async () => {
      const err = await comprarCom(503, { error: 'x', code: 'ME_COMPRA_EM_ANDAMENTO' });
      expect(err).toBeInstanceOf(FreightServerError);
      expect(err).not.toBeInstanceOf(FreightCompraEmAndamentoError);
    });

    it('near-miss: the unlinked-label code on another status is NOT the unlinked class', async () => {
      const err = await comprarCom(503, { error: 'x', code: 'ME_ETIQUETA_DESVINCULADA' });
      expect(err).toBeInstanceOf(FreightServerError);
      expect(err).not.toBeInstanceOf(FreightEtiquetaDesvinculadaError);
    });
  });
});

describe('FreightHttpClient label methods', () => {
  it('comprar POSTs the cart payload + pedido id and returns the bought label', async () => {
    const body = {
      printLabelId: 'label-1',
      printUrl: 'https://sandbox/imprimir/abc',
      tracking: 'ME123BR',
      estado: 'aguardandoPostagem',
    };
    const fetchMock = mockFetch(async () => new Response(JSON.stringify(body), { status: 200 }));
    const out = await client(fetchMock).comprar('int-1', 'ped-1', { service: 3 }, 'resume-1');

    expect(out.printLabelId).toBe('label-1');
    const [url, init] = fetchMock.mock.calls[0]!;
    expect(url).toBe('http://localhost:3001/api/freight/melhor-envio/comprar');
    expect(JSON.parse(init?.body as string)).toEqual({
      intFreteId: 'int-1',
      pedidoId: 'ped-1',
      cartPayload: { service: 3 },
      printLabelId: 'resume-1',
    });
  });

  it('imprimir returns the label URL', async () => {
    const fetchMock = mockFetch(
      async () =>
        new Response(JSON.stringify({ url: 'https://sandbox/imprimir/abc' }), { status: 200 }),
    );
    const out = await client(fetchMock).imprimir('int-1', 'label-1');
    expect(out.url).toBe('https://sandbox/imprimir/abc');
    const [url] = fetchMock.mock.calls[0]!;
    expect(url).toBe('http://localhost:3001/api/freight/melhor-envio/imprimir');
  });

  it('rastrear returns the tracking payload', async () => {
    const body = { tracking: { 'label-1': { status: 'posted' } } };
    const fetchMock = mockFetch(async () => new Response(JSON.stringify(body), { status: 200 }));
    const out = await client(fetchMock).rastrear('int-1', 'label-1');
    expect(out.tracking).toEqual({ 'label-1': { status: 'posted' } });
  });
});

describe('buying over a dead label', () => {
  const SITUACAO = {
    printLabelId: 'old-label',
    situacao: 'cancelada',
    tracking: 'ME1BR',
    impedimento: null,
  };
  const COMPRA = { printLabelId: 'n', printUrl: 'u', tracking: null, estado: 'iniciado' };
  const responder = (body: unknown, status = 200) =>
    mockFetch(async () => new Response(JSON.stringify(body), { status }));

  it('situacaoEtiqueta GETs by pedido only — no label id leaves the browser', async () => {
    const fetchMock = responder(SITUACAO);
    expect(await client(fetchMock).situacaoEtiqueta('ped/1')).toEqual(SITUACAO);
    expect(fetchMock.mock.calls[0]![0]).toBe(
      'http://localhost:3001/api/freight/melhor-envio/situacao-etiqueta?pedidoId=ped%2F1',
    );
  });

  it('a situation this tab does not know reads as indefinida', async () => {
    const r = await client(responder({ ...SITUACAO, situacao: 'nova' })).situacaoEtiqueta('p');
    expect(r.situacao).toBe('indefinida');
  });

  it.each([
    ['without situacao', { printLabelId: 'x', tracking: null, impedimento: null }],
    ['with a numeric situacao', { ...SITUACAO, situacao: 1 }],
  ])('NEAR-MISS: a 200 %s is an error, never a situation', async (_r, body) => {
    await expect(client(responder(body)).situacaoEtiqueta('p')).rejects.toBeInstanceOf(
      FreightHttpError,
    );
  });

  it('comprar sends substituirEtiqueta only when it was confirmed', async () => {
    const fetchMock = responder(COMPRA);
    const c = client(fetchMock);
    await c.comprar('i', 'p', { service: 3 }, 'old-label');
    // A Response body reads once, so the second call needs its own.
    fetchMock.mockResolvedValueOnce(new Response(JSON.stringify(COMPRA), { status: 200 }));
    await c.comprar('i', 'p', { service: 3 }, 'old-label', { substituirEtiqueta: 'old-label' });
    const corpo = (n: number) =>
      JSON.parse(fetchMock.mock.calls[n]![1]?.body as string) as Record<string, unknown>;
    expect(corpo(0)).not.toHaveProperty('substituirEtiqueta');
    expect(corpo(1)).toHaveProperty('substituirEtiqueta', 'old-label');
  });

  it('412 ME_SUBSTITUICAO_RECUSADA is typed; any other 412 is not', async () => {
    const pedir = (code: string) =>
      client(responder({ error: 'msg', code }, 412))
        .comprar('i', 'p', { service: 3 })
        .catch((e: unknown) => e);
    const recusada = await pedir('ME_SUBSTITUICAO_RECUSADA');
    expect(recusada).toBeInstanceOf(FreightSubstituicaoRecusadaError);
    expect(recusada).toHaveProperty('message', 'msg');
    expect(await pedir('ME_FRETE_ALTERADO')).not.toBeInstanceOf(FreightSubstituicaoRecusadaError);
  });
});
