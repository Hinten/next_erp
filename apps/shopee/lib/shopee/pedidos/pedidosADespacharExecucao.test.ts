import type { Firestore } from 'firebase-admin/firestore';
import { describe, expect, it, vi } from 'vitest';
import {
  SHOPEE_ERROR_KIND,
  ShopeeApiError,
  ShopeeConfigError,
  type ShopeeClient,
} from '@delfrance/integrations-shopee';

import type { ContaShopeeAtiva } from '../core/contas';
import type {
  AlvoDeImportacaoShopee,
  ResultadoImportacaoPedidoShopee,
  ShopeeImportarPedidoDeps,
} from './importarPedido';
import { makePedidoIdShopee } from './orderIds';
import {
  ListagemShopeeIncompletaError,
  MOTIVO_CONTA_NAO_ATIVA_DESPACHO,
  MOTIVO_SEM_SHOP_ID_DESPACHO,
  executarPedidosADespacharShopee,
  type DepsDespachoShopee,
  type EventoDespachoShopee,
} from './pedidosADespacharExecucao';

/**
 * The orchestration, offline: a scripted Shopee client, a stubbed existence
 * read and a stubbed importer. Every `order_sn`, conta and shop id below is
 * SYNTHETIC.
 */

const DB = {} as Firestore;
const AGORA_MS = Date.UTC(2030, 0, 1, 12, 0, 0);

interface Pagina {
  readonly more: boolean;
  readonly next_cursor: string | null;
  readonly order_list: readonly { order_sn: string; order_status: string | null }[];
}

function pagina(
  more: boolean,
  next_cursor: string | null,
  linhas: readonly [string, string | null][],
): Pagina {
  return {
    more,
    next_cursor,
    order_list: linhas.map(([order_sn, order_status]) => ({ order_sn, order_status })),
  };
}

interface ClienteFalso {
  readonly client: ShopeeClient;
  readonly listCalls: Record<string, unknown>[];
  readonly detailCalls: Record<string, unknown>[];
}

/** Pages are served in order, one per `getOrderList` call; an Error entry is thrown. */
function clienteFalso(
  paginas: readonly (Pagina | Error)[],
  detalhe: Readonly<Record<string, string>> = {},
): ClienteFalso {
  const listCalls: Record<string, unknown>[] = [];
  const detailCalls: Record<string, unknown>[] = [];
  let i = 0;
  const client = {
    getOrderList: async (p: Record<string, unknown>) => {
      listCalls.push(p);
      const proxima = paginas[i];
      i += 1;
      if (proxima === undefined) throw new Error('página não roteirizada');
      if (proxima instanceof Error) throw proxima;
      return proxima;
    },
    getOrderDetail: async (p: { orderSnList: readonly string[] }) => {
      detailCalls.push(p as unknown as Record<string, unknown>);
      // Answered in REVERSE order, and only for the sns the script knows: the
      // reconciliation must be by `order_sn`, never by position.
      return {
        order_list: [...p.orderSnList]
          .reverse()
          .filter((sn) => detalhe[sn] !== undefined)
          .map((sn) => ({ order_sn: sn, order_status: detalhe[sn] })),
      };
    },
  };
  return { client: client as unknown as ShopeeClient, listCalls, detailCalls };
}

function resultadoImportacao(
  alvo: AlvoDeImportacaoShopee,
  acao: ResultadoImportacaoPedidoShopee['acao'],
): ResultadoImportacaoPedidoShopee {
  return {
    kind: 'pedido',
    acao,
    orderSn: alvo.orderSn,
    pedidoId: makePedidoIdShopee(alvo.integracaoId, alvo.orderSn),
    orderStatus: 'READY_TO_SHIP',
    itensSemProduto: 0,
    acaoPagamentos: null,
    pagamentosGravados: 0,
    acaoFrete: null,
    pacotesGravados: 0,
    detail: acao,
  };
}

function montar(
  over: Partial<DepsDespachoShopee> & {
    contasAtivas?: readonly ContaShopeeAtiva[];
    clientes?: Readonly<Record<string, ShopeeClient>>;
    existentes?: readonly string[];
  },
): { deps: DepsDespachoShopee; eventos: EventoDespachoShopee[] } {
  const eventos: EventoDespachoShopee[] = [];
  const existentes = new Set(over.existentes ?? []);
  const deps: DepsDespachoShopee = {
    apply: false,
    dias: 15,
    contas: null,
    agoraMs: () => AGORA_MS,
    aoEvento: (e) => eventos.push(e),
    listarContas: async () => over.contasAtivas ?? [],
    clientFor: async (_db, id) => {
      const c = over.clientes?.[id];
      if (c === undefined) throw new Error(`sem cliente para ${id}`);
      return c;
    },
    pedidosExistentes: async (_db, ids) => new Set(ids.filter((id) => existentes.has(id))),
    importar: async () => {
      throw new Error('importar não deveria rodar');
    },
    ...over,
  };
  return { deps, eventos };
}

