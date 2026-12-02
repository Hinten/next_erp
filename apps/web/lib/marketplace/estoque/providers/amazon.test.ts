import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  CODIGO_ERRO_AMAZON,
  CODIGO_ERRO_ESTOQUE_AMAZON,
  INTEGRACAO_TIPO,
  MAX_PRODUTOS_ENVIO_ESTOQUE_MANUAL_AMAZON,
  RESULTADO_ENVIO_ESTOQUE_MANUAL_AMAZON,
  UNIDADE_LIMITE_ENVIO_ESTOQUE_MANUAL_AMAZON,
  type EnvioEstoqueManualAmazon,
} from '@delfrance/schemas';

import type { AmazonClient } from '@/lib/amazon/client';
import { amazonClientFalso } from '@/lib/testing/amazonClientFalso';

import type { StockPushInput, StockPushRow } from '../types';

/**
 * The Amazon stock provider (master plan step 12). Pinned, each with its near
 * miss:
 *  - ONE call per conta with the whole selection (60 ids ⇒ one call), the body
 *    the conta and the ids only — never `reenviarComErro`;
 *  - the route's `enviado` is `enfileirado`, never `enviado`; rows name the
 *    ANCHOR per SKU, and an anchor reached through a child never borrows the
 *    child's name;
 *  - the limit refusal is `nao-tentado` with the backend's sentence; every
 *    other stock code is `falha`; the read switch is `nao-tentado` with the
 *    route's sentence, never the conta panel's;
 *  - an outcome nobody can confirm carries the suffix, and no part of that row
 *    invites a re-send; a codeless 4xx or 501 carries no suffix;
 *  - a cancel is no rows (also through the real client's rethrown abort), the
 *    real client's deadline is one `tempo-esgotado` row; anything unknown is
 *    rethrown; no client is one `sem-cliente` row per produto, still named.
 *
 * ⚠️ No request leaves this file: the client is either the fake (every method
 * rejects unless supplied) or the real one over an injected fetch and an
 * `.invalid` host. Global `fetch` throws if anything reaches it.
 */

vi.mock('@/lib/auth/useAuth', () => ({ useAuth: () => ({ user: null }) }));

const { PRAZO_ENVIO_MANUAL_AMAZON_MS, criarClienteAmazon } = await import('@/lib/amazon/client');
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
const {
  DESFECHO_DO_CODIGO_ESTOQUE_AMAZON,
  SUFIXO_RESULTADO_INCERTO_ESTOQUE_AMAZON,
  amazonStockProvider,
} = await import('./amazon');

type EnviarEstoque = AmazonClient['enviarEstoque'];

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

function input(client: AmazonClient | null, over: Partial<StockPushInput> = {}): StockPushInput {
  return {
    integracao: { id: 'conta-amz-1', nome: 'Amazon BR', tipo: INTEGRACAO_TIPO.amazon, ativo: true },
    produtoIds: ['ancora-1'],
    nomePorProdutoId: new Map([['ancora-1', 'Camiseta']]),
    reenviarComErro: false,
    deps: { mercadoLivre: null, shopee: null, lojaIntegrada: null, amazon: client },
    ...over,
  };
}

const comEnvio = (enviarEstoque: EnviarEstoque) => amazonClientFalso({ enviarEstoque });

const resposta = (over: Partial<EnvioEstoqueManualAmazon> = {}): EnvioEstoqueManualAmazon => ({
  listings: [],
  produtosSemEnvio: [],
  pausadoAte: null,
  ...over,
});

type Listing = EnvioEstoqueManualAmazon['listings'][number];

const listing = (over: Partial<Listing> = {}): Listing => ({
  produtoId: 'ancora-1',
  produtoNome: 'Camiseta',
  sku: 'SKU-AZUL-P',
  resultado: RESULTADO_ENVIO_ESTOQUE_MANUAL_AMAZON.enviado,
  mensagem: 'Na fila: a tarefa compara a quantidade com a da Amazon e envia só a diferença.',
  ...over,
});

