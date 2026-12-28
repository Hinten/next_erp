import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  CODIGO_ERRO_LI,
  INTEGRACAO_TIPO,
  MAX_PRODUTOS_ENVIO_PRECO_LI,
  MODO_PRECO_LI,
  RESULTADO_ENVIO_PRECO_LI,
  type LinhaEnvioPrecoLi,
  type RespostaEnvioPrecoLi,
} from '@delfrance/schemas';

import type { LojaIntegradaClient } from '@/lib/loja-integrada/client';
import { lojaIntegradaClientFalso } from '@/lib/testing/lojaIntegradaClientFalso';

import type { PricePushInput } from '../types';

/**
 * The Loja Integrada price provider (master plan step 13, PR 13-g). Pinned, each
 * with its near miss:
 *  - a queued child stays `enfileirado` — NEVER `enviado` — and carries no price:
 *    the route sent nothing and answered none;
 *  - the body carries the conta, the selection and the lowering choice, `true`
 *    AND `false`; never `incluirNaoPublicados`;
 *  - a selected child is its own target;
 *  - once a slice MAY have queued anything, no other slice of the run is sent;
 *  - this flow's own "nothing was attempted" codes, and its own uncertain suffix.
 *
 * The slices and the failure ladder are shared with the stock push
 * (`lib/loja-integrada/envioManual.ts`); the stock provider's suite pins them
 * through that flow, this one through the price flow.
 *
 * ⚠️ No request leaves this file: the client is either the fake (every method
 * rejects unless supplied) or the real one over an injected fetch and an
 * `.invalid` host. Global `fetch` throws if anything reaches it.
 */

vi.mock('@/lib/auth/useAuth', () => ({ useAuth: () => ({ user: null }) }));

const {
  LojaIntegradaClientHttpError,
  LojaIntegradaClientNetworkError,
  LojaIntegradaClientRespostaInvalidaError,
  LojaIntegradaClientTempoEsgotadoError,
  createLojaIntegradaClient,
} = await import('@/lib/loja-integrada/client');
const { MENSAGEM_REDE_LI, MENSAGEM_SEM_CLIENTE_LI, MOTIVO_UM_LOTE_POR_ENVIO_LI } =
  await import('@/lib/loja-integrada/envioManual');
const {
  FATIA_ENVIO_PRECO_LI,
  MENSAGEM_UM_LOTE_POR_ENVIO_PRECO_LI,
  SUFIXO_RESULTADO_INCERTO_PRECO_LI,
  lojaIntegradaPriceProvider,
} = await import('./lojaIntegrada');

type EnviarPrecos = LojaIntegradaClient['enviarPrecos'];

const fetchGlobal = vi.fn(() => {
  throw new Error('global fetch must never be reached by these tests');
});
beforeEach(() => {
  vi.stubGlobal('fetch', fetchGlobal);
});
afterEach(() => {
  vi.unstubAllGlobals();
  fetchGlobal.mockClear();
});

function input(
  client: LojaIntegradaClient | null,
  over: Partial<PricePushInput> = {},
): PricePushInput {
  return {
    integracao: {
      id: 'conta-li-1',
      nome: 'Loja LI',
      tipo: INTEGRACAO_TIPO.lojaIntegrada,
      ativo: true,
    },
    produtoIds: ['pai-1'],
    nomePorProdutoId: new Map([['pai-1', 'Camiseta']]),
    baixarPreco: false,
    incluirNaoPublicados: true,
    deps: { mercadoLivre: null, shopee: null, lojaIntegrada: client, amazon: null },
    ...over,
  };
}

const comEnvio = (enviarPrecos: EnviarPrecos) => lojaIntegradaClientFalso({ enviarPrecos });

const resposta = (over: Partial<RespostaEnvioPrecoLi> = {}): RespostaEnvioPrecoLi => ({
  contaId: 'conta-li-1',
  modo: MODO_PRECO_LI.dryRun,
  baixarPreco: false,
  solicitados: 1,
  listings: [],
  produtosSemEnvio: [],
  ...over,
});

