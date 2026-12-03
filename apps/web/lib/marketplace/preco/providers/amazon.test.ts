import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  CODIGO_ERRO_AMAZON,
  CODIGO_ERRO_PRECO_AMAZON,
  INTEGRACAO_TIPO,
  MAX_PRODUTOS_ENVIO_PRECO_MANUAL_AMAZON,
  RESULTADO_ENVIO_ESTOQUE_MANUAL_AMAZON,
  UNIDADE_LIMITE_ENVIO_ESTOQUE_MANUAL_AMAZON,
  type EnvioPrecoManualAmazon,
} from '@delfrance/schemas';

import type { AmazonClient } from '@/lib/amazon/client';
import { amazonClientFalso } from '@/lib/testing/amazonClientFalso';

import type { PricePushInput, PricePushRow } from '../types';

/**
 * The Amazon price provider (master plan step 13). Pinned, each with its near
 * miss:
 *  - ONE call per conta with the whole selection (60 ids ⇒ one call), the body
 *    the conta, the ids and the dialog's `baixarPreco` (for `true` AND `false`)
 *    — never `incluirNaoPublicados`;
 *  - the route's `enviado` is `enfileirado`; `preco` and `precoAnterior` are
 *    ALWAYS null (the route answers no price);
 *  - the limit refusal is `nao-tentado` with the backend's sentence; every
 *    other price code is `falha` (the run-only ones included); the read switch
 *    is `nao-tentado` with the route's sentence, never the conta panel's;
 *  - an outcome nobody can confirm ends with the price suffix, and no part of
 *    that row invites a re-send or calls one safe;
 *  - a cancel is no rows; anything unknown is rethrown; no client is one
 *    `sem-cliente` row per produto.
 *
 * ⚠️ No request leaves this file: the client is either the fake (every method
 * rejects unless supplied) or the real one over an injected fetch and an
 * `.invalid` host. Global `fetch` throws if anything reaches it.
 */

vi.mock('@/lib/auth/useAuth', () => ({ useAuth: () => ({ user: null }) }));

const { criarClienteAmazon } = await import('@/lib/amazon/client');
const {
  AmazonBackendError,
  AmazonRedeError,
  AmazonRespostaInvalidaError,
  AmazonTempoEsgotadoError,
  MENSAGENS_CODIGO_ERRO_AMAZON,
  mensagemHttpAmazon,
} = await import('@/lib/amazon/erros');
const { MENSAGEM_SEM_CLIENTE_AMAZON, mensagemHttpEnvioManualAmazon } =
  await import('@/lib/amazon/envioManual');
const { SUFIXO_RESULTADO_INCERTO_ESTOQUE_AMAZON } =
  await import('@/lib/marketplace/estoque/providers/amazon');
const {
  DESFECHO_DO_CODIGO_PRECO_AMAZON,
  SUFIXO_RESULTADO_INCERTO_PRECO_AMAZON,
  amazonPriceProvider,
} = await import('./amazon');

type EnviarPrecos = AmazonClient['enviarPrecos'];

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

function input(client: AmazonClient | null, over: Partial<PricePushInput> = {}): PricePushInput {
  return {
    integracao: { id: 'conta-amz-1', nome: 'Amazon BR', tipo: INTEGRACAO_TIPO.amazon, ativo: true },
    produtoIds: ['ancora-1'],
    nomePorProdutoId: new Map([['ancora-1', 'Camiseta']]),
    baixarPreco: true,
    incluirNaoPublicados: true,
    deps: { mercadoLivre: null, shopee: null, lojaIntegrada: null, amazon: client },
    ...over,
  };
}

const comEnvio = (enviarPrecos: EnviarPrecos) => amazonClientFalso({ enviarPrecos });

const resposta = (over: Partial<EnvioPrecoManualAmazon> = {}): EnvioPrecoManualAmazon => ({
  listings: [],
  produtosSemEnvio: [],
  pausadoAte: null,
  ...over,
});

type Listing = EnvioPrecoManualAmazon['listings'][number];

const listing = (over: Partial<Listing> = {}): Listing => ({
  produtoId: 'ancora-1',
  produtoNome: 'Camiseta',
  sku: 'SKU-AZUL-P',
  resultado: RESULTADO_ENVIO_ESTOQUE_MANUAL_AMAZON.enviado,
  mensagem: 'Na fila: o preço é conferido com a Amazon e enviado em alguns minutos.',
  ...over,
});