const FRASE_LIMITE =
  'Os produtos selecionados têm 42 anúncios nesta conta da Amazon, e o envio manual aceita no ' +
  'máximo 30: nada foi enfileirado. Selecione menos produtos; a sincronização automática e a ' +
  'reconciliação diária enviam o restante.';

const FRASE_DESLIGADA =
  'As chamadas à Amazon estão desligadas neste backend (até a migração, ou por configuração); ' +
  'nada foi enfileirado.';

const ids = (n: number) => Array.from({ length: n }, (_, i) => `p${String(i)}`);

/** Every `rows` entry as `[produtoId, outcome, motivo, mensagem]`. */
const resumo = (
  rows: readonly { produtoId: string; outcome: string; motivo: string | null; mensagem: string }[],
) => rows.map((r) => [r.produtoId, r.outcome, r.motivo, r.mensagem]);

/**
 * What {@link resumo} leaves out, per row:
 * `[produtoNome, integracaoId, integracaoNome, key, anuncioId, quantidade]`.
 */
const identidade = (rows: readonly StockPushRow[]) =>
  rows.map((r) => [
    r.produtoNome,
    r.integracaoId,
    r.integracaoNome,
    r.key,
    r.anuncioId,
    r.quantidade,
  ]);

describe('amazonStockProvider — the registration and the tables', () => {
  it('claims the Amazon tipo only', () => {
    expect(amazonStockProvider.tipos).toEqual([INTEGRACAO_TIPO.amazon]);
  });

  it('DESFECHO_DO_CODIGO_ESTOQUE_AMAZON — transcribed literally: only the limit is nao-tentado', () => {
    expect(DESFECHO_DO_CODIGO_ESTOQUE_AMAZON).toStrictEqual({
      AMAZON_ESTOQUE_CORPO_INVALIDO: 'falha',
      AMAZON_ESTOQUE_SELECAO_EXCEDE_LIMITE: 'nao-tentado',
      AMAZON_ESTOQUE_CONTA_NAO_ENCONTRADA: 'falha',
      AMAZON_ESTOQUE_CONTA_SEM_DEPOSITO: 'falha',
    });
    // Total over the contract: no code missing, none invented.
    expect(Object.keys(DESFECHO_DO_CODIGO_ESTOQUE_AMAZON).sort()).toEqual(
      Object.values(CODIGO_ERRO_ESTOQUE_AMAZON).sort(),
    );
  });

  it('the suffix says the outcome is unknown and what corrects it — NEVER that a re-send is safe', () => {
    expect(SUFIXO_RESULTADO_INCERTO_ESTOQUE_AMAZON).toBe(
      ' Não foi possível confirmar se o estoque foi enfileirado. A sincronização automática e a ' +
        'reconciliação diária corrigem o estoque na Amazon; um novo envio enfileira de novo todos ' +
        'os anúncios da seleção.',
    );
    expect(SUFIXO_RESULTADO_INCERTO_ESTOQUE_AMAZON).not.toMatch(
      /seguro|tente novamente|tente de novo|repita/i,
    );
    expect(SUFIXO_RESULTADO_INCERTO_ESTOQUE_AMAZON.startsWith(' ')).toBe(true);
  });
});

