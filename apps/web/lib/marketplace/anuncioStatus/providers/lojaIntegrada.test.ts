import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  ACAO_STATUS_ANUNCIO,
  CODIGO_ERRO_LI,
  INTEGRACAO_TIPO,
  MAX_PRODUTOS_ANUNCIO_STATUS_LI,
  MODO_LI,
  RESULTADO_ENVIO_PRECO_LI,
  type LinhaAnuncioStatusLi,
  type RespostaAnuncioStatusLi,
} from '@delfrance/schemas';

import type { LojaIntegradaClient } from '@/lib/loja-integrada/client';
import { lojaIntegradaClientFalso } from '@/lib/testing/lojaIntegradaClientFalso';

import type { AnuncioStatusInput } from '../types';

/**
 * The Loja Integrada pause provider (master plan step 11). Pinned, each with its
 * near miss: a queued product stays `enfileirado` and confirms nothing; the row is
 * the main product's; this flow's own "nothing was attempted" codes, and its own
 * sentence for an outcome nobody can confirm.
 *
 * The slices and the failure ladder are shared with the stock and price pushes
 * (`lib/loja-integrada/envioManual.ts`); this suite pins them through this flow.
 *
 * ⚠️ No request leaves this file: the client is the fake (every method rejects
 * unless supplied) or the real one over an injected fetch and an `.invalid` host.
 * Global `fetch` throws if anything reaches it.
 */

vi.mock('@/lib/auth/useAuth', () => ({ useAuth: () => ({ user: null }) }));
vi.mock('@/lib/firebase/client', () => ({ getFirebaseFirestore: () => ({}) }));

const {
  LojaIntegradaClientHttpError,
  LojaIntegradaClientNetworkError,
  LojaIntegradaClientRespostaInvalidaError,
  LojaIntegradaClientTempoEsgotadoError,
  createLojaIntegradaClient,
} = await import('@/lib/loja-integrada/client');
const { MENSAGEM_REDE_LI, MENSAGEM_SEM_CLIENTE_LI, MOTIVO_UM_LOTE_POR_ENVIO_LI } =
  await import('@/lib/loja-integrada/envioManual');
const { MAX_SELECAO_PAUSAR_ANUNCIOS } =
  await import('@/app/(app)/produtos/_components/usePausarAnunciosAction');
const { lojaIntegradaAnuncioStatusProvider } = await import('./lojaIntegrada');

type MudarStatus = LojaIntegradaClient['mudarStatusAnuncio'];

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

const CONTA = {
  id: 'conta-1',
  nome: 'Loja Exemplo',
  tipo: INTEGRACAO_TIPO.lojaIntegrada,
  ativo: true,
} as const;

function input(
  client: LojaIntegradaClient | null,
  over: Partial<AnuncioStatusInput> = {},
): AnuncioStatusInput {
  return {
    integracao: CONTA,
    produtoIds: ['prod-pai'],
    nomePorProdutoId: new Map([['prod-pai', 'Camisa Exemplo']]),
    acao: ACAO_STATUS_ANUNCIO.pausar,
    deps: { mercadoLivre: null, shopee: null, lojaIntegrada: client, amazon: null },
    ...over,
  };
}

const definir = (mudarStatusAnuncio: MudarStatus, over: Partial<AnuncioStatusInput> = {}) =>
  lojaIntegradaAnuncioStatusProvider.definirStatus(
    input(lojaIntegradaClientFalso({ mudarStatusAnuncio }), over),
  );

const resposta = (listings: LinhaAnuncioStatusLi[] = []): RespostaAnuncioStatusLi => ({
  contaId: CONTA.id,
  acao: ACAO_STATUS_ANUNCIO.pausar,
  modo: MODO_LI.on,
  listings,
  produtosSemEnvio: [],
});

const listing = (over: Partial<LinhaAnuncioStatusLi> = {}): LinhaAnuncioStatusLi => ({
  produtoId: 'prod-pai',
  solicitadoId: 'prod-pai',
  produtoNome: 'Camisa Exemplo',
  idLi: null,
  resultado: RESULTADO_ENVIO_PRECO_LI.enfileirado,
  motivo: null,
  mensagem: 'Frase do backend.',
  ...over,
});

const queFalha = (erro: unknown) => vi.fn<MudarStatus>().mockRejectedValue(erro);

/** One row whole, as this channel draws it. */
const linha = (over: Record<string, unknown>) => ({
  key: 'prod-pai:conta-1:-',
  produtoId: 'prod-pai',
  produtoNome: 'Camisa Exemplo',
  integracaoId: 'conta-1',
  integracaoNome: 'Loja Exemplo',
  anuncioId: null,
  linkDocId: null,
  outcome: 'enfileirado',
  motivo: null,
  mensagem: 'Frase do backend.',
  statusFinal: null,
  membros: null,
  ...over,
});