const listing = (over: Partial<LinhaEnvioPrecoLi> = {}): LinhaEnvioPrecoLi => ({
  produtoId: 'filho-1',
  solicitadoId: 'pai-1',
  produtoNome: 'Camiseta Azul P',
  idLi: '900001',
  resultado: RESULTADO_ENVIO_PRECO_LI.enfileirado,
  motivo: null,
  mensagem: 'Na fila: frase do backend.',
  chaveResultado: null,
  ...over,
});

const ids201 = () =>
  Array.from({ length: MAX_PRODUTOS_ENVIO_PRECO_LI + 1 }, (_, i) => `p${String(i)}`);

describe('lojaIntegradaPriceProvider — the answer', () => {
  it('⭐ a queued child stays ENFILEIRADO — never enviado — is the CHILD, and carries no price', async () => {
    const enviarPrecos = vi.fn<EnviarPrecos>().mockResolvedValue(
      resposta({
        listings: [listing(), listing({ produtoId: 'filho-2', idLi: '900002' })],
      }),
    );
    const res = await lojaIntegradaPriceProvider.enviarPreco(input(comEnvio(enviarPrecos)));

    const esperada = (produtoId: string, anuncioId: string) => ({
      key: `${produtoId}:conta-li-1:${anuncioId}`,
      produtoId,
      produtoNome: 'Camiseta Azul P',
      integracaoId: 'conta-li-1',
      integracaoNome: 'Loja LI',
      anuncioId,
      linkDocId: null,
      outcome: 'enfileirado',
      motivo: null,
      mensagem: 'Na fila: frase do backend.',
      preco: null,
      precoAnterior: null,
    });
    expect(res).toStrictEqual({
      pausadoAte: null,
      rows: [esperada('filho-1', '900001'), esperada('filho-2', '900002')],
    });
    expect(fetchGlobal).not.toHaveBeenCalled();
  });

  it('only a QUEUED row carries where its result will be, and each carries its own', async () => {
    const enviarPrecos = vi.fn<EnviarPrecos>().mockResolvedValue(
      resposta({
        listings: [
          listing({ chaveResultado: 'chave-1' }),
          listing({ produtoId: 'filho-2', chaveResultado: 'chave-2' }),
          // A backend older than the key, and rows with nothing queued.
          listing({ produtoId: 'filho-3', chaveResultado: null }),
          listing({
            produtoId: 'filho-4',
            resultado: RESULTADO_ENVIO_PRECO_LI.pulado,
            chaveResultado: 'chave-4',
          }),
        ],
      }),
    );
    const res = await lojaIntegradaPriceProvider.enviarPreco(input(comEnvio(enviarPrecos)));
    expect(res.rows.map((r) => [r.produtoId, r.chaveResultado])).toEqual([
      ['filho-1', 'chave-1'],
      ['filho-2', 'chave-2'],
      ['filho-3', undefined],
      ['filho-4', undefined],
    ]);
  });

  it.each([true, false])(
    '⭐ forwards exactly the conta, the distinct selection, baixarPreco %s and the signal — never incluirNaoPublicados',
    async (baixarPreco) => {
      const enviarPrecos = vi.fn<EnviarPrecos>().mockResolvedValue(resposta());
      const controle = new AbortController();
      await lojaIntegradaPriceProvider.enviarPreco(
        input(comEnvio(enviarPrecos), {
          produtoIds: ['p1', 'p2', 'p1'],
          baixarPreco,
          signal: controle.signal,
        }),
      );
      expect(enviarPrecos.mock.calls).toStrictEqual([
        [
          { contaId: 'conta-li-1', produtoIds: ['p1', 'p2'], baixarPreco },
          { sinal: controle.signal },
        ],
      ]);
    },
  );

  it.each([true, false])(
    'through the REAL client, incluirNaoPublicados %s never reaches the wire',
    async (incluirNaoPublicados) => {
      const corpos: unknown[] = [];
      const client = createLojaIntegradaClient({
        baseUrl: 'https://li.backend.invalid',
        getAuthToken: async () => 'id-token-firebase',
        fetch: vi.fn(async (_url: RequestInfo | URL, init?: RequestInit) => {
          corpos.push(JSON.parse(String(init?.body)));
          return new Response(JSON.stringify(resposta()), {
            status: 200,
            headers: { 'content-type': 'application/json' },
          });
        }),
      });
      await lojaIntegradaPriceProvider.enviarPreco(input(client, { incluirNaoPublicados }));
      expect(corpos).toStrictEqual([
        { contaId: 'conta-li-1', produtoIds: ['pai-1'], baixarPreco: false },
      ]);
    },
  );

  it('a selected CHILD is its own target: its row names it, never its parent', async () => {
    const enviarPrecos = vi
      .fn<EnviarPrecos>()
      .mockResolvedValue(
        resposta({ listings: [listing({ solicitadoId: 'filho-1', produtoNome: null })] }),
      );
    const res = await lojaIntegradaPriceProvider.enviarPreco(
      input(comEnvio(enviarPrecos), {
        produtoIds: ['filho-1'],
        nomePorProdutoId: new Map([['filho-1', 'Camiseta Azul P (seleção)']]),
      }),
    );
    expect(enviarPrecos.mock.calls[0]![0].produtoIds).toEqual(['filho-1']);
    expect(res.rows.map((r) => [r.produtoId, r.produtoNome])).toEqual([
      ['filho-1', 'Camiseta Azul P (seleção)'],
    ]);
  });

  it('a skipped child, an unconfirmed one and a selected id with no child row: pulado, falha, pulado', async () => {
    const enviarPrecos = vi.fn<EnviarPrecos>().mockResolvedValue(
      resposta({
        solicitados: 2,
        listings: [
          listing({ resultado: RESULTADO_ENVIO_PRECO_LI.pulado, motivo: 'nao-suportado' }),
          listing({
            produtoId: 'filho-2',
            resultado: RESULTADO_ENVIO_PRECO_LI.falha,
            motivo: 'fila-indisponivel',
          }),
        ],
        produtosSemEnvio: [
          {
            produtoId: 'p2',
            produtoNome: null,
            motivo: 'sem-vinculo',
            mensagem: 'O produto não tem anúncio nesta conta.',
          },
        ],
      }),
    );
    const res = await lojaIntegradaPriceProvider.enviarPreco(
      input(comEnvio(enviarPrecos), {
        produtoIds: ['pai-1', 'p2'],
        nomePorProdutoId: new Map([['p2', 'Boné']]),
      }),
    );
    expect(res.rows.map((r) => [r.produtoId, r.produtoNome, r.outcome, r.motivo])).toEqual([
      ['filho-1', 'Camiseta Azul P', 'pulado', 'nao-suportado'],
      ['filho-2', 'Camiseta Azul P', 'falha', 'fila-indisponivel'],
      ['p2', 'Boné', 'pulado', 'sem-vinculo'],
    ]);
  });
});