describe('executarPedidosADespacharShopee — dry run', () => {
  it('pagina até more=false, completa status nulos pelo detalhe e planeja criar/atualizar', async () => {
    const falso = clienteFalso(
      [
        pagina(true, 'c1', [
          ['SN-A', 'READY_TO_SHIP'],
          ['SN-B', null],
          ['SN-C', 'SHIPPED'],
        ]),
        pagina(false, '', [
          ['SN-D', 'PROCESSED'],
          ['SN-E', null],
          ['SN-A', 'READY_TO_SHIP'],
        ]),
      ],
      { 'SN-B': 'RETRY_SHIP' },
    );
    const existe = makePedidoIdShopee('conta-1', 'SN-D');
    const { deps, eventos } = montar({
      contasAtivas: [{ integracaoId: 'conta-1', shopId: 1 }],
      clientes: { 'conta-1': falso.client },
      existentes: [existe],
    });

    const resumo = await executarPedidosADespacharShopee(DB, deps);

    // Two pages of the one window, the second resumed by Shopee's cursor.
    expect(falso.listCalls).toHaveLength(2);
    expect(falso.listCalls[0]).toMatchObject({
      timeRangeField: 'create_time',
      pageSize: 100,
      requestOrderStatusPending: true,
      responseOptionalFields: 'order_status',
    });
    expect(falso.listCalls[0]).not.toHaveProperty('cursor');
    expect(falso.listCalls[1]).toMatchObject({ cursor: 'c1' });
    // ONE detail call for the two null statuses, asking for no buyer block.
    expect(falso.detailCalls).toEqual([
      {
        orderSnList: ['SN-B', 'SN-E'],
        requestOrderStatusPending: true,
        responseOptionalFields: ['pay_time'],
      },
    ]);

    const plano = resumo.contas[0]!.plano!;
    expect(plano.encontrados).toBe(5);
    expect(plano.aDespachar).toBe(3);
    expect(plano.criar).toBe(2);
    expect(plano.atualizar).toBe(1);
    expect(plano.ignoradosPorMotivo).toEqual({ 'status-shipped': 1, 'status-desconhecido': 1 });
    expect(plano.alvos.map((a) => [a.chave, a.acao])).toEqual([
      ['SN-A', 'criar'],
      ['SN-B', 'criar'],
      ['SN-D', 'atualizar'],
    ]);
    expect(resumo.contas[0]!.contagem).toBeNull();
    expect(resumo.contasComErro).toBe(0);
    expect(eventos.map((e) => e.kind)).toEqual(['plano']);
  });

  it('more=true sem next_cursor para AQUELA conta com erro, e a próxima conta segue', async () => {
    const quebrado = clienteFalso([pagina(true, null, [['SN-A', 'READY_TO_SHIP']])]);
    const bom = clienteFalso([pagina(false, '', [['SN-Z', 'PROCESSED']])]);
    const { deps, eventos } = montar({
      contasAtivas: [
        { integracaoId: 'conta-1', shopId: 1 },
        { integracaoId: 'conta-2', shopId: 2 },
      ],
      clientes: { 'conta-1': quebrado.client, 'conta-2': bom.client },
    });

    const resumo = await executarPedidosADespacharShopee(DB, deps);

    expect(resumo.contas[0]).toMatchObject({
      integracaoId: 'conta-1',
      plano: null,
      erro: { classe: ListagemShopeeIncompletaError.name },
    });
    expect(resumo.contas[1]!.plano!.criar).toBe(1);
    expect(resumo.contasComErro).toBe(1);
    expect(resumo.recusaDaShopeeNaListagem).toBe(false);
    expect(eventos.map((e) => e.kind)).toEqual(['conta-erro', 'plano']);
  });

  it('uma recusa da Shopee na listagem é contida e marcada (o egress é a primeira suspeita)', async () => {
    const recusa = new ShopeeApiError('recusado', {
      code: 'error_auth',
      kind: SHOPEE_ERROR_KIND.other,
      httpStatus: 403,
      path: '/api/v2/order/get_order_list',
    });
    const { deps } = montar({
      contasAtivas: [{ integracaoId: 'conta-1', shopId: 1 }],
      clientes: { 'conta-1': clienteFalso([recusa]).client },
    });

    const resumo = await executarPedidosADespacharShopee(DB, deps);

    expect(resumo.recusaDaShopeeNaListagem).toBe(true);
    expect(resumo.contas[0]!.erro).toEqual({
      classe: 'ShopeeApiError',
      codigo: 'error_auth',
      httpStatus: 403,
      caminho: '/api/v2/order/get_order_list',
    });
  });

  it('⚠️ QUASE-PAR da contenção: ShopeeConfigError (nossa configuração) aborta o run', async () => {
    const { deps } = montar({
      contasAtivas: [{ integracaoId: 'conta-1', shopId: 1 }],
      clientes: {
        'conta-1': clienteFalso([new ShopeeConfigError('falta SHOPEE_PARTNER_KEY')]).client,
      },
    });
    await expect(executarPedidosADespacharShopee(DB, deps)).rejects.toBeInstanceOf(
      ShopeeConfigError,
    );
  });

  it('conta sem shop_id é pulada; --conta que não é conta Shopee ativa é erro', async () => {
    const { deps, eventos } = montar({
      contasAtivas: [
        { integracaoId: 'conta-1', shopId: null },
        { integracaoId: 'conta-2', shopId: 2 },
      ],
      contas: ['conta-1', 'conta-x'],
    });

    const resumo = await executarPedidosADespacharShopee(DB, deps);

    expect(resumo.contas.map((c) => [c.integracaoId, c.pulada])).toEqual([
      ['conta-x', MOTIVO_CONTA_NAO_ATIVA_DESPACHO],
      ['conta-1', MOTIVO_SEM_SHOP_ID_DESPACHO],
    ]);
    // conta-2 was not asked for: never touched (no client was scripted for it).
    expect(resumo.contasComErro).toBe(1);
    expect(eventos.every((e) => e.kind === 'conta-pulada')).toBe(true);
  });
});

