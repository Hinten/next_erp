import { describe, expect, it } from 'vitest';
import { CANAL_AUDITORIA_DEVOLUCAO, ESTADO_PEDIDO, INTEGRACAO_TIPO } from '@delfrance/schemas';
import { lerDevolucoesDaVenda, localizarAuditoriasDevolucao } from './auditoriaExistente';
import { createFakeDevolucaoPort } from './fakePort';

/** Mock ids only — no real store data. */
type Docs = Record<string, Record<string, unknown> | null>;

const venda = (over: Record<string, unknown> = {}) => ({
  ehSaida: true,
  numero: 'VENDA-1',
  integracaoPedidoOuterRef: 'documents/integracao/conta-ml',
  entradasRelacionadas: ['dev-1'],
  ...over,
});
const devolucao = (over: Record<string, unknown> = {}) => ({
  ehSaida: false,
  numero: 'DEV-1',
  operacaoPedidoOuterRef: 'documents/operacao/op-liga',
  saidasRelacionadas: ['venda-1'],
  ...over,
});

function portCom(docs: Docs) {
  return createFakeDevolucaoPort({
    docs: {
      'integracao/conta-ml': { tipo: INTEGRACAO_TIPO.mercadoLivre },
      'integracao/conta-sp': { tipo: INTEGRACAO_TIPO.shopee },
      'integracao/conta-amz': { tipo: INTEGRACAO_TIPO.amazon },
      'integracao/conta-li': { tipo: INTEGRACAO_TIPO.lojaIntegrada },
      'operacao/op-liga': { nome: 'Devolução', auditarDevolucaoMarketplace: true },
      'operacao/op-desliga': { nome: 'Devolução antiga', auditarDevolucaoMarketplace: false },
      'pedidos/venda-1': venda(),
      'pedidos/dev-1': devolucao(),
      ...docs,
    },
  }).port;
}
const localizar = (pedidoId: string, docs: Docs = {}) =>
  localizarAuditoriasDevolucao(portCom(docs), pedidoId);

const ALVO_1 = {
  situacao: 'agendada',
  canal: CANAL_AUDITORIA_DEVOLUCAO.mercadoLivre,
  integracaoId: 'conta-ml',
  pedidoOrigemId: 'venda-1',
  entradaId: 'dev-1',
  devolucoesDaVenda: 1,
};

