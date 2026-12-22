import { readFileSync } from 'node:fs';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  HttpsError,
  type CallableRequest,
  type CallableResponse,
} from 'firebase-functions/v2/https';
import { PERM } from '@delfrance/auth';
import { AlreadyRunningError, __resetSingleFlight } from '@delfrance/ai';
import {
  AiNotConfiguredError,
  AiUnparseableAnswerError,
  VertexApiError,
  __resetAiModelosCache,
  type GenerateFn,
} from '@delfrance/ai/admin';
import {
  CONFIG_IA_MODELO_PADRAO,
  CONFIG_IA_PRODUTO_DOC_ID,
  PRODUTO_ASSISTENTE_CALLABLE,
  PROVEDOR_IA,
  configIaSchema,
  produtoAssistentePesquisaResponseSchema,
  produtoAssistenteResponseSchema,
  type ProdutoAssistenteRequest,
} from '@delfrance/schemas';

// Two origins, so the installed `cors` REFLECTS an allowed origin instead of
// answering every request with one fixed value (its single-origin shape).
const ORIGENS = vi.hoisted(() => {
  const origens = ['https://app.example', 'https://outra.example'];
  vi.stubEnv('ALLOWED_ADMIN_ORIGINS', origens.join(','));
  return origens;
});
const h = vi.hoisted(() => ({
  config: vi.fn(),
  search: vi.fn(),
  generate: vi.fn<GenerateFn>(),
  log: vi.fn(),
  db: { sentinela: 'db' },
}));

vi.mock('../../lib/admin', () => ({ getDb: () => h.db }));
vi.mock('@delfrance/ai/admin', async (importActual) => ({
  ...(await importActual<typeof import('@delfrance/ai/admin')>()),
  loadConfigIa: h.config,
  createVertexGenerateFn: () => h.generate,
  createVertexListModelsFn: () => async () => [],
  pesquisarComVertex: h.search,
}));
// Every log level, so "never logs the request" covers all of them.
vi.mock('firebase-functions', async (importOriginal) => {
  const original = await importOriginal<typeof import('firebase-functions')>();
  const nivel =
    (level: string) =>
    (...args: unknown[]) =>
      h.log(level, ...args);
  return {
    ...original,
    logger: {
      ...original.logger,
      debug: nivel('debug'),
      info: nivel('info'),
      log: nivel('log'),
      warn: nivel('warn'),
      error: nivel('error'),
    },
  };
});

import { preflight } from '../../testing/callablePreflight';
import {
  PESQUISAR_MAX_BYTES,
  SUGERIR_MAX_BYTES,
  TIMEOUT_MS,
  erroAssistente,
  modelosProdutoAssistente,
  modelosProdutoAssistenteHandler,
  pesquisarProdutoAssistente,
  pesquisarProdutoAssistenteHandler,
  sugerirProdutoAssistente,
  sugerirProdutoAssistenteHandler,
  tamanhoDoCorpo,
  type AssistenteErroDetalhes,
} from './assistente';

const PRODUTO = PERM.produto.read | PERM.produto.write;

interface Opcoes {
  /** The verified token's mask; `null` = no auth at all. */
  bits?: bigint | null;
  uid?: string;
  /** Extra claims on the verified token. */
  claims?: Record<string, unknown>;
  /** The raw body as the runtime saved it; default = the JSON envelope of `data`. */
  rawBody?: Buffer | null;
}

/** A callable request as the framework hands it over, after its own token check. */
function req(data: unknown, opcoes: Opcoes = {}): CallableRequest<unknown> {
  const { bits = PRODUTO, uid = 'operador', claims = {} } = opcoes;
  const rawBody =
    opcoes.rawBody === undefined ? Buffer.from(JSON.stringify({ data })) : opcoes.rawBody;
  return {
    data,
    rawRequest: rawBody === null ? {} : { rawBody },
    acceptsStreaming: false,
    auth:
      bits === null
        ? undefined
        : { uid, rawToken: 't', token: { uid, permissions: bits.toString(), ...claims } },
  } as unknown as CallableRequest<unknown>;
}

/** The `CallableResponse` the v2 wrapper passes; `signal` is what a disconnect aborts. */
function resposta(signal: AbortSignal = new AbortController().signal) {
  return { sendChunk: () => Promise.resolve(false), signal } as CallableResponse<unknown>;
}

async function rejeicao(promise: Promise<unknown>) {
  const err = await promise.then(
    (resolvido: unknown) => ({ resolvido }),
    (e: unknown) => e,
  );
  expect(err).toBeInstanceOf(HttpsError);
  return err as HttpsError & { details: AssistenteErroDetalhes };
}

/** Code, message and details together: the whole contract the browser reads. */
async function recusa(promise: Promise<unknown>) {
  const err = await rejeicao(promise);
  return { code: err.code, status: err.details.status, erro: err.details.code };
}

