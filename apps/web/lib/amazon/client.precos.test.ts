import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  CODIGO_ERRO_AMAZON,
  CODIGO_ERRO_ESTOQUE_AMAZON,
  CODIGO_ERRO_PRECO_AMAZON,
  DECISAO_EXECUCAO_PRECO_AMAZON,
  ESTADO_LOTE_RESUMO_PRECO_AMAZON,
  FASE_EXECUCAO_PRECO_AMAZON,
  RESULTADO_ENVIO_ESTOQUE_MANUAL_AMAZON,
  UNIDADE_LIMITE_ENVIO_ESTOQUE_MANUAL_AMAZON,
  resumoExecucaoPrecoAmazonSchema,
  type EnvioPrecoManualAmazon,
  type ResumoExecucaoPrecoAmazon,
} from '@delfrance/schemas';

/**
 * The price calls of the browser client (master plan step 13): the manual price
 * push and the conta's price run (start, status, cancel).
 *
 * Pinned, each with its near miss:
 *  - the WIRE: each route's exact path and method, the ID token as Bearer plus
 *    the JSON type (a POST) or `Accept` (the status GET), each body built FIELD
 *    BY FIELD — `{ integracaoId, produtoIds, baixarPreco }` with the flag for
 *    `true` AND `false`, `{ integracaoId, baixarPreco, confirmarReducaoEmMassa }`
 *    with both flags, `{ integracaoId }` — so a caller's `incluirNaoPublicados`
 *    or `reenviarComErro` never reaches a strict route; the status carries the
 *    conta as its ONE query parameter, percent-encoded, and no body;
 *  - the DEADLINES: 60 s for the push and the start, 30 s for the status and
 *    the cancel, each before the answer AND during its body an
 *    `AmazonTempoEsgotadoError`; the CALLER's abort comes back untouched;
 *  - exactly ONE fetch per call, whatever fails;
 *  - the status's `null` ONLY for the coded 404 `EXECUCAO_NAO_ENCONTRADA`;
 *    any other 404, a codeless one included, rejects;
 *  - the envelope: a 409 carries `execucaoId`, a 503 carries `motivo` (both
 *    values), a stock-shaped envelope still parses (the reader is a superset),
 *    and a 2xx off its schema is RESPOSTA_INVALIDA.
 *
 * ⚠️ No request leaves this file: every client gets an injected fetch, and the
 * base URL is an `.invalid` host.
 */

vi.mock('@/lib/auth/useAuth', () => ({ useAuth: () => ({ user: null }) }));

const {
  ATUALIZACAO_PRECOS_AMAZON_PATH,
  CANCELAMENTO_ATUALIZACAO_PRECOS_AMAZON_PATH,
  ENVIO_PRECO_AMAZON_PATH,
  PRAZO_ENVIO_MANUAL_AMAZON_MS,
  PRAZO_STATUS_CANCELAMENTO_PRECO_AMAZON_MS,
  STATUS_ATUALIZACAO_PRECOS_AMAZON_PATH,
  criarClienteAmazon,
} = await import('./client');
const {
  AmazonBackendError,
  AmazonRedeError,
  AmazonRespostaInvalidaError,
  AmazonTempoEsgotadoError,
  mensagemHttpAmazon,
} = await import('./erros');

type BackendError = InstanceType<typeof AmazonBackendError>;
type Cliente = ReturnType<typeof criarClienteAmazon>;

const BASE = 'https://amazon.backend.invalid';
const PREFIXO = `${BASE}/api/marketplace/amazon`;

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

/** The parsed JSON body a call sent. */
const corpoDe = (ch: Chamada): Record<string, unknown> =>
  JSON.parse(String(ch.init.body)) as Record<string, unknown>;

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

const CONTA = 'conta-amz-1';
const EXECUCAO = 'b7f1c2d4-0000-4000-8000-000000000001';

const RESPOSTA_ENVIO: EnvioPrecoManualAmazon = {
  listings: [
    {
      produtoId: 'ancora-1',
      produtoNome: 'Camiseta',
      sku: 'SKU-AZUL-P',
      resultado: RESULTADO_ENVIO_ESTOQUE_MANUAL_AMAZON.enviado,
      mensagem: 'Na fila: o preço é conferido com a Amazon e enviado em alguns minutos.',
    },
  ],
  produtosSemEnvio: [],
  pausadoAte: null,
};