const FRASE_LIMITE =
  'Os produtos selecionados têm 42 anúncios desta conta da Amazon que o envio de preço pode ' +
  'atualizar, e o envio manual aceita no máximo 30: nada foi enfileirado. Selecione menos ' +
  'produtos, ou atualize os preços da conta inteira.';

const FRASE_DESLIGADA =
  'As chamadas à Amazon estão desligadas neste backend (até a migração, ou por configuração).';

/** What no part of an uncertain row may say: an invitation to retry, or that it is safe. */
const CONVITE_A_REPETIR = /tente novamente|tente de novo|seguro|repita/i;

const ids = (n: number) => Array.from({ length: n }, (_, i) => `p${String(i)}`);

/** Every `rows` entry as `[produtoId, outcome, motivo, mensagem]`. */
const resumo = (
  rows: readonly { produtoId: string; outcome: string; motivo: string | null; mensagem: string }[],
) => rows.map((r) => [r.produtoId, r.outcome, r.motivo, r.mensagem]);

/**
 * What {@link resumo} leaves out, per row:
 * `[produtoNome, integracaoId, integracaoNome, key, anuncioId, preco, precoAnterior]`.
 */
const identidade = (rows: readonly PricePushRow[]) =>
  rows.map((r) => [
    r.produtoNome,
    r.integracaoId,
    r.integracaoNome,
    r.key,
    r.anuncioId,
    r.preco,
    r.precoAnterior,
  ]);

describe('amazonPriceProvider — the registration and the tables', () => {
  it('claims the Amazon tipo only', () => {
    expect(amazonPriceProvider.tipos).toEqual([INTEGRACAO_TIPO.amazon]);
  });

  it('DESFECHO_DO_CODIGO_PRECO_AMAZON — transcribed literally: only the limit is nao-tentado', () => {
    expect(DESFECHO_DO_CODIGO_PRECO_AMAZON).toStrictEqual({
      AMAZON_PRECO_CORPO_INVALIDO: 'falha',
      AMAZON_PRECO_SELECAO_EXCEDE_LIMITE: 'nao-tentado',
      AMAZON_PRECO_CONTA_NAO_ENCONTRADA: 'falha',
      AMAZON_PRECO_CONTA_SEM_TABELA_NORMAL: 'falha',
      // The run-only codes: never answered by this route; `falha` if they ever are.
      AMAZON_PRECO_EXECUCAO_EM_CURSO: 'falha',
      AMAZON_PRECO_EXECUCAO_NAO_ENCONTRADA: 'falha',
      AMAZON_PRECO_ENFILEIRAMENTO_FALHOU: 'falha',
    });
    // Total over the contract: no code missing, none invented.
    expect(Object.keys(DESFECHO_DO_CODIGO_PRECO_AMAZON).sort()).toEqual(
      Object.values(CODIGO_ERRO_PRECO_AMAZON).sort(),
    );
  });

  it('the suffix says the outcome is unknown and where the full correction is — NEVER that a re-send is safe', () => {
    expect(SUFIXO_RESULTADO_INCERTO_PRECO_AMAZON).toBe(
      ' Não foi possível confirmar se os preços foram enfileirados. Um novo envio enfileira de ' +
        'novo todos os anúncios da seleção; para corrigir os preços de toda a conta, use ' +
        '"Atualizar preços" na página da conta da Amazon, em Canais.',
    );
    expect(SUFIXO_RESULTADO_INCERTO_PRECO_AMAZON).not.toMatch(CONVITE_A_REPETIR);
    expect(SUFIXO_RESULTADO_INCERTO_PRECO_AMAZON.startsWith(' ')).toBe(true);
    // NEAR MISS: there is no automatic price sync, so the stock sentence (which
    // names the automatic sync and the daily reconcile) would be false here.
    expect(SUFIXO_RESULTADO_INCERTO_PRECO_AMAZON).not.toBe(SUFIXO_RESULTADO_INCERTO_ESTOQUE_AMAZON);
    expect(SUFIXO_RESULTADO_INCERTO_PRECO_AMAZON).not.toMatch(/sincroniza|reconcilia/i);
  });
});

