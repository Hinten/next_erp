import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ZodError } from 'zod';
import {
  CODIGO_ERRO_LI,
  MAX_PRODUTOS_ENVIO_PRECO_LI,
  MODO_PRECO_LI,
  RESULTADO_ENVIO_PRECO_LI,
  type RespostaAtualizacaoPrecoLi,
  type RespostaEnvioPrecoLi,
  SITUACAO_RESULTADO_PRECO_LI,
} from '@delfrance/schemas';

/**
 * The price calls of the browser client (master plan step 13, PR 13-g): the
 * manual push, the question about its results, and "Atualizar preços na loja".
 *
 * Pinned, each with its near miss:
 *  - the WIRE: path, verb, the ID token as Bearer, and a body rebuilt BY NAME in
 *    which the lowering choice is ALWAYS present, `false` included;
 *  - a body the shared schema refuses throws before the token is asked for;
 *  - every 2xx is READ against the shared contract;
 *  - the push honours the caller's signal, the run request has none, and each
 *    gives up at its own deadline.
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
  PRAZO_ATUALIZACAO_PRECO_LI_MS,
  PRAZO_ENVIO_PRECO_LI_MS,
  corpoEnvioPrecoLi,
  createLojaIntegradaClient,
} = await import('./client');

type HttpError = InstanceType<typeof LojaIntegradaClientHttpError>;

const BASE = 'https://li.backend.invalid';
const ROTA_ENVIO = `${BASE}/api/marketplace/loja-integrada/enviar-precos`;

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

/** The body of the request number `n` (0-based), as the route would parse it. */
const corpoDa = (chamadas: readonly Chamada[], n = 0): unknown =>
  JSON.parse(String(chamadas[n]!.init.body)) as unknown;

const RESPOSTA_ENVIO: RespostaEnvioPrecoLi = {
  contaId: 'conta-1',
  modo: MODO_PRECO_LI.dryRun,
  baixarPreco: true,
  solicitados: 1,
  listings: [
    {
      produtoId: 'filho-1',
      solicitadoId: 'pai-1',
      produtoNome: 'Produto de teste',
      idLi: '900001',
      resultado: RESULTADO_ENVIO_PRECO_LI.enfileirado,
      motivo: null,
      mensagem: 'Na fila: frase do backend.',
      chaveResultado: null,
    },
  ],
  produtosSemEnvio: [],
};

const RESPOSTA_ATUALIZACAO: RespostaAtualizacaoPrecoLi = {
  execucaoId: 'estoque-reconcile-preco-1764000000000-n-0123456789abcdef',
  modo: MODO_PRECO_LI.on,
  permitirBaixar: false,
  chamadas: true,
  mensagem: 'Atualização de preços enfileirada: frase do backend.',
};

