import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  CODIGO_ERRO_AMAZON,
  CODIGO_ERRO_ESTOQUE_AMAZON,
  RESULTADO_ENVIO_ESTOQUE_MANUAL_AMAZON,
  UNIDADE_LIMITE_ENVIO_ESTOQUE_MANUAL_AMAZON,
  type EnvioEstoqueManualAmazon,
} from '@delfrance/schemas';

/**
 * The manual stock push call of the browser client (master plan step 12).
 *
 * Pinned, each with its near miss:
 *  - the WIRE: `POST …/enviar-estoque`, the ID token as Bearer plus the JSON
 *    type and nothing else, the body built FIELD BY FIELD (`{ integracaoId,
 *    produtoIds }` — a caller's `reenviarComErro` never reaches the strict
 *    route); the conta calls keep their own headers and send no signal;
 *  - the DEADLINE: 60 s from the token (a slow token never eats it; a failed
 *    one arms nothing), before the answer AND during its body, each an
 *    `AmazonTempoEsgotadoError` (a network error); the CALLER's abort, at
 *    59 s, comes back as the abort itself;
 *  - exactly ONE fetch per call, whatever fails (the route names its tasks per
 *    request, so a retry would queue every SKU again);
 *  - every body is read against the shared contract: a 2xx off it is
 *    RESPOSTA_INVALIDA naming the fields, a non-2xx envelope keeps its code and
 *    the backend's sentence (even with a `detalhes` this build cannot parse),
 *    a codeless one gets the status copy, and only a non-JSON page is logged.
 *
 * ⚠️ No request leaves this file: every client gets an injected fetch, and the
 * base URL is an `.invalid` host.
 */

vi.mock('@/lib/auth/useAuth', () => ({ useAuth: () => ({ user: null }) }));

const { ENVIO_ESTOQUE_AMAZON_PATH, PRAZO_ENVIO_MANUAL_AMAZON_MS, criarClienteAmazon } =
  await import('./client');
const {
  AmazonBackendError,
  AmazonRedeError,
  AmazonRespostaInvalidaError,
  AmazonTempoEsgotadoError,
  mensagemHttpAmazon,
} = await import('./erros');

type BackendError = InstanceType<typeof AmazonBackendError>;

const BASE = 'https://amazon.backend.invalid';
const ROTA = `${BASE}/api/marketplace/amazon/enviar-estoque`;

interface Chamada {
  readonly url: string;
  readonly init: RequestInit;
}

function cliente(responder: (c: Chamada) => Promise<Response> | Response) {
  const chamadas: Chamada[] = [];
  const fetchImpl = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const chamada = { url: String(input), init: init ?? {} };
    chamadas.push(chamada);
    return responder(chamada);
  });
  const c = criarClienteAmazon(`${BASE}/`, async () => 'id-token-firebase', fetchImpl);
  return { c, chamadas, fetchImpl };
}