describe('amazonPriceProvider — the request', () => {
  it.each([true, false])(
    '⭐ forwards exactly the conta, the selection, baixarPreco: %s and the signal — never incluirNaoPublicados',
    async (baixarPreco) => {
      const enviarPrecos = vi.fn<EnviarPrecos>().mockResolvedValue(resposta());
      const controle = new AbortController();

      await amazonPriceProvider.enviarPreco(
        input(comEnvio(enviarPrecos), {
          produtoIds: ['ancora-1', 'filho-2'],
          baixarPreco,
          // NEAR MISS: whichever way the dialog's checkbox stands, it never travels.
          incluirNaoPublicados: !baixarPreco,
          signal: controle.signal,
        }),
      );

      expect(enviarPrecos).toHaveBeenCalledTimes(1);
      expect(enviarPrecos.mock.calls[0]![0]).toStrictEqual({
        integracaoId: 'conta-amz-1',
        produtoIds: ['ancora-1', 'filho-2'],
        baixarPreco,
        signal: controle.signal,
      });
    },
  );

  it('NEAR MISS — no caller signal ⇒ no `signal` key at all; the flag is still sent', async () => {
    const enviarPrecos = vi.fn<EnviarPrecos>().mockResolvedValue(resposta());

    await amazonPriceProvider.enviarPreco(
      input(comEnvio(enviarPrecos), { baixarPreco: false, incluirNaoPublicados: false }),
    );

    expect(enviarPrecos.mock.calls[0]![0]).toStrictEqual({
      integracaoId: 'conta-amz-1',
      produtoIds: ['ancora-1'],
      baixarPreco: false,
    });
  });

  it('⭐ 60 ids ⇒ ONE call carrying all 60 — never sliced (the route refuses or takes it whole)', async () => {
    const enviarPrecos = vi.fn<EnviarPrecos>().mockResolvedValue(resposta());

    await amazonPriceProvider.enviarPreco(input(comEnvio(enviarPrecos), { produtoIds: ids(60) }));

    expect(enviarPrecos).toHaveBeenCalledTimes(1);
    expect(enviarPrecos.mock.calls[0]![0].produtoIds).toEqual(ids(60));
  });

  it('a repeated id is sent once, in selection order', async () => {
    const enviarPrecos = vi.fn<EnviarPrecos>().mockResolvedValue(resposta());

    await amazonPriceProvider.enviarPreco(
      input(comEnvio(enviarPrecos), { produtoIds: ['b', 'a', 'b'] }),
    );

    expect(enviarPrecos.mock.calls[0]![0].produtoIds).toEqual(['b', 'a']);
  });

  // The /produtos cap itself is guarded by `limitesSelecaoAmazon.test.ts`, next
  // to the produtos actions; this only pins the provider at the route's cap.
  it(`the route's produto cap (${String(MAX_PRODUTOS_ENVIO_PRECO_MANUAL_AMAZON)}) is still ONE call`, async () => {
    const enviarPrecos = vi.fn<EnviarPrecos>().mockResolvedValue(resposta());

    await amazonPriceProvider.enviarPreco(
      input(comEnvio(enviarPrecos), { produtoIds: ids(MAX_PRODUTOS_ENVIO_PRECO_MANUAL_AMAZON) }),
    );

    expect(enviarPrecos).toHaveBeenCalledTimes(1);
  });
});

