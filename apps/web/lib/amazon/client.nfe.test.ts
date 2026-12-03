import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FirebaseError } from 'firebase/app';
import {
  CODIGO_ERRO_AMAZON,
  CODIGO_ERRO_NFE_AMAZON,
  type RespostaEnvioNfeAmazon,
} from '@delfrance/schemas';

/**
 * The NF-e re-drive call of the browser client (master plan step 21, over the
 * step-14 route).
 *
 * Pinned, each with its near miss:
 *  - the WIRE: `POST …/enviar-nfe`, the ID token as Bearer plus the JSON type
 *    and nothing else, the body EXACTLY `{ pedidoId }` (a caller object's
 *    `nfeId`, `fase` or `reenvios` never reaches the strict route);
 *  - the DEADLINE: its OWN `longo` budget, 360 s from the token — not aborted at
 *    359.999 s, a TempoEsgotado at 360 s, before the answer AND during its body;
 *    the CALLER's abort comes back as the abort itself;
 *  - exactly ONE fetch per call, whatever fails (a second re-drive inside
 *    Amazon's lag most likely submits the note again);
 *  - every body is read against the shared contract: a 2xx off it is
 *    RESPOSTA_INVALIDA naming the fields, a non-2xx envelope keeps its code,
 *    `issues` and `motivo` and the backend's sentence, a codeless one gets the
 *    re-drive's own status copy, and only a body that is not JSON (an empty
 *    2xx included) is logged.
 *
 * ⚠️ No request leaves this file: every client gets an injected fetch, and the
 * base URL is an `.invalid` host.
 */

vi.mock('@/lib/auth/useAuth', () => ({ useAuth: () => ({ user: null }) }));

const { ENVIO_NFE_AMAZON_PATH, PRAZO_REENVIO_NFE_AMAZON_MS, criarClienteAmazon } =
  await import('./client');
const {
  AmazonBackendError,
  AmazonRedeError,
  AmazonRespostaInvalidaError,
  AmazonTempoEsgotadoError,
  mensagemHttpAmazon,
  mensagemHttpEnvioNfeAmazon,
} = await import('./erros');

type BackendError = InstanceType<typeof AmazonBackendError>;

const BASE = 'https://amazon.backend.invalid';
const ROTA = `${BASE}/api/marketplace/amazon/enviar-nfe`;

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
    super(null, { status: 202, headers: { 'content-type': 'application/json' } });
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
    super(null, { status: 202, headers: { 'content-type': 'application/json' } });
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

const PEDIDO_ID = 'a'.repeat(64);

const RESPOSTA: RespostaEnvioNfeAmazon = {
  enfileirado: true,
  pedidoId: PEDIDO_ID,
  nfeId: 'nfe-doc-1',
};

/** The route's 409 sentence shape: `<frase>; nada foi enfileirado.` */
const FRASE_NAO_ELEGIVEL = 'O pedido não tem NF-e aprovada; nada foi enfileirado.';