const sugerir = (data: unknown, opcoes?: Opcoes, response?: CallableResponse<unknown>) =>
  sugerirProdutoAssistenteHandler(req(data, opcoes), response ?? resposta());
const pesquisar = (data: unknown, opcoes?: Opcoes, response?: CallableResponse<unknown>) =>
  pesquisarProdutoAssistenteHandler(req(data, opcoes), response ?? resposta());
const modelos = (opcoes?: Opcoes) => modelosProdutoAssistenteHandler(req(null, opcoes), resposta());

const input: ProdutoAssistenteRequest = {
  pedido: 'Revise o nome e preencha os dados confirmados.',
  cadastro: {
    nome: 'CAMISETA',
    descricao: 'Camiseta azul, manga curta.',
    dados: { pesoBrutoKg: 0.3 },
  },
  confirmados: { pesoLiquidoKg: 0.2 },
};

function proposta(campo: string, valor: string, fonte: string, trecho: string) {
  return { campo, valores: [valor], motivo: 'Dados do produto', evidencias: [{ fonte, trecho }] };
}

const pesquisaValida = {
  resposta: 'Exemplos de camisetas.',
  fontes: [{ titulo: 'Loja', url: 'https://loja.example/' }],
  sugestoesHtml: '<div>Pesquisa</div>',
};

beforeEach(() => {
  vi.resetAllMocks();
  vi.restoreAllMocks();
  __resetSingleFlight();
  __resetAiModelosCache();
  h.config.mockResolvedValue(configIaSchema.parse({}));
  h.generate.mockResolvedValue({ resposta: 'Cadastro revisado.' });
  h.search.mockResolvedValue(pesquisaValida);
});

describe('permissions — parity with the routes’ verifyCaller', () => {
  it.each<[string, Opcoes]>([
    ['without produto.write', { bits: PERM.produto.read }],
    ['without produto.read', { bits: PERM.produto.write }],
    ['with no bit', { bits: 0n }],
    [
      '⭐ with su but a mask without the bits (no su short-circuit)',
      { bits: 0n, claims: { su: true } },
    ],
    ['with a mask that is no number', { bits: 0n, claims: { permissions: 'tudo' } }],
  ])('refuses %s before reading settings or calling a model', async (_, opcoes) => {
    expect(await recusa(sugerir(input, opcoes))).toEqual({
      code: 'permission-denied',
      status: 403,
      erro: 'FORBIDDEN',
    });
    expect(await recusa(pesquisar({ consulta: 'Camiseta azul' }, opcoes))).toEqual({
      code: 'permission-denied',
      status: 403,
      erro: 'FORBIDDEN',
    });
    expect(h.config).not.toHaveBeenCalled();
    expect(h.generate).not.toHaveBeenCalled();
    expect(h.search).not.toHaveBeenCalled();
  });

  it('refuses a call without auth as unauthenticated, before the size check', async () => {
    const enorme = { bits: null, rawBody: Buffer.alloc(SUGERIR_MAX_BYTES + 1) };
    expect(await recusa(sugerir(input, enorme))).toEqual({
      code: 'unauthenticated',
      status: 401,
      erro: 'AUTH_REQUIRED',
    });
    expect(await recusa(modelos({ bits: null }))).toMatchObject({ code: 'unauthenticated' });
  });

  it('accepts both product bits among others, and reads them from the verified token', async () => {
    await expect(sugerir(input, { bits: PRODUTO | PERM.pedido.read })).resolves.toBeDefined();
  });

  it('modelos needs integracao.read: the product bits are not enough', async () => {
    expect(await recusa(modelos({ bits: PRODUTO }))).toMatchObject({
      code: 'permission-denied',
      status: 403,
    });
    expect(h.config).not.toHaveBeenCalled();
    await expect(modelos({ bits: PERM.integracao.read })).resolves.toBeDefined();
  });
});