describe('lojaIntegradaAnuncioStatusProvider — the answer', () => {
  it('queued, skipped and failed products, whole: a queued one is never `enviado` and confirms nothing', async () => {
    const res = await definir(async () =>
      resposta([
        listing({ solicitadoId: 'prod-filho-1' }),
        listing({
          produtoId: 'prod-b',
          produtoNome: 'Calça Exemplo',
          resultado: RESULTADO_ENVIO_PRECO_LI.pulado,
          motivo: 'nao-vinculado',
        }),
        listing({
          produtoId: 'prod-c',
          produtoNome: null,
          solicitadoId: 'prod-c',
          resultado: RESULTADO_ENVIO_PRECO_LI.falha,
          motivo: 'sem-confirmacao',
        }),
      ]),
    );
    expect(res).toStrictEqual({
      pausadoAte: null,
      rows: [
        linha({}),
        linha({
          key: 'prod-b:conta-1:-',
          produtoId: 'prod-b',
          produtoNome: 'Calça Exemplo',
          outcome: 'pulado',
          motivo: 'nao-vinculado',
        }),
        linha({
          key: 'prod-c:conta-1:-',
          produtoId: 'prod-c',
          produtoNome: null,
          outcome: 'falha',
          motivo: 'sem-confirmacao',
        }),
      ],
    });
  });

  it('a main product without a stored name shows the name of the produto that was selected', async () => {
    const { rows } = await definir(
      async () => resposta([listing({ solicitadoId: 'prod-filho-1', produtoNome: null })]),
      {
        produtoIds: ['prod-filho-1'],
        nomePorProdutoId: new Map([['prod-filho-1', 'Camisa Exemplo P']]),
      },
    );
    expect(rows).toStrictEqual([linha({ produtoNome: 'Camisa Exemplo P' })]);
  });

  it.each([ACAO_STATUS_ANUNCIO.pausar, ACAO_STATUS_ANUNCIO.reativar])(
    '%s: ONE request with the conta, that action, the distinct ids and the signal',
    async (acao) => {
      const mudarStatus = vi.fn<MudarStatus>().mockResolvedValue(resposta());
      const { signal } = new AbortController();
      await definir(mudarStatus, { acao, signal, produtoIds: ['prod-a', 'prod-b', 'prod-a'] });
      expect(mudarStatus.mock.calls).toStrictEqual([
        [{ contaId: 'conta-1', acao, produtoIds: ['prod-a', 'prod-b'] }, { sinal: signal }],
      ]);
    },
  );

  it('a whole /produtos selection fits one request', () => {
    expect(MAX_SELECAO_PAUSAR_ANUNCIOS).toBeLessThanOrEqual(MAX_PRODUTOS_ANUNCIO_STATUS_LI);
  });

  it.each([
    [
      'queued',
      async () => resposta([listing({ produtoId: 'prod-0', solicitadoId: 'prod-0' })]),
      'Só um lote por vez entra na fila. Espere alguns minutos e pause o restante.',
    ],
    [
      'unconfirmed',
      async () => Promise.reject(new LojaIntegradaClientTempoEsgotadoError()),
      'O lote anterior não foi confirmado. Espere alguns minutos e pause o restante.',
    ],
  ] satisfies [string, MudarStatus, string][])(
    'past the route’s cap, after a first request %s ⇒ no second one, and the rest says why',
    async (_caso, responder, mensagem) => {
      const mudarStatus = vi.fn<MudarStatus>(responder);
      const produtoIds = Array.from(
        { length: MAX_PRODUTOS_ANUNCIO_STATUS_LI + 1 },
        (_, i) => `prod-${String(i)}`,
      );
      const res = await definir(mudarStatus, { produtoIds });
      expect(mudarStatus.mock.calls.map(([c]) => c.produtoIds.length)).toEqual([
        MAX_PRODUTOS_ANUNCIO_STATUS_LI,
      ]);
      const { outcome, motivo, mensagem: dita } = res.rows.at(-1)!;
      expect([outcome, motivo, dita]).toEqual([
        'nao-tentado',
        MOTIVO_UM_LOTE_POR_ENVIO_LI,
        mensagem,
      ]);
    },
  );
});