describe('lojaIntegradaPriceProvider — at most one slice per run may queue', () => {
  it(`⭐ ${String(MAX_PRODUTOS_ENVIO_PRECO_LI + 1)} ids whose first slice QUEUED: one request, and the rest is nao-tentado`, async () => {
    expect(FATIA_ENVIO_PRECO_LI).toBe(MAX_PRODUTOS_ENVIO_PRECO_LI);
    const enviarPrecos = vi
      .fn<EnviarPrecos>()
      .mockResolvedValue(
        resposta({ listings: [listing({ produtoId: 'p0', solicitadoId: 'p0' })] }),
      );
    const res = await lojaIntegradaPriceProvider.enviarPreco(
      input(comEnvio(enviarPrecos), { produtoIds: ids201() }),
    );
    expect(enviarPrecos).toHaveBeenCalledTimes(1);
    expect(res.rows.at(-1)).toMatchObject({
      produtoId: `p${String(MAX_PRODUTOS_ENVIO_PRECO_LI)}`,
      outcome: 'nao-tentado',
      motivo: MOTIVO_UM_LOTE_POR_ENVIO_LI,
      mensagem: MENSAGEM_UM_LOTE_POR_ENVIO_PRECO_LI.enfileirado,
    });
  });

  it('NEAR MISS — a first slice of skips only queued nothing: the second one goes, with the same choice', async () => {
    const enviarPrecos = vi.fn<EnviarPrecos>(async (corpo) =>
      resposta({
        listings: corpo.produtoIds.map((id) =>
          listing({
            produtoId: id,
            solicitadoId: id,
            resultado: RESULTADO_ENVIO_PRECO_LI.pulado,
            motivo: 'pai',
          }),
        ),
      }),
    );
    await lojaIntegradaPriceProvider.enviarPreco(
      input(comEnvio(enviarPrecos), { produtoIds: ids201(), baixarPreco: true }),
    );
    expect(enviarPrecos.mock.calls.map(([c]) => [c.produtoIds.length, c.baixarPreco])).toEqual([
      [MAX_PRODUTOS_ENVIO_PRECO_LI, true],
      [1, true],
    ]);
  });

  it('a first slice nobody can confirm stops the run too, and its copy never claims the queue', async () => {
    const enviarPrecos = vi
      .fn<EnviarPrecos>()
      .mockRejectedValue(new LojaIntegradaClientTempoEsgotadoError());
    const res = await lojaIntegradaPriceProvider.enviarPreco(
      input(comEnvio(enviarPrecos), { produtoIds: ids201() }),
    );
    expect(enviarPrecos).toHaveBeenCalledTimes(1);
    expect(res.rows.at(-1)).toMatchObject({
      outcome: 'nao-tentado',
      mensagem: MENSAGEM_UM_LOTE_POR_ENVIO_PRECO_LI.incerto,
    });
    expect(MENSAGEM_UM_LOTE_POR_ENVIO_PRECO_LI.incerto).not.toContain('enfileirou');
    expect(MENSAGEM_UM_LOTE_POR_ENVIO_PRECO_LI.enfileirado).toContain('já enfileirou o seu');
  });

  it('both sentences are about PRICE, never the stock push’s', () => {
    for (const frase of Object.values(MENSAGEM_UM_LOTE_POR_ENVIO_PRECO_LI)) {
      expect(frase).toContain('envios de preço');
      expect(frase).not.toContain('estoque');
    }
  });
});