describe('amazonPriceProvider — the answer', () => {
  it('⭐ an `enviado` listing is ENFILEIRADO — never enviado — with NO price; one row per (anchor, SKU)', async () => {
    const enviarPrecos = vi
      .fn<EnviarPrecos>()
      .mockResolvedValue(resposta({ listings: [listing(), listing({ sku: 'SKU-AZUL-M' })] }));

    const res = await amazonPriceProvider.enviarPreco(input(comEnvio(enviarPrecos)));

    expect(res.pausadoAte).toBeNull();
    expect(res.rows.map((r) => [r.produtoId, r.anuncioId, r.outcome, r.key])).toEqual([
      ['ancora-1', 'SKU-AZUL-P', 'enfileirado', 'ancora-1:conta-amz-1:SKU-AZUL-P'],
      ['ancora-1', 'SKU-AZUL-M', 'enfileirado', 'ancora-1:conta-amz-1:SKU-AZUL-M'],
    ]);
    expect(res.rows.every((r) => r.outcome !== 'enviado')).toBe(true);
    expect(res.rows[0]).toStrictEqual({
      key: 'ancora-1:conta-amz-1:SKU-AZUL-P',
      produtoId: 'ancora-1',
      produtoNome: 'Camiseta',
      integracaoId: 'conta-amz-1',
      integracaoNome: 'Amazon BR',
      anuncioId: 'SKU-AZUL-P',
      linkDocId: null,
      outcome: 'enfileirado',
      motivo: null,
      mensagem: 'Na fila: o preço é conferido com a Amazon e enviado em alguns minutos.',
      preco: null,
      precoAnterior: null,
    });
    expect(fetchGlobal).not.toHaveBeenCalled();
  });

  it('⭐ preco and precoAnterior are null on EVERY row: listings, produtos without a send, refusals', async () => {
    const ok = vi.fn<EnviarPrecos>().mockResolvedValue(
      resposta({
        listings: [
          listing({ sku: 'A', resultado: RESULTADO_ENVIO_ESTOQUE_MANUAL_AMAZON.pulado }),
          listing({ sku: 'B', resultado: RESULTADO_ENVIO_ESTOQUE_MANUAL_AMAZON.falha }),
          listing({ sku: 'C', resultado: RESULTADO_ENVIO_ESTOQUE_MANUAL_AMAZON.naoTentado }),
        ],
        produtosSemEnvio: [
          { produtoId: 'sem-1', produtoNome: null, mensagem: 'Sem anúncio vinculado.' },
        ],
      }),
    );
    const recusa = vi
      .fn<EnviarPrecos>()
      .mockRejectedValue(
        new AmazonBackendError(FRASE_LIMITE, 400, CODIGO_ERRO_PRECO_AMAZON.SELECAO_EXCEDE_LIMITE),
      );

    const linhas = [
      ...(await amazonPriceProvider.enviarPreco(input(comEnvio(ok)))).rows,
      ...(await amazonPriceProvider.enviarPreco(input(comEnvio(recusa)))).rows,
      ...(await amazonPriceProvider.enviarPreco(input(null))).rows,
    ];

    expect(linhas).toHaveLength(6);
    expect(linhas.every((r) => r.preco === null && r.precoAnterior === null)).toBe(true);
  });

  it('the other results stay themselves; a produto without a send is pulado under its own id', async () => {
    const enviarPrecos = vi.fn<EnviarPrecos>().mockResolvedValue(
      resposta({
        listings: [
          listing({ sku: 'A', resultado: RESULTADO_ENVIO_ESTOQUE_MANUAL_AMAZON.pulado }),
          listing({ sku: 'B', resultado: RESULTADO_ENVIO_ESTOQUE_MANUAL_AMAZON.falha }),
          listing({ sku: 'C', resultado: RESULTADO_ENVIO_ESTOQUE_MANUAL_AMAZON.naoTentado }),
        ],
        produtosSemEnvio: [
          { produtoId: 'sem-1', produtoNome: null, mensagem: 'Sem anúncio vinculado.' },
        ],
      }),
    );

    const res = await amazonPriceProvider.enviarPreco(
      input(comEnvio(enviarPrecos), {
        produtoIds: ['ancora-1', 'sem-1'],
        nomePorProdutoId: new Map([
          ['ancora-1', 'Camiseta'],
          ['sem-1', 'Boné'],
        ]),
      }),
    );

    expect(res.rows.map((r) => [r.produtoId, r.anuncioId, r.outcome, r.produtoNome])).toEqual([
      ['ancora-1', 'A', 'pulado', 'Camiseta'],
      ['ancora-1', 'B', 'falha', 'Camiseta'],
      ['ancora-1', 'C', 'nao-tentado', 'Camiseta'],
      ['sem-1', null, 'pulado', 'Boné'],
    ]);
  });

  it("NEAR MISS — an anchor reached through a selected CHILD keeps the backend's name or null, never the child's", async () => {
    const enviarPrecos = vi.fn<EnviarPrecos>().mockResolvedValue(
      resposta({
        listings: [
          listing({ produtoId: 'ancora-9', produtoNome: null, sku: 'X' }),
          listing({ produtoId: 'ancora-8', produtoNome: 'Calça', sku: 'Y' }),
        ],
      }),
    );

    const res = await amazonPriceProvider.enviarPreco(
      input(comEnvio(enviarPrecos), {
        produtoIds: ['filho-9', 'filho-8'],
        nomePorProdutoId: new Map([
          ['filho-9', 'Camiseta Azul P'],
          ['filho-8', 'Calça Preta 42'],
        ]),
      }),
    );

    expect(res.rows.map((r) => [r.produtoId, r.produtoNome])).toEqual([
      ['ancora-9', null],
      ['ancora-8', 'Calça'],
    ]);
  });
});