describe('lojaIntegradaAnuncioStatusProvider — a request that failed', () => {
  const resumo = async (mudarStatus: MudarStatus, produtoIds = ['prod-pai']) => {
    const { rows } = await definir(mudarStatus, { produtoIds });
    return rows.map((r) => [r.produtoId, r.outcome, r.motivo, r.mensagem]);
  };

  it.each([
    CODIGO_ERRO_LI.anuncioDesligado,
    CODIGO_ERRO_LI.chamadasDesligadas,
    CODIGO_ERRO_LI.tarefasDesligadas,
  ])('503 %s ⇒ every product NOT tried, with the backend’s sentence alone', async (code) => {
    const erro = new LojaIntegradaClientHttpError('Frase do backend.', 503, code);
    expect(await resumo(queFalha(erro), ['prod-a', 'prod-b'])).toEqual([
      ['prod-a', 'nao-tentado', code, 'Frase do backend.'],
      ['prod-b', 'nao-tentado', code, 'Frase do backend.'],
    ]);
  });

  it('of every code the backend answers with, only those three mean NOT tried', async () => {
    const naoTentados: string[] = [];
    for (const code of Object.values(CODIGO_ERRO_LI)) {
      const erro = new LojaIntegradaClientHttpError('Frase do backend.', 409, code);
      const [[, outcome] = []] = await resumo(queFalha(erro));
      if (outcome === 'nao-tentado') naoTentados.push(code);
    }
    expect(naoTentados.sort()).toEqual(
      [
        CODIGO_ERRO_LI.anuncioDesligado,
        CODIGO_ERRO_LI.chamadasDesligadas,
        CODIGO_ERRO_LI.tarefasDesligadas,
      ].sort(),
    );
  });

  it('NEAR-MISS: 409 for an inactive conta ⇒ a failure, still with the sentence alone', async () => {
    const code = CODIGO_ERRO_LI.contaInativa;
    const erro = new LojaIntegradaClientHttpError('Frase do backend.', 409, code);
    expect(await resumo(queFalha(erro))).toEqual([
      ['prod-pai', 'falha', code, 'Frase do backend.'],
    ]);
  });

  it.each([
    [
      'a 200 this build cannot read',
      new LojaIntegradaClientRespostaInvalidaError('Formato.', 200, ['x']),
      'resposta-invalida',
      'Formato.',
    ],
    [
      'a 500 without a code',
      new LojaIntegradaClientHttpError('O backend falhou.', 500, null),
      'erro-http',
      'O backend falhou.',
    ],
    [
      'the deadline',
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
  ])('%s ⇒ a failure that says the pause may be queued', async (_caso, erro, motivo, frase) => {
    const incerto = ' Não foi possível confirmar se a pausa foi enfileirada; repetir é seguro.';
    expect(await resumo(queFalha(erro))).toEqual([
      ['prod-pai', 'falha', motivo, `${frase}${incerto}`],
    ]);
  });

  it('an id the route would refuse never leaves the browser', async () => {
    const fetchImpl = vi.fn();
    const client = createLojaIntegradaClient({
      baseUrl: 'https://li.backend.invalid',
      getAuthToken: async () => 'id-token-firebase',
      fetch: fetchImpl,
    });
    const { rows } = await lojaIntegradaAnuncioStatusProvider.definirStatus(
      input(client, { integracao: { ...CONTA, id: 'conta.com.ponto' } }),
    );
    expect(rows.map((r) => [r.outcome, r.motivo])).toEqual([['falha', 'selecao-invalida']]);
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it('a cancel ⇒ no rows; NEAR-MISS the same abort with nobody cancelling ⇒ rethrown', async () => {
    const controle = new AbortController();
    const abortar = async () => {
      controle.abort();
      throw new DOMException('The operation was aborted.', 'AbortError');
    };
    await expect(definir(abortar, { signal: controle.signal })).resolves.toEqual({
      rows: [],
      pausadoAte: null,
    });
    await expect(definir(abortar)).rejects.toBeInstanceOf(DOMException);
  });

  it('an unknown error is rethrown', async () => {
    await expect(definir(queFalha(new TypeError('boom')))).rejects.toThrow(TypeError);
  });

  it('no client ⇒ one failure per distinct id, no call', async () => {
    const { rows } = await lojaIntegradaAnuncioStatusProvider.definirStatus(
      input(null, { produtoIds: ['prod-a', 'prod-b', 'prod-a'] }),
    );
    expect(rows.map((r) => [r.produtoId, r.outcome, r.motivo, r.mensagem])).toEqual([
      ['prod-a', 'falha', 'sem-cliente', MENSAGEM_SEM_CLIENTE_LI],
      ['prod-b', 'falha', 'sem-cliente', MENSAGEM_SEM_CLIENTE_LI],
    ]);
    expect(fetchGlobal).not.toHaveBeenCalled();
  });
});