/** A summary as the route answers it (parsed, so every count default is in it). */
const RESUMO: ResumoExecucaoPrecoAmazon = resumoExecucaoPrecoAmazonSchema.parse({
  execucaoId: EXECUCAO,
  fase: FASE_EXECUCAO_PRECO_AMAZON.concluida,
  motivo: null,
  baixarPreco: false,
  confirmarReducaoEmMassa: false,
  decisao: DECISAO_EXECUCAO_PRECO_AMAZON.lotes,
  contagens: { lidos: 120, enviaveis: 40, sobe: 25, desce: 15 },
  amostraReducoes: ['SKU-AZUL-P:100>80'],
  iniciadaEmMs: 1_764_000_000_000,
  progressoEmMs: 1_764_000_060_000,
  esperaLotesAteMs: 1_764_003_600_000,
  parada: false,
  lotes: [
    {
      indice: 0,
      execucaoIdLote: `${EXECUCAO}-0`,
      parteInicial: 0,
      partes: 1,
      itens: 40,
      estado: ESTADO_LOTE_RESUMO_PRECO_AMAZON.pendente,
      motivoSemEnvio: null,
    },
  ],
  feedEmCurso: { estado: 'enviado', idadeMs: 30_000 },
});

const FRASE_EM_CURSO =
  'Uma atualização de preços desta conta já está em andamento; acompanhe-a ou cancele-a antes ' +
  'de iniciar outra.';

const FRASE_SEM_EXECUCAO = 'Nenhuma atualização de preços encontrada para esta conta.';

const FRASE_DESLIGADA =
  'As chamadas à Amazon estão desligadas neste backend (até a migração, ou por configuração).';