describe('amazonStockProvider — the request', () => {
  it('forwards exactly the conta, the selection and the signal — never reenviarComErro', async () => {
    const enviarEstoque = vi.fn<EnviarEstoque>().mockResolvedValue(resposta());
    const controle = new AbortController();

    await amazonStockProvider.enviarEstoque(
      input(comEnvio(enviarEstoque), {
        produtoIds: ['ancora-1', 'filho-2'],
        reenviarComErro: true,
        signal: controle.signal,
      }),
    );

    expect(enviarEstoque).toHaveBeenCalledTimes(1);
    expect(enviarEstoque.mock.calls[0]![0]).toStrictEqual({
      integracaoId: 'conta-amz-1',
      produtoIds: ['ancora-1', 'filho-2'],
      signal: controle.signal,
    });
  });

  it('NEAR MISS — no caller signal ⇒ no `signal` key at all', async () => {
    const enviarEstoque = vi.fn<EnviarEstoque>().mockResolvedValue(resposta());

    await amazonStockProvider.enviarEstoque(input(comEnvio(enviarEstoque)));

    expect(enviarEstoque.mock.calls[0]![0]).toStrictEqual({
      integracaoId: 'conta-amz-1',
      produtoIds: ['ancora-1'],
    });
  });

  it('⭐ 60 ids ⇒ ONE call carrying all 60 — never sliced (the route refuses or takes it whole)', async () => {
    const enviarEstoque = vi.fn<EnviarEstoque>().mockResolvedValue(resposta());

    await amazonStockProvider.enviarEstoque(
      input(comEnvio(enviarEstoque), { produtoIds: ids(60) }),
    );

    expect(enviarEstoque).toHaveBeenCalledTimes(1);
    expect(enviarEstoque.mock.calls[0]![0].produtoIds).toEqual(ids(60));
  });

  it('a repeated id is sent once, in selection order', async () => {
    const enviarEstoque = vi.fn<EnviarEstoque>().mockResolvedValue(resposta());

    await amazonStockProvider.enviarEstoque(
      input(comEnvio(enviarEstoque), { produtoIds: ['b', 'a', 'b'] }),
    );

    expect(enviarEstoque.mock.calls[0]![0].produtoIds).toEqual(['b', 'a']);
  });

  // The /produtos cap itself is guarded by `limitesSelecaoAmazon.test.ts`, next
  // to the produtos actions; this only pins the provider at the route's cap.
  it(`the route's produto cap (${String(MAX_PRODUTOS_ENVIO_ESTOQUE_MANUAL_AMAZON)}) is still ONE call`, async () => {
    const enviarEstoque = vi.fn<EnviarEstoque>().mockResolvedValue(resposta());

    await amazonStockProvider.enviarEstoque(
      input(comEnvio(enviarEstoque), { produtoIds: ids(MAX_PRODUTOS_ENVIO_ESTOQUE_MANUAL_AMAZON) }),
    );

    expect(enviarEstoque).toHaveBeenCalledTimes(1);
  });
});

