import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FirebaseError } from 'firebase/app';
import {
  CODIGO_ERRO_AMAZON,
  CODIGO_ERRO_VINCULO_AMAZON,
  ESTOQUE_VINCULO_AMAZON,
  MOTIVO_RECUSA_VINCULO_AMAZON,
  RESULTADO_VINCULO_AMAZON,
  type RespostaVinculoAmazon,
  corpoVinculoItemPedidoAmazonSchema,
  corpoVinculoSkuAmazonSchema,
} from '@delfrance/schemas';

import type { AmazonClient } from './client';

/**
 * The two listing links of the browser client (step 9): the exact bodies, the
 * 180-s deadline, ONE fetch per call, and every answer read against the shared
 * contract — `motivo` and `produtoId` of a refusal included.
 *
 * No request leaves this file: every client gets an injected fetch, and the base
 * URL is an `.invalid` host.
 */

vi.mock('@/lib/auth/useAuth', () => ({ useAuth: () => ({ user: null }) }));

const { PRAZO_VINCULO_AMAZON_MS, criarClienteAmazon } = await import('./client');
const {
  AmazonBackendError,
  AmazonRedeError,
  AmazonRespostaInvalidaError,
  AmazonTempoEsgotadoError,
  mensagemHttpAmazon,
  mensagemHttpVinculoAmazon,
} = await import('./erros');

type BackendError = InstanceType<typeof AmazonBackendError>;

const BASE = 'https://amazon.backend.invalid';
const PEDIDO_ID = 'a'.repeat(64);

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

/** Rejects with the signal's reason once it aborts, as a browser's fetch or body read does. */
function ateAbortar(sinal: AbortSignal | null | undefined): Promise<never> {
  return new Promise<never>((_resolve, reject) => {
    if (!sinal) return;
    if (sinal.aborted) reject(sinal.reason);
    else sinal.addEventListener('abort', () => reject(sinal.reason), { once: true });
  });
}

/** Headers arrived, and the body never ends until the fetch's signal aborts. */
class RespostaComCorpoPendente extends Response {
  constructor(private readonly sinal: AbortSignal | null | undefined) {
    super(null, { status: 200, headers: { 'content-type': 'application/json' } });
  }
  override text(): Promise<string> {
    return ateAbortar(this.sinal);
  }
}

function corpoEnviado(chamada: Chamada | undefined): unknown {
  return JSON.parse(String(chamada?.init.body));
}

const RESPOSTA: RespostaVinculoAmazon = {
  vinculo: RESULTADO_VINCULO_AMAZON.criado,
  produtoId: 'prod-unidade',
  asin: 'B000000001',
  estoque: ESTOQUE_VINCULO_AMAZON.enfileirado,
  reimportacao: null,
};

const SKU = { integracaoId: 'conta-1', sku: 'sku-A 1', produtoId: 'prod-1' };
const ITEM = { pedidoId: PEDIDO_ID, orderItemId: '123', produtoId: 'prod-1' };

/** Both calls, for what they share: the deadline, the readers, the single fetch. */
const CHAMADAS = [
  [
    'vincularSku',
    '/api/marketplace/amazon/vincular',
    (c: AmazonClient, signal?: AbortSignal) => c.vincularSku({ ...SKU, signal }),
  ],
  [
    'vincularItemPedido',
    '/api/marketplace/amazon/vincular-pedido',
    (c: AmazonClient, signal?: AbortSignal) => c.vincularItemPedido({ ...ITEM, signal }),
  ],
] as const;