describe('localizarAuditoriasDevolucao', () => {
  it('finds the same pair from the sale and from the devolução', async () => {
    const daVenda = await localizar('venda-1');
    expect(daVenda).toEqual({
      candidatas: [
        {
          entradaId: 'dev-1',
          pedidoOrigemId: 'venda-1',
          entradaNumero: 'DEV-1',
          origemNumero: 'VENDA-1',
          itens: [],
          alvo: ALVO_1,
        },
      ],
      recusadas: [],
      consulta: null,
      recusa: null,
    });
    expect(await localizar('dev-1')).toEqual(daVenda);
  });

  it('a sale returned twice offers both devoluções', async () => {
    const r = await localizar('venda-1', {
      'pedidos/venda-1': venda({ entradasRelacionadas: ['dev-1', 'dev-2'] }),
      'pedidos/dev-2': devolucao({ numero: 'DEV-2' }),
    });
    expect(r.candidatas.map((c) => c.alvo.entradaId)).toEqual(['dev-1', 'dev-2']);
    expect(r.candidatas.map((c) => c.alvo.devolucoesDaVenda)).toEqual([2, 2]);
  });

  it('opened from ONE of them, still knows the sale has two', async () => {
    const r = await localizar('dev-1', {
      'pedidos/venda-1': venda({ entradasRelacionadas: ['dev-1', 'dev-2'] }),
      'pedidos/dev-2': devolucao({ numero: 'DEV-2' }),
    });
    expect(r.candidatas.map((c) => c.alvo.devolucoesDaVenda)).toEqual([2]);
  });

  it.each(['venda-1', 'dev-1'])(
    'opened from %s, a cancelled devolução beside a live one does not count',
    async (aberto) => {
      const r = await localizar(aberto, {
        'pedidos/venda-1': venda({ entradasRelacionadas: ['dev-1', 'dev-2'] }),
        'pedidos/dev-2': devolucao({ estado: ESTADO_PEDIDO.cancelado }),
      });
      expect(r.candidatas.map((c) => [c.entradaId, c.alvo.devolucoesDaVenda])).toEqual([
        ['dev-1', 1],
      ]);
    },
  );

  it('counts the devolução it was opened from even when the sale does not list it', async () => {
    const r = await localizar('dev-1', {
      'pedidos/venda-1': venda({ entradasRelacionadas: null }),
    });
    expect(r.candidatas.map((c) => c.alvo.devolucoesDaVenda)).toEqual([1]);
  });

  it('names the items each devolução returns, and survives malformed ones', async () => {
    const r = await localizar('venda-1', {
      'pedidos/venda-1': venda({ entradasRelacionadas: ['dev-1', 'dev-2'] }),
      'pedidos/dev-1': devolucao({
        itens: {
          p1: [{ nomeDeVenda: 'Camiseta', sku: 'CAM-1', quantidade: 1 }],
          p2: [{ nomeDeVenda: 'Não devolvida', quantidade: 0 }],
        },
      }),
      'pedidos/dev-2': devolucao({ itens: { p1: 'lixo' } }),
    });
    expect(r.candidatas.map((c) => c.itens.map((i) => [i.quantidade, i.nome, i.sku]))).toEqual([
      [[1, 'Camiseta', 'CAM-1']],
      [],
    ]);
  });

  it('refuses a cancelled devolução of a live sale, before asking about its operação', async () => {
    const r = await localizar('venda-1', {
      'pedidos/dev-1': devolucao({
        estado: ESTADO_PEDIDO.cancelado,
        operacaoPedidoOuterRef: null,
      }),
    });
    expect(r.candidatas).toEqual([]);
    expect(r.recusadas.map((x) => x.recusa)).toEqual([{ motivo: 'devolucaoCancelada' }]);
  });

  it('NEAR MISS: cancelled together with its sale, it is still audited', async () => {
    const r = await localizar('venda-1', {
      'pedidos/venda-1': venda({ estado: ESTADO_PEDIDO.cancelado }),
      'pedidos/dev-1': devolucao({ estado: ESTADO_PEDIDO.cancelado }),
    });
    expect(r.candidatas).toHaveLength(1);
  });

  it('a devolução of two sales offers both, each on its own channel', async () => {
    const r = await localizar('dev-1', {
      'pedidos/dev-1': devolucao({ saidasRelacionadas: ['venda-1', 'venda-2'] }),
      'pedidos/venda-2': venda({ integracaoPedidoOuterRef: 'documents/integracao/conta-sp' }),
    });
    expect(r.candidatas.map((c) => [c.alvo.pedidoOrigemId, c.alvo.canal])).toEqual([
      ['venda-1', CANAL_AUDITORIA_DEVOLUCAO.mercadoLivre],
      ['venda-2', CANAL_AUDITORIA_DEVOLUCAO.shopee],
    ]);
  });

  it('reads the conta of the ORIGIN, not the one typed on the devolução', async () => {
    const r = await localizar('dev-1', {
      'pedidos/dev-1': devolucao({ integracaoPedidoOuterRef: 'documents/integracao/conta-sp' }),
    });
    expect(r.candidatas[0]?.alvo).toEqual(ALVO_1);
  });

  it('refuses the replacement sale of a troca, which the devolução does not list', async () => {
    const r = await localizar('troca-1', { 'pedidos/troca-1': venda({ numero: 'TROCA-1' }) });
    expect(r).toEqual({
      candidatas: [],
      recusadas: [],
      consulta: null,
      recusa: { motivo: 'pedidoDeTroca' },
    });
  });

  it.each([
    ['no link', { 'pedidos/venda-1': venda({ entradasRelacionadas: null }) }],
    ['a link to a deleted devolução', { 'pedidos/dev-1': null }],
    ['a link that is not an entrada', { 'pedidos/dev-1': devolucao({ ehSaida: true }) }],
    ['a devolução with no sale', { 'pedidos/dev-1': devolucao({ saidasRelacionadas: null }) }],
  ] as Array<[string, Docs]>)('sale with %s: asks its marketplace', async (_nome, docs) => {
    expect(await localizar('venda-1', docs)).toEqual({
      candidatas: [],
      recusadas: [],
      recusa: null,
      consulta: {
        canal: CANAL_AUDITORIA_DEVOLUCAO.mercadoLivre,
        integracaoId: 'conta-ml',
        pedidoOrigemId: 'venda-1',
        origemNumero: 'VENDA-1',
        podeCriarDevolucao: false,
      },
    });
  });

  it('a Shopee sale with no devolução is asked on Shopee, and may create one once paid', async () => {
    const r = await localizar('venda-1', {
      'pedidos/venda-1': venda({
        entradasRelacionadas: null,
        estado: ESTADO_PEDIDO.pago,
        integracaoPedidoOuterRef: 'documents/integracao/conta-sp',
      }),
    });
    expect(r.consulta).toMatchObject({
      canal: CANAL_AUDITORIA_DEVOLUCAO.shopee,
      integracaoId: 'conta-sp',
      podeCriarDevolucao: true,
    });
  });

  it.each([
    'documents/integracao/conta-amz',
    'documents/integracao/conta-li',
    'documents/integracao/sumiu',
    null,
  ])('NEAR MISS: no devolução and conta %s: semDevolucao, nobody to ask', async (conta) => {
    const r = await localizar('venda-1', {
      'pedidos/venda-1': venda({ entradasRelacionadas: null, integracaoPedidoOuterRef: conta }),
    });
    expect(r.consulta).toBeNull();
    expect(r.recusa).toEqual({ motivo: 'semDevolucao' });
  });

  it('NEAR MISS: a cancelled devolução still refuses, it is not asked around', async () => {
    const r = await localizar('venda-1', {
      'pedidos/dev-1': devolucao({ estado: ESTADO_PEDIDO.cancelado }),
    });
    expect(r.consulta).toBeNull();
    expect(r.recusadas).toHaveLength(1);
  });

  it('ignores a dangling link beside a good one', async () => {
    const r = await localizar('venda-1', {
      'pedidos/venda-1': venda({ entradasRelacionadas: ['sumiu', 'dev-1'] }),
    });
    expect(r.candidatas).toHaveLength(1);
    expect(r.recusadas).toEqual([]);
  });

  it('a devolução with no origin sale: semOrigem', async () => {
    const r = await localizar('dev-1', { 'pedidos/dev-1': devolucao({ saidasRelacionadas: [] }) });
    expect(r.recusa).toEqual({ motivo: 'semOrigem' });
  });

  it('a pedido that does not exist', async () => {
    expect((await localizar('nada')).recusa).toEqual({ motivo: 'pedidoNaoEncontrado' });
  });

  it.each([
    ['documents/integracao/conta-amz', 'amazon'],
    ['documents/integracao/conta-li', 'canalNaoAuditado'],
    ['documents/integracao/sumiu', 'canalNaoAuditado'],
    [null, 'canalNaoAuditado'],
  ])('origin conta %s: %s, even with the switch off', async (conta, motivo) => {
    const r = await localizar('venda-1', {
      'pedidos/venda-1': venda({ integracaoPedidoOuterRef: conta }),
      'pedidos/dev-1': devolucao({ operacaoPedidoOuterRef: 'documents/operacao/op-desliga' }),
    });
    expect(r.candidatas).toEqual([]);
    expect(r.recusadas.map((x) => x.recusa)).toEqual([{ motivo }]);
  });

  it.each([
    ['documents/operacao/op-desliga', 'Devolução antiga'],
    ['documents/operacao/sumiu', null],
    [null, null],
  ])('operação %s: the refusal names what to turn on', async (operacao, operacaoNome) => {
    const r = await localizar('venda-1', {
      'pedidos/dev-1': devolucao({ operacaoPedidoOuterRef: operacao }),
    });
    expect(r.recusadas.map((x) => x.recusa)).toEqual([
      { motivo: 'operacaoSemAuditoria', operacaoNome },
    ]);
  });

  it('keeps the refused devolução visible beside the one that can be audited', async () => {
    const r = await localizar('venda-1', {
      'pedidos/venda-1': venda({ entradasRelacionadas: ['dev-1', 'dev-2'] }),
      'pedidos/dev-2': devolucao({
        numero: 'DEV-2',
        operacaoPedidoOuterRef: 'documents/operacao/op-desliga',
      }),
    });
    expect(r.candidatas.map((c) => c.entradaNumero)).toEqual(['DEV-1']);
    expect(r.recusadas.map((c) => c.entradaNumero)).toEqual(['DEV-2']);
  });
});

