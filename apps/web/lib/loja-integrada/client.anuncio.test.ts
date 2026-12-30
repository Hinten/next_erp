import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ZodError } from 'zod';
import {
  ACAO_ANUNCIO_LI,
  CODIGO_ERRO_LI,
  MAX_PRODUTOS_ANUNCIO_STATUS_LI,
  MODO_LI,
  RESULTADO_ENVIO_PRECO_LI,
  type CorpoAnuncioStatusLi,
  type RespostaAnuncioStatusLi,
} from '@delfrance/schemas';

/**
 * The call that pauses and shows listings (master plan step 11).
 *
 * Pinned, each with its near miss:
 *  - the WIRE: path, verb, the ID token as Bearer, and a body rebuilt BY NAME;
 *  - a body the shared schema refuses throws before the token is asked for;
 *  - every 2xx is READ against the shared contract;
 *  - it gives up at its deadline, and honours the signal it is given.
 *
 * ⚠️ No request leaves this file: every client gets an injected fetch, and the
 * base URL is an `.invalid` host.
 */

vi.mock('@/lib/auth/useAuth', () => ({ useAuth: () => ({ user: null }) }));

const {
  LojaIntegradaClientHttpError,
  LojaIntegradaClientNetworkError,
  LojaIntegradaClientRespostaInvalidaError,
  LojaIntegradaClientTempoEsgotadoError,
  PRAZO_ACAO_ANUNCIO_LI_MS,
  createLojaIntegradaClient,
} = await import('./client');

type HttpError = InstanceType<typeof LojaIntegradaClientHttpError>;

const BASE = 'https://li.backend.invalid';

interface Chamada {
  readonly url: string;
  readonly init: RequestInit;
}

function cliente(responder: (c: Chamada) => Promise<Response> | Response) {
  const chamadas: Chamada[] = [];
  const getAuthToken = vi.fn(async () => 'id-token-firebase');
  const fetchImpl = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const chamada = { url: String(input), init: init ?? {} };
    chamadas.push(chamada);
    return responder(chamada);
  });
  const c = createLojaIntegradaClient({ baseUrl: `${BASE}/`, getAuthToken, fetch: fetchImpl });
  return { c, chamadas, getAuthToken };
}