describe('sugerirProdutoAssistente', () => {
  it('uses the product assistant settings and accepts only grounded draft changes', async () => {
    h.generate.mockResolvedValueOnce({
      resposta: 'Revise as alterações.',
      sugestoes: [
        proposta(
          'nome',
          'Camiseta azul de manga curta',
          'cadastro.descricao',
          'Camiseta azul, manga curta.',
        ),
        proposta('nome', 'Camiseta azul', 'cadastro.descricao', 'Camiseta azul'),
        proposta(
          'descricao',
          'Camiseta azul com 10 botões.',
          'cadastro.descricao',
          'Camiseta azul',
        ),
        proposta('metaDescricao', 'Camiseta azul', 'pesquisa.fonte', 'Camiseta azul'),
        proposta('marca', 'Marca externa', 'cadastro.descricao', 'Camiseta azul'),
        proposta('pesoLiquidoKg', '0.2', 'confirmados.pesoLiquidoKg', '0.2'),
        proposta('pesoBrutoKg', '0.5', 'confirmados.pesoLiquidoKg', '0.2'),
      ],
      acoes: { precos: 'abrir', kit: [{ nome: 'Camiseta', quantidade: '2' }] },
    });
    h.generate.mockResolvedValueOnce({ aprovados: ['nome'] });
    const resultado = await sugerir(input);
    expect(h.config).toHaveBeenCalledWith(h.db, CONFIG_IA_PRODUTO_DOC_ID);
    const geracao = h.generate.mock.calls[0]?.[0].request;
    expect(geracao?.text).toContain('CAMISETA');
    expect(geracao?.responseSchema).toMatchObject({
      required: ['resposta'],
      properties: { sugestoes: { type: 'array' } },
    });
    // The staging model rejected nested array bounds. The wire parser owns those limits.
    expect(JSON.stringify(geracao?.responseSchema)).not.toContain('"maxItems"');
    expect(resultado).toMatchObject({
      sugestoes: [
        { campo: 'nome', valor: 'Camiseta azul de manga curta' },
        { campo: 'pesoLiquidoKg', valor: 0.2 },
      ],
      pendencias: [expect.stringContaining('foram descartadas')],
      acoes: [
        { tipo: 'precos' },
        { tipo: 'kit', componentes: [{ nome: 'Camiseta', quantidade: 2 }] },
      ],
    });
  });

  it('withholds invented material even when the first pass quotes a real draft fact', async () => {
    h.generate.mockResolvedValueOnce({
      resposta: 'Revise a descrição.',
      sugestoes: [
        proposta('nome', 'Camiseta azul', 'cadastro.descricao', 'Camiseta azul'),
        proposta('descricao', 'Camiseta azul de algodão.', 'cadastro.descricao', 'Camiseta azul'),
        proposta(
          'metaDescricao',
          'Camiseta azul de manga curta. Lavar à mão.',
          'confirmados.observacoes',
          'Lavar à mão.',
        ),
      ],
    });
    h.generate.mockResolvedValueOnce({ aprovados: ['nome'] });
    const resultado = await sugerir({ ...input, confirmados: { observacoes: 'Lavar à mão.' } });
    expect(resultado).toMatchObject({
      sugestoes: [{ campo: 'nome', valor: 'Camiseta azul' }],
      pendencias: [expect.stringContaining('foram descartadas')],
    });
    const verificacao = h.generate.mock.calls[1]?.[0].request;
    expect(verificacao?.images).toEqual([]);
    expect(JSON.parse(verificacao!.text)).toEqual([
      { campo: 'nome', valor: 'Camiseta azul', trechos: ['Camiseta azul'] },
      { campo: 'descricao', valor: 'Camiseta azul de algodão.', trechos: ['Camiseta azul'] },
      {
        campo: 'metaDescricao',
        valor: 'Camiseta azul de manga curta. Lavar à mão.',
        trechos: ['Lavar à mão.'],
      },
    ]);
  });

  it('drops free text when verification has no valid approvals and keeps exact structured confirmations', async () => {
    h.generate.mockResolvedValueOnce({
      resposta: 'Confirme as alterações.',
      sugestoes: [
        proposta('nome', 'Camiseta azul', 'cadastro.descricao', 'Camiseta azul'),
        proposta('pesoLiquidoKg', '0.2', 'confirmados.pesoLiquidoKg', '0.2'),
      ],
    });
    h.generate.mockResolvedValueOnce({ aprovados: ['precos'] });
    expect(await sugerir(input)).toMatchObject({
      sugestoes: [{ campo: 'pesoLiquidoKg', valor: 0.2 }],
      pendencias: [expect.stringContaining('foram descartadas')],
    });
  });

  it('keeps the saved draft untouched when the confirmed weights disagree', async () => {
    h.generate.mockResolvedValue({
      resposta: 'Confirme os pesos.',
      sugestoes: [proposta('pesoLiquidoKg', '0.4', 'confirmados.pesoLiquidoKg', '0.4')],
    });
    expect(await sugerir({ ...input, confirmados: { pesoLiquidoKg: 0.4 } })).toMatchObject({
      sugestoes: [],
      pendencias: [expect.stringContaining('acima do peso bruto')],
    });
    expect(h.generate).toHaveBeenCalledTimes(1);
  });

  describe('#2358: a kit with components has computed weight and box', () => {
    const medidaConfirmada = [proposta('pesoLiquidoKg', '0.2', 'confirmados.pesoLiquidoKg', '0.2')];
    const comKit = (dados: Record<string, string | number | boolean | null>) => ({
      ...input,
      cadastro: { ...input.cadastro, dados: { ...input.cadastro.dados, ...dados } },
    });

    it('proposes no weight or box, hides the stale stored copy from the model, and says why', async () => {
      h.generate.mockResolvedValueOnce({ resposta: 'Revise.', sugestoes: medidaConfirmada });
      const resultado = await sugerir(
        comKit({ 'É kit': true, 'Componentes do kit cadastrados': 2, alturaCm: 99 }),
      );
      expect(resultado).toMatchObject({ sugestoes: [] });
      expect(resultado.pendencias).toContain(
        'Peso e dimensões de um kit são calculados pelos componentes. Confira as medidas dos componentes, não as do kit.',
      );
      expect(resultado.pendencias.join(' ')).not.toContain('foram descartadas');
      const geracao = h.generate.mock.calls[0]?.[0].request;
      const enviado = JSON.parse(geracao!.text) as ProdutoAssistenteRequest;
      expect(enviado.cadastro.dados).toEqual({
        'É kit': true,
        'Componentes do kit cadastrados': 2,
      });
      expect(enviado.confirmados).toEqual({});
      expect(geracao?.systemInstruction).toContain('kit com componentes');
    });

    it.each([
      [
        'a kit with no components (owner decision 4)',
        { 'É kit': true, 'Componentes do kit cadastrados': 0 },
      ],
      ['a non-kit', { 'É kit': false, 'Componentes do kit cadastrados': 0 }],
    ])('near miss: %s keeps its confirmed weight suggestion', async (_, dados) => {
      h.generate.mockResolvedValueOnce({ resposta: 'Revise.', sugestoes: medidaConfirmada });
      const resultado = await sugerir(comKit(dados));
      expect(resultado).toMatchObject({ sugestoes: [{ campo: 'pesoLiquidoKg', valor: 0.2 }] });
      expect(resultado.pendencias.join(' ')).not.toContain('calculados pelos componentes');
      expect(h.generate.mock.calls[0]?.[0].request.systemInstruction).not.toContain(
        'kit com componentes',
      );
    });
  });

  it('rejects changes outside the general product editor', async () => {
    h.generate.mockResolvedValue({
      resposta: 'Alterado.',
      sugestoes: [proposta('integracoesComProduto', 'externo', 'cadastro.nome', 'CAMISETA')],
    });
    expect(await recusa(sugerir(input))).toEqual({
      code: 'unavailable',
      status: 502,
      erro: 'AI_RESPOSTA_INVALIDA',
    });
  });

  it('rejects bytes that do not match the claimed photo type before invoking Vertex', async () => {
    const err = await rejeicao(
      sugerir({ ...input, fotos: [{ mimeType: 'image/jpeg', base64: 'cG5n' }] }),
    );
    expect(err.code).toBe('invalid-argument');
    expect(err.details).toEqual({ status: 400, code: 'AI_FOTO_INVALIDA' });
    expect(err.message).toBe('As fotos devem ser JPEG, PNG, WebP ou HEIF de até 2 MB cada.');
    expect(h.generate).not.toHaveBeenCalled();
  });

  it('answers plain JSON in the shape the web client parses', async () => {
    h.generate.mockResolvedValueOnce({
      resposta: 'Revise.',
      sugestoes: [proposta('pesoLiquidoKg', '0.2', 'confirmados.pesoLiquidoKg', '0.2')],
    });
    const resultado = await sugerir(input);
    // The callable encoder turns an `undefined` into `null`, which the web's
    // strict schema would refuse: the answer must survive a JSON round trip as is.
    expect(JSON.parse(JSON.stringify(resultado))).toStrictEqual(resultado);
    expect(produtoAssistenteResponseSchema.parse(resultado)).toStrictEqual(resultado);
  });
});