describe('lerDevolucoesDaVenda', () => {
  const CANCELADA = devolucao({ estado: ESTADO_PEDIDO.cancelado });
  const ler = (docs: Docs, outras?: string[]) =>
    lerDevolucoesDaVenda(portCom(docs), 'venda-1', outras);

  it('counts the live ones and names the cancelled ones', async () => {
    expect(
      await ler({
        'pedidos/venda-1': venda({ entradasRelacionadas: ['dev-1', 'dev-1', 'dev-2', 'sumiu'] }),
        'pedidos/dev-2': CANCELADA,
      }),
    ).toEqual({ quantas: 1, canceladas: new Set(['dev-2']) });
  });

  it('NEAR MISS: cancelled together with the sale, it still counts', async () => {
    expect(
      await ler({
        'pedidos/venda-1': venda({ estado: ESTADO_PEDIDO.cancelado }),
        'pedidos/dev-1': CANCELADA,
      }),
    ).toEqual({ quantas: 1, canceladas: new Set() });
  });

  it('a replacement sale lists a return that is not its own', async () => {
    const docs = { 'pedidos/dev-1': devolucao({ saidasRelacionadas: ['outra-venda'] }) };
    expect(await ler(docs)).toEqual({ quantas: 0, canceladas: new Set() });
  });

  it('also looks at the ones the caller knows, listed or not', async () => {
    expect(await ler({ 'pedidos/dev-9': CANCELADA }, ['dev-1', 'dev-9'])).toEqual({
      quantas: 1,
      canceladas: new Set(['dev-9']),
    });
  });

  it('a sale that is gone has none', async () => {
    expect(await ler({ 'pedidos/venda-1': null })).toEqual({ quantas: 0, canceladas: new Set() });
  });
});