beforeEach(() => {
  // Swallow the console line a non-JSON body logs, so the run stays quiet.
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('the paths', () => {
  it('each call names its own route', () => {
    expect(ENVIO_PRECO_AMAZON_PATH).toBe('/api/marketplace/amazon/enviar-precos');
    expect(ATUALIZACAO_PRECOS_AMAZON_PATH).toBe('/api/marketplace/amazon/atualizar-precos');
    expect(STATUS_ATUALIZACAO_PRECOS_AMAZON_PATH).toBe(
      '/api/marketplace/amazon/atualizar-precos/status',
    );
    expect(CANCELAMENTO_ATUALIZACAO_PRECOS_AMAZON_PATH).toBe(
      '/api/marketplace/amazon/atualizar-precos/cancelar',
    );
  });
});

describe('enviarPrecos — the wire', () => {
  it.each([true, false])(
    'POST …/enviar-precos with EXACTLY {integracaoId, produtoIds, baixarPreco: %s}, Bearer + JSON type, a signal',
    async (baixarPreco) => {
      const { c, chamadas } = cliente(() => json(200, RESPOSTA_ENVIO));

      const res = await c.enviarPrecos({
        integracaoId: CONTA,
        produtoIds: ['ancora-1', 'filho-2'],
        baixarPreco,
      });

      expect(res).toEqual(RESPOSTA_ENVIO);
      expect(chamadas).toHaveLength(1);
      expect(chamadas[0]!.url).toBe(`${PREFIXO}/enviar-precos`);
      expect(chamadas[0]!.init.method).toBe('POST');
      expect(chamadas[0]!.init.headers).toEqual({
        Authorization: 'Bearer id-token-firebase',
        'Content-Type': 'application/json',
      });
      // The flag is ALWAYS sent — `false` too: the route's absent-means-false
      // default must never be what decides.
      expect(corpoDe(chamadas[0]!)).toStrictEqual({
        integracaoId: CONTA,
        produtoIds: ['ancora-1', 'filho-2'],
        baixarPreco,
      });
      expect(chamadas[0]!.init.signal).toBeInstanceOf(AbortSignal);
    },
  );

  it('⭐ NEAR MISS — a caller object carrying incluirNaoPublicados / reenviarComErro sends neither (strict route)', async () => {
    const { c, chamadas } = cliente(() => json(200, RESPOSTA_ENVIO));
    const comExtra = {
      integracaoId: CONTA,
      produtoIds: ['ancora-1'],
      baixarPreco: false,
      incluirNaoPublicados: false,
      reenviarComErro: true,
    } as unknown as Parameters<Cliente['enviarPrecos']>[0];

    await c.enviarPrecos(comExtra);

    const corpo = corpoDe(chamadas[0]!);
    expect(Object.keys(corpo).sort()).toEqual(['baixarPreco', 'integracaoId', 'produtoIds']);
    expect(corpo).not.toHaveProperty('incluirNaoPublicados');
    expect(corpo).not.toHaveProperty('reenviarComErro');
  });

  it('a 200 off the envelope is RESPOSTA_INVALIDA naming the field, never a cast', async () => {
    const { c } = cliente(() =>
      json(200, {
        ...RESPOSTA_ENVIO,
        listings: [{ ...RESPOSTA_ENVIO.listings[0], resultado: 'enfileirado' }],
      }),
    );

    const err = await c
      .enviarPrecos({ integracaoId: CONTA, produtoIds: ['ancora-1'], baixarPreco: true })
      .catch((e: unknown) => e);

    expect(err).toBeInstanceOf(AmazonRespostaInvalidaError);
    expect((err as BackendError).campos).toEqual(['listings[].resultado']);
  });

  it('the limit refusal keeps its code, the sentence and the field paths; no run id, no motivo', async () => {
    const frase =
      'Os produtos selecionados têm 42 anúncios nesta conta da Amazon, e o envio manual aceita ' +
      'no máximo 30: nada foi enfileirado.';
    const { c } = cliente(() =>
      json(400, {
        error: frase,
        code: CODIGO_ERRO_PRECO_AMAZON.SELECAO_EXCEDE_LIMITE,
        issues: ['produtoIds'],
        detalhes: {
          limite: 30,
          unidade: UNIDADE_LIMITE_ENVIO_ESTOQUE_MANUAL_AMAZON.anuncios,
          encontrados: 42,
        },
      }),
    );

    const err = await c
      .enviarPrecos({ integracaoId: CONTA, produtoIds: ['ancora-1'], baixarPreco: true })
      .catch((e: unknown) => e);

    expect(err).toBeInstanceOf(AmazonBackendError);
    expect(err).not.toBeInstanceOf(AmazonRespostaInvalidaError);
    expect((err as BackendError).codigo).toBe(CODIGO_ERRO_PRECO_AMAZON.SELECAO_EXCEDE_LIMITE);
    expect((err as BackendError).message).toBe(frase);
    expect((err as BackendError).campos).toEqual(['produtoIds']);
    expect((err as BackendError).execucaoId).toBeNull();
    expect((err as BackendError).motivo).toBeNull();
  });
});

describe('atualizarPrecos — the wire', () => {
  it.each([
    [false, false],
    [true, false],
    [true, true],
  ])(
    'POST …/atualizar-precos with EXACTLY {integracaoId, baixarPreco: %s, confirmarReducaoEmMassa: %s}',
    async (baixarPreco, confirmarReducaoEmMassa) => {
      const { c, chamadas } = cliente(() => json(202, { execucaoId: EXECUCAO, retomada: false }));

      const res = await c.atualizarPrecos({
        integracaoId: CONTA,
        baixarPreco,
        confirmarReducaoEmMassa,
      });

      expect(res).toEqual({ execucaoId: EXECUCAO, retomada: false });
      expect(chamadas).toHaveLength(1);
      expect(chamadas[0]!.url).toBe(`${PREFIXO}/atualizar-precos`);
      expect(chamadas[0]!.init.method).toBe('POST');
      expect(chamadas[0]!.init.headers).toEqual({
        Authorization: 'Bearer id-token-firebase',
        'Content-Type': 'application/json',
      });
      // Both flags ALWAYS sent, `false` included.
      expect(corpoDe(chamadas[0]!)).toStrictEqual({
        integracaoId: CONTA,
        baixarPreco,
        confirmarReducaoEmMassa,
      });
      expect(chamadas[0]!.init.signal).toBeInstanceOf(AbortSignal);
    },
  );

  it('NEAR MISS — a key the caller object also carries never reaches the strict route', async () => {
    const { c, chamadas } = cliente(() => json(202, { execucaoId: EXECUCAO, retomada: true }));
    const comExtra = {
      integracaoId: CONTA,
      baixarPreco: false,
      confirmarReducaoEmMassa: false,
      incluirNaoPublicados: true,
      produtoIds: ['ancora-1'],
    } as unknown as Parameters<Cliente['atualizarPrecos']>[0];

    const res = await c.atualizarPrecos(comExtra);

    expect(res.retomada).toBe(true);
    expect(Object.keys(corpoDe(chamadas[0]!)).sort()).toEqual([
      'baixarPreco',
      'confirmarReducaoEmMassa',
      'integracaoId',
    ]);
  });

  it('a 202 off its schema is RESPOSTA_INVALIDA naming the field', async () => {
    const { c } = cliente(() => json(202, { execucaoId: EXECUCAO, retomada: 'nao' }));

    const err = await c
      .atualizarPrecos({ integracaoId: CONTA, baixarPreco: false, confirmarReducaoEmMassa: false })
      .catch((e: unknown) => e);

    expect(err).toBeInstanceOf(AmazonRespostaInvalidaError);
    expect((err as BackendError).status).toBe(202);
    expect((err as BackendError).campos).toEqual(['retomada']);
  });

  it("⭐ a 409 EXECUCAO_EM_CURSO carries the live run's execucaoId (and no motivo)", async () => {
    const { c } = cliente(() =>
      json(409, {
        error: FRASE_EM_CURSO,
        code: CODIGO_ERRO_PRECO_AMAZON.EXECUCAO_EM_CURSO,
        execucaoId: EXECUCAO,
      }),
    );

    const err = await c
      .atualizarPrecos({ integracaoId: CONTA, baixarPreco: false, confirmarReducaoEmMassa: false })
      .catch((e: unknown) => e);

    expect(err).toBeInstanceOf(AmazonBackendError);
    expect((err as BackendError).status).toBe(409);
    expect((err as BackendError).codigo).toBe(CODIGO_ERRO_PRECO_AMAZON.EXECUCAO_EM_CURSO);
    expect((err as BackendError).message).toBe(FRASE_EM_CURSO);
    expect((err as BackendError).execucaoId).toBe(EXECUCAO);
    expect((err as BackendError).motivo).toBeNull();
  });

  it.each(['fila-desligada', 'enfileiramento-incerto'])(
    '⭐ a 503 ENFILEIRAMENTO_FALHOU carries its motivo verbatim: %s',
    async (motivo) => {
      const { c } = cliente(() =>
        json(503, {
          error: 'Frase do backend.',
          code: CODIGO_ERRO_PRECO_AMAZON.ENFILEIRAMENTO_FALHOU,
          motivo,
          ...(motivo === 'enfileiramento-incerto' ? { execucaoId: EXECUCAO } : {}),
        }),
      );

      const err = await c
        .atualizarPrecos({ integracaoId: CONTA, baixarPreco: true, confirmarReducaoEmMassa: false })
        .catch((e: unknown) => e);

      expect((err as BackendError).status).toBe(503);
      expect((err as BackendError).codigo).toBe(CODIGO_ERRO_PRECO_AMAZON.ENFILEIRAMENTO_FALHOU);
      expect((err as BackendError).motivo).toBe(motivo);
      expect((err as BackendError).execucaoId).toBe(
        motivo === 'enfileiramento-incerto' ? EXECUCAO : null,
      );
    },
  );

  it("NEAR MISS — the read switch's reused 503 has its own code and no motivo", async () => {
    const { c } = cliente(() =>
      json(503, { error: FRASE_DESLIGADA, code: CODIGO_ERRO_AMAZON.CHAMADAS_DESLIGADAS }),
    );

    const err = await c
      .atualizarPrecos({ integracaoId: CONTA, baixarPreco: false, confirmarReducaoEmMassa: false })
      .catch((e: unknown) => e);

    expect((err as BackendError).codigo).toBe(CODIGO_ERRO_AMAZON.CHAMADAS_DESLIGADAS);
    expect((err as BackendError).message).toBe(FRASE_DESLIGADA);
    expect((err as BackendError).motivo).toBeNull();
    expect((err as BackendError).execucaoId).toBeNull();
  });
});

describe('statusAtualizacaoPrecos — the wire and the null', () => {
  it('GET …/atualizar-precos/status with the conta as its ONE query parameter; Bearer + Accept; no body', async () => {
    const { c, chamadas } = cliente(() => json(200, RESUMO));

    const res = await c.statusAtualizacaoPrecos({ integracaoId: CONTA });

    expect(res).toEqual(RESUMO);
    expect(chamadas).toHaveLength(1);
    expect(chamadas[0]!.url).toBe(`${PREFIXO}/atualizar-precos/status?integracaoId=${CONTA}`);
    expect(chamadas[0]!.init.method).toBe('GET');
    expect(chamadas[0]!.init.headers).toEqual({
      Authorization: 'Bearer id-token-firebase',
      Accept: 'application/json',
    });
    expect(chamadas[0]!.init.body).toBeUndefined();
    expect(chamadas[0]!.init.signal).toBeInstanceOf(AbortSignal);
  });

  it('⭐ the conta id is PERCENT-ENCODED: one parameter, read back exactly, nothing it carries splits it', async () => {
    const { c, chamadas } = cliente(() => json(200, RESUMO));
    const id = 'conta amz/1&x=2#y?z';

    await c.statusAtualizacaoPrecos({ integracaoId: id });

    expect(chamadas[0]!.url).toBe(
      `${PREFIXO}/atualizar-precos/status?integracaoId=conta%20amz%2F1%26x%3D2%23y%3Fz`,
    );
    const url = new URL(chamadas[0]!.url);
    expect(url.pathname).toBe(STATUS_ATUALIZACAO_PRECOS_AMAZON_PATH);
    expect([...url.searchParams.keys()]).toEqual(['integracaoId']);
    expect(url.searchParams.getAll('integracaoId')).toEqual([id]);
    expect(url.hash).toBe('');
  });

  it('⭐ a coded 404 EXECUCAO_NAO_ENCONTRADA ⇒ null (the conta has no run)', async () => {
    const { c } = cliente(() =>
      json(404, {
        error: FRASE_SEM_EXECUCAO,
        code: CODIGO_ERRO_PRECO_AMAZON.EXECUCAO_NAO_ENCONTRADA,
      }),
    );

    expect(await c.statusAtualizacaoPrecos({ integracaoId: CONTA })).toBeNull();
  });

  it("NEAR MISS — the conta's own 404 (CONTA_NAO_ENCONTRADA) rejects, never null", async () => {
    const { c } = cliente(() =>
      json(404, {
        error: 'Conta da Amazon não encontrada.',
        code: CODIGO_ERRO_PRECO_AMAZON.CONTA_NAO_ENCONTRADA,
      }),
    );

    const err = await c.statusAtualizacaoPrecos({ integracaoId: CONTA }).catch((e: unknown) => e);

    expect(err).toBeInstanceOf(AmazonBackendError);
    expect((err as BackendError).status).toBe(404);
    expect((err as BackendError).codigo).toBe(CODIGO_ERRO_PRECO_AMAZON.CONTA_NAO_ENCONTRADA);
  });

  it.each([
    ['a JSON body that is no envelope', () => json(404, { error: 'Not Found' })],
    ['an empty body', () => new Response('', { status: 404 })],
    [
      'an HTML page',
      () =>
        new Response('<!doctype html><html><body>404</body></html>', {
          status: 404,
          headers: { 'content-type': 'text/html' },
        }),
    ],
  ])('NEAR MISS — a CODELESS 404 (%s) rejects with the status copy, never null', async (_n, r) => {
    const { c } = cliente(r);

    const err = await c.statusAtualizacaoPrecos({ integracaoId: CONTA }).catch((e: unknown) => e);

    expect(err).toBeInstanceOf(AmazonBackendError);
    expect(err).not.toBeInstanceOf(AmazonRespostaInvalidaError);
    expect((err as BackendError).codigo).toBeNull();
    expect((err as BackendError).message).toBe(mensagemHttpAmazon(404));
  });

  it('⭐ a non-JSON answer is logged naming the route WITHOUT its query (no conta id in a log)', async () => {
    const log = vi.mocked(console.error);
    const { c } = cliente(
      () =>
        new Response('<!doctype html><html><body>404</body></html>', {
          status: 404,
          headers: { 'content-type': 'text/html' },
        }),
    );

    const err = await c.statusAtualizacaoPrecos({ integracaoId: CONTA }).catch((e: unknown) => e);

    expect(err).toBeInstanceOf(AmazonBackendError);
    expect(log).toHaveBeenCalledTimes(1);
    expect(log.mock.calls[0]?.[0]).toBe(
      `[amazon] resposta não-JSON em ${STATUS_ATUALIZACAO_PRECOS_AMAZON_PATH} (HTTP 404)`,
    );
    const registrado = JSON.stringify(log.mock.calls);
    expect(registrado).not.toContain('integracaoId');
    expect(registrado).not.toContain(CONTA);
  });

  it('NEAR MISS — the no-run code under ANOTHER status rejects (both the status and the code decide)', async () => {
    const { c } = cliente(() =>
      json(400, {
        error: FRASE_SEM_EXECUCAO,
        code: CODIGO_ERRO_PRECO_AMAZON.EXECUCAO_NAO_ENCONTRADA,
      }),
    );

    const err = await c.statusAtualizacaoPrecos({ integracaoId: CONTA }).catch((e: unknown) => e);

    expect(err).toBeInstanceOf(AmazonBackendError);
    expect((err as BackendError).codigo).toBe(CODIGO_ERRO_PRECO_AMAZON.EXECUCAO_NAO_ENCONTRADA);
  });

  it("the read switch's 503 rejects with its code and the route's sentence", async () => {
    const { c } = cliente(() =>
      json(503, { error: FRASE_DESLIGADA, code: CODIGO_ERRO_AMAZON.CHAMADAS_DESLIGADAS }),
    );

    const err = await c.statusAtualizacaoPrecos({ integracaoId: CONTA }).catch((e: unknown) => e);

    expect((err as BackendError).status).toBe(503);
    expect((err as BackendError).codigo).toBe(CODIGO_ERRO_AMAZON.CHAMADAS_DESLIGADAS);
    expect((err as BackendError).message).toBe(FRASE_DESLIGADA);
  });

  it('a 200 off the summary schema is RESPOSTA_INVALIDA naming the field', async () => {
    const { c } = cliente(() => json(200, { ...RESUMO, fase: 'rodando' }));

    const err = await c.statusAtualizacaoPrecos({ integracaoId: CONTA }).catch((e: unknown) => e);

    expect(err).toBeInstanceOf(AmazonRespostaInvalidaError);
    expect((err as BackendError).campos).toEqual(['fase']);
  });
});

describe('cancelarAtualizacaoPrecos — the wire', () => {
  it('POST …/atualizar-precos/cancelar with EXACTLY {integracaoId}', async () => {
    const { c, chamadas } = cliente(() =>
      json(200, { execucaoId: EXECUCAO, fase: FASE_EXECUCAO_PRECO_AMAZON.cancelada }),
    );

    const res = await c.cancelarAtualizacaoPrecos({ integracaoId: CONTA });

    expect(res).toEqual({ execucaoId: EXECUCAO, fase: FASE_EXECUCAO_PRECO_AMAZON.cancelada });
    expect(chamadas).toHaveLength(1);
    expect(chamadas[0]!.url).toBe(`${PREFIXO}/atualizar-precos/cancelar`);
    expect(chamadas[0]!.init.method).toBe('POST');
    expect(chamadas[0]!.init.headers).toEqual({
      Authorization: 'Bearer id-token-firebase',
      'Content-Type': 'application/json',
    });
    expect(corpoDe(chamadas[0]!)).toStrictEqual({ integracaoId: CONTA });
    expect(chamadas[0]!.init.signal).toBeInstanceOf(AbortSignal);
  });

  it('NEAR MISS — a key the caller object also carries never reaches the strict route', async () => {
    const { c, chamadas } = cliente(() =>
      json(200, { execucaoId: EXECUCAO, fase: FASE_EXECUCAO_PRECO_AMAZON.concluida }),
    );
    const comExtra = {
      integracaoId: CONTA,
      execucaoId: EXECUCAO,
      baixarPreco: true,
    } as unknown as Parameters<Cliente['cancelarAtualizacaoPrecos']>[0];

    const res = await c.cancelarAtualizacaoPrecos(comExtra);

    // An ended run with nothing in flight is answered unchanged.
    expect(res.fase).toBe(FASE_EXECUCAO_PRECO_AMAZON.concluida);
    expect(Object.keys(corpoDe(chamadas[0]!))).toEqual(['integracaoId']);
  });

  it('NEAR MISS — the no-run 404 REJECTS here (only the status reads it as null)', async () => {
    const { c } = cliente(() =>
      json(404, {
        error: FRASE_SEM_EXECUCAO,
        code: CODIGO_ERRO_PRECO_AMAZON.EXECUCAO_NAO_ENCONTRADA,
      }),
    );

    const err = await c.cancelarAtualizacaoPrecos({ integracaoId: CONTA }).catch((e: unknown) => e);

    expect(err).toBeInstanceOf(AmazonBackendError);
    expect((err as BackendError).codigo).toBe(CODIGO_ERRO_PRECO_AMAZON.EXECUCAO_NAO_ENCONTRADA);
  });

  it('a 200 with a phase outside the closed set is RESPOSTA_INVALIDA', async () => {
    const { c } = cliente(() => json(200, { execucaoId: EXECUCAO, fase: 'parada' }));

    const err = await c.cancelarAtualizacaoPrecos({ integracaoId: CONTA }).catch((e: unknown) => e);

    expect(err).toBeInstanceOf(AmazonRespostaInvalidaError);
    expect((err as BackendError).campos).toEqual(['fase']);
  });
});

describe('the envelope reader is a SUPERSET of the stock one', () => {
  it("⭐ the stock push's limit envelope still parses unchanged: code, sentence, paths; no run id, no motivo", async () => {
    const frase = 'Frase do backend; nada foi enfileirado.';
    const { c } = cliente(() =>
      json(400, {
        error: frase,
        code: CODIGO_ERRO_ESTOQUE_AMAZON.SELECAO_EXCEDE_LIMITE,
        issues: ['produtoIds'],
        detalhes: {
          limite: 50,
          unidade: UNIDADE_LIMITE_ENVIO_ESTOQUE_MANUAL_AMAZON.produtos,
          encontrados: 51,
        },
      }),
    );

    const err = await c
      .enviarEstoque({ integracaoId: CONTA, produtoIds: ['ancora-1'] })
      .catch((e: unknown) => e);

    expect(err).toBeInstanceOf(AmazonBackendError);
    expect(err).not.toBeInstanceOf(AmazonRespostaInvalidaError);
    expect((err as BackendError).status).toBe(400);
    expect((err as BackendError).codigo).toBe(CODIGO_ERRO_ESTOQUE_AMAZON.SELECAO_EXCEDE_LIMITE);
    expect((err as BackendError).message).toBe(frase);
    expect((err as BackendError).campos).toEqual(['produtoIds']);
    expect((err as BackendError).execucaoId).toBeNull();
    expect((err as BackendError).motivo).toBeNull();
    expect(console.error).not.toHaveBeenCalled();
  });

  it('NEAR MISS — a run id outside its grammar falls back to the conta envelope: code and sentence kept, no run id', async () => {
    const { c } = cliente(() =>
      json(409, {
        error: FRASE_EM_CURSO,
        code: CODIGO_ERRO_PRECO_AMAZON.EXECUCAO_EM_CURSO,
        execucaoId: 'não é um id/válido',
      }),
    );

    const err = await c
      .atualizarPrecos({ integracaoId: CONTA, baixarPreco: false, confirmarReducaoEmMassa: false })
      .catch((e: unknown) => e);

    expect((err as BackendError).codigo).toBe(CODIGO_ERRO_PRECO_AMAZON.EXECUCAO_EM_CURSO);
    expect((err as BackendError).message).toBe(FRASE_EM_CURSO);
    expect((err as BackendError).execucaoId).toBeNull();
  });
});

/** Each price call, invoked with the conta and (optionally) the caller's signal. */
const CHAMADAS: ReadonlyArray<
  readonly [string, number, (c: Cliente, signal?: AbortSignal) => Promise<unknown>]
> = [
  [
    'enviarPrecos',
    60_000,
    (c, signal) =>
      c.enviarPrecos({
        integracaoId: CONTA,
        produtoIds: ['ancora-1'],
        baixarPreco: false,
        ...(signal === undefined ? {} : { signal }),
      }),
  ],
  [
    'atualizarPrecos',
    60_000,
    (c, signal) =>
      c.atualizarPrecos({
        integracaoId: CONTA,
        baixarPreco: false,
        confirmarReducaoEmMassa: false,
        ...(signal === undefined ? {} : { signal }),
      }),
  ],
  [
    'statusAtualizacaoPrecos',
    30_000,
    (c, signal) =>
      c.statusAtualizacaoPrecos({
        integracaoId: CONTA,
        ...(signal === undefined ? {} : { signal }),
      }),
  ],
  [
    'cancelarAtualizacaoPrecos',
    30_000,
    (c, signal) =>
      c.cancelarAtualizacaoPrecos({
        integracaoId: CONTA,
        ...(signal === undefined ? {} : { signal }),
      }),
  ],
];

describe('exactly ONE fetch per call, whatever fails', () => {
  const FALHAS: ReadonlyArray<readonly [string, () => Response]> = [
    ['a codeless 500', () => new Response('', { status: 500 })],
    ['a codeless 503', () => new Response('', { status: 503 })],
    [
      'a network failure',
      () => {
        throw new TypeError('Failed to fetch');
      },
    ],
  ];

  it.each(
    CHAMADAS.flatMap(([nome, , chamar]) => FALHAS.map(([f, r]) => [nome, f, chamar, r] as const)),
  )('%s, %s: one request, never repeated', async (_nome, _falha, chamar, responder) => {
    const { c, fetchImpl } = cliente(responder);

    const err = await chamar(c).catch((e: unknown) => e);

    expect(fetchImpl).toHaveBeenCalledTimes(1);
    expect(err).toBeInstanceOf(Error);
  });

  it.each(CHAMADAS.map(([nome, , chamar]) => [nome, chamar] as const))(
    '%s: a network failure is AmazonRedeError (not a timeout), the transport error on `cause`',
    async (_nome, chamar) => {
      const queda = new TypeError('Failed to fetch');
      const { c } = cliente(() => {
        throw queda;
      });

      const err = await chamar(c).catch((e: unknown) => e);

      expect(err).toBeInstanceOf(AmazonRedeError);
      expect(err).not.toBeInstanceOf(AmazonTempoEsgotadoError);
      expect((err as InstanceType<typeof AmazonRedeError>).cause).toBe(queda);
    },
  );
});

describe('the deadlines and the caller signal', () => {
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

  it('the push and the start get 60 s; the status and the cancel 30 s', () => {
    expect(PRAZO_ENVIO_MANUAL_AMAZON_MS).toBe(60_000);
    expect(PRAZO_STATUS_CANCELAMENTO_PRECO_AMAZON_MS).toBe(30_000);
  });

  it.each(CHAMADAS)(
    '⭐ %s: a fetch that never answers gives up at exactly %i ms — a TempoEsgotado; one fetch',
    async (_nome, prazoMs, chamar) => {
      const { c, chamadas, fetchImpl } = clienteQueSoAborta();

      const resultado = chamar(c).catch((e: unknown) => e);
      await vi.advanceTimersByTimeAsync(prazoMs - 1);
      // NEAR MISS: one millisecond short, still running.
      expect(chamadas[0]!.init.signal?.aborted).toBe(false);
      await vi.advanceTimersByTimeAsync(1);

      const err = await resultado;
      expect(chamadas[0]!.init.signal?.aborted).toBe(true);
      expect(err).toBeInstanceOf(AmazonTempoEsgotadoError);
      expect(err).toBeInstanceOf(AmazonRedeError);
      expect(fetchImpl).toHaveBeenCalledTimes(1);
      expect(vi.getTimerCount()).toBe(0);
    },
  );

  it.each(CHAMADAS)(
    '⭐ %s: headers arrive and the BODY hangs past %i ms — still a TempoEsgotado, never a raw AbortError',
    async (_nome, prazoMs, chamar) => {
      const { c, fetchImpl } = clienteComCorpoPendente();

      const resultado = chamar(c).catch((e: unknown) => e);
      await vi.advanceTimersByTimeAsync(prazoMs - 1);
      expect(fetchImpl).toHaveBeenCalledTimes(1);
      await vi.advanceTimersByTimeAsync(1);

      const err = await resultado;
      expect(err).toBeInstanceOf(AmazonTempoEsgotadoError);
      expect((err as Error).name).not.toBe('AbortError');
      expect(fetchImpl).toHaveBeenCalledTimes(1);
      expect(vi.getTimerCount()).toBe(0);
    },
  );

  it.each(
    CHAMADAS.flatMap(([nome, prazoMs, chamar]) => [
      [nome, 'BEFORE the headers', prazoMs, chamar, clienteQueSoAborta] as const,
      [nome, 'MID-BODY', prazoMs, chamar, clienteComCorpoPendente] as const,
    ]),
  )(
    "NEAR MISS — %s: the CALLER's abort %s, just before the deadline, comes back untouched",
    async (_nome, _fase, prazoMs, chamar, criar) => {
      const { c } = criar();
      const controle = new AbortController();
      // The transport-error CLASS as the caller's own reason: only the signal
      // tells the two apart, never the error's shape.
      const motivo = new TypeError('motivo do chamador');

      const resultado = chamar(c, controle.signal).catch((e: unknown) => e);
      await vi.advanceTimersByTimeAsync(prazoMs - 1_000);
      controle.abort(motivo);

      const err = await resultado;
      expect(err).toBe(motivo);
      expect(err).not.toBeInstanceOf(AmazonRedeError);
      expect(vi.getTimerCount()).toBe(0);
    },
  );

  it.each(CHAMADAS)(
    '%s: the deadline starts AFTER the ID token — a 20-s session refresh never eats it',
    async (_nome, prazoMs, chamar) => {
      const chamadas: Chamada[] = [];
      const fetchImpl = fetchQueSoAborta(chamadas);
      const tokenLento = () =>
        new Promise<string>((resolve) => {
          setTimeout(() => resolve('id-token-firebase'), 20_000);
        });
      const c = criarClienteAmazon(BASE, tokenLento, fetchImpl);

      const resultado = chamar(c).catch((e: unknown) => e);
      await vi.advanceTimersByTimeAsync(20_000);
      expect(fetchImpl).toHaveBeenCalledTimes(1);
      await vi.advanceTimersByTimeAsync(prazoMs - 1);
      expect(chamadas[0]!.init.signal?.aborted).toBe(false);
      await vi.advanceTimersByTimeAsync(1);

      expect(await resultado).toBeInstanceOf(AmazonTempoEsgotadoError);
      expect(vi.getTimerCount()).toBe(0);
    },
  );

  it.each(CHAMADAS)(
    '%s: an answer in time clears the deadline and unhooks the caller signal',
    async (nome, _prazoMs, chamar) => {
      const corpo =
        nome === 'enviarPrecos'
          ? RESPOSTA_ENVIO
          : nome === 'atualizarPrecos'
            ? { execucaoId: EXECUCAO, retomada: false }
            : nome === 'statusAtualizacaoPrecos'
              ? RESUMO
              : { execucaoId: EXECUCAO, fase: FASE_EXECUCAO_PRECO_AMAZON.cancelada };
      const { c, chamadas } = cliente(() => json(nome === 'atualizarPrecos' ? 202 : 200, corpo));
      const controle = new AbortController();

      await chamar(c, controle.signal);

      expect(vi.getTimerCount()).toBe(0);
      controle.abort();
      expect(chamadas[0]!.init.signal?.aborted).toBe(false);
    },
  );
});