beforeEach(() => {
  // Swallow the console line a non-JSON body logs, so the run stays quiet.
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('enviarNfe — the wire', () => {
  it('POST …/enviar-nfe with EXACTLY {pedidoId}, Bearer + JSON type, and a signal', async () => {
    const { c, chamadas } = cliente(() => json(202, RESPOSTA));

    const res = await c.enviarNfe({ pedidoId: PEDIDO_ID });

    expect(res).toEqual(RESPOSTA);
    expect(ENVIO_NFE_AMAZON_PATH).toBe('/api/marketplace/amazon/enviar-nfe');
    expect(chamadas).toHaveLength(1);
    expect(chamadas[0]!.url).toBe(ROTA);
    expect(chamadas[0]!.init.method).toBe('POST');
    expect(chamadas[0]!.init.headers).toEqual({
      Authorization: 'Bearer id-token-firebase',
      'Content-Type': 'application/json',
    });
    expect(JSON.parse(String(chamadas[0]!.init.body))).toStrictEqual({ pedidoId: PEDIDO_ID });
    // Bounded: the fetch always gets the folded signal, even with no caller signal.
    expect(chamadas[0]!.init.signal).toBeInstanceOf(AbortSignal);
  });

  it('⭐ NEAR MISS — a caller object carrying nfeId, fase and reenvios sends none of them', async () => {
    const { c, chamadas } = cliente(() => json(202, RESPOSTA));
    const comExtra = {
      pedidoId: PEDIDO_ID,
      nfeId: 'nfe-doc-2',
      fase: 'verificacao',
      reenvios: 1,
    } as unknown as Parameters<typeof c.enviarNfe>[0];

    await c.enviarNfe(comExtra);

    const corpo = JSON.parse(String(chamadas[0]!.init.body)) as Record<string, unknown>;
    expect(Object.keys(corpo)).toEqual(['pedidoId']);
    expect(corpo).toStrictEqual({ pedidoId: PEDIDO_ID });
  });

  it('a token FirebaseError comes back untouched, and no request leaves', async () => {
    const fetchImpl = vi.fn(async () => json(202, RESPOSTA));
    const falhaDoToken = new FirebaseError('auth/network-request-failed', 'token');
    const c = criarClienteAmazon(BASE, () => Promise.reject(falhaDoToken), fetchImpl);

    const err = await c.enviarNfe({ pedidoId: PEDIDO_ID }).catch((e: unknown) => e);

    expect(err).toBe(falhaDoToken);
    expect(err).not.toBeInstanceOf(AmazonRedeError);
    expect(fetchImpl).not.toHaveBeenCalled();
  });
});

describe('enviarNfe — every 2xx is read against the shared contract', () => {
  it('NEAR MISS — a key a newer backend adds still PARSES (and is stripped)', async () => {
    const { c } = cliente(() => json(202, { ...RESPOSTA, campoNovo: 1 }));

    const res = await c.enviarNfe({ pedidoId: PEDIDO_ID });

    expect(res).toEqual(RESPOSTA);
    expect(res).not.toHaveProperty('campoNovo');
  });

  it('⭐ `enfileirado: false` is RESPOSTA_INVALIDA naming exactly that field, never a cast', async () => {
    const { c } = cliente(() => json(202, { ...RESPOSTA, enfileirado: false }));

    const err = await c.enviarNfe({ pedidoId: PEDIDO_ID }).catch((e: unknown) => e);

    expect(err).toBeInstanceOf(AmazonRespostaInvalidaError);
    expect((err as BackendError).campos).toEqual(['enfileirado']);
    expect((err as BackendError).status).toBe(202);
  });

  it('a missing `nfeId` is RESPOSTA_INVALIDA naming exactly that field', async () => {
    const { c } = cliente(() => json(202, { enfileirado: true, pedidoId: PEDIDO_ID }));

    const err = await c.enviarNfe({ pedidoId: PEDIDO_ID }).catch((e: unknown) => e);

    expect(err).toBeInstanceOf(AmazonRespostaInvalidaError);
    expect((err as BackendError).campos).toEqual(['nfeId']);
  });

  it.each([
    ['an EMPTY 202', () => new Response('', { status: 202 })],
    [
      'an HTML 202 (a proxy page)',
      () =>
        new Response('<!doctype html><html><body>Proxy</body></html>', {
          status: 202,
          headers: { 'content-type': 'text/html' },
        }),
    ],
  ])('%s is RESPOSTA_INVALIDA, and it is logged naming the route', async (_n, resposta) => {
    const { c } = cliente(resposta);

    const err = await c.enviarNfe({ pedidoId: PEDIDO_ID }).catch((e: unknown) => e);

    expect(err).toBeInstanceOf(AmazonRespostaInvalidaError);
    expect((err as BackendError).message).not.toContain('<html>');
    expect(console.error).toHaveBeenCalledTimes(1);
    expect(console.error).toHaveBeenCalledWith(
      expect.stringContaining(ENVIO_NFE_AMAZON_PATH),
      expect.any(String),
    );
  });
});

describe('enviarNfe — the refusals', () => {
  it.each(['sem-nfe-aprovada', 'nao-amazon'])(
    "⭐ a 409 NFE_NAO_ELEGIVEL keeps its code, its motivo (%s) verbatim and the backend's sentence",
    async (motivo) => {
      const { c } = cliente(() =>
        json(409, {
          error: FRASE_NAO_ELEGIVEL,
          code: CODIGO_ERRO_NFE_AMAZON.NFE_NAO_ELEGIVEL,
          motivo,
        }),
      );

      const err = await c.enviarNfe({ pedidoId: PEDIDO_ID }).catch((e: unknown) => e);

      expect(err).toBeInstanceOf(AmazonBackendError);
      expect(err).not.toBeInstanceOf(AmazonRespostaInvalidaError);
      expect((err as BackendError).status).toBe(409);
      expect((err as BackendError).codigo).toBe(CODIGO_ERRO_NFE_AMAZON.NFE_NAO_ELEGIVEL);
      expect((err as BackendError).motivo).toBe(motivo);
      expect((err as BackendError).message).toBe(FRASE_NAO_ELEGIVEL);
      expect(console.error).not.toHaveBeenCalled();
    },
  );

  it('a 503 TAREFAS_DESLIGADAS keeps its code, and its motivo is null', async () => {
    const frase = 'A fila está desligada; nada foi enfileirado.';
    const { c } = cliente(() =>
      json(503, { error: frase, code: CODIGO_ERRO_NFE_AMAZON.TAREFAS_DESLIGADAS }),
    );

    const err = await c.enviarNfe({ pedidoId: PEDIDO_ID }).catch((e: unknown) => e);

    expect((err as BackendError).status).toBe(503);
    expect((err as BackendError).codigo).toBe(CODIGO_ERRO_NFE_AMAZON.TAREFAS_DESLIGADAS);
    expect((err as BackendError).motivo).toBeNull();
    expect((err as BackendError).message).toBe(frase);
  });

  it("NEAR MISS — the read switch's reused 503 keeps ITS own code", async () => {
    const frase = 'As chamadas à Amazon estão desligadas neste backend; nada foi enfileirado.';
    const { c } = cliente(() =>
      json(503, { error: frase, code: CODIGO_ERRO_AMAZON.CHAMADAS_DESLIGADAS }),
    );

    const err = await c.enviarNfe({ pedidoId: PEDIDO_ID }).catch((e: unknown) => e);

    expect((err as BackendError).codigo).toBe(CODIGO_ERRO_AMAZON.CHAMADAS_DESLIGADAS);
    expect((err as BackendError).motivo).toBeNull();
    expect((err as BackendError).message).toBe(frase);
  });

  it('a 400 CORPO_INVALIDO carries its issue PATHS as `campos`', async () => {
    const { c } = cliente(() =>
      json(400, {
        error: 'Corpo inválido.',
        code: CODIGO_ERRO_NFE_AMAZON.CORPO_INVALIDO,
        issues: ['fase'],
      }),
    );

    const err = await c.enviarNfe({ pedidoId: PEDIDO_ID }).catch((e: unknown) => e);

    expect((err as BackendError).codigo).toBe(CODIGO_ERRO_NFE_AMAZON.CORPO_INVALIDO);
    expect((err as BackendError).campos).toEqual(['fase']);
  });

  it.each([401, 403])(
    "a codeless %i (verifyCaller's `{ error }` only) has no code and the RE-DRIVE's status copy",
    async (status) => {
      const { c } = cliente(() => json(status, { error: 'Unauthorized' }));

      const err = await c.enviarNfe({ pedidoId: PEDIDO_ID }).catch((e: unknown) => e);

      expect(err).toBeInstanceOf(AmazonBackendError);
      expect((err as BackendError).codigo).toBeNull();
      expect((err as BackendError).message).toBe(mensagemHttpEnvioNfeAmazon(status));
      // NEAR MISS of the HTML case below: a JSON body that is no envelope logs nothing.
      expect(console.error).not.toHaveBeenCalled();
    },
  );

  it("NEAR MISS — the codeless 403 is not the conta routes' (integrações) sentence", async () => {
    const { c } = cliente(() => json(403, { error: 'Forbidden' }));

    const err = await c.enviarNfe({ pedidoId: PEDIDO_ID }).catch((e: unknown) => e);

    expect((err as BackendError).message).not.toBe(mensagemHttpAmazon(403));
    expect((err as BackendError).message).toContain('escrita de pedidos');
  });

  it('an HTML 502 has no code; the page stays on the console, never in the message', async () => {
    const { c } = cliente(
      () =>
        new Response('<!doctype html><html><body>Bad gateway</body></html>', {
          status: 502,
          headers: { 'content-type': 'text/html' },
        }),
    );

    const err = await c.enviarNfe({ pedidoId: PEDIDO_ID }).catch((e: unknown) => e);

    expect((err as BackendError).codigo).toBeNull();
    expect((err as BackendError).message).toBe(mensagemHttpEnvioNfeAmazon(502));
    expect((err as BackendError).message).not.toContain('Bad gateway');
    expect(console.error).toHaveBeenCalledTimes(1);
    expect(console.error).toHaveBeenCalledWith(
      expect.stringContaining(ENVIO_NFE_AMAZON_PATH),
      expect.stringContaining('Bad gateway'),
    );
  });
});

describe('enviarNfe — exactly ONE fetch per call, whatever fails', () => {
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

    await c.enviarNfe({ pedidoId: PEDIDO_ID }).catch((e: unknown) => e);

    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it('a network failure is AmazonRedeError (not a timeout), the transport error on `cause`', async () => {
    const queda = new TypeError('Failed to fetch');
    const { c } = cliente(() => {
      throw queda;
    });

    const err = await c.enviarNfe({ pedidoId: PEDIDO_ID }).catch((e: unknown) => e);

    expect(err).toBeInstanceOf(AmazonRedeError);
    expect(err).not.toBeInstanceOf(AmazonTempoEsgotadoError);
    expect((err as InstanceType<typeof AmazonRedeError>).cause).toBe(queda);
  });

  it('a socket that drops MID-BODY (a TypeError, nobody aborted) is AmazonRedeError, not a timeout', async () => {
    const queda = new TypeError('terminated');
    const { c } = cliente(() => new RespostaQueCaiNoCorpo(queda));

    const err = await c.enviarNfe({ pedidoId: PEDIDO_ID }).catch((e: unknown) => e);

    expect(err).toBeInstanceOf(AmazonRedeError);
    expect(err).not.toBeInstanceOf(AmazonTempoEsgotadoError);
    expect((err as InstanceType<typeof AmazonRedeError>).cause).toBe(queda);
  });
});

describe('enviarNfe — the 360-s deadline and the caller signal', () => {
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

  it('the budget is its OWN longo tier: 360 s, the backend ceiling plus the margin', () => {
    expect(PRAZO_REENVIO_NFE_AMAZON_MS).toStrictEqual({ longo: 360_000 });
  });

  it('⭐ a fetch that never answers is NOT aborted at 359 999 ms, and gives up at 360 000 ms — one fetch', async () => {
    const { c, chamadas, fetchImpl } = clienteQueSoAborta();

    const resultado = c.enviarNfe({ pedidoId: PEDIDO_ID }).catch((e: unknown) => e);
    await vi.advanceTimersByTimeAsync(359_999);
    expect(chamadas[0]!.init.signal?.aborted).toBe(false);
    await vi.advanceTimersByTimeAsync(1);

    const err = await resultado;
    expect(chamadas[0]!.init.signal?.aborted).toBe(true);
    expect(err).toBeInstanceOf(AmazonTempoEsgotadoError);
    expect(err).toBeInstanceOf(AmazonRedeError);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("NEAR MISS — the pushes' 60-s budget does not apply: still running at 60 s", async () => {
    const { c, chamadas } = clienteQueSoAborta();

    const resultado = c.enviarNfe({ pedidoId: PEDIDO_ID }).catch((e: unknown) => e);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(chamadas[0]!.init.signal?.aborted).toBe(false);

    await vi.advanceTimersByTimeAsync(300_000);
    expect(await resultado).toBeInstanceOf(AmazonTempoEsgotadoError);
  });

  it('⭐ headers arrive and the BODY hangs past 360 s — still a TempoEsgotado, never a raw AbortError', async () => {
    const { c, fetchImpl } = clienteComCorpoPendente();

    const resultado = c.enviarNfe({ pedidoId: PEDIDO_ID }).catch((e: unknown) => e);
    await vi.advanceTimersByTimeAsync(360_000);

    const err = await resultado;
    expect(err).toBeInstanceOf(AmazonTempoEsgotadoError);
    expect((err as Error).name).not.toBe('AbortError');
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    expect(vi.getTimerCount()).toBe(0);
  });

  it.each([
    ['BEFORE the headers', clienteQueSoAborta],
    ['MID-BODY', clienteComCorpoPendente],
  ])("NEAR MISS — the CALLER's abort %s comes back as the abort itself", async (_fase, criar) => {
    const { c } = criar();
    const controle = new AbortController();

    const resultado = c
      .enviarNfe({ pedidoId: PEDIDO_ID, signal: controle.signal })
      .catch((e: unknown) => e);
    await vi.advanceTimersByTimeAsync(359_000);
    controle.abort();

    const err = await resultado;
    // The abort ITSELF (identity), not a wrapper. (Its class is not asserted:
    // under jsdom the signal's reason comes from another realm's DOMException.)
    expect(err).toBe(controle.signal.reason);
    expect(err).not.toBeInstanceOf(AmazonRedeError);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('⭐ the deadline starts AFTER the ID token: a 30-s session refresh never eats it', async () => {
    const chamadas: Chamada[] = [];
    const fetchImpl = fetchQueSoAborta(chamadas);
    const tokenLento = () =>
      new Promise<string>((resolve) => {
        setTimeout(() => resolve('id-token-firebase'), 30_000);
      });
    const c = criarClienteAmazon(BASE, tokenLento, fetchImpl);

    const resultado = c.enviarNfe({ pedidoId: PEDIDO_ID }).catch((e: unknown) => e);
    await vi.advanceTimersByTimeAsync(30_000);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(PRAZO_REENVIO_NFE_AMAZON_MS.longo - 1);
    // 389.999 s after the call, but 359.999 s after the token: still running.
    expect(chamadas[0]!.init.signal?.aborted).toBe(false);
    await vi.advanceTimersByTimeAsync(1);

    expect(await resultado).toBeInstanceOf(AmazonTempoEsgotadoError);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('an answer in time clears the deadline and unhooks the caller signal', async () => {
    const { c, chamadas } = cliente(() => json(202, RESPOSTA));
    const controle = new AbortController();

    await c.enviarNfe({ pedidoId: PEDIDO_ID, signal: controle.signal });

    expect(vi.getTimerCount()).toBe(0);
    // Unhooked: a later abort no longer reaches the finished call's signal.
    controle.abort();
    expect(chamadas[0]!.init.signal?.aborted).toBe(false);
  });
});