describe('enviarPrecos — the wire', () => {
  it.each([true, false])(
    '⭐ POST …/enviar-precos with EXACTLY {contaId, produtoIds, baixarPreco: %s}, the ID token as Bearer',
    async (baixarPreco) => {
      const { c, chamadas } = cliente(() => json(200, RESPOSTA_ENVIO));

      const res = await c.enviarPrecos({ contaId: 'conta-1', produtoIds: ['pai-1'], baixarPreco });

      expect(res).toEqual(RESPOSTA_ENVIO);
      expect(chamadas).toHaveLength(1);
      expect(chamadas[0]!.url).toBe(ROTA_ENVIO);
      expect(chamadas[0]!.init.method).toBe('POST');
      const headers = chamadas[0]!.init.headers as Record<string, string>;
      expect(headers.Authorization).toBe('Bearer id-token-firebase');
      expect(headers['Content-Type']).toBe('application/json');
      // `false` is on the wire too: never left to the route's default.
      expect(corpoDa(chamadas)).toStrictEqual({
        contaId: 'conta-1',
        produtoIds: ['pai-1'],
        baixarPreco,
      });
    },
  );

  it('the body is rebuilt BY NAME: a key the caller object carries never reaches the strict route', async () => {
    const { c, chamadas } = cliente(() => json(200, RESPOSTA_ENVIO));
    const comExtra = {
      contaId: 'conta-1',
      produtoIds: ['pai-1'],
      baixarPreco: false,
      incluirNaoPublicados: true,
    } as unknown as Parameters<typeof c.enviarPrecos>[0];

    await c.enviarPrecos(comExtra);

    expect(Object.keys(corpoDa(chamadas) as object).sort()).toEqual([
      'baixarPreco',
      'contaId',
      'produtoIds',
    ]);
  });

  it.each([
    ['no id', { contaId: 'conta-1', produtoIds: [] }],
    [
      `${String(MAX_PRODUTOS_ENVIO_PRECO_LI + 1)} ids`,
      {
        contaId: 'conta-1',
        produtoIds: Array.from(
          { length: MAX_PRODUTOS_ENVIO_PRECO_LI + 1 },
          (_, i) => `p${String(i)}`,
        ),
      },
    ],
    ['an id with a slash', { contaId: 'conta-1', produtoIds: ['a/b'] }],
    ['a dotted conta id', { contaId: 'conta.1', produtoIds: ['p1'] }],
  ])('%s throws ZodError with NO request and no token asked for', async (_nome, corpo) => {
    const { c, chamadas, getAuthToken } = cliente(() => json(200, RESPOSTA_ENVIO));

    await expect(c.enviarPrecos({ ...corpo, baixarPreco: false })).rejects.toBeInstanceOf(ZodError);

    expect(chamadas).toHaveLength(0);
    expect(getAuthToken).not.toHaveBeenCalled();
  });

  it(`NEAR MISS — exactly ${String(MAX_PRODUTOS_ENVIO_PRECO_LI)} ids is a valid body`, () => {
    const produtoIds = Array.from(
      { length: MAX_PRODUTOS_ENVIO_PRECO_LI },
      (_, i) => `p${String(i)}`,
    );
    expect(
      corpoEnvioPrecoLi({ contaId: 'conta-1', produtoIds, baixarPreco: true }).produtoIds,
    ).toHaveLength(MAX_PRODUTOS_ENVIO_PRECO_LI);
  });
});

describe('resultadosPrecos — the wire', () => {
  const chave = (n: number) => `preco-${n.toString(16).padStart(64, '0')}`;
  const RESPOSTA = {
    resultados: [
      {
        chave: chave(1),
        situacao: SITUACAO_RESULTADO_PRECO_LI.enviado,
        motivo: 'nenhum',
        mensagem: 'Enviado e conferido na loja.',
        precoAnterior: 10,
        preco: 12,
      },
    ],
  };

  it('POST …/enviar-precos/resultados with EXACTLY {chaves}, the ID token as Bearer', async () => {
    const { c, chamadas } = cliente(() => json(200, RESPOSTA));
    expect(await c.resultadosPrecos([chave(1), chave(2)])).toEqual(RESPOSTA);
    expect(chamadas.map((x) => [x.init.method, x.url])).toEqual([
      ['POST', `${ROTA_ENVIO}/resultados`],
    ]);
    expect((chamadas[0]!.init.headers as Record<string, string>).Authorization).toBe(
      'Bearer id-token-firebase',
    );
    expect(corpoDa(chamadas)).toStrictEqual({ chaves: [chave(1), chave(2)] });
  });

  it.each([
    ['no key', []],
    ['31 keys', Array.from({ length: 31 }, (_, n) => chave(n))],
    ['a key that is not a result’s', ['../integracao/c1']],
  ])('%s throws ZodError with NO request', async (_nome, chaves) => {
    const { c, chamadas } = cliente(() => json(200, RESPOSTA));
    await expect(c.resultadosPrecos(chaves)).rejects.toBeInstanceOf(ZodError);
    expect(chamadas).toHaveLength(0);
  });

  it('a situation this build does not know is an unreadable answer, never a guess', async () => {
    const { c } = cliente(() =>
      json(200, { resultados: [{ ...RESPOSTA.resultados[0], situacao: 'outra' }] }),
    );
    await expect(c.resultadosPrecos([chave(1)])).rejects.toBeInstanceOf(
      LojaIntegradaClientRespostaInvalidaError,
    );
  });
});

