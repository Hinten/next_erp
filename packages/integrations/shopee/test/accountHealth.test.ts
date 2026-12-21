/**
 * `accountHealth.ts` + `getMetricSourceDetail` — the return audit's metric read.
 *
 * ⚠️ Every body here is INVENTED from the page's documented shape. The only
 * real BR responses seen (2026-12 captures) were EMPTY pages —
 * `{ metrics_id, total_count: 0 }` with no list key — and that shape is pinned
 * below with invented values. Order ids are fictitious.
 */
import { describe, expect, it, vi } from 'vitest';

import * as publico from '../src';
import {
  SHOPEE_GET_METRIC_SOURCE_DETAIL_PATH,
  SHOPEE_METRICA_CONTA,
  SHOPEE_METRIC_SOURCE_DETAIL_MAX_PAGE_SIZE,
  SHOPEE_TIPO_NAO_CUMPRIMENTO_DEVOLUCAO,
  assertMetricSourceDetailParams,
  lerPaginaDeMetrica,
} from '../src/accountHealth';
import { createShopeeClient } from '../src/api';
import { ShopeeConfigError, ShopeeSchemaError } from '../src/errors';
import { resolveShopeeHosts } from '../src/hosts';
import { shopeeMetricSourceDetailPayloadSchema } from '../src/types';

const hosts = resolveShopeeHosts({ sandbox: true });

function jsonResponse(body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status: 200,
    headers: { 'content-type': 'application/json' },
  });
}

function cliente(fetchImpl: typeof globalThis.fetch, getAccessToken = vi.fn(async () => 'tok')) {
  return {
    getAccessToken,
    client: createShopeeClient({
      partnerId: 1000001,
      partnerKey: 'chave-de-teste-nao-e-credencial',
      hosts,
      fetch: fetchImpl,
      now: () => 1_767_000_000_000,
      shopId: 987654,
      getAccessToken,
    }),
  };
}

const PAGINA = {
  request_id: 'req-metrica',
  error: '',
  message: '',
  response: {
    metric_id: 3,
    total_count: 4,
    nfr_order_list: [
      { order_sn: '261201AAAA0001', non_fulfillment_type: 3, detailed_reason: 10005 },
      { order_sn: '261201AAAA0002', non_fulfillment_type: '1' },
      { sem_order_sn: true },
    ],
    cancellation_order_list: null,
    return_refund_order_list: [{ order_sn: 261201 }],
  },
};

describe('a porta pública', () => {
  it('exporta o módulo novo pelo índice', () => {
    expect(publico.SHOPEE_GET_METRIC_SOURCE_DETAIL_PATH).toBe(
      '/api/v2/account_health/get_metric_source_detail',
    );
    expect(typeof publico.lerPaginaDeMetrica).toBe('function');
    expect(typeof publico.assertMetricSourceDetailParams).toBe('function');
  });

  it('os ids de métrica são os seis da auditoria, cada "All Channels" ao lado do seu NDD', () => {
    expect(Object.values(SHOPEE_METRICA_CONTA).sort((a, b) => a - b)).toEqual([
      3, 42, 43, 88, 91, 92,
    ]);
    expect(SHOPEE_TIPO_NAO_CUMPRIMENTO_DEVOLUCAO).toBe(3);
  });
});

describe('assertMetricSourceDetailParams', () => {
  const ok = { metricId: 43, pageNo: 1, pageSize: 100 };

  it('aceita os limites', () => {
    expect(() => assertMetricSourceDetailParams(ok)).not.toThrow();
    expect(() => assertMetricSourceDetailParams({ ...ok, pageSize: 1 })).not.toThrow();
  });

  it.each([
    ['metricId 0', { ...ok, metricId: 0 }],
    ['metricId fracionário', { ...ok, metricId: 4.5 }],
    ['pageNo 0 (a base é 1)', { ...ok, pageNo: 0 }],
    ['pageSize 0', { ...ok, pageSize: 0 }],
    ['pageSize acima do teto', { ...ok, pageSize: SHOPEE_METRIC_SOURCE_DETAIL_MAX_PAGE_SIZE + 1 }],
  ])('recusa %s', (_nome, params) => {
    expect(() => assertMetricSourceDetailParams(params)).toThrow(ShopeeConfigError);
  });
});