describe('pesquisarProdutoAssistente', () => {
  it('takes a public query without passing product drafts or invoking the editor model', async () => {
    const resultado = await pesquisar({ consulta: 'Camiseta azul' });
    expect(resultado).toStrictEqual(pesquisaValida);
    expect(produtoAssistentePesquisaResponseSchema.parse(resultado)).toStrictEqual(resultado);
    expect(h.search).toHaveBeenCalledWith({
      modelo: CONFIG_IA_MODELO_PADRAO,
      consulta: 'Camiseta azul',
      signal: expect.any(AbortSignal),
    });
    expect(h.generate).not.toHaveBeenCalled();

    expect(
      await recusa(pesquisar({ consulta: 'Camiseta azul', cadastro: input.cadastro })),
    ).toEqual({ code: 'invalid-argument', status: 400, erro: 'AI_ENTRADA_INVALIDA' });
    expect(h.search).toHaveBeenCalledTimes(1);
  });

  it('returns an error if the model answers without accompanying search metadata', async () => {
    h.search.mockResolvedValue({
      resposta: 'Talvez tenha algumas opções.',
      fontes: [],
      sugestoesHtml: '',
    });
    expect(await recusa(pesquisar({ consulta: 'Camiseta azul' }))).toEqual({
      code: 'unavailable',
      status: 502,
      erro: 'AI_PESQUISA_SEM_FONTES',
    });
  });
});