describe('amazonPriceProvider — a refusal of the whole request', () => {
  it("⭐ the limit (400 SELECAO_EXCEDE_LIMITE) ⇒ nao-tentado for every requested id, the backend's sentence", async () => {
    const enviarPrecos = vi
      .fn<EnviarPrecos>()
      .mockRejectedValue(
        new AmazonBackendError(FRASE_LIMITE, 400, CODIGO_ERRO_PRECO_AMAZON.SELECAO_EXCEDE_LIMITE),
      );

    const res = await amazonPriceProvider.enviarPreco(
      input(comEnvio(enviarPrecos), {
        produtoIds: ['a', 'b'],
        nomePorProdutoId: new Map([
          ['a', 'Camiseta'],
          ['b', 'Boné'],
        ]),
      }),
    );

    expect(resumo(res.rows)).toEqual([
      ['a', 'nao-tentado', CODIGO_ERRO_PRECO_AMAZON.SELECAO_EXCEDE_LIMITE, FRASE_LIMITE],
      ['b', 'nao-tentado', CODIGO_ERRO_PRECO_AMAZON.SELECAO_EXCEDE_LIMITE, FRASE_LIMITE],
    ]);
    // A whole-request row still names the produto, the conta and its own key.
    expect(identidade(res.rows)).toEqual([
      ['Camiseta', 'conta-amz-1', 'Amazon BR', 'a:conta-amz-1:-', null, null, null],
      ['Boné', 'conta-amz-1', 'Amazon BR', 'b:conta-amz-1:-', null, null, null],
    ]);
    expect(res.pausadoAte).toBeNull();
  });

  it('60 ids refused whole ⇒ 60 nao-tentado rows, still ONE call', async () => {
    const enviarPrecos = vi
      .fn<EnviarPrecos>()
      .mockRejectedValue(
        new AmazonBackendError(FRASE_LIMITE, 400, CODIGO_ERRO_PRECO_AMAZON.SELECAO_EXCEDE_LIMITE),
      );

    const res = await amazonPriceProvider.enviarPreco(
      input(comEnvio(enviarPrecos), { produtoIds: ids(60) }),
    );

    expect(enviarPrecos).toHaveBeenCalledTimes(1);
    expect(res.rows).toHaveLength(60);
    expect(res.rows.every((r) => r.outcome === 'nao-tentado')).toBe(true);
  });

  it.each([
    CODIGO_ERRO_PRECO_AMAZON.CONTA_SEM_TABELA_NORMAL,
    CODIGO_ERRO_PRECO_AMAZON.CONTA_NAO_ENCONTRADA,
    CODIGO_ERRO_PRECO_AMAZON.CORPO_INVALIDO,
    CODIGO_ERRO_PRECO_AMAZON.EXECUCAO_EM_CURSO,
    CODIGO_ERRO_PRECO_AMAZON.ENFILEIRAMENTO_FALHOU,
  ])("NEAR MISS — %s ⇒ falha with the backend's sentence, no suffix", async (codigo) => {
    const frase = 'Frase do backend.';
    const enviarPrecos = vi
      .fn<EnviarPrecos>()
      .mockRejectedValue(new AmazonBackendError(frase, 400, codigo));

    const res = await amazonPriceProvider.enviarPreco(input(comEnvio(enviarPrecos)));

    expect(resumo(res.rows)).toEqual([['ancora-1', 'falha', codigo, frase]]);
  });

  it("⭐ the read switch (503 CHAMADAS_DESLIGADAS) ⇒ nao-tentado with the ROUTE's sentence", async () => {
    const enviarPrecos = vi
      .fn<EnviarPrecos>()
      .mockRejectedValue(
        new AmazonBackendError(FRASE_DESLIGADA, 503, CODIGO_ERRO_AMAZON.CHAMADAS_DESLIGADAS),
      );

    const res = await amazonPriceProvider.enviarPreco(input(comEnvio(enviarPrecos)));

    expect(resumo(res.rows)).toEqual([
      ['ancora-1', 'nao-tentado', CODIGO_ERRO_AMAZON.CHAMADAS_DESLIGADAS, FRASE_DESLIGADA],
    ]);
    // NEAR MISS: never the conta panel's sentence.
    expect(res.rows[0]!.mensagem).not.toBe(
      MENSAGENS_CODIGO_ERRO_AMAZON[CODIGO_ERRO_AMAZON.CHAMADAS_DESLIGADAS],
    );
    expect(res.rows[0]!.mensagem).not.toContain('nem salvo');
  });
});

