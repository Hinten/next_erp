import { beforeEach, describe, expect, it, vi } from 'vitest';
import { FunctionsError } from 'firebase/functions';
import {
  PRODUTO_ASSISTENTE_CALLABLE,
  produtoAssistentePesquisaRequestSchema,
  produtoAssistenteRequestSchema,
} from '@delfrance/schemas';

/**
 * The product assistant's callable client (#2264): which callable each screen
 * calls, with which timeout, and what the operator reads when it fails. The
 * transport and its error mapping are shared with the access client
 * (`@/lib/firebase/callable`, tested through `lib/admin/users.test.ts`); this
 * pins only what the assistant adds.
 */

const m = vi.hoisted(() => ({
  httpsCallable: vi.fn(),
  callable: vi.fn(),
  functions: { sentinela: 'functions' },
}));
vi.mock('firebase/functions', async (importOriginal) => ({
  ...(await importOriginal<typeof import('firebase/functions')>()),
  httpsCallable: m.httpsCallable,
}));
vi.mock('@/lib/firebase/client', () => ({ getFirebaseFunctions: () => m.functions }));

import { AdminClientHttpError, AdminClientNetworkError } from '@/lib/firebase/callable';
import {
  AINDA_TERMINANDO,
  ASSISTENTE_TIMEOUT_MS,
  modelosProdutoAssistente,
  pesquisarProdutoPublico,
  sugerirCadastroProduto,
} from './client';

const SUGESTAO = { resposta: 'Revise.', sugestoes: [], pendencias: [], acoes: [] };
const PESQUISA = {
  resposta: 'Exemplos.',
  fontes: [{ titulo: 'Loja', url: 'https://loja.example/' }],
  sugestoesHtml: '<div>Pesquisa</div>',
};
const MODELOS = {
  modelos: [{ id: 'gemini-3.5-flash-lite', label: 'Gemini 3.5 Flash-Lite' }],
  fonte: 'fallback',
  promptPadrao: 'Instrução.',
  efetivo: {
    modelo: 'gemini-3.5-flash-lite',
    substituido: false,
    origem: 'padrao',
    padrao: 'gemini-3.5-flash-lite',
  },
};
const PEDIDO = produtoAssistenteRequestSchema.parse({
  pedido: 'Revise o nome.',
  cadastro: { nome: 'CAMISETA' },
});

beforeEach(() => {
  vi.resetAllMocks();
  m.httpsCallable.mockReturnValue(m.callable);
});

function chamada() {
  expect(m.httpsCallable).toHaveBeenCalledTimes(1);
  const [functions, nome, opcoes] = m.httpsCallable.mock.calls[0] as unknown[];
  expect(functions).toBe(m.functions);
  return { nome, opcoes, dados: (m.callable.mock.calls[0] as unknown[])[0] };
}

async function falha(promise: Promise<unknown>) {
  return promise.then(
    (resolvido: unknown) => ({ resolvido }),
    (err: unknown) => err,
  );
}

describe('each screen calls its callable', () => {
  it('⭐ sugerir: the request as the server parses it, with a timeout above the server’s 60 s', async () => {
    m.callable.mockResolvedValue({ data: SUGESTAO });
    await expect(sugerirCadastroProduto(PEDIDO)).resolves.toMatchObject({ resposta: 'Revise.' });
    const { nome, opcoes, dados } = chamada();
    expect(nome).toBe(PRODUTO_ASSISTENTE_CALLABLE.sugerir);
    expect(opcoes).toEqual({ timeout: ASSISTENTE_TIMEOUT_MS });
    expect(ASSISTENTE_TIMEOUT_MS).toBeGreaterThan(60_000);
    expect(produtoAssistenteRequestSchema.parse(dados)).toEqual(PEDIDO);
  });

  it('pesquisar: only the query leaves the browser', async () => {
    m.callable.mockResolvedValue({ data: PESQUISA });
    await expect(pesquisarProdutoPublico({ consulta: 'Camiseta azul' })).resolves.toEqual(PESQUISA);
    const { nome, opcoes, dados } = chamada();
    expect(nome).toBe(PRODUTO_ASSISTENTE_CALLABLE.pesquisar);
    expect(opcoes).toEqual({ timeout: ASSISTENTE_TIMEOUT_MS });
    expect(dados).toStrictEqual({ consulta: 'Camiseta azul' });
    expect(produtoAssistentePesquisaRequestSchema.parse(dados)).toEqual(dados);
  });

  it('modelos: no payload', async () => {
    m.callable.mockResolvedValue({ data: MODELOS });
    await expect(modelosProdutoAssistente()).resolves.toMatchObject({ fonte: 'fallback' });
    const { nome, dados } = chamada();
    expect(nome).toBe(PRODUTO_ASSISTENTE_CALLABLE.modelos);
    expect(dados).toBeNull();
  });
});