describe('both paid callables', () => {
  it('decline when the assistant is disabled, or set to another provider', async () => {
    h.config.mockResolvedValue(configIaSchema.parse({ ativo: false }));
    const desativada = { code: 'failed-precondition', status: 409, erro: 'AI_DESATIVADA' };
    expect(await recusa(sugerir(input))).toEqual(desativada);
    expect(await recusa(pesquisar({ consulta: 'Camiseta azul' }))).toEqual(desativada);

    h.config.mockResolvedValue(configIaSchema.parse({ provedor: PROVEDOR_IA.googleai }));
    expect(await recusa(sugerir(input))).toEqual({
      code: 'failed-precondition',
      status: 409,
      erro: 'AI_PROVEDOR_NAO_SUPORTADO',
    });
    expect(h.generate).not.toHaveBeenCalled();
    expect(h.search).not.toHaveBeenCalled();
  });

  it('refuse input that is not the request schema before reading settings', async () => {
    for (const data of [null, {}, { ...input, extra: 1 }, { ...input, pedido: '' }]) {
      const err = await rejeicao(sugerir(data));
      expect(err.code).toBe('invalid-argument');
      expect(err.details).toEqual({ status: 400, code: 'AI_ENTRADA_INVALIDA' });
      expect(err.message).toBe('Confira os dados e as imagens antes de enviar.');
    }
    expect(h.config).not.toHaveBeenCalled();
  });
});

describe('size limits, on the raw body', () => {
  it.each<[string, (data: unknown, opcoes?: Opcoes) => Promise<unknown>, number, unknown]>([
    ['sugerir', sugerir, SUGERIR_MAX_BYTES, input],
    ['pesquisar', pesquisar, PESQUISAR_MAX_BYTES, { consulta: 'Camiseta azul' }],
  ])('%s refuses one byte over its limit before any work', async (_, chamar, limite, data) => {
    expect([SUGERIR_MAX_BYTES, PESQUISAR_MAX_BYTES]).toEqual([9 * 1024 * 1024, 2048]);
    const err = await rejeicao(chamar(data, { rawBody: Buffer.alloc(limite + 1) }));
    expect(err.code).toBe('invalid-argument');
    expect(err.details).toEqual({ status: 413, code: 'AI_ENTRADA_INVALIDA' });
    expect(err.message).toBe('O pedido e as imagens excedem o limite de envio.');
    expect(h.config).not.toHaveBeenCalled();

    // Exactly at the limit is accepted.
    await expect(chamar(data, { rawBody: Buffer.alloc(limite) })).resolves.toBeDefined();
  });

  it('measures the envelope when the runtime saved no raw body, so the limit never disappears', async () => {
    const consulta = 'x'.repeat(250);
    expect(tamanhoDoCorpo(req({ consulta }, { rawBody: null }))).toBe(
      Buffer.byteLength(JSON.stringify({ data: { consulta } })),
    );
    const grande = { ...input, pedido: 'é'.repeat(2000), fotos: null, extra: 'x'.repeat(3000) };
    expect(await recusa(pesquisar(grande, { rawBody: null }))).toMatchObject({ status: 413 });
  });
});