describe('andamentoPrecos — the wire', () => {
  const ROTA = '/api/marketplace/loja-integrada/conta/a%2Fb/preco/atualizar/status';

  it('GET …/status by the run’s id, and with NO query for the conta’s newest', async () => {
    const { c, chamadas } = cliente(() => json(200, { atualizacao: null }));
    expect(await c.andamentoPrecos('a/b', 'run&1')).toEqual({ atualizacao: null });
    await c.andamentoPrecos('a/b', null);
    expect(chamadas.map((x) => [x.init.method, x.url.slice(x.url.indexOf('/api/'))])).toEqual([
      ['GET', `${ROTA}?execucaoId=run%261`],
      ['GET', ROTA],
    ]);
  });

  it('an answer off the contract is an error, never a guess', async () => {
    const { c } = cliente(() => json(200, { atualizacao: { situacao: 'outra' } }));
    await expect(c.andamentoPrecos('c1', null)).rejects.toBeInstanceOf(
      LojaIntegradaClientRespostaInvalidaError,
    );
  });
});

describe('atualizarPrecos — the wire', () => {
  it.each([true, false])(
    '⭐ POST …/conta/[id]/preco/atualizar with EXACTLY {permitirBaixar: %s}',
    async (permitirBaixar) => {
      const { c, chamadas } = cliente(() => json(202, RESPOSTA_ATUALIZACAO));

      const res = await c.atualizarPrecos('conta-1', { permitirBaixar });

      expect(res).toEqual(RESPOSTA_ATUALIZACAO);
      expect(chamadas).toHaveLength(1);
      expect(chamadas[0]!.url).toBe(
        `${BASE}/api/marketplace/loja-integrada/conta/conta-1/preco/atualizar`,
      );
      expect(chamadas[0]!.init.method).toBe('POST');
      expect((chamadas[0]!.init.headers as Record<string, string>).Authorization).toBe(
        'Bearer id-token-firebase',
      );
      expect(corpoDa(chamadas)).toStrictEqual({ permitirBaixar });
    },
  );

  it('the conta id is ONE percent-encoded path segment, and no extra key reaches the strict body', async () => {
    const { c, chamadas } = cliente(() => json(202, RESPOSTA_ATUALIZACAO));
    const comExtra = { permitirBaixar: true, contaId: 'conta-2' } as unknown as Parameters<
      typeof c.atualizarPrecos
    >[1];

    await c.atualizarPrecos('a/b', comExtra);

    expect(chamadas[0]!.url).toBe(
      `${BASE}/api/marketplace/loja-integrada/conta/a%2Fb/preco/atualizar`,
    );
    expect(corpoDa(chamadas)).toStrictEqual({ permitirBaixar: true });
  });
});

describe('the price calls — every 2xx is read against the shared contract', () => {
  it('⭐ a row that says "enviado" is RESPOSTA_INVALIDA, never a cast', async () => {
    const { c } = cliente(() =>
      json(200, {
        ...RESPOSTA_ENVIO,
        listings: [{ ...RESPOSTA_ENVIO.listings[0], resultado: 'enviado' }],
      }),
    );

    const err = await c
      .enviarPrecos({ contaId: 'conta-1', produtoIds: ['pai-1'], baixarPreco: false })
      .catch((e: unknown) => e);

    expect(err).toBeInstanceOf(LojaIntegradaClientRespostaInvalidaError);
    expect((err as HttpError).campos).toEqual(['listings[].resultado']);
  });

  it('a 202 without its sentence is RESPOSTA_INVALIDA; NEAR MISS — a new key still parses', async () => {
    const { mensagem: _mensagem, ...semMensagem } = RESPOSTA_ATUALIZACAO;
    const ruim = cliente(() => json(202, semMensagem));
    await expect(
      ruim.c.atualizarPrecos('conta-1', { permitirBaixar: false }),
    ).rejects.toBeInstanceOf(LojaIntegradaClientRespostaInvalidaError);

    const bom = cliente(() => json(202, { ...RESPOSTA_ATUALIZACAO, campoNovo: 1 }));
    await expect(bom.c.atualizarPrecos('conta-1', { permitirBaixar: false })).resolves.toEqual(
      RESPOSTA_ATUALIZACAO,
    );
  });
});