describe('lojaIntegradaPriceProvider — slice-level answers', () => {
  it.each([
    [CODIGO_ERRO_LI.chamadasDesligadas, 503],
    [CODIGO_ERRO_LI.precoDesligado, 503],
    [CODIGO_ERRO_LI.tarefasDesligadas, 503],
    [CODIGO_ERRO_LI.selecaoExcedeLimite, 400],
  ])('%s is one NAO-TENTADO row per id, with the backend sentence', async (code, status) => {
    const enviarPrecos = vi
      .fn<EnviarPrecos>()
      .mockRejectedValue(new LojaIntegradaClientHttpError('Frase do backend.', status, code));
    const res = await lojaIntegradaPriceProvider.enviarPreco(
      input(comEnvio(enviarPrecos), { produtoIds: ['p1', 'p2'] }),
    );
    expect(res.rows.map((r) => [r.produtoId, r.outcome, r.motivo, r.mensagem])).toEqual([
      ['p1', 'nao-tentado', code, 'Frase do backend.'],
      ['p2', 'nao-tentado', code, 'Frase do backend.'],
    ]);
  });

  it('NEAR MISS — a 409 (no normal tabela) is a FALHA with the backend sentence and no suffix', async () => {
    const enviarPrecos = vi
      .fn<EnviarPrecos>()
      .mockRejectedValue(
        new LojaIntegradaClientHttpError(
          'Frase do backend.',
          409,
          CODIGO_ERRO_LI.contaSemTabelaNormal,
        ),
      );
    const res = await lojaIntegradaPriceProvider.enviarPreco(input(comEnvio(enviarPrecos)));
    expect(res.rows.map((r) => [r.outcome, r.motivo, r.mensagem])).toEqual([
      ['falha', CODIGO_ERRO_LI.contaSemTabelaNormal, 'Frase do backend.'],
    ]);
  });

  it.each([
    [
      'a 2xx this build cannot read (narrowed before its HTTP parent)',
      new LojaIntegradaClientRespostaInvalidaError('formato', 200, ['x']),
      'resposta-invalida',
      'formato',
    ],
    [
      'a 5xx',
      new LojaIntegradaClientHttpError('O backend falhou (HTTP 500).', 500, null),
      'erro-http',
      'O backend falhou (HTTP 500).',
    ],
    [
      'the deadline (narrowed before its network parent)',
      new LojaIntegradaClientTempoEsgotadoError(),
      'tempo-esgotado',
      'O backend da Loja Integrada não respondeu a tempo.',
    ],
    [
      'the network',
      new LojaIntegradaClientNetworkError(new TypeError('Failed to fetch')),
      'rede',
      MENSAGEM_REDE_LI,
    ],
  ])(
    '⭐ %s is a FALHA whose copy says the price may have been queued',
    async (_caso, erro, motivo, frase) => {
      const enviarPrecos = vi.fn<EnviarPrecos>().mockRejectedValue(erro);
      const res = await lojaIntegradaPriceProvider.enviarPreco(input(comEnvio(enviarPrecos)));
      expect(res.rows.map((r) => [r.outcome, r.motivo, r.mensagem])).toEqual([
        ['falha', motivo, `${frase}${SUFIXO_RESULTADO_INCERTO_PRECO_LI}`],
      ]);
    },
  );

  it('the suffix is the price flow’s own', () => {
    expect(SUFIXO_RESULTADO_INCERTO_PRECO_LI).toBe(
      ' Não foi possível confirmar se o preço foi enfileirado; repetir o envio é seguro.',
    );
  });

  it('a malformed conta id never leaves the browser: a falha row per id, no request', async () => {
    const fetchImpl = vi.fn();
    const client = createLojaIntegradaClient({
      baseUrl: 'https://li.backend.invalid',
      getAuthToken: async () => 'id-token-firebase',
      fetch: fetchImpl,
    });
    const res = await lojaIntegradaPriceProvider.enviarPreco(
      input(client, {
        integracao: {
          id: 'conta.com.ponto',
          nome: 'Loja LI',
          tipo: INTEGRACAO_TIPO.lojaIntegrada,
          ativo: true,
        },
      }),
    );
    expect(fetchImpl).not.toHaveBeenCalled();
    expect(res.rows.map((r) => [r.outcome, r.motivo])).toEqual([['falha', 'selecao-invalida']]);
  });

  it('a cancel mid-flight is NO rows — NEAR MISS: the same abort with nobody cancelling is rethrown', async () => {
    const abortar = () =>
      Promise.reject(new DOMException('The operation was aborted.', 'AbortError'));
    const controle = new AbortController();
    const cancelado = vi.fn<EnviarPrecos>().mockImplementation(() => {
      controle.abort();
      return abortar();
    });
    await expect(
      lojaIntegradaPriceProvider.enviarPreco(
        input(comEnvio(cancelado), { signal: controle.signal }),
      ),
    ).resolves.toEqual({ rows: [], pausadoAte: null });

    const sozinho = vi.fn<EnviarPrecos>().mockImplementation(abortar);
    await expect(
      lojaIntegradaPriceProvider.enviarPreco(input(comEnvio(sozinho))),
    ).rejects.toBeInstanceOf(DOMException);
  });

  it('rethrows an unknown error instead of swallowing it (repo rule 6)', async () => {
    const enviarPrecos = vi.fn<EnviarPrecos>().mockRejectedValue(new TypeError('boom'));
    await expect(
      lojaIntegradaPriceProvider.enviarPreco(input(comEnvio(enviarPrecos))),
    ).rejects.toThrow(TypeError);
  });

  it('no client is one falha row per distinct id, zero calls', async () => {
    const res = await lojaIntegradaPriceProvider.enviarPreco(
      input(null, { produtoIds: ['p1', 'p2', 'p1'] }),
    );
    expect(res.rows.map((r) => [r.produtoId, r.outcome, r.motivo, r.mensagem])).toEqual([
      ['p1', 'falha', 'sem-cliente', MENSAGEM_SEM_CLIENTE_LI],
      ['p2', 'falha', 'sem-cliente', MENSAGEM_SEM_CLIENTE_LI],
    ]);
    expect(fetchGlobal).not.toHaveBeenCalled();
  });
});