describe('error mapping', () => {
  it.each<[string, () => unknown, { code: string; status: number; erro: string }]>([
    [
      'AiNotConfiguredError',
      () => new AiNotConfiguredError('GOOGLE_CLOUD_PROJECT'),
      { code: 'unavailable', status: 503, erro: 'AI_NAO_CONFIGURADA' },
    ],
    [
      'AiUnparseableAnswerError',
      () => new AiUnparseableAnswerError('x'),
      { code: 'unavailable', status: 502, erro: 'AI_RESPOSTA_INVALIDA' },
    ],
    [
      'VertexApiError',
      () => new VertexApiError({ message: 'PERMISSION_DENIED aiplatform', status: 403 }),
      { code: 'unavailable', status: 502, erro: 'AI_INDISPONIVEL' },
    ],
    [
      'a fetch failure (TypeError with a cause)',
      () => new TypeError('fetch failed', { cause: new Error('ECONNRESET') }),
      { code: 'unavailable', status: 502, erro: 'AI_INDISPONIVEL' },
    ],
    [
      'a timeout',
      () => new DOMException('The operation timed out.', 'TimeoutError'),
      { code: 'deadline-exceeded', status: 504, erro: 'AI_TIMEOUT' },
    ],
    [
      'an abort',
      () => new DOMException('This operation was aborted', 'AbortError'),
      { code: 'deadline-exceeded', status: 504, erro: 'AI_TIMEOUT' },
    ],
  ])('%s from the provider', async (_, erro, esperado) => {
    h.generate.mockRejectedValue(erro());
    h.search.mockRejectedValue(erro());
    expect(await recusa(sugerir(input))).toEqual(esperado);
    expect(await recusa(pesquisar({ consulta: 'Camiseta azul' }))).toEqual(esperado);
  });

  it('keeps every Portuguese message the routes answered', async () => {
    const mensagens: Record<string, string> = {};
    const coletar = async (promise: Promise<unknown>) => {
      const err = await rejeicao(promise);
      mensagens[err.details.code] = err.message;
    };
    h.generate.mockRejectedValueOnce(new AiNotConfiguredError('x'));
    await coletar(sugerir(input));
    h.generate.mockRejectedValueOnce(new AiUnparseableAnswerError('x'));
    await coletar(sugerir(input));
    h.generate.mockRejectedValueOnce(new VertexApiError({ message: 'x', status: 500 }));
    await coletar(sugerir(input));
    h.generate.mockRejectedValueOnce(new DOMException('x', 'TimeoutError'));
    await coletar(sugerir(input));
    expect(mensagens).toEqual({
      AI_NAO_CONFIGURADA: 'O serviço de inteligência artificial não está configurado.',
      AI_RESPOSTA_INVALIDA:
        'O assistente devolveu uma resposta inválida. Tente reformular o pedido.',
      AI_INDISPONIVEL: 'O serviço de inteligência artificial está indisponível. Tente novamente.',
      AI_TIMEOUT: 'O pedido foi interrompido. Tente novamente.',
    });
  });

  it('a provider failure after the budget ran out is a timeout, not an outage', async () => {
    const controller = new AbortController();
    h.generate.mockImplementation(({ signal }) => {
      controller.abort();
      expect(signal?.aborted).toBe(true);
      return Promise.reject(new VertexApiError({ message: 'cancelled', status: 499 }));
    });
    expect(await recusa(sugerir(input, {}, resposta(controller.signal)))).toMatchObject({
      erro: 'AI_TIMEOUT',
    });
  });

  it('rethrows anything unclassified unchanged (root rule 6)', async () => {
    const bug = new RangeError('bug');
    h.generate.mockRejectedValue(bug);
    await expect(sugerir(input)).rejects.toBe(bug);
    const firestore = new Error('firestore down');
    h.config.mockRejectedValue(firestore);
    await expect(pesquisar({ consulta: 'Camiseta azul' })).rejects.toBe(firestore);
    await expect(modelos({ bits: PERM.integracao.read })).rejects.toBe(firestore);
  });

  it('maps each route status to the callable code by meaning', () => {
    const casos: [number, string, string][] = [
      [400, 'AI_ENTRADA_INVALIDA', 'invalid-argument'],
      [413, 'AI_ENTRADA_INVALIDA', 'invalid-argument'],
      [401, 'AUTH_REQUIRED', 'unauthenticated'],
      [403, 'FORBIDDEN', 'permission-denied'],
      [409, 'AI_DESATIVADA', 'failed-precondition'],
      [409, 'AI_PROVEDOR_NAO_SUPORTADO', 'failed-precondition'],
      [409, 'AI_JA_EM_ANDAMENTO', 'aborted'],
      [502, 'AI_INDISPONIVEL', 'unavailable'],
      [503, 'AI_NAO_CONFIGURADA', 'unavailable'],
      [504, 'AI_TIMEOUT', 'deadline-exceeded'],
      [500, 'X', 'internal'],
    ];
    for (const [status, code, esperado] of casos) {
      const err = erroAssistente(status, code, 'm');
      expect([err.code, err.details, err.message]).toEqual([esperado, { status, code }, 'm']);
    }
  });

  it('never logs the request: no prompt, draft or photo reaches a log line', async () => {
    const segredo = 'PROMPT-SECRETO-DO-OPERADOR';
    h.generate.mockRejectedValue(new VertexApiError({ message: 'unavailable', status: 503 }));
    await rejeicao(sugerir({ ...input, pedido: segredo }));
    h.generate.mockRejectedValue(new AiNotConfiguredError('GOOGLE_CLOUD_PROJECT'));
    await rejeicao(sugerir({ ...input, pedido: segredo }));
    expect(h.log).toHaveBeenCalled();
    expect(JSON.stringify(h.log.mock.calls)).not.toContain(segredo);
  });
});