function json(status: number, corpo: unknown): Response {
  return new Response(JSON.stringify(corpo), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

/** Headers arrived; reading the body fails with `erro` (a socket dropped mid-body). */
class RespostaQueCaiNoCorpo extends Response {
  constructor(private readonly erro: unknown) {
    super(null, { status: 200, headers: { 'content-type': 'application/json' } });
  }
  override text(): Promise<string> {
    return Promise.reject(this.erro);
  }
}

/**
 * Headers arrived, and the body never ends — until the signal the fetch got
 * aborts, when the read rejects with that signal's reason, as a browser's does.
 */
class RespostaComCorpoPendente extends Response {
  constructor(private readonly sinal: AbortSignal | null | undefined) {
    super(null, { status: 200, headers: { 'content-type': 'application/json' } });
  }
  override text(): Promise<string> {
    const { sinal } = this;
    return new Promise<string>((_resolve, reject) => {
      if (!sinal) return;
      if (sinal.aborted) {
        reject(sinal.reason);
        return;
      }
      sinal.addEventListener('abort', () => reject(sinal.reason), { once: true });
    });
  }
}

/** A fetch that never answers; it rejects with the signal's reason once that aborts. */
function fetchQueSoAborta(chamadas: Chamada[]) {
  return vi.fn(
    (input: RequestInfo | URL, init?: RequestInit) =>
      new Promise<Response>((_resolve, reject) => {
        chamadas.push({ url: String(input), init: init ?? {} });
        const sinal = init?.signal;
        if (!sinal) return;
        if (sinal.aborted) {
          reject(sinal.reason);
          return;
        }
        sinal.addEventListener('abort', () => reject(sinal.reason), { once: true });
      }),
  );
}

const RESPOSTA: EnvioEstoqueManualAmazon = {
  listings: [
    {
      produtoId: 'ancora-1',
      produtoNome: 'Camiseta',
      sku: 'SKU-AZUL-P',
      resultado: RESULTADO_ENVIO_ESTOQUE_MANUAL_AMAZON.enviado,
      mensagem: 'Na fila: a tarefa compara a quantidade com a da Amazon e envia só a diferença.',
    },
  ],
  produtosSemEnvio: [
    {
      produtoId: 'sem-vinculo-1',
      produtoNome: null,
      mensagem: 'Sem anúncio da Amazon vinculado nesta conta.',
    },
  ],
  pausadoAte: null,
};

const PEDIDO = { integracaoId: 'conta-amz-1', produtoIds: ['ancora-1', 'sem-vinculo-1'] };

const FRASE_LIMITE =
  'Os produtos selecionados têm 42 anúncios nesta conta da Amazon, e o envio manual aceita no ' +
  'máximo 30: nada foi enfileirado. Selecione menos produtos; a sincronização automática e a ' +
  'reconciliação diária enviam o restante.';

const FRASE_DESLIGADA =
  'As chamadas à Amazon estão desligadas neste backend (até a migração, ou por configuração); ' +
  'nada foi enfileirado.';

beforeEach(() => {
  // Swallow the console line a non-JSON body logs, so the run stays quiet.
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('enviarEstoque — the wire', () => {
  it('POST …/enviar-estoque with EXACTLY {integracaoId, produtoIds}, Bearer + JSON type, and a signal', async () => {
    const { c, chamadas } = cliente(() => json(200, RESPOSTA));

    const res = await c.enviarEstoque(PEDIDO);

    expect(res).toEqual(RESPOSTA);
    expect(ENVIO_ESTOQUE_AMAZON_PATH).toBe('/api/marketplace/amazon/enviar-estoque');
    expect(chamadas).toHaveLength(1);
    expect(chamadas[0]!.url).toBe(ROTA);
    expect(chamadas[0]!.init.method).toBe('POST');
    expect(chamadas[0]!.init.headers).toEqual({
      Authorization: 'Bearer id-token-firebase',
      'Content-Type': 'application/json',
    });
    expect(JSON.parse(String(chamadas[0]!.init.body))).toStrictEqual({
      integracaoId: 'conta-amz-1',
      produtoIds: ['ancora-1', 'sem-vinculo-1'],
    });
    // Bounded: the fetch always gets the folded signal, even with no caller signal.
    expect(chamadas[0]!.init.signal).toBeInstanceOf(AbortSignal);
  });

  it('NEAR MISS — a key the caller object also carries (reenviarComErro) never reaches the strict route', async () => {
    const { c, chamadas } = cliente(() => json(200, RESPOSTA));
    const comExtra = {
      ...PEDIDO,
      reenviarComErro: true,
      baixarPreco: true,
    } as unknown as Parameters<typeof c.enviarEstoque>[0];

    await c.enviarEstoque(comExtra);

    const corpo = JSON.parse(String(chamadas[0]!.init.body)) as Record<string, unknown>;
    expect(Object.keys(corpo).sort()).toEqual(['integracaoId', 'produtoIds']);
    expect(corpo).not.toHaveProperty('reenviarComErro');
  });

  it("NEAR MISS — the conta calls keep their pinned headers and send no signal (the POST helper is the push's own)", async () => {
    const { c, chamadas } = cliente((ch) =>
      ch.url.endsWith('/enviar-estoque')
        ? json(200, RESPOSTA)
        : json(200, {
            connected: false,
            credencialInvalida: false,
            autorizadoEm: null,
            reautorizarAte: null,
            diasParaReautorizar: null,
            reconexaoPendente: null,
            chamadasLigadas: false,
          }),
    );

    await c.enviarEstoque(PEDIDO);
    await c.conta('conta-amz-1');

    expect(chamadas[1]!.init.headers).toEqual({
      Authorization: 'Bearer id-token-firebase',
      Accept: 'application/json',
    });
    expect(chamadas[1]!.init.signal).toBeUndefined();
    expect(chamadas[1]!.init.body).toBeUndefined();
  });

  it('a token failure is not relabelled a network error, and no request leaves', async () => {
    const fetchImpl = vi.fn(async () => json(200, RESPOSTA));
    const falhaDoToken = new Error('auth/network-request-failed');
    const c = criarClienteAmazon(BASE, () => Promise.reject(falhaDoToken), fetchImpl);

    const err = await c.enviarEstoque(PEDIDO).catch((e: unknown) => e);

    expect(err).toBe(falhaDoToken);
    expect(fetchImpl).not.toHaveBeenCalled();
  });
});

describe('enviarEstoque — every 2xx is read against the shared contract', () => {
  it('⭐ a row outside the closed `resultado` set is RESPOSTA_INVALIDA naming the field, never a cast', async () => {
    const { c } = cliente(() =>
      json(200, {
        ...RESPOSTA,
        listings: [{ ...RESPOSTA.listings[0], resultado: 'enfileirado' }],
      }),
    );

    const err = await c.enviarEstoque(PEDIDO).catch((e: unknown) => e);

    expect(err).toBeInstanceOf(AmazonRespostaInvalidaError);
    expect((err as BackendError).campos).toEqual(['listings[].resultado']);
    expect((err as BackendError).status).toBe(200);
    expect((err as BackendError).message).toContain('listings[].resultado');
    expect((err as BackendError).message).toContain('deploy de `apps/amazon`');
  });

  it('a `pausadoAte` that is not null is RESPOSTA_INVALIDA (this channel never pauses)', async () => {
    const { c } = cliente(() => json(200, { ...RESPOSTA, pausadoAte: '2026-12-02T10:00:00Z' }));

    const err = await c.enviarEstoque(PEDIDO).catch((e: unknown) => e);

    expect(err).toBeInstanceOf(AmazonRespostaInvalidaError);
    expect((err as BackendError).campos).toEqual(['pausadoAte']);
  });

  it('NEAR MISS — a key a newer backend adds still PARSES (and is stripped)', async () => {
    const { c } = cliente(() => json(200, { ...RESPOSTA, campoNovo: 1 }));

    const res = await c.enviarEstoque(PEDIDO);

    expect(res).toEqual(RESPOSTA);
    expect(res).not.toHaveProperty('campoNovo');
  });

  it.each([
    ['an EMPTY 200', () => new Response('', { status: 200 })],
    [
      'an HTML 200 (a proxy page)',
      () =>
        new Response('<!doctype html><html><body>Proxy</body></html>', {
          status: 200,
          headers: { 'content-type': 'text/html' },
        }),
    ],
  ])('%s is RESPOSTA_INVALIDA "sem um corpo JSON", never a deploy hint', async (_n, resposta) => {
    const { c } = cliente(resposta);

    const err = await c.enviarEstoque(PEDIDO).catch((e: unknown) => e);

    expect(err).toBeInstanceOf(AmazonRespostaInvalidaError);
    expect((err as BackendError).message).toContain('sem um corpo JSON');
    expect((err as BackendError).message).not.toContain('deploy');
    expect((err as BackendError).message).not.toContain('<html>');
    expect((err as BackendError).campos).toEqual([]);
  });
});

describe('enviarEstoque — the refusals', () => {
  it("the limit refusal keeps its code and the BACKEND's sentence; `detalhes` and `issues` are tolerated", async () => {
    const { c } = cliente(() =>
      json(400, {
        error: FRASE_LIMITE,
        code: CODIGO_ERRO_ESTOQUE_AMAZON.SELECAO_EXCEDE_LIMITE,
        issues: ['produtoIds'],
        detalhes: {
          limite: 30,
          unidade: UNIDADE_LIMITE_ENVIO_ESTOQUE_MANUAL_AMAZON.anuncios,
          encontrados: 42,
        },
      }),
    );

    const err = await c.enviarEstoque(PEDIDO).catch((e: unknown) => e);

    expect(err).toBeInstanceOf(AmazonBackendError);
    expect(err).not.toBeInstanceOf(AmazonRespostaInvalidaError);
    expect((err as BackendError).status).toBe(400);
    expect((err as BackendError).codigo).toBe(CODIGO_ERRO_ESTOQUE_AMAZON.SELECAO_EXCEDE_LIMITE);
    expect((err as BackendError).message).toBe(FRASE_LIMITE);
    expect((err as BackendError).campos).toEqual(['produtoIds']);
  });

  it.each([
    [404, CODIGO_ERRO_ESTOQUE_AMAZON.CONTA_NAO_ENCONTRADA, null],
    [400, CODIGO_ERRO_ESTOQUE_AMAZON.CONTA_SEM_DEPOSITO, undefined],
  ])('a %i %s (detalhes %s) reaches the caller as that code', async (status, code, detalhes) => {
    const frase = 'Frase do backend; nada foi enfileirado.';
    const { c } = cliente(() =>
      json(status, { error: frase, code, ...(detalhes === undefined ? {} : { detalhes }) }),
    );

    const err = await c.enviarEstoque(PEDIDO).catch((e: unknown) => e);

    expect((err as BackendError).codigo).toBe(code);
    expect((err as BackendError).message).toBe(frase);
  });

  it("the read switch's reused 503 keeps ITS code and the route's sentence", async () => {
    const { c } = cliente(() =>
      json(503, { error: FRASE_DESLIGADA, code: CODIGO_ERRO_AMAZON.CHAMADAS_DESLIGADAS }),
    );

    const err = await c.enviarEstoque(PEDIDO).catch((e: unknown) => e);

    expect((err as BackendError).status).toBe(503);
    expect((err as BackendError).codigo).toBe(CODIGO_ERRO_AMAZON.CHAMADAS_DESLIGADAS);
    expect((err as BackendError).message).toBe(FRASE_DESLIGADA);
  });

  it("⭐ NEAR MISS — a `detalhes` this build cannot parse (a newer backend's unit) still keeps the code and the sentence", async () => {
    const { c } = cliente(() =>
      json(400, {
        error: FRASE_LIMITE,
        code: CODIGO_ERRO_ESTOQUE_AMAZON.SELECAO_EXCEDE_LIMITE,
        detalhes: { limite: 30, unidade: 'skus', encontrados: 42 },
      }),
    );

    const err = await c.enviarEstoque(PEDIDO).catch((e: unknown) => e);

    // Never downgraded to a codeless 400: the limit must stay `nao-tentado`.
    expect(err).toBeInstanceOf(AmazonBackendError);
    expect(err).not.toBeInstanceOf(AmazonRespostaInvalidaError);
    expect((err as BackendError).codigo).toBe(CODIGO_ERRO_ESTOQUE_AMAZON.SELECAO_EXCEDE_LIMITE);
    expect((err as BackendError).message).toBe(FRASE_LIMITE);
    expect(console.error).not.toHaveBeenCalled();
  });

  it.each([401, 403])(
    "a codeless %i (verifyCaller's `{ error }` only) has no code and the status copy",
    async (status) => {
      const { c } = cliente(() => json(status, { error: 'Unauthorized' }));

      const err = await c.enviarEstoque(PEDIDO).catch((e: unknown) => e);

      expect(err).toBeInstanceOf(AmazonBackendError);
      expect((err as BackendError).codigo).toBeNull();
      expect((err as BackendError).message).toBe(mensagemHttpAmazon(status));
      // NEAR MISS of the HTML case below: a JSON body that is no envelope logs nothing.
      expect(console.error).not.toHaveBeenCalled();
    },
  );

  it('an HTML 502 has no code; the page stays on the console, never in the message', async () => {
    const { c } = cliente(
      () =>
        new Response('<!doctype html><html><body>Bad gateway</body></html>', {
          status: 502,
          headers: { 'content-type': 'text/html' },
        }),
    );

    const err = await c.enviarEstoque(PEDIDO).catch((e: unknown) => e);

    expect((err as BackendError).codigo).toBeNull();
    expect((err as BackendError).message).toBe(mensagemHttpAmazon(502));
    expect((err as BackendError).message).not.toContain('Bad gateway');
    expect(console.error).toHaveBeenCalledTimes(1);
    expect(console.error).toHaveBeenCalledWith(
      expect.stringContaining(ENVIO_ESTOQUE_AMAZON_PATH),
      expect.stringContaining('Bad gateway'),
    );
  });
});

describe('enviarEstoque — exactly ONE fetch per call, whatever fails', () => {
  it.each([
    ['a codeless 500', () => new Response('', { status: 500 })],
    ['a codeless 503', () => new Response('', { status: 503 })],
    [
      'a network failure',
      () => {
        throw new TypeError('Failed to fetch');
      },
    ],
  ])('%s: one request, never repeated', async (_n, responder) => {
    const { c, fetchImpl } = cliente(responder);

    await c.enviarEstoque(PEDIDO).catch((e: unknown) => e);

    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it('a network failure is AmazonRedeError (not a timeout), the transport error on `cause`', async () => {
    const queda = new TypeError('Failed to fetch');
    const { c } = cliente(() => {
      throw queda;
    });

    const err = await c.enviarEstoque(PEDIDO).catch((e: unknown) => e);

    expect(err).toBeInstanceOf(AmazonRedeError);
    expect(err).not.toBeInstanceOf(AmazonTempoEsgotadoError);
    expect((err as InstanceType<typeof AmazonRedeError>).cause).toBe(queda);
  });

  it('a socket that drops MID-BODY (a TypeError, nobody aborted) is AmazonRedeError, not a timeout', async () => {
    const queda = new TypeError('terminated');
    const { c } = cliente(() => new RespostaQueCaiNoCorpo(queda));

    const err = await c.enviarEstoque(PEDIDO).catch((e: unknown) => e);

    expect(err).toBeInstanceOf(AmazonRedeError);
    expect(err).not.toBeInstanceOf(AmazonTempoEsgotadoError);
    expect((err as InstanceType<typeof AmazonRedeError>).cause).toBe(queda);
  });
});

describe('enviarEstoque — the deadline and the caller signal', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  function clienteQueSoAborta() {
    const chamadas: Chamada[] = [];
    const fetchImpl = fetchQueSoAborta(chamadas);
    const c = criarClienteAmazon(BASE, async () => 'id-token-firebase', fetchImpl);
    return { c, chamadas, fetchImpl };
  }

  function clienteComCorpoPendente() {
    const chamadas: Chamada[] = [];
    const fetchImpl = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      chamadas.push({ url: String(input), init: init ?? {} });
      return new RespostaComCorpoPendente(init?.signal);
    });
    const c = criarClienteAmazon(BASE, async () => 'id-token-firebase', fetchImpl);
    return { c, chamadas, fetchImpl };
  }

  it('the deadline is 60 s (never below the route budget it was sized against)', () => {
    expect(PRAZO_ENVIO_MANUAL_AMAZON_MS).toBe(60_000);
  });

  it('⭐ the deadline starts AFTER the ID token: a 30-s session refresh never eats it', async () => {
    const chamadas: Chamada[] = [];
    const fetchImpl = fetchQueSoAborta(chamadas);
    const tokenLento = () =>
      new Promise<string>((resolve) => {
        setTimeout(() => resolve('id-token-firebase'), 30_000);
      });
    const c = criarClienteAmazon(BASE, tokenLento, fetchImpl);

    const resultado = c.enviarEstoque(PEDIDO).catch((e: unknown) => e);
    await vi.advanceTimersByTimeAsync(30_000);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(PRAZO_ENVIO_MANUAL_AMAZON_MS - 1);
    // 89.999 s after the call, but 59.999 s after the token: still running.
    expect(chamadas[0]!.init.signal?.aborted).toBe(false);
    await vi.advanceTimersByTimeAsync(1);

    expect(await resultado).toBeInstanceOf(AmazonTempoEsgotadoError);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('NEAR MISS — a token that FAILS arms no deadline and never hooks the caller signal', async () => {
    const fetchImpl = vi.fn(async () => json(200, RESPOSTA));
    const falhaDoToken = new Error('auth/network-request-failed');
    const c = criarClienteAmazon(BASE, () => Promise.reject(falhaDoToken), fetchImpl);
    const controle = new AbortController();
    const engancha = vi.spyOn(controle.signal, 'addEventListener');

    const err = await c
      .enviarEstoque({ ...PEDIDO, signal: controle.signal })
      .catch((e: unknown) => e);

    expect(err).toBe(falhaDoToken);
    expect(vi.getTimerCount()).toBe(0);
    expect(engancha).not.toHaveBeenCalled();
    // A Cancelar afterwards reaches nothing.
    expect(() => controle.abort()).not.toThrow();
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it('⭐ a fetch that never answers gives up at 60 s — a TempoEsgotado, which IS a network error; one fetch', async () => {
    const { c, chamadas, fetchImpl } = clienteQueSoAborta();

    const resultado = c.enviarEstoque(PEDIDO).catch((e: unknown) => e);
    await vi.advanceTimersByTimeAsync(PRAZO_ENVIO_MANUAL_AMAZON_MS - 1);
    expect(chamadas[0]!.init.signal?.aborted).toBe(false);
    await vi.advanceTimersByTimeAsync(1);

    const err = await resultado;
    expect(chamadas[0]!.init.signal?.aborted).toBe(true);
    expect(err).toBeInstanceOf(AmazonTempoEsgotadoError);
    expect(err).toBeInstanceOf(AmazonRedeError);
    expect((err as Error).message).toBe('O backend da Amazon não respondeu a tempo.');
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('⭐ headers arrive and the BODY hangs past 60 s — still a TempoEsgotado, never a raw AbortError', async () => {
    const { c, fetchImpl } = clienteComCorpoPendente();

    const resultado = c.enviarEstoque(PEDIDO).catch((e: unknown) => e);
    await vi.advanceTimersByTimeAsync(PRAZO_ENVIO_MANUAL_AMAZON_MS);

    const err = await resultado;
    expect(err).toBeInstanceOf(AmazonTempoEsgotadoError);
    expect((err as Error).name).not.toBe('AbortError');
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("NEAR MISS — the CALLER's abort at 59 s, BEFORE the headers, comes back as the abort itself", async () => {
    const { c, chamadas } = clienteQueSoAborta();
    const controle = new AbortController();

    const resultado = c
      .enviarEstoque({ ...PEDIDO, signal: controle.signal })
      .catch((e: unknown) => e);
    await vi.advanceTimersByTimeAsync(59_000);
    controle.abort();

    const err = await resultado;
    expect(chamadas[0]!.init.signal?.aborted).toBe(true);
    // The abort ITSELF (identity), not a wrapper. (Its class is not asserted:
    // under jsdom the signal's reason comes from another realm's DOMException.)
    expect(err).toBe(controle.signal.reason);
    expect((err as { name?: unknown }).name).toBe('AbortError');
    expect(err).not.toBeInstanceOf(AmazonRedeError);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("NEAR MISS — the CALLER's abort at 59 s, MID-BODY, comes back as the abort itself", async () => {
    const { c } = clienteComCorpoPendente();
    const controle = new AbortController();

    const resultado = c
      .enviarEstoque({ ...PEDIDO, signal: controle.signal })
      .catch((e: unknown) => e);
    await vi.advanceTimersByTimeAsync(59_000);
    controle.abort();

    const err = await resultado;
    expect(err).toBe(controle.signal.reason);
    expect(err).not.toBeInstanceOf(AmazonRedeError);
    expect(vi.getTimerCount()).toBe(0);
  });

  it.each([
    ['BEFORE the headers', clienteQueSoAborta],
    ['MID-BODY', clienteComCorpoPendente],
  ])(
    "NEAR MISS — the CALLER's abort %s comes back untouched even when its reason is a TypeError (never relabelled a network error)",
    async (_fase, criar) => {
      const { c } = criar();
      const controle = new AbortController();
      // The transport-error CLASS as the caller's own reason: only the signal
      // tells the two apart, never the error's shape.
      const motivo = new TypeError('motivo do chamador');

      const resultado = c
        .enviarEstoque({ ...PEDIDO, signal: controle.signal })
        .catch((e: unknown) => e);
      await vi.advanceTimersByTimeAsync(59_000);
      controle.abort(motivo);

      const err = await resultado;
      expect(err).toBe(motivo);
      expect(err).not.toBeInstanceOf(AmazonRedeError);
      expect(vi.getTimerCount()).toBe(0);
    },
  );

  it('a caller signal ALREADY aborted reaches the fetch aborted, and its abort comes back untouched', async () => {
    const { c, chamadas, fetchImpl } = clienteQueSoAborta();
    const controle = new AbortController();
    controle.abort();

    const err = await c
      .enviarEstoque({ ...PEDIDO, signal: controle.signal })
      .catch((e: unknown) => e);

    expect(fetchImpl).toHaveBeenCalledTimes(1);
    expect(chamadas[0]!.init.signal?.aborted).toBe(true);
    expect(err).toBe(controle.signal.reason);
  });

  it('an answer in time clears the deadline and unhooks the caller signal', async () => {
    const { c, chamadas } = cliente(() => json(200, RESPOSTA));
    const controle = new AbortController();

    await c.enviarEstoque({ ...PEDIDO, signal: controle.signal });

    expect(vi.getTimerCount()).toBe(0);
    // Unhooked: a later Cancelar no longer reaches the finished call's signal.
    controle.abort();
    expect(chamadas[0]!.init.signal?.aborted).toBe(false);
  });
});
