import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ZodError } from 'zod';
import {
  ACAO_ANUNCIO_LI,
  CODIGO_ERRO_LI,
  MAX_PRODUTOS_ANUNCIO_STATUS_LI,
  MAX_VARIACOES_DESVINCULAR_LI,
  MODO_LI,
  RESULTADO_ENVIO_PRECO_LI,
  type CorpoAnuncioStatusLi,
  type CorpoDesvincularLi,
  type CorpoPublicarLi,
  type RespostaAnuncioLi,
  type RespostaAnuncioStatusLi,
  type RespostaPublicarLi,
} from '@delfrance/schemas';

/**
 * The four listing calls (master plan step 11): pause and show, the card, the unlink, the send.
 *
 * Pinned, each with its near miss:
 *  - the WIRE: path, verb, the ID token as Bearer, and a body rebuilt BY NAME;
 *  - a body the shared schema refuses throws before the token is asked for;
 *  - every 2xx is READ against the shared contract;
 *  - each gives up at its deadline, and the first honours the signal it is given.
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
  PRAZO_CARTAO_ANUNCIO_LI_MS,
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

const CARTAO: RespostaAnuncioLi = {
  modo: MODO_LI.on,
  chaveCanario: null,
  emAndamento: true,
  estado: 'executando',
  acao: ACAO_ANUNCIO_LI.enviar,
  codigo: null,
  codigoDe: null,
  mensagem: null,
  problemas: [{ produtoId: 'prod-filho-1', codigo: 'x', mensagem: 'Frase do backend.' }],
  avisos: [{ codigo: 'y', mensagem: 'Aviso do backend.' }],
  progresso: { feitos: 1, total: 2 },
  pausado: false,
  primeiraTerminada: true,
  skuIncerto: null,
  ficha: { categorias: [1, 2], marca: 3, destaque: false, usado: null, descricao: 'Texto.' },
  fichaEm: 1_000,
  fichaEnviadaEm: 1_000,
  url: 'https://loja.invalid/produto',
  atualizadoEm: 2_000,
  vinculos: [{ produtoId: 'prod-pai', tipo: 'vinculado', idLi: 500, removido: false }],
  fotosErp: 5,
  descricaoErp: null,
  tabela: { tipo: 'tabela', texto: 'Medidas.' },
};

describe('anuncio — the card', () => {
  it('GET …/conta/[id]/anuncio/[produtoId], both ids encoded, no body, the ID token as Bearer', async () => {
    const { c, chamadas } = cliente(() => json(200, { ...CARTAO, campoNovo: 1 }));

    expect(await c.anuncio('conta 1', 'prod/pai?x#1')).toEqual(CARTAO);

    expect(chamadas).toHaveLength(1);
    const [{ url, init }] = chamadas as [Chamada];
    expect(url).toBe(
      `${BASE}/api/marketplace/loja-integrada/conta/conta%201/anuncio/prod%2Fpai%3Fx%231`,
    );
    expect(init.method).toBe('GET');
    expect(init.body).toBeUndefined();
    expect(init.headers).toEqual({
      Authorization: 'Bearer id-token-firebase',
      Accept: 'application/json',
    });
  });

  const falhaDe = (res: Response) =>
    cliente(() => res)
      .c.anuncio('conta-1', 'prod-pai')
      .catch((e: unknown) => e);

  it('a card with a field missing is RESPOSTA_INVALIDA, never a cast', async () => {
    const { primeiraTerminada: _fora, ...semUm } = CARTAO;
    const err = await falhaDe(json(200, semUm));
    expect(err).toBeInstanceOf(LojaIntegradaClientRespostaInvalidaError);
    expect((err as HttpError).campos).toEqual(['primeiraTerminada']);
  });

  it('a backend older than the stamp of the last sent card ⇒ the card still reads, with none', async () => {
    const { fichaEnviadaEm: _fora, ...antigo } = CARTAO;
    const { c } = cliente(() => json(200, antigo));
    expect(await c.anuncio('conta-1', 'prod-pai')).toEqual({ ...CARTAO, fichaEnviadaEm: null });
  });

  it('a 404 without the envelope has NO code; NEAR-MISS a product that is gone has its own', async () => {
    const antigo = await falhaDe(new Response('', { status: 404 }));
    expect(antigo).toBeInstanceOf(LojaIntegradaClientHttpError);
    expect((antigo as HttpError).code).toBeNull();

    const code = CODIGO_ERRO_LI.produtoNaoEncontrado;
    const ausente = await falhaDe(json(404, { error: 'Frase do backend.', code }));
    expect((ausente as HttpError).code).toBe(code);
  });
});

const DESVINCULO: CorpoDesvincularLi = {
  contaId: 'conta-1',
  produtoId: 'prod-pai',
  alvo: 'familia',
};

describe('desvincularAnuncio — the unlink', () => {
  it.each<[string, CorpoDesvincularLi['alvo']]>([
    ['the whole family', 'familia'],
    ['one variation', ['prod-filho-1']],
  ])(
    '%s: POST …/desvincular with EXACTLY the conta, the product and the target',
    async (_c, alvo) => {
      const { c, chamadas } = cliente(() => json(200, { apagados: 3 }));

      const comExtra = { ...DESVINCULO, alvo, motivo: 'texto' };
      expect(await c.desvincularAnuncio(comExtra)).toEqual({ apagados: 3 });

      expect(chamadas).toHaveLength(1);
      const [{ url, init }] = chamadas as [Chamada];
      expect(url).toBe(`${BASE}/api/marketplace/loja-integrada/desvincular`);
      expect(init.method).toBe('POST');
      expect(init.headers).toEqual({
        Authorization: 'Bearer id-token-firebase',
        Accept: 'application/json',
        'Content-Type': 'application/json',
      });
      expect(JSON.parse(String(init.body))).toStrictEqual({
        contaId: 'conta-1',
        produtoId: 'prod-pai',
        alvo,
      });
    },
  );

  const ids = (n: number) => Array.from({ length: n }, (_, i) => `prod-${String(i)}`);

  it.each<[string, Partial<Record<keyof CorpoDesvincularLi, unknown>>]>([
    ['no variation', { alvo: [] }],
    ['one variation too many', { alvo: ids(MAX_VARIACOES_DESVINCULAR_LI + 1) }],
    ['another word for the target', { alvo: 'produto' }],
    ['a product id with a slash', { produtoId: 'a/b' }],
    ['a dotted conta id', { contaId: 'conta.1' }],
  ])('%s ⇒ ZodError, with no request and no token asked for', async (_caso, muda) => {
    const { c, chamadas, getAuthToken } = cliente(() => json(200, { apagados: 0 }));
    const corpo = { ...DESVINCULO, ...muda } as CorpoDesvincularLi;

    await expect(c.desvincularAnuncio(corpo)).rejects.toBeInstanceOf(ZodError);

    expect(chamadas).toHaveLength(0);
    expect(getAuthToken).not.toHaveBeenCalled();
  });

  it('NEAR-MISS: exactly as many variations as the route takes ⇒ one request', async () => {
    const { c, chamadas } = cliente(() => json(200, { apagados: 0 }));
    await c.desvincularAnuncio({ ...DESVINCULO, alvo: ids(MAX_VARIACOES_DESVINCULAR_LI) });
    expect(chamadas).toHaveLength(1);
  });

  it('a 200 with no count is RESPOSTA_INVALIDA: the links may be gone', async () => {
    const err = await cliente(() => json(200, { ok: true }))
      .c.desvincularAnuncio(DESVINCULO)
      .catch((e: unknown) => e);
    expect(err).toBeInstanceOf(LojaIntegradaClientRespostaInvalidaError);
    expect((err as HttpError).campos).toEqual(['apagados']);
  });
});

const ENVIO: CorpoPublicarLi = {
  contaId: 'conta-1',
  produtoId: 'prod-pai',
  ficha: { categorias: [1, 2], marca: 3, destaque: false, usado: null, descricao: 'Texto.' },
  fichaVistaEm: 1_000,
  opcoes: { mostrar: false, baixarPreco: true },
  confirmouAusencia: 'SKU-A',
};

const INICIADO: RespostaPublicarLi = { execucao: 'x-1', modo: MODO_LI.on, fichaEm: 2_000 };

describe('publicarAnuncio — the send', () => {
  it('POST …/publicar with EXACTLY the shared body, whatever else the caller’s objects carry', async () => {
    const { c, chamadas } = cliente(() => json(202, INICIADO));

    const comExtra = {
      ...ENVIO,
      motivo: 'texto',
      ficha: { ...ENVIO.ficha, cor: 'azul' },
      opcoes: { ...ENVIO.opcoes, agora: true },
    };
    expect(await c.publicarAnuncio(comExtra)).toEqual(INICIADO);

    expect(chamadas).toHaveLength(1);
    const [{ url, init }] = chamadas as [Chamada];
    expect(url).toBe(`${BASE}/api/marketplace/loja-integrada/publicar`);
    expect(init.method).toBe('POST');
    expect(init.headers).toEqual({
      Authorization: 'Bearer id-token-firebase',
      Accept: 'application/json',
      'Content-Type': 'application/json',
    });
    expect(JSON.parse(String(init.body))).toStrictEqual(ENVIO);
  });

  it.each<[string, Partial<Record<keyof CorpoPublicarLi, unknown>>]>([
    [
      'an empty list of categories, which is not "none"',
      { ficha: { ...ENVIO.ficha, categorias: [] } },
    ],
    ['a card without one of its fields', { ficha: { ...ENVIO.ficha, usado: undefined } }],
    ['an option without an answer', { opcoes: { mostrar: true } }],
    ['a stamp that is no instant', { fichaVistaEm: -1 }],
    ['a product id with a slash', { produtoId: 'a/b' }],
    ['a dotted conta id', { contaId: 'conta.1' }],
  ])('%s ⇒ ZodError, with no request and no token asked for', async (_caso, muda) => {
    const { c, chamadas, getAuthToken } = cliente(() => json(202, INICIADO));
    const corpo = { ...ENVIO, ...muda } as CorpoPublicarLi;

    await expect(c.publicarAnuncio(corpo)).rejects.toBeInstanceOf(ZodError);

    expect(chamadas).toHaveLength(0);
    expect(getAuthToken).not.toHaveBeenCalled();
  });

  it('a 202 with no stamp is RESPOSTA_INVALIDA: the send may be queued', async () => {
    const err = await cliente(() => json(202, { execucao: 'x-1', modo: MODO_LI.on }))
      .c.publicarAnuncio(ENVIO)
      .catch((e: unknown) => e);
    expect(err).toBeInstanceOf(LojaIntegradaClientRespostaInvalidaError);
    expect((err as HttpError).campos).toEqual(['fichaEm']);
  });

  const RECUSAS = [
    { codigo: 'sem-marca', produtoId: 'prod-pai', mensagem: 'Frase um.' },
    { codigo: 'fluxo', produtoId: null, mensagem: 'Frase dois.' },
  ];
  it.each<[string, number, object, Pick<HttpError, 'recusas' | 'fichaEm'>]>([
    [
      'refused, the card saved: its stamp and every refusal',
      422,
      { code: CODIGO_ERRO_LI.anuncioRecusado, recusas: RECUSAS, fichaEm: 5 },
      { recusas: RECUSAS, fichaEm: 5 },
    ],
    [
      'refused, and nothing saved: no stamp at all, which is not "null"',
      422,
      { code: CODIGO_ERRO_LI.anuncioRecusado, recusas: RECUSAS },
      { recusas: RECUSAS, fichaEm: undefined },
    ],
    [
      'another person’s card, which never had a stamp: "null", which is not "none"',
      409,
      { code: CODIGO_ERRO_LI.fichaDesatualizada, fichaEm: null },
      { recusas: [], fichaEm: null },
    ],
    [
      'saved, and the job did not start',
      503,
      { code: CODIGO_ERRO_LI.anuncioNaoIniciado, fichaEm: 5 },
      { recusas: [], fichaEm: 5 },
    ],
  ])('%s', async (_caso, status, corpo, esperado) => {
    const err = await cliente(() => json(status, { error: 'Frase do backend.', ...corpo }))
      .c.publicarAnuncio(ENVIO)
      .catch((e: unknown) => e);
    expect(err).toBeInstanceOf(LojaIntegradaClientHttpError);
    const { recusas, fichaEm } = err as HttpError;
    expect({ recusas, fichaEm }).toStrictEqual(esperado);
  });
});

describe('the card, the unlink and the send — their deadlines', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  type Cliente = ReturnType<typeof cliente>['c'];
  const CHAMADAS: [string, (c: Cliente) => Promise<unknown>, number, number, unknown][] = [
    // [call, how, its constant, the same in ms, an answer it takes]
    [
      'anuncio',
      (c) => c.anuncio('conta-1', 'prod-pai'),
      PRAZO_CARTAO_ANUNCIO_LI_MS,
      45_000,
      CARTAO,
    ],
    [
      'desvincularAnuncio',
      (c) => c.desvincularAnuncio(DESVINCULO),
      PRAZO_ACAO_ANUNCIO_LI_MS,
      120_000,
      { apagados: 1 },
    ],
    [
      'publicarAnuncio',
      (c) => c.publicarAnuncio(ENVIO),
      PRAZO_ACAO_ANUNCIO_LI_MS,
      120_000,
      INICIADO,
    ],
  ];

  it.each(CHAMADAS)(
    '%s gives up at its deadline, which IS a network error, and not 1 ms before',
    async (_nome, chamar, constante, prazo) => {
      expect(constante).toBe(prazo);
      const { c, chamadas } = quePendura();

      const resultado = chamar(c).catch((e: unknown) => e);
      await vi.advanceTimersByTimeAsync(prazo - 1);
      expect(chamadas[0]?.init.signal?.aborted).toBe(false);
      await vi.advanceTimersByTimeAsync(1);
      expect(chamadas[0]?.init.signal?.aborted).toBe(true);
      expect(await resultado).toBeInstanceOf(LojaIntegradaClientTempoEsgotadoError);
    },
  );

  it.each(CHAMADAS)('%s answered in time leaves no timer behind', async (...caso) => {
    const [, chamar, , , resposta] = caso;
    await chamar(cliente(() => json(200, resposta)).c);
    expect(vi.getTimerCount()).toBe(0);
  });
});