describe('single flight per operator and per callable', () => {
  const ocupado = { code: 'aborted', status: 409, erro: 'AI_JA_EM_ANDAMENTO' };

  it('refuses a second review from the same operator while the first is out', async () => {
    let concluir: (valor: unknown) => void = () => {};
    h.generate.mockImplementationOnce(() => new Promise((resolve) => (concluir = resolve)));
    const primeira = sugerir(input);
    await vi.waitFor(() => expect(h.generate).toHaveBeenCalledTimes(1));

    expect(await recusa(sugerir(input))).toEqual(ocupado);
    const err = await rejeicao(sugerir(input));
    expect(err.message).toBe(new AlreadyRunningError().message);
    expect(h.generate).toHaveBeenCalledTimes(1);
    // Another operator is not held up.
    await expect(sugerir(input, { uid: 'outro' })).resolves.toBeDefined();

    concluir({ resposta: 'Pronto.' });
    await expect(primeira).resolves.toMatchObject({ resposta: 'Pronto.' });
    // The slot is free again once the first call settles.
    await expect(sugerir(input)).resolves.toBeDefined();
  });

  it('refuses a second search from the same operator while the first is out', async () => {
    let concluir: (valor: unknown) => void = () => {};
    h.search.mockImplementationOnce(() => new Promise((resolve) => (concluir = resolve)));
    const primeira = pesquisar({ consulta: 'Camiseta azul' });
    await vi.waitFor(() => expect(h.search).toHaveBeenCalledTimes(1));

    expect(await recusa(pesquisar({ consulta: 'Camiseta azul' }))).toEqual(ocupado);
    expect(h.search).toHaveBeenCalledTimes(1);

    concluir(pesquisaValida);
    await expect(primeira).resolves.toStrictEqual(pesquisaValida);
    await expect(pesquisar({ consulta: 'Camiseta azul' })).resolves.toBeDefined();
  });

  it('⭐ keeps one slot per callable: deployed, each is its own service and process', async () => {
    // The routes shared one key in one Next process. Each callable deploys as its
    // own Cloud Run service, so a shared key could hold only here, in one test
    // process — the slot is keyed per callable to say what production does.
    let concluir: (valor: unknown) => void = () => {};
    h.generate.mockImplementationOnce(() => new Promise((resolve) => (concluir = resolve)));
    const revisao = sugerir(input);
    await vi.waitFor(() => expect(h.generate).toHaveBeenCalledTimes(1));

    await expect(pesquisar({ consulta: 'Camiseta azul' })).resolves.toStrictEqual(pesquisaValida);

    concluir({ resposta: 'Pronto.' });
    await expect(revisao).resolves.toMatchObject({ resposta: 'Pronto.' });
  });

  it('frees the slot when the call fails', async () => {
    h.generate.mockRejectedValueOnce(new VertexApiError({ message: 'x', status: 500 }));
    await rejeicao(sugerir(input));
    await expect(sugerir(input)).resolves.toBeDefined();
  });
});

describe('time', () => {
  it('⭐ aborts the provider call at the 45 s budget, and the function outlives it', async () => {
    const budget = new AbortController();
    const timeout = vi.spyOn(AbortSignal, 'timeout').mockReturnValue(budget.signal);
    h.generate.mockImplementation(
      ({ signal }) =>
        new Promise((_, reject) => {
          signal?.addEventListener('abort', () => reject(signal.reason));
        }),
    );
    const chamada = sugerir(input);
    await vi.waitFor(() => expect(h.generate).toHaveBeenCalled());
    budget.abort(new DOMException('The operation timed out.', 'TimeoutError'));
    expect(await recusa(chamada)).toEqual({
      code: 'deadline-exceeded',
      status: 504,
      erro: 'AI_TIMEOUT',
    });
    expect(timeout).toHaveBeenCalledWith(TIMEOUT_MS);
    expect(TIMEOUT_MS).toBe(45_000);
    for (const callable of [sugerirProdutoAssistente, pesquisarProdutoAssistente]) {
      expect(callable.__endpoint.timeoutSeconds).toBe(60);
      expect(Number(callable.__endpoint.timeoutSeconds) * 1000).toBeGreaterThan(TIMEOUT_MS);
    }
  });

  it('⭐ stops the provider call when the client disconnects (the CallableResponse signal)', async () => {
    const cliente = new AbortController();
    let sinalDoProvedor: AbortSignal | undefined;
    h.search.mockImplementation(
      ({ signal }: { signal: AbortSignal }) =>
        new Promise((_, reject) => {
          sinalDoProvedor = signal;
          signal.addEventListener('abort', () => reject(signal.reason));
        }),
    );
    const chamada = pesquisar({ consulta: 'Camiseta azul' }, {}, resposta(cliente.signal));
    await vi.waitFor(() => expect(sinalDoProvedor).toBeDefined());
    expect(sinalDoProvedor!.aborted).toBe(false);
    cliente.abort();
    expect(sinalDoProvedor!.aborted).toBe(true);
    expect(await recusa(chamada)).toMatchObject({ erro: 'AI_TIMEOUT' });
  });

  it('does not start the model when the client already left', async () => {
    const cliente = new AbortController();
    cliente.abort();
    expect(await recusa(sugerir(input, {}, resposta(cliente.signal)))).toMatchObject({
      erro: 'AI_TIMEOUT',
    });
    expect(h.generate).not.toHaveBeenCalled();
  });
});