describe('what the operator reads', () => {
  it('⭐ the server’s own sentence, without the SDK’s “[409]” suffix, and the route’s status/code', async () => {
    // What `_errorForResponse` builds from the wire: message + " [<http status>]".
    m.callable.mockRejectedValue(
      new FunctionsError(
        'aborted',
        'Já existe uma sugestão de IA em andamento. Aguarde e tente novamente. [409]',
        { status: 409, code: 'AI_JA_EM_ANDAMENTO' },
      ),
    );
    const err = await falha(sugerirCadastroProduto(PEDIDO));
    expect(err).toBeInstanceOf(AdminClientHttpError);
    expect(err).toMatchObject({
      message: `Já existe uma sugestão de IA em andamento. Aguarde e tente novamente. ${AINDA_TERMINANDO}`,
      status: 409,
      code: 'AI_JA_EM_ANDAMENTO',
      operationId: null,
    });
  });

  it('explains "already running" only for AI_JA_EM_ANDAMENTO: a closed assistant’s call still runs', async () => {
    // A callable cannot be cancelled, so the server keeps the slot after the
    // operator closed the assistant; any other refusal is the server's sentence alone.
    m.callable.mockRejectedValue(
      new FunctionsError('failed-precondition', 'O assistente está desativado. [409]', {
        status: 409,
        code: 'AI_DESATIVADA',
      }),
    );
    expect(await falha(pesquisarProdutoPublico({ consulta: 'x' }))).toMatchObject({
      message: 'O assistente está desativado.',
      code: 'AI_DESATIVADA',
    });
  });

  it('a framework refusal (no details) reads in Portuguese, without the SDK’s status suffix', async () => {
    m.callable.mockRejectedValueOnce(
      new FunctionsError('unauthenticated', 'Unauthenticated [401]'),
    );
    const sessao = await falha(sugerirCadastroProduto(PEDIDO));
    expect(sessao).toMatchObject({ status: 401, code: 'functions/unauthenticated' });
    expect((sessao as Error).message).toBe(
      'O assistente de cadastro recusou a chamada (functions/unauthenticated): ' +
        'a sessão expirou ou não é válida — entre novamente',
    );

    m.callable.mockRejectedValueOnce(new FunctionsError('invalid-argument', 'Bad Request [400]'));
    expect(((await falha(sugerirCadastroProduto(PEDIDO))) as Error).message).toBe(
      'O assistente de cadastro recusou a chamada (functions/invalid-argument): Bad Request',
    );
  });

  it('a near miss keeps its brackets: only a trailing three-digit status is the SDK’s', async () => {
    m.callable.mockRejectedValue(
      new FunctionsError('invalid-argument', 'Campo [nome] inválido [12]', {
        status: 400,
        code: 'AI_ENTRADA_INVALIDA',
      }),
    );
    expect(await falha(pesquisarProdutoPublico({ consulta: 'x' }))).toMatchObject({
      message: 'Campo [nome] inválido [12]',
    });
  });

  it.each(['internal', 'unavailable', 'deadline-exceeded'] as const)(
    '⭐ no answer (%s, no details): a Portuguese fallback naming the assistant',
    async (codigo) => {
      m.callable.mockRejectedValue(new FunctionsError(codigo, codigo));
      const err = await falha(pesquisarProdutoPublico({ consulta: 'x' }));
      expect(err).toBeInstanceOf(AdminClientNetworkError);
      expect((err as Error).message).toBe(
        `O assistente de cadastro não respondeu (functions/${codigo}). ` +
          'Verifique a conexão e tente novamente.',
      );
    },
  );

  it('an answer in the wrong shape names the fields, not the values', async () => {
    m.callable.mockResolvedValue({ data: { ...PESQUISA, fontes: 'SEGREDO' } });
    const err = await falha(pesquisarProdutoPublico({ consulta: 'x' }));
    expect(err).toBeInstanceOf(AdminClientHttpError);
    expect((err as Error).message).toContain('O assistente de cadastro respondeu num formato');
    expect((err as Error).message).toContain('fontes');
    expect((err as Error).message).not.toContain('SEGREDO');
  });
});