function json(status: number, corpo: unknown): Response {
  return new Response(JSON.stringify(corpo), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

const CORPO: CorpoAnuncioStatusLi = {
  contaId: 'conta-1',
  acao: ACAO_ANUNCIO_LI.pausar,
  produtoIds: ['prod-filho-1', 'prod-solto'],
};

const RESPOSTA: RespostaAnuncioStatusLi = {
  contaId: 'conta-1',
  acao: ACAO_ANUNCIO_LI.pausar,
  modo: MODO_LI.on,
  listings: [
    {
      produtoId: 'prod-pai',
      solicitadoId: 'prod-filho-1',
      produtoNome: 'Camisa Exemplo',
      idLi: null,
      resultado: RESULTADO_ENVIO_PRECO_LI.enfileirado,
      motivo: null,
      mensagem: 'Na fila: frase do backend.',
    },
  ],
  produtosSemEnvio: [],
};

describe('mudarStatusAnuncio — the wire', () => {
  it.each([ACAO_ANUNCIO_LI.pausar, ACAO_ANUNCIO_LI.reativar])(
    '%s: POST …/anuncio-status with EXACTLY the conta, the action and the ids, the ID token as Bearer',
    async (acao) => {
      const { c, chamadas } = cliente(() => json(200, RESPOSTA));

      // A key the caller object carries never reaches the strict route.
      const comExtra = { ...CORPO, acao, baixarPreco: true };
      expect(await c.mudarStatusAnuncio(comExtra)).toEqual(RESPOSTA);

      expect(chamadas).toHaveLength(1);
      const [{ url, init }] = chamadas as [Chamada];
      expect(url).toBe(`${BASE}/api/marketplace/loja-integrada/anuncio-status`);
      expect(init.method).toBe('POST');
      expect(init.headers).toEqual({
        Authorization: 'Bearer id-token-firebase',
        Accept: 'application/json',
        'Content-Type': 'application/json',
      });
      expect(JSON.parse(String(init.body))).toStrictEqual({
        contaId: 'conta-1',
        acao,
        produtoIds: ['prod-filho-1', 'prod-solto'],
      });
    },
  );

  const ids = (n: number) => Array.from({ length: n }, (_, i) => `prod-${String(i)}`);

  it.each<[string, Partial<Record<keyof CorpoAnuncioStatusLi, unknown>>]>([
    ['no id', { produtoIds: [] }],
    ['one id too many', { produtoIds: ids(MAX_PRODUTOS_ANUNCIO_STATUS_LI + 1) }],
    ['an id with a slash', { produtoIds: ['a/b'] }],
    ['a dotted conta id', { contaId: 'conta.1' }],
    ['the action of another route', { acao: ACAO_ANUNCIO_LI.enviar }],
  ])('%s ⇒ ZodError, with no request and no token asked for', async (_caso, muda) => {
    const { c, chamadas, getAuthToken } = cliente(() => json(200, RESPOSTA));
    const corpo = { ...CORPO, ...muda } as CorpoAnuncioStatusLi;

    await expect(c.mudarStatusAnuncio(corpo)).rejects.toBeInstanceOf(ZodError);

    expect(chamadas).toHaveLength(0);
    expect(getAuthToken).not.toHaveBeenCalled();
  });

  it('NEAR-MISS: exactly as many ids as the route takes ⇒ one request', async () => {
    const { c, chamadas } = cliente(() => json(200, RESPOSTA));
    await c.mudarStatusAnuncio({ ...CORPO, produtoIds: ids(MAX_PRODUTOS_ANUNCIO_STATUS_LI) });
    expect(chamadas).toHaveLength(1);
  });
});

describe('mudarStatusAnuncio — the answers', () => {
  const falhaDe = (res: Response) =>
    cliente(() => res)
      .c.mudarStatusAnuncio(CORPO)
      .catch((e: unknown) => e);

  it('a row this build does not know is RESPOSTA_INVALIDA, never a cast; NEAR-MISS a new key', async () => {
    const [linha] = RESPOSTA.listings;
    const ruim = await falhaDe(
      json(200, { ...RESPOSTA, listings: [{ ...linha, resultado: 'pausado' }] }),
    );
    expect(ruim).toBeInstanceOf(LojaIntegradaClientRespostaInvalidaError);
    expect((ruim as HttpError).campos).toEqual(['listings[].resultado']);

    const nova = cliente(() => json(200, { ...RESPOSTA, campoNovo: 1 }));
    await expect(nova.c.mudarStatusAnuncio(CORPO)).resolves.toEqual(RESPOSTA);
  });

  it('a 200 that is no JSON is RESPOSTA_INVALIDA', async () => {
    const silencio = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const err = await falhaDe(new Response('<html></html>', { status: 200 }));
    silencio.mockRestore();
    expect(err).toBeInstanceOf(LojaIntegradaClientRespostaInvalidaError);
  });

  it.each([
    [503, CODIGO_ERRO_LI.anuncioDesligado],
    [409, CODIGO_ERRO_LI.contaInativa],
  ])('a %i %s reaches the caller as that code, with the sentence', async (status, code) => {
    const err = await falhaDe(json(status, { error: 'Frase do backend.', code }));
    expect(err).toBeInstanceOf(LojaIntegradaClientHttpError);
    const { status: st, code: cd, message } = err as HttpError;
    expect({ st, cd, message }).toEqual({ st: status, cd: code, message: 'Frase do backend.' });
  });

  it('a 404 without the envelope (a backend older than the route) is an HTTP error with NO code', async () => {
    const err = await falhaDe(new Response('', { status: 404 }));
    expect(err).toBeInstanceOf(LojaIntegradaClientHttpError);
    expect(err).not.toBeInstanceOf(LojaIntegradaClientRespostaInvalidaError);
    expect((err as HttpError).code).toBeNull();
  });
});

describe('mudarStatusAnuncio — the deadline and the caller’s signal', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  /** A backend that never answers: the fetch only rejects when its signal aborts. */
  const quePendura = () =>
    cliente(
      ({ init }) =>
        new Promise<Response>((_resolve, reject) => {
          init.signal?.addEventListener('abort', () => {
            reject(new DOMException('The operation was aborted.', 'AbortError'));
          });
        }),
    );

  it.each([
    ['no signal', undefined],
    ['a signal nobody aborts', { sinal: new AbortController().signal }],
  ])(
    'with %s: gives up at 120 s, which IS a network error, and not 1 ms before',
    async (_caso, opcoes) => {
      expect(PRAZO_ACAO_ANUNCIO_LI_MS).toBe(120_000);
      const { c, chamadas } = quePendura();

      const resultado = c.mudarStatusAnuncio(CORPO, opcoes).catch((e: unknown) => e);
      await vi.advanceTimersByTimeAsync(119_999);
      expect(chamadas[0]?.init.signal?.aborted).toBe(false);
      await vi.advanceTimersByTimeAsync(1);
      expect(chamadas[0]?.init.signal?.aborted).toBe(true);

      const err = await resultado;
      expect(err).toBeInstanceOf(LojaIntegradaClientTempoEsgotadoError);
      expect(err).toBeInstanceOf(LojaIntegradaClientNetworkError);
    },
  );

  it('the caller’s abort stops the request and comes back as the abort itself', async () => {
    const { c, chamadas } = quePendura();
    const controle = new AbortController();

    const resultado = c
      .mudarStatusAnuncio(CORPO, { sinal: controle.signal })
      .catch((e: unknown) => e);
    await vi.advanceTimersByTimeAsync(10);
    controle.abort();

    const err = await resultado;
    expect(chamadas[0]?.init.signal?.aborted).toBe(true);
    expect(err).toBeInstanceOf(DOMException);
    expect(err).not.toBeInstanceOf(LojaIntegradaClientNetworkError);
  });

  it('an answer in time leaves no timer behind', async () => {
    await cliente(() => json(200, RESPOSTA)).c.mudarStatusAnuncio(CORPO);
    expect(vi.getTimerCount()).toBe(0);
  });
});