describe('modelosProdutoAssistente', () => {
  it('offers the current product model and its instructions in settings', async () => {
    const resultado = await modelos({ bits: PERM.integracao.read });
    expect(h.config).toHaveBeenCalledWith(h.db, CONFIG_IA_PRODUTO_DOC_ID);
    expect(resultado).toMatchObject({
      agente: CONFIG_IA_PRODUTO_DOC_ID,
      promptPadrao: expect.stringContaining('cadastro geral'),
      efetivo: { modelo: CONFIG_IA_MODELO_PADRAO, origem: 'padrao', substituido: false },
      fonte: 'fallback',
    });
    expect(JSON.parse(JSON.stringify(resultado))).toStrictEqual(resultado);
  });

  it('uses PRODUTO_ASSISTENTE_AI_MODEL when the settings name no model', async () => {
    vi.stubEnv('PRODUTO_ASSISTENTE_AI_MODEL', 'gemini-3.6-flash');
    try {
      expect(await modelos({ bits: PERM.integracao.read })).toMatchObject({
        efetivo: { modelo: 'gemini-3.6-flash', origem: 'env' },
      });
    } finally {
      vi.stubEnv('PRODUTO_ASSISTENTE_AI_MODEL', undefined);
    }
  });

  it('⭐ a model chosen on the settings page wins over PRODUTO_ASSISTENTE_AI_MODEL', async () => {
    // The env var is a FALLBACK (config doc → env → shipped default), not an override.
    h.config.mockResolvedValue(configIaSchema.parse({ modelo: 'gemini-config' }));
    vi.stubEnv('PRODUTO_ASSISTENTE_AI_MODEL', 'gemini-3.6-flash');
    try {
      expect(await modelos({ bits: PERM.integracao.read })).toMatchObject({
        efetivo: { modelo: 'gemini-config', origem: 'config' },
      });
    } finally {
      vi.stubEnv('PRODUTO_ASSISTENTE_AI_MODEL', undefined);
    }
  });
});

describe('the callables', () => {
  const callables = [
    sugerirProdutoAssistente,
    pesquisarProdutoAssistente,
    modelosProdutoAssistente,
  ];

  it('answer a preflight only for an ALLOWED_ADMIN_ORIGINS origin, like the access callables', async () => {
    for (const callable of callables) {
      expect(await preflight(callable, ORIGENS[0]!)).toBe(ORIGENS[0]);
      expect(await preflight(callable, ORIGENS[1]!)).toBe(ORIGENS[1]);
      expect(await preflight(callable, 'https://evil.example')).toBeUndefined();
      expect(await preflight(callable, 'http://localhost:3000')).toBeUndefined();
    }
  });

  it('share the one allow-list module with the access callables', () => {
    const fonte = (arquivo: string) => readFileSync(new URL(arquivo, import.meta.url), 'utf8');
    for (const arquivo of ['./assistente.ts', '../../access/accessApi.ts']) {
      expect(fonte(arquivo)).toContain("import { ADMIN_ORIGINS } from '");
      expect(fonte(arquivo)).not.toContain('function adminOrigins');
    }
  });

  it('keep cors out of the deploy manifest and size sugerir for photos', () => {
    for (const callable of callables) {
      expect(callable.__endpoint.callableTrigger).toBeDefined();
      expect(callable.__endpoint.region).toBeUndefined();
      expect(JSON.stringify(callable.__endpoint)).not.toContain('example');
    }
    expect(sugerirProdutoAssistente.__endpoint).toMatchObject({
      availableMemoryMb: 512,
      concurrency: 4,
    });
  });

  it('are deployed under the names the browser calls (PRODUTO_ASSISTENTE_CALLABLE)', async () => {
    const nomes = Object.values(PRODUTO_ASSISTENTE_CALLABLE);
    expect(Object.keys(await import('./assistente'))).toEqual(expect.arrayContaining(nomes));
    // The deployed name is the key `src/index.ts` exports, so an alias there
    // would strand the client just the same.
    const indice = readFileSync(new URL('../../index.ts', import.meta.url), 'utf8');
    const reexport = /export\s*\{([^}]*)\}\s*from\s*'\.\/produtos\/assistente\/assistente'/.exec(
      indice,
    );
    expect(
      reexport?.[1]
        ?.split(',')
        .map((nome) => nome.trim())
        .filter(Boolean),
    ).toEqual(nomes);
  });
});