describe('getMetricSourceDetail', () => {
  it('vai por GET com metric_id, page_no e page_size na query e devolve o response', async () => {
    const fetchMock = vi.fn<typeof globalThis.fetch>(async () => jsonResponse(PAGINA));
    const { client } = cliente(fetchMock);
    const pagina = await client.getMetricSourceDetail({ metricId: 3, pageNo: 2, pageSize: 50 });

    const [rawUrl, init] = fetchMock.mock.calls[0]!;
    const url = new URL(String(rawUrl));
    expect(init?.method).toBe('GET');
    expect(init?.body).toBeUndefined();
    expect(url.pathname).toBe(SHOPEE_GET_METRIC_SOURCE_DETAIL_PATH);
    expect(url.searchParams.get('metric_id')).toBe('3');
    expect(url.searchParams.get('page_no')).toBe('2');
    expect(url.searchParams.get('page_size')).toBe('50');
    expect(pagina.total_count).toBe(4);
  });

  it('o guard roda ANTES do token e da rede', async () => {
    const fetchMock = vi.fn<typeof globalThis.fetch>(async () => jsonResponse(PAGINA));
    const { client, getAccessToken } = cliente(fetchMock);
    await expect(
      client.getMetricSourceDetail({ metricId: 3, pageNo: 0, pageSize: 10 }),
    ).rejects.toBeInstanceOf(ShopeeConfigError);
    expect(getAccessToken).not.toHaveBeenCalled();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('um corpo sem `response` é ShopeeSchemaError — nunca uma página vazia', async () => {
    const fetchMock = vi.fn<typeof globalThis.fetch>(async () => jsonResponse({ error: '' }));
    const { client } = cliente(fetchMock);
    await expect(
      client.getMetricSourceDetail({ metricId: 3, pageNo: 1, pageSize: 10 }),
    ).rejects.toBeInstanceOf(ShopeeSchemaError);
  });
});

describe('lerPaginaDeMetrica', () => {
  it('achata as listas, marca a lista e o tipo, e CONTA a linha ilegível', () => {
    const lida = lerPaginaDeMetrica(shopeeMetricSourceDetailPayloadSchema.parse(PAGINA.response));
    expect(lida.pedidos).toEqual([
      { orderSn: '261201AAAA0001', lista: 'naoCumprimento', tipo: 3 },
      { orderSn: '261201AAAA0002', lista: 'naoCumprimento', tipo: 1 },
      // Um order_sn NUMÉRICO vira os seus dígitos — nunca um número JS.
      { orderSn: '261201', lista: 'devolucaoReembolso', tipo: null },
    ]);
    expect(lida.linhasIlegiveis).toBe(1);
    expect(lida.linhasNaPagina).toBe(4);
    expect(lida.totalCount).toBe(4);
  });

  it('uma LISTA quebrada vira null e não derruba a página; total_count ilegível é null', () => {
    const lida = lerPaginaDeMetrica(
      shopeeMetricSourceDetailPayloadSchema.parse({
        total_count: 'muitos',
        nfr_order_list: 'nao-e-lista',
        cancellation_order_list: [{ order_sn: '261201BBBB0001', cancellation_type: 2 }],
      }),
    );
    expect(lida.pedidos).toEqual([{ orderSn: '261201BBBB0001', lista: 'cancelamento', tipo: 2 }]);
    expect(lida.totalCount).toBeNull();
    expect(lida.linhasNaPagina).toBe(1);
  });

  it('a página VAZIA do fio BR — `metrics_id` + `total_count: 0`, SEM chave de lista — é vazia e válida', () => {
    // The real BR shape: no `*_order_list` key at all, and the echo spelled
    // `metrics_id`. Must parse (never a schema failure) and read as no rows.
    const corpo = {
      request_id: 'req-vazia',
      error: '',
      message: '',
      response: { metrics_id: 43, total_count: 0 },
    };
    const pagina = shopeeMetricSourceDetailPayloadSchema.parse(corpo.response);
    const lida = lerPaginaDeMetrica(pagina);
    expect(lida).toEqual({ pedidos: [], linhasIlegiveis: 0, linhasNaPagina: 0, totalCount: 0 });
  });

  it('QUASE-FALHA: `total_count` > 0 sem chave de lista NÃO inventa linhas — fica 0 na página', () => {
    // The paging loop then stops on the short page; the rows Shopee promised
    // and did not send are never fabricated.
    const lida = lerPaginaDeMetrica(
      shopeeMetricSourceDetailPayloadSchema.parse({ metrics_id: 43, total_count: 2 }),
    );
    expect(lida.pedidos).toEqual([]);
    expect(lida.linhasNaPagina).toBe(0);
    expect(lida.totalCount).toBe(2);
  });
});