describe('amazonPriceProvider — an outcome nobody can confirm', () => {
  it('⭐ a codeless 500 ⇒ falha with the status copy + the PRICE suffix', async () => {
    const enviarPrecos = vi
      .fn<EnviarPrecos>()
      .mockRejectedValue(new AmazonBackendError(mensagemHttpAmazon(500), 500, null));

    const res = await amazonPriceProvider.enviarPreco(input(comEnvio(enviarPrecos)));

    expect(resumo(res.rows)).toEqual([
      [
        'ancora-1',
        'falha',
        'erro-http',
        `O backend da Amazon falhou (HTTP 500).${SUFIXO_RESULTADO_INCERTO_PRECO_AMAZON}`,
      ],
    ]);
    expect(enviarPrecos).toHaveBeenCalledTimes(1);
  });

  it.each([400, 501])('NEAR MISS — a codeless %i ⇒ falha with NO suffix', async (status) => {
    const enviarPrecos = vi
      .fn<EnviarPrecos>()
      .mockRejectedValue(new AmazonBackendError(mensagemHttpAmazon(status), status, null));

    const res = await amazonPriceProvider.enviarPreco(input(comEnvio(enviarPrecos)));

    expect(resumo(res.rows)).toEqual([
      ['ancora-1', 'falha', 'erro-http', mensagemHttpEnvioManualAmazon(status)],
    ]);
  });

  it.each([
    ['an unreadable 2xx', () => new AmazonRespostaInvalidaError('Frase do cliente.', 200, [])],
    ['a codeless 500', () => new AmazonBackendError(mensagemHttpAmazon(500), 500, null)],
    ['a codeless 502', () => new AmazonBackendError(mensagemHttpAmazon(502), 502, null)],
    ['a codeless 503', () => new AmazonBackendError(mensagemHttpAmazon(503), 503, null)],
    ['a codeless 504', () => new AmazonBackendError(mensagemHttpAmazon(504), 504, null)],
    ['our deadline', () => new AmazonTempoEsgotadoError()],
    ['the network', () => new AmazonRedeError()],
  ])(
    '⭐ %s: the WHOLE row the operator reads ends in the price suffix and never invites a re-send',
    async (_n, erro) => {
      const enviarPrecos = vi.fn<EnviarPrecos>().mockRejectedValue(erro());

      const res = await amazonPriceProvider.enviarPreco(input(comEnvio(enviarPrecos)));

      expect(res.rows).toHaveLength(1);
      const { outcome, mensagem } = res.rows[0]!;
      expect(outcome).toBe('falha');
      expect(mensagem.endsWith(SUFIXO_RESULTADO_INCERTO_PRECO_AMAZON)).toBe(true);
      // NEAR MISS: never the stock suffix.
      expect(mensagem).not.toContain(SUFIXO_RESULTADO_INCERTO_ESTOQUE_AMAZON);
      expect(mensagem).not.toMatch(CONVITE_A_REPETIR);
    },
  );

  it('our deadline ⇒ falha tempo-esgotado + the suffix; NEAR MISS: the network ⇒ rede + the suffix', async () => {
    const porTempo = vi.fn<EnviarPrecos>().mockRejectedValue(new AmazonTempoEsgotadoError());
    const porRede = vi.fn<EnviarPrecos>().mockRejectedValue(new AmazonRedeError());

    const tempo = await amazonPriceProvider.enviarPreco(input(comEnvio(porTempo)));
    const rede = await amazonPriceProvider.enviarPreco(input(comEnvio(porRede)));

    expect(resumo(tempo.rows)).toEqual([
      [
        'ancora-1',
        'falha',
        'tempo-esgotado',
        `O backend da Amazon não respondeu a tempo.${SUFIXO_RESULTADO_INCERTO_PRECO_AMAZON}`,
      ],
    ]);
    expect(resumo(rede.rows)).toEqual([
      [
        'ancora-1',
        'falha',
        'rede',
        `Falha de rede ao contatar o backend da Amazon.${SUFIXO_RESULTADO_INCERTO_PRECO_AMAZON}`,
      ],
    ]);
    // Never retried.
    expect(porTempo).toHaveBeenCalledTimes(1);
    expect(porRede).toHaveBeenCalledTimes(1);
  });
});