describe('the price calls — the refusals', () => {
  it.each([
    [503, CODIGO_ERRO_LI.precoDesligado],
    [503, CODIGO_ERRO_LI.tarefasDesligadas],
    [409, CODIGO_ERRO_LI.precoDrenando],
    [409, CODIGO_ERRO_LI.reconcileEmAndamento],
  ])('a %i %s reaches the caller as that code, with the sentence', async (status, code) => {
    const { c } = cliente(() =>
      json(status, { error: 'Frase do backend. Nada foi enfileirado.', code }),
    );

    const err = await c
      .atualizarPrecos('conta-1', { permitirBaixar: false })
      .catch((e: unknown) => e);

    expect(err).toBeInstanceOf(LojaIntegradaClientHttpError);
    expect((err as HttpError).status).toBe(status);
    expect((err as HttpError).code).toBe(code);
    expect((err as HttpError).message).toBe('Frase do backend. Nada foi enfileirado.');
  });

  it('a 404 WITHOUT the envelope (a backend older than the route) is an HTTP error with NO code', async () => {
    const { c } = cliente(() => new Response('', { status: 404 }));

    const err = await c
      .atualizarPrecos('conta-1', { permitirBaixar: false })
      .catch((e: unknown) => e);

    expect(err).toBeInstanceOf(LojaIntegradaClientHttpError);
    expect(err).not.toBeInstanceOf(LojaIntegradaClientRespostaInvalidaError);
    expect((err as HttpError).code).toBeNull();
  });
});

describe('the price calls — the deadlines and the caller signal', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  /** A fetch that never answers: it only rejects when its signal aborts. */
  function clienteQueSoAborta() {
    const chamadas: Chamada[] = [];
    const c = createLojaIntegradaClient({
      baseUrl: BASE,
      getAuthToken: async () => 'id-token-firebase',
      fetch: vi.fn(
        (input: RequestInfo | URL, init?: RequestInit) =>
          new Promise<Response>((_resolve, reject) => {
            chamadas.push({ url: String(input), init: init ?? {} });
            init?.signal?.addEventListener('abort', () => {
              reject(new DOMException('The operation was aborted.', 'AbortError'));
            });
          }),
      ),
    });
    return { c, chamadas };
  }

  type ClienteLi = ReturnType<typeof clienteQueSoAborta>['c'];

  it.each([
    [
      'enviarPrecos',
      60_000,
      PRAZO_ENVIO_PRECO_LI_MS,
      (c: ClienteLi) =>
        c.enviarPrecos({ contaId: 'conta-1', produtoIds: ['pai-1'], baixarPreco: false }),
    ],
    [
      'atualizarPrecos',
      45_000,
      PRAZO_ATUALIZACAO_PRECO_LI_MS,
      (c: ClienteLi) => c.atualizarPrecos('conta-1', { permitirBaixar: false }),
    ],
  ] as const)(
    '%s gives up at %i ms — a TempoEsgotado, which IS a network error — and not 1 ms before',
    async (_nome, prazo, constante, chamar) => {
      expect(constante).toBe(prazo);
      const { c, chamadas } = clienteQueSoAborta();

      const resultado = chamar(c).catch((e: unknown) => e);
      await vi.advanceTimersByTimeAsync(prazo - 1);
      expect(chamadas[0]!.init.signal?.aborted).toBe(false);
      await vi.advanceTimersByTimeAsync(1);

      const err = await resultado;
      expect(err).toBeInstanceOf(LojaIntegradaClientTempoEsgotadoError);
      expect(err).toBeInstanceOf(LojaIntegradaClientNetworkError);
    },
  );

  it("the CALLER's abort (Cancelar) stops the push and comes back as the abort itself", async () => {
    const { c, chamadas } = clienteQueSoAborta();
    const controle = new AbortController();

    const resultado = c
      .enviarPrecos(
        { contaId: 'conta-1', produtoIds: ['pai-1'], baixarPreco: false },
        { sinal: controle.signal },
      )
      .catch((e: unknown) => e);
    await vi.advanceTimersByTimeAsync(10);
    controle.abort();

    const err = await resultado;
    expect(chamadas[0]!.init.signal?.aborted).toBe(true);
    expect(err).toBeInstanceOf(DOMException);
    expect(err).not.toBeInstanceOf(LojaIntegradaClientNetworkError);
  });

  it('an answer in time clears the deadline — no timer outlives either call', async () => {
    const envio = cliente(() => json(200, RESPOSTA_ENVIO));
    await envio.c.enviarPrecos({ contaId: 'conta-1', produtoIds: ['pai-1'], baixarPreco: false });
    const atualizacao = cliente(() => json(202, RESPOSTA_ATUALIZACAO));
    await atualizacao.c.atualizarPrecos('conta-1', { permitirBaixar: false });

    expect(vi.getTimerCount()).toBe(0);
  });
});