describe('executarPedidosADespacharShopee — --apply', () => {
  it('importa cada alvo pelo importador, com o MESMO cliente e o relógio do chamador', async () => {
    const falso = clienteFalso([
      pagina(false, '', [
        ['SN-A', 'READY_TO_SHIP'],
        ['SN-B', 'PROCESSED'],
        ['SN-C', 'RETRY_SHIP'],
      ]),
    ]);
    const chamadas: { alvo: AlvoDeImportacaoShopee; cliente: ShopeeClient }[] = [];
    let relogio = AGORA_MS;
    const importar = vi.fn(
      async (_db: Firestore, alvo: AlvoDeImportacaoShopee, d: ShopeeImportarPedidoDeps) => {
        chamadas.push({ alvo, cliente: await d.clientFor!(DB, alvo.integracaoId) });
        if (alvo.orderSn === 'SN-B') {
          throw new ShopeeApiError('limite', {
            code: 'error_busi',
            kind: SHOPEE_ERROR_KIND.other,
            httpStatus: 200,
            path: '/api/v2/order/get_order_detail',
          });
        }
        return resultadoImportacao(
          alvo,
          alvo.orderSn === 'SN-A' ? 'criado' : 'ignorado-sem-mudanca',
        );
      },
    );
    const { deps, eventos } = montar({
      apply: true,
      agoraMs: () => (relogio += 1000),
      contasAtivas: [{ integracaoId: 'conta-1', shopId: 77 }],
      clientes: { 'conta-1': falso.client },
      importar,
    });

    const resumo = await executarPedidosADespacharShopee(DB, deps);

    expect(chamadas.map((c) => c.alvo)).toEqual([
      { integracaoId: 'conta-1', shopId: 77, orderSn: 'SN-A', nowMs: AGORA_MS + 2000 },
      { integracaoId: 'conta-1', shopId: 77, orderSn: 'SN-B', nowMs: AGORA_MS + 3000 },
      { integracaoId: 'conta-1', shopId: 77, orderSn: 'SN-C', nowMs: AGORA_MS + 4000 },
    ]);
    for (const c of chamadas) expect(c.cliente).toBe(falso.client);
    expect(resumo.contas[0]!.contagem).toEqual({
      criado: 1,
      atualizado: 0,
      'sem-mudanca': 1,
      ignorado: 0,
      falha: 1,
    });
    expect(resumo.falhas).toBe(1);
    const falha = eventos.find((e) => e.kind === 'resultado' && e.resultado.chave === 'SN-B');
    expect(falha).toMatchObject({
      resultado: {
        desfecho: 'falha',
        detalhe: 'ShopeeApiError code=error_busi http=200 path=/api/v2/order/get_order_detail',
      },
    });
    expect(eventos.map((e) => e.kind)).toEqual([
      'plano',
      'resultado',
      'resultado',
      'resultado',
      'aplicacao',
    ]);
  });

  it('⚠️ QUASE-PAR: um erro FORA das famílias contidas no import aborta o run', async () => {
    const falso = clienteFalso([pagina(false, '', [['SN-A', 'READY_TO_SHIP']])]);
    const { deps } = montar({
      apply: true,
      contasAtivas: [{ integracaoId: 'conta-1', shopId: 1 }],
      clientes: { 'conta-1': falso.client },
      importar: async () => {
        throw new TypeError('bug');
      },
    });
    await expect(executarPedidosADespacharShopee(DB, deps)).rejects.toBeInstanceOf(TypeError);
  });

  it('sem --apply o importador nunca roda', async () => {
    const falso = clienteFalso([pagina(false, '', [['SN-A', 'READY_TO_SHIP']])]);
    const importar = vi.fn();
    const { deps } = montar({
      contasAtivas: [{ integracaoId: 'conta-1', shopId: 1 }],
      clientes: { 'conta-1': falso.client },
      importar,
    });
    await executarPedidosADespacharShopee(DB, deps);
    expect(importar).not.toHaveBeenCalled();
  });
});