describe('amazonPriceProvider — cancel, the unknown, no client', () => {
  it('Cancelar (aborted signal + the DOMException) ⇒ no rows', async () => {
    const controle = new AbortController();
    controle.abort();
    const enviarPrecos = vi
      .fn<EnviarPrecos>()
      .mockRejectedValue(new DOMException('The operation was aborted.', 'AbortError'));

    const res = await amazonPriceProvider.enviarPreco(
      input(comEnvio(enviarPrecos), { signal: controle.signal }),
    );

    expect(res).toEqual({ rows: [], pausadoAte: null });
  });

  it('Cancelar (aborted signal + an AmazonRedeError) ⇒ no rows', async () => {
    const controle = new AbortController();
    controle.abort();
    const enviarPrecos = vi.fn<EnviarPrecos>().mockRejectedValue(new AmazonRedeError());

    const res = await amazonPriceProvider.enviarPreco(
      input(comEnvio(enviarPrecos), { signal: controle.signal }),
    );

    expect(res).toEqual({ rows: [], pausadoAte: null });
  });

  it('NEAR MISS — the same DOMException while nobody cancelled is rethrown', async () => {
    const aborto = new DOMException('The operation was aborted.', 'AbortError');
    const enviarPrecos = vi.fn<EnviarPrecos>().mockRejectedValue(aborto);

    await expect(amazonPriceProvider.enviarPreco(input(comEnvio(enviarPrecos)))).rejects.toBe(
      aborto,
    );
  });

  it('NEAR MISS — an AmazonRedeError while nobody cancelled is a rede row, not a cancel', async () => {
    const enviarPrecos = vi.fn<EnviarPrecos>().mockRejectedValue(new AmazonRedeError());

    const res = await amazonPriceProvider.enviarPreco(input(comEnvio(enviarPrecos)));

    expect(res.rows.map((r) => [r.outcome, r.motivo])).toEqual([['falha', 'rede']]);
  });

  it('NEAR MISS — a bare TypeError (a bug, not a transport class) is rethrown', async () => {
    const bug = new TypeError("Cannot read properties of undefined (reading 'listings')");
    const enviarPrecos = vi.fn<EnviarPrecos>().mockRejectedValue(bug);

    await expect(amazonPriceProvider.enviarPreco(input(comEnvio(enviarPrecos)))).rejects.toBe(bug);
  });

  it('no client ⇒ one falha / sem-cliente row per requested id, the unavailable-backend copy', async () => {
    const res = await amazonPriceProvider.enviarPreco(
      input(null, {
        produtoIds: ['a', 'b', 'a'],
        nomePorProdutoId: new Map([['a', 'Camiseta']]),
      }),
    );

    expect(resumo(res.rows)).toEqual([
      ['a', 'falha', 'sem-cliente', MENSAGEM_SEM_CLIENTE_AMAZON],
      ['b', 'falha', 'sem-cliente', MENSAGEM_SEM_CLIENTE_AMAZON],
    ]);
    expect(identidade(res.rows)).toEqual([
      ['Camiseta', 'conta-amz-1', 'Amazon BR', 'a:conta-amz-1:-', null, null, null],
      [null, 'conta-amz-1', 'Amazon BR', 'b:conta-amz-1:-', null, null, null],
    ]);
    expect(res.pausadoAte).toBeNull();
    // NEAR MISS: the Shopee provider's logged-out sentence would be false here.
    expect(res.rows[0]!.mensagem).not.toBe('Você não está logado.');
  });
});