beforeEach(() => {
  // Swallow the console line a non-JSON body logs, so the run stays quiet.
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('the links — the wire', () => {
  it.each(CHAMADAS)(
    '%s POSTs its own route with Bearer, the JSON type and a signal',
    async (_n, path, chamar) => {
      const { c, chamadas } = cliente(() => json(200, RESPOSTA));

      expect(await chamar(c)).toEqual(RESPOSTA);

      expect(chamadas).toHaveLength(1);
      expect(chamadas[0]!.url).toBe(`${BASE}${path}`);
      expect(chamadas[0]!.init.method).toBe('POST');
      expect(chamadas[0]!.init.headers).toEqual({
        Authorization: 'Bearer id-token-firebase',
        'Content-Type': 'application/json',
      });
      expect(chamadas[0]!.init.signal).toBeInstanceOf(AbortSignal);
    },
  );

  it('⭐ each body is EXACTLY its strict shape, the flag sent as false when absent', async () => {
    const { c, chamadas } = cliente(() => json(200, RESPOSTA));

    await c.vincularSku(SKU);
    await c.vincularItemPedido(ITEM);

    expect(corpoEnviado(chamadas[0])).toStrictEqual({ ...SKU, confirmarPacote: false });
    expect(corpoEnviado(chamadas[1])).toStrictEqual({ ...ITEM, confirmarPacote: false });
    // The routes parse these bodies with the same strict schemas.
    expect(corpoVinculoSkuAmazonSchema.safeParse(corpoEnviado(chamadas[0])).success).toBe(true);
    expect(corpoVinculoItemPedidoAmazonSchema.safeParse(corpoEnviado(chamadas[1])).success).toBe(
      true,
    );
  });

  it('confirmarPacote: true travels as true; NEAR MISS a truthy non-boolean does not confirm', async () => {
    const { c, chamadas } = cliente(() => json(200, RESPOSTA));

    await c.vincularSku({ ...SKU, confirmarPacote: true });
    await c.vincularItemPedido({ ...ITEM, confirmarPacote: true });
    await c.vincularSku({ ...SKU, confirmarPacote: 'true' as unknown as boolean });
    await c.vincularItemPedido({ ...ITEM, confirmarPacote: 'true' as unknown as boolean });

    expect(corpoEnviado(chamadas[0])).toMatchObject({ confirmarPacote: true });
    expect(corpoEnviado(chamadas[1])).toMatchObject({ confirmarPacote: true });
    expect(corpoEnviado(chamadas[2])).toMatchObject({ confirmarPacote: false });
    expect(corpoEnviado(chamadas[3])).toMatchObject({ confirmarPacote: false });
  });

  it('⭐ NEAR MISS — a caller object with more keys sends none of them (the line sends no `sku`)', async () => {
    const { c, chamadas } = cliente(() => json(200, RESPOSTA));

    await c.vincularSku({ ...SKU, nome: 'x', orderItemId: '1' } as typeof SKU);
    await c.vincularItemPedido({ ...ITEM, sku: 'SKU-1', integracaoId: 'c' } as typeof ITEM);

    expect(Object.keys(corpoEnviado(chamadas[0]) as object).sort()).toEqual(
      ['confirmarPacote', 'integracaoId', 'produtoId', 'sku'].sort(),
    );
    expect(Object.keys(corpoEnviado(chamadas[1]) as object).sort()).toEqual(
      ['confirmarPacote', 'orderItemId', 'pedidoId', 'produtoId'].sort(),
    );
  });

  it('the SKU travels byte for byte: no trim, no case fold', async () => {
    const { c, chamadas } = cliente(() => json(200, RESPOSTA));

    await c.vincularSku({ ...SKU, sku: ' aB-é ' });

    expect(corpoEnviado(chamadas[0])).toMatchObject({ sku: ' aB-é ' });
  });

  it('a token FirebaseError comes back untouched, and no request leaves', async () => {
    const fetchImpl = vi.fn(async () => json(200, RESPOSTA));
    const falhaDoToken = new FirebaseError('auth/network-request-failed', 'token');
    const c = criarClienteAmazon(BASE, () => Promise.reject(falhaDoToken), fetchImpl);

    expect(await c.vincularSku(SKU).catch((e: unknown) => e)).toBe(falhaDoToken);
    expect(fetchImpl).not.toHaveBeenCalled();
  });
});

describe.each(CHAMADAS)('%s — every answer is read against the contract', (_n, path, chamar) => {
  it('a key a newer backend adds still parses; NEAR MISS an unknown `estoque` does not', async () => {
    const { c } = cliente(() => json(200, { ...RESPOSTA, campoNovo: 1 }));
    expect(await chamar(c)).toStrictEqual(RESPOSTA);

    const outro = cliente(() => json(200, { ...RESPOSTA, estoque: 'enviado' }));
    const err = await chamar(outro.c).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(AmazonRespostaInvalidaError);
    expect((err as BackendError).campos).toEqual(['estoque']);
  });

  it('⭐ a 409 ja-vinculado keeps its code, its motivo AND its produtoId', async () => {
    const { c } = cliente(() =>
      json(409, {
        error: 'Frase do backend.',
        code: CODIGO_ERRO_VINCULO_AMAZON.RECUSADO,
        motivo: MOTIVO_RECUSA_VINCULO_AMAZON.jaVinculado,
        produtoId: 'prod-dono',
      }),
    );

    const err = (await chamar(c).catch((e: unknown) => e)) as BackendError;

    expect(err).toBeInstanceOf(AmazonBackendError);
    expect(err).not.toBeInstanceOf(AmazonRespostaInvalidaError);
    expect(err.status).toBe(409);
    expect(err.codigo).toBe(CODIGO_ERRO_VINCULO_AMAZON.RECUSADO);
    expect(err.motivo).toBe('ja-vinculado');
    expect(err.produtoId).toBe('prod-dono');
    expect(err.execucaoId).toBeNull();
    expect(err.message).toBe('Frase do backend.');
    expect(console.error).not.toHaveBeenCalled();
  });

  it('NEAR MISS — a refusal with neither has both null; the 400 keeps its field paths', async () => {
    const { c } = cliente(() =>
      json(400, {
        error: 'Corpo inválido.',
        code: CODIGO_ERRO_VINCULO_AMAZON.CORPO_INVALIDO,
        issues: ['produtoId'],
      }),
    );

    const err = (await chamar(c).catch((e: unknown) => e)) as BackendError;

    expect(err.motivo).toBeNull();
    expect(err.produtoId).toBeNull();
    expect(err.campos).toEqual(['produtoId']);
  });

  it("the read switch's reused 503 keeps its own code", async () => {
    const { c } = cliente(() =>
      json(503, { error: 'Desligada.', code: CODIGO_ERRO_AMAZON.CHAMADAS_DESLIGADAS }),
    );

    const err = (await chamar(c).catch((e: unknown) => e)) as BackendError;

    expect(err.codigo).toBe(CODIGO_ERRO_AMAZON.CHAMADAS_DESLIGADAS);
  });

  it("⭐ NEAR MISS — a codeless 403 gets the LINK's status copy, not the conta routes'", async () => {
    const { c } = cliente(() => json(403, { error: 'Forbidden' }));

    const err = (await chamar(c).catch((e: unknown) => e)) as BackendError;

    expect(err.codigo).toBeNull();
    expect(err.message).toBe(mensagemHttpVinculoAmazon(403));
    expect(err.message).not.toBe(mensagemHttpAmazon(403));
    expect(console.error).not.toHaveBeenCalled();
  });

  it('an HTML 502 has no code; the page is logged under the route, never in the message', async () => {
    const { c } = cliente(() => new Response('<html>Bad gateway</html>', { status: 502 }));

    const err = (await chamar(c).catch((e: unknown) => e)) as BackendError;

    expect(err.codigo).toBeNull();
    expect(err.message).toBe(mensagemHttpVinculoAmazon(502));
    expect(console.error).toHaveBeenCalledTimes(1);
    expect(console.error).toHaveBeenCalledWith(
      expect.stringContaining(`${path} `),
      expect.stringContaining('Bad gateway'),
    );
  });

  it.each([
    ['a codeless 500', () => new Response('', { status: 500 })],
    [
      'a network failure',
      () => {
        throw new TypeError('Failed to fetch');
      },
    ],
  ])('%s: ONE request, never repeated', async (_caso, responder) => {
    const { c, fetchImpl } = cliente(responder);

    await chamar(c).catch((e: unknown) => e);

    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });
});

describe.each(CHAMADAS)('%s — the 180-s deadline and the caller signal', (_n, _path, chamar) => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('⭐ a silent backend is NOT aborted at 179 999 ms, and gives up at 180 000 ms', async () => {
    expect(PRAZO_VINCULO_AMAZON_MS).toBe(180_000);
    const { c, chamadas, fetchImpl } = cliente(({ init }) => ateAbortar(init.signal));

    const resultado = chamar(c).catch((e: unknown) => e);
    await vi.advanceTimersByTimeAsync(179_999);
    expect(chamadas[0]!.init.signal?.aborted).toBe(false);
    await vi.advanceTimersByTimeAsync(1);

    expect(await resultado).toBeInstanceOf(AmazonTempoEsgotadoError);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('a BODY that hangs past the deadline is a timeout too, never a raw abort', async () => {
    const { c } = cliente(({ init }) => new RespostaComCorpoPendente(init.signal));

    const resultado = chamar(c).catch((e: unknown) => e);
    await vi.advanceTimersByTimeAsync(180_000);

    expect(await resultado).toBeInstanceOf(AmazonTempoEsgotadoError);
  });

  it("NEAR MISS — the CALLER's abort comes back as the abort itself", async () => {
    const { c } = cliente(({ init }) => ateAbortar(init.signal));
    const controle = new AbortController();

    const resultado = chamar(c, controle.signal).catch((e: unknown) => e);
    await vi.advanceTimersByTimeAsync(1_000);
    controle.abort();

    const err = await resultado;
    expect(err).toBe(controle.signal.reason);
    expect(err).not.toBeInstanceOf(AmazonRedeError);
    expect(vi.getTimerCount()).toBe(0);
  });
});