describe('amazonStockProvider — the answer', () => {
  it('⭐ an `enviado` listing is ENFILEIRADO — never enviado — one row per (anchor, SKU)', async () => {
    const enviarEstoque = vi.fn<EnviarEstoque>().mockResolvedValue(
      resposta({
        listings: [listing(), listing({ sku: 'SKU-AZUL-M' })],
      }),
    );

    const res = await amazonStockProvider.enviarEstoque(input(comEnvio(enviarEstoque)));

    expect(res.pausadoAte).toBeNull();
    expect(res.rows.map((r) => [r.produtoId, r.anuncioId, r.outcome, r.key])).toEqual([
      ['ancora-1', 'SKU-AZUL-P', 'enfileirado', 'ancora-1:conta-amz-1:SKU-AZUL-P'],
      ['ancora-1', 'SKU-AZUL-M', 'enfileirado', 'ancora-1:conta-amz-1:SKU-AZUL-M'],
    ]);
    expect(res.rows.every((r) => r.outcome !== 'enviado')).toBe(true);
    expect(res.rows[0]).toMatchObject({
      produtoNome: 'Camiseta',
      integracaoId: 'conta-amz-1',
      integracaoNome: 'Amazon BR',
      linkDocId: null,
      motivo: null,
      quantidade: null,
      mensagem: 'Na fila: a tarefa compara a quantidade com a da Amazon e envia só a diferença.',
    });
    expect(fetchGlobal).not.toHaveBeenCalled();
  });

  it('the other results stay themselves; a produto without a send is pulado under its own id', async () => {
    const enviarEstoque = vi.fn<EnviarEstoque>().mockResolvedValue(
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

    const res = await amazonStockProvider.enviarEstoque(
      input(comEnvio(enviarEstoque), {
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

  it('a repeated (anchor, SKU) pair still gets distinct keys', async () => {
    const enviarEstoque = vi
      .fn<EnviarEstoque>()
      .mockResolvedValue(resposta({ listings: [listing(), listing()] }));

    const res = await amazonStockProvider.enviarEstoque(input(comEnvio(enviarEstoque)));

    expect(res.rows.map((r) => r.key)).toEqual([
      'ancora-1:conta-amz-1:SKU-AZUL-P',
      'ancora-1:conta-amz-1:SKU-AZUL-P#1',
    ]);
  });

  it("⭐ NEAR MISS — an anchor reached through a selected CHILD keeps the backend's name or null, never the child's", async () => {
    const enviarEstoque = vi.fn<EnviarEstoque>().mockResolvedValue(
      resposta({
        listings: [
          listing({ produtoId: 'ancora-9', produtoNome: null, sku: 'X' }),
          listing({ produtoId: 'ancora-8', produtoNome: 'Calça', sku: 'Y' }),
        ],
      }),
    );

    const res = await amazonStockProvider.enviarEstoque(
      input(comEnvio(enviarEstoque), {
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

  it("a SELECTED anchor with a blank backend name gets the selection's name", async () => {
    const enviarEstoque = vi
      .fn<EnviarEstoque>()
      .mockResolvedValue(resposta({ listings: [listing({ produtoNome: null })] }));

    const res = await amazonStockProvider.enviarEstoque(input(comEnvio(enviarEstoque)));

    expect(res.rows[0]!.produtoNome).toBe('Camiseta');
  });
});

describe('amazonStockProvider — a refusal of the whole request', () => {
  it("⭐ the limit (400 SELECAO_EXCEDE_LIMITE) ⇒ nao-tentado for every requested id, the backend's sentence", async () => {
    const enviarEstoque = vi
      .fn<EnviarEstoque>()
      .mockRejectedValue(
        new AmazonBackendError(FRASE_LIMITE, 400, CODIGO_ERRO_ESTOQUE_AMAZON.SELECAO_EXCEDE_LIMITE),
      );

    const res = await amazonStockProvider.enviarEstoque(
      input(comEnvio(enviarEstoque), {
        produtoIds: ['a', 'b'],
        nomePorProdutoId: new Map([
          ['a', 'Camiseta'],
          ['b', 'Boné'],
        ]),
      }),
    );

    expect(resumo(res.rows)).toEqual([
      ['a', 'nao-tentado', CODIGO_ERRO_ESTOQUE_AMAZON.SELECAO_EXCEDE_LIMITE, FRASE_LIMITE],
      ['b', 'nao-tentado', CODIGO_ERRO_ESTOQUE_AMAZON.SELECAO_EXCEDE_LIMITE, FRASE_LIMITE],
    ]);
    // A whole-request row still names the produto, the conta and its own key.
    expect(identidade(res.rows)).toEqual([
      ['Camiseta', 'conta-amz-1', 'Amazon BR', 'a:conta-amz-1:-', null, null],
      ['Boné', 'conta-amz-1', 'Amazon BR', 'b:conta-amz-1:-', null, null],
    ]);
    expect(res.pausadoAte).toBeNull();
  });

  it('60 ids refused whole ⇒ 60 nao-tentado rows, still ONE call', async () => {
    const enviarEstoque = vi
      .fn<EnviarEstoque>()
      .mockRejectedValue(
        new AmazonBackendError(FRASE_LIMITE, 400, CODIGO_ERRO_ESTOQUE_AMAZON.SELECAO_EXCEDE_LIMITE),
      );

    const res = await amazonStockProvider.enviarEstoque(
      input(comEnvio(enviarEstoque), { produtoIds: ids(60) }),
    );

    expect(enviarEstoque).toHaveBeenCalledTimes(1);
    expect(res.rows).toHaveLength(60);
    expect(res.rows.every((r) => r.outcome === 'nao-tentado')).toBe(true);
  });

  it.each([
    CODIGO_ERRO_ESTOQUE_AMAZON.CONTA_SEM_DEPOSITO,
    CODIGO_ERRO_ESTOQUE_AMAZON.CONTA_NAO_ENCONTRADA,
    CODIGO_ERRO_ESTOQUE_AMAZON.CORPO_INVALIDO,
  ])("NEAR MISS — %s ⇒ falha with the backend's sentence, no suffix", async (codigo) => {
    const frase = 'Frase do backend; nada foi enfileirado.';
    const enviarEstoque = vi
      .fn<EnviarEstoque>()
      .mockRejectedValue(new AmazonBackendError(frase, 400, codigo));

    const res = await amazonStockProvider.enviarEstoque(input(comEnvio(enviarEstoque)));

    expect(resumo(res.rows)).toEqual([['ancora-1', 'falha', codigo, frase]]);
  });

  it("⭐ the read switch (503 CHAMADAS_DESLIGADAS) ⇒ nao-tentado with the ROUTE's sentence", async () => {
    const enviarEstoque = vi
      .fn<EnviarEstoque>()
      .mockRejectedValue(
        new AmazonBackendError(FRASE_DESLIGADA, 503, CODIGO_ERRO_AMAZON.CHAMADAS_DESLIGADAS),
      );

    const res = await amazonStockProvider.enviarEstoque(input(comEnvio(enviarEstoque)));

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

describe('amazonStockProvider — an outcome nobody can confirm', () => {
  it('⭐ a codeless 500 ⇒ falha with the status copy + the suffix', async () => {
    const enviarEstoque = vi
      .fn<EnviarEstoque>()
      .mockRejectedValue(new AmazonBackendError(mensagemHttpAmazon(500), 500, null));

    const res = await amazonStockProvider.enviarEstoque(input(comEnvio(enviarEstoque)));

    expect(resumo(res.rows)).toEqual([
      [
        'ancora-1',
        'falha',
        'erro-http',
        `O backend da Amazon falhou (HTTP 500).${SUFIXO_RESULTADO_INCERTO_ESTOQUE_AMAZON}`,
      ],
    ]);
    expect(enviarEstoque).toHaveBeenCalledTimes(1);
  });

  it.each([400, 501])('NEAR MISS — a codeless %i ⇒ falha with NO suffix', async (status) => {
    const enviarEstoque = vi
      .fn<EnviarEstoque>()
      .mockRejectedValue(new AmazonBackendError(mensagemHttpAmazon(status), status, null));

    const res = await amazonStockProvider.enviarEstoque(input(comEnvio(enviarEstoque)));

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
    '⭐ %s: the WHOLE row the operator reads ends in the suffix and never invites a re-send',
    async (_n, erro) => {
      const enviarEstoque = vi.fn<EnviarEstoque>().mockRejectedValue(erro());

      const res = await amazonStockProvider.enviarEstoque(input(comEnvio(enviarEstoque)));

      expect(res.rows).toHaveLength(1);
      const { outcome, mensagem } = res.rows[0]!;
      expect(outcome).toBe('falha');
      expect(mensagem.endsWith(SUFIXO_RESULTADO_INCERTO_ESTOQUE_AMAZON)).toBe(true);
      expect(mensagem).not.toMatch(/tente novamente|tente de novo|seguro|repita/i);
    },
  );

  it('an unreadable 2xx ⇒ falha resposta-invalida + the suffix', async () => {
    const enviarEstoque = vi
      .fn<EnviarEstoque>()
      .mockRejectedValue(new AmazonRespostaInvalidaError('Frase do cliente.', 200, ['listings']));

    const res = await amazonStockProvider.enviarEstoque(input(comEnvio(enviarEstoque)));

    expect(resumo(res.rows)).toEqual([
      [
        'ancora-1',
        'falha',
        'resposta-invalida',
        `Frase do cliente.${SUFIXO_RESULTADO_INCERTO_ESTOQUE_AMAZON}`,
      ],
    ]);
  });

  it('our deadline ⇒ falha tempo-esgotado + the suffix; NEAR MISS: the network ⇒ rede + the suffix', async () => {
    const porTempo = vi.fn<EnviarEstoque>().mockRejectedValue(new AmazonTempoEsgotadoError());
    const porRede = vi.fn<EnviarEstoque>().mockRejectedValue(new AmazonRedeError());

    const tempo = await amazonStockProvider.enviarEstoque(input(comEnvio(porTempo)));
    const rede = await amazonStockProvider.enviarEstoque(input(comEnvio(porRede)));

    expect(resumo(tempo.rows)).toEqual([
      [
        'ancora-1',
        'falha',
        'tempo-esgotado',
        `O backend da Amazon não respondeu a tempo.${SUFIXO_RESULTADO_INCERTO_ESTOQUE_AMAZON}`,
      ],
    ]);
    expect(resumo(rede.rows)).toEqual([
      [
        'ancora-1',
        'falha',
        'rede',
        `Falha de rede ao contatar o backend da Amazon.${SUFIXO_RESULTADO_INCERTO_ESTOQUE_AMAZON}`,
      ],
    ]);
    // Never retried.
    expect(porTempo).toHaveBeenCalledTimes(1);
    expect(porRede).toHaveBeenCalledTimes(1);
  });
});

describe('amazonStockProvider — cancel, the unknown, no client', () => {
  it('Cancelar (aborted signal + the DOMException) ⇒ no rows', async () => {
    const controle = new AbortController();
    controle.abort();
    const enviarEstoque = vi
      .fn<EnviarEstoque>()
      .mockRejectedValue(new DOMException('The operation was aborted.', 'AbortError'));

    const res = await amazonStockProvider.enviarEstoque(
      input(comEnvio(enviarEstoque), { signal: controle.signal }),
    );

    expect(res).toEqual({ rows: [], pausadoAte: null });
  });

  it('Cancelar (aborted signal + an AmazonRedeError) ⇒ no rows', async () => {
    const controle = new AbortController();
    controle.abort();
    const enviarEstoque = vi.fn<EnviarEstoque>().mockRejectedValue(new AmazonRedeError());

    const res = await amazonStockProvider.enviarEstoque(
      input(comEnvio(enviarEstoque), { signal: controle.signal }),
    );

    expect(res).toEqual({ rows: [], pausadoAte: null });
  });

  it('NEAR MISS — the same DOMException while nobody cancelled is rethrown', async () => {
    const aborto = new DOMException('The operation was aborted.', 'AbortError');
    const enviarEstoque = vi.fn<EnviarEstoque>().mockRejectedValue(aborto);

    await expect(amazonStockProvider.enviarEstoque(input(comEnvio(enviarEstoque)))).rejects.toBe(
      aborto,
    );
  });

  it('NEAR MISS — a bare TypeError (a bug, not a transport class) is rethrown', async () => {
    const bug = new TypeError("Cannot read properties of undefined (reading 'listings')");
    const enviarEstoque = vi.fn<EnviarEstoque>().mockRejectedValue(bug);

    await expect(amazonStockProvider.enviarEstoque(input(comEnvio(enviarEstoque)))).rejects.toBe(
      bug,
    );
  });

  it('no client ⇒ one falha / sem-cliente row per requested id, the unavailable-backend copy', async () => {
    const res = await amazonStockProvider.enviarEstoque(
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
      ['Camiseta', 'conta-amz-1', 'Amazon BR', 'a:conta-amz-1:-', null, null],
      [null, 'conta-amz-1', 'Amazon BR', 'b:conta-amz-1:-', null, null],
    ]);
    expect(res.pausadoAte).toBeNull();
    // NEAR MISS: the Shopee provider's logged-out sentence would be false here.
    expect(res.rows[0]!.mensagem).not.toBe('Você não está logado.');
  });
});

describe('amazonStockProvider — over the real client (injected fetch)', () => {
  function clienteReal(responder: () => Response) {
    const fetchImpl = vi.fn(async () => responder());
    return {
      client: criarClienteAmazon('https://amazon.backend.invalid', async () => 't', fetchImpl),
      fetchImpl,
    };
  }

  it('the 400 limit envelope ⇒ nao-tentado rows with the backend sentence, ONE fetch', async () => {
    const { client, fetchImpl } = clienteReal(
      () =>
        new Response(
          JSON.stringify({
            error: FRASE_LIMITE,
            code: CODIGO_ERRO_ESTOQUE_AMAZON.SELECAO_EXCEDE_LIMITE,
            detalhes: {
              limite: 30,
              unidade: UNIDADE_LIMITE_ENVIO_ESTOQUE_MANUAL_AMAZON.anuncios,
              encontrados: 42,
            },
          }),
          { status: 400, headers: { 'content-type': 'application/json' } },
        ),
    );

    const res = await amazonStockProvider.enviarEstoque(
      input(client, { produtoIds: ['a', 'b', 'c'] }),
    );

    expect(fetchImpl).toHaveBeenCalledTimes(1);
    expect(resumo(res.rows)).toEqual(
      ['a', 'b', 'c'].map((id) => [
        id,
        'nao-tentado',
        CODIGO_ERRO_ESTOQUE_AMAZON.SELECAO_EXCEDE_LIMITE,
        FRASE_LIMITE,
      ]),
    );
  });

  it('a codeless 503 ⇒ falha + suffix, ONE fetch (no retry)', async () => {
    const { client, fetchImpl } = clienteReal(() => new Response('', { status: 503 }));

    const res = await amazonStockProvider.enviarEstoque(input(client));

    expect(fetchImpl).toHaveBeenCalledTimes(1);
    expect(res.rows[0]!.mensagem).toBe(
      `O backend da Amazon falhou (HTTP 503).${SUFIXO_RESULTADO_INCERTO_ESTOQUE_AMAZON}`,
    );
  });

  /** A fetch that never answers; it rejects with the signal's reason once that aborts. */
  function fetchQueSoAborta() {
    return vi.fn(
      (_input: RequestInfo | URL, init?: RequestInit) =>
        new Promise<Response>((_resolve, reject) => {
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

  it('⭐ Cancelar through the REAL client (its rethrown abort) ⇒ no rows, ONE fetch', async () => {
    const fetchImpl = fetchQueSoAborta();
    const client = criarClienteAmazon('https://amazon.backend.invalid', async () => 't', fetchImpl);
    const controle = new AbortController();

    const pendente = amazonStockProvider.enviarEstoque(input(client, { signal: controle.signal }));
    await vi.waitFor(() => expect(fetchImpl).toHaveBeenCalledTimes(1));
    // An explicit same-realm reason: under jsdom the DEFAULT reason comes from
    // another realm's DOMException, which no `instanceof` here can match.
    controle.abort(new DOMException('Cancelado pelo operador.', 'AbortError'));

    expect(await pendente).toEqual({ rows: [], pausadoAte: null });
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  describe('with fake timers', () => {
    beforeEach(() => {
      vi.useFakeTimers();
    });
    afterEach(() => {
      vi.useRealTimers();
    });

    it("⭐ the REAL client's 60-s deadline ⇒ one falha / tempo-esgotado row ending in the suffix", async () => {
      const fetchImpl = fetchQueSoAborta();
      const client = criarClienteAmazon(
        'https://amazon.backend.invalid',
        async () => 't',
        fetchImpl,
      );

      const pendente = amazonStockProvider.enviarEstoque(input(client));
      await vi.advanceTimersByTimeAsync(PRAZO_ENVIO_MANUAL_AMAZON_MS);

      const res = await pendente;
      expect(resumo(res.rows)).toEqual([
        [
          'ancora-1',
          'falha',
          'tempo-esgotado',
          `O backend da Amazon não respondeu a tempo.${SUFIXO_RESULTADO_INCERTO_ESTOQUE_AMAZON}`,
        ],
      ]);
      expect(fetchImpl).toHaveBeenCalledTimes(1);
    });
  });
});