describe('amazonPriceProvider — over the real client (injected fetch)', () => {
  function clienteReal(responder: () => Response) {
    const fetchImpl = vi.fn(async (_url: RequestInfo | URL, _init?: RequestInit) => responder());
    return {
      client: criarClienteAmazon('https://amazon.backend.invalid', async () => 't', fetchImpl),
      fetchImpl,
    };
  }

  it('⭐ the WIRE body is exactly {integracaoId, produtoIds, baixarPreco} — incluirNaoPublicados never travels', async () => {
    const { client, fetchImpl } = clienteReal(
      () =>
        new Response(JSON.stringify(resposta({ listings: [listing()] })), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        }),
    );

    const res = await amazonPriceProvider.enviarPreco(
      input(client, { baixarPreco: false, incluirNaoPublicados: false }),
    );

    expect(fetchImpl).toHaveBeenCalledTimes(1);
    const init = fetchImpl.mock.calls[0]![1];
    expect(JSON.parse(String(init?.body))).toStrictEqual({
      integracaoId: 'conta-amz-1',
      produtoIds: ['ancora-1'],
      baixarPreco: false,
    });
    expect(res.rows.map((r) => [r.outcome, r.preco, r.precoAnterior])).toEqual([
      ['enfileirado', null, null],
    ]);
  });

  it('the 400 limit envelope ⇒ nao-tentado rows with the backend sentence, ONE fetch', async () => {
    const { client, fetchImpl } = clienteReal(
      () =>
        new Response(
          JSON.stringify({
            error: FRASE_LIMITE,
            code: CODIGO_ERRO_PRECO_AMAZON.SELECAO_EXCEDE_LIMITE,
            detalhes: {
              limite: 30,
              unidade: UNIDADE_LIMITE_ENVIO_ESTOQUE_MANUAL_AMAZON.anuncios,
              encontrados: 42,
            },
          }),
          { status: 400, headers: { 'content-type': 'application/json' } },
        ),
    );

    const res = await amazonPriceProvider.enviarPreco(
      input(client, { produtoIds: ['a', 'b', 'c'] }),
    );

    expect(fetchImpl).toHaveBeenCalledTimes(1);
    expect(resumo(res.rows)).toEqual(
      ['a', 'b', 'c'].map((id) => [
        id,
        'nao-tentado',
        CODIGO_ERRO_PRECO_AMAZON.SELECAO_EXCEDE_LIMITE,
        FRASE_LIMITE,
      ]),
    );
  });

  it('a codeless 503 ⇒ falha + the price suffix, ONE fetch (no retry)', async () => {
    const { client, fetchImpl } = clienteReal(() => new Response('', { status: 503 }));

    const res = await amazonPriceProvider.enviarPreco(input(client));

    expect(fetchImpl).toHaveBeenCalledTimes(1);
    expect(res.rows[0]!.mensagem).toBe(
      `O backend da Amazon falhou (HTTP 503).${SUFIXO_RESULTADO_INCERTO_PRECO_AMAZON}`,
    );
  });

  it('⭐ Cancelar through the REAL client (its rethrown abort) ⇒ no rows, ONE fetch', async () => {
    const fetchImpl = vi.fn(
      (_input: RequestInfo | URL, init?: RequestInit) =>
        new Promise<Response>((_resolve, reject) => {
          const sinal = init?.signal;
          if (!sinal) return;
          sinal.addEventListener('abort', () => reject(sinal.reason), { once: true });
        }),
    );
    const client = criarClienteAmazon('https://amazon.backend.invalid', async () => 't', fetchImpl);
    const controle = new AbortController();

    const pendente = amazonPriceProvider.enviarPreco(input(client, { signal: controle.signal }));
    await vi.waitFor(() => expect(fetchImpl).toHaveBeenCalledTimes(1));
    // An explicit same-realm reason: under jsdom the DEFAULT reason comes from
    // another realm's DOMException, which no `instanceof` here can match.
    controle.abort(new DOMException('Cancelado pelo operador.', 'AbortError'));

    expect(await pendente).toEqual({ rows: [], pausadoAte: null });
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });
});
