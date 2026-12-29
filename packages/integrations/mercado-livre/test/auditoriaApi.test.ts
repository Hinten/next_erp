/**
 * The four reads behind "Auditar devolução no marketplace" (PR 2) plus the newly
 * typed claim `resolution` / `coverages`.
 *
 * ⚠️ Every body here is a MOCK. The later ones mirror the SHAPES real MLB
 * responses showed in the December 2026 read-only captures (field names, codes,
 * labels); the ids and amounts are invented.
 */
import { describe, expect, it, vi } from 'vitest';

import { type MercadoLivreApiConfig, createMercadoLivreApi } from '../src/api';
import {
  MercadoLivreHttpError,
  MercadoLivreReauthRequiredError,
  MercadoLivreValidationError,
} from '../src/errors';
import { ML_BILLING_ORDER_DETAILS_MAX_IDS, mlClaimSchema } from '../src/types';

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

function api(fetchMock: ReturnType<typeof vi.fn>) {
  const config: MercadoLivreApiConfig = {
    getAccessToken: async () => 'tok',
    fetch: fetchMock as unknown as typeof globalThis.fetch,
    retryDelayMs: () => 0,
  };
  return createMercadoLivreApi(config);
}

function urlOf(fetchMock: ReturnType<typeof vi.fn>, call = 0): URL {
  return new URL(String(fetchMock.mock.calls[call]?.[0]));
}

describe('getClaimAffectsReputation', () => {
  it('reads the verdict and the Global-Selling-only incentive fields', async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      jsonResponse({
        affects_reputation: 'affected',
        has_incentive: true,
        due_date: '2026-12-20T10:00:00.000-03:00',
      }),
    );
    const r = await api(fetchMock).getClaimAffectsReputation(9000001);
    expect(urlOf(fetchMock).pathname).toBe('/post-purchase/v1/claims/9000001/affects-reputation');
    expect(r).toMatchObject({
      affects_reputation: 'affected',
      has_incentive: true,
      due_date: '2026-12-20T10:00:00.000-03:00',
    });
  });

  it('defaults absent fields to null — absence never reads as false', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValue(jsonResponse({ affects_reputation: 'not_applies' }));
    const r = await api(fetchMock).getClaimAffectsReputation(1);
    expect(r.has_incentive).toBeNull();
    expect(r.due_date).toBeNull();
  });

  it('propagates a 403 as an HTTP error (the caller decides it means "sem permissão")', async () => {
    const fetchMock = vi.fn().mockResolvedValue(jsonResponse({ message: 'forbidden' }, 403));
    await expect(api(fetchMock).getClaimAffectsReputation(1)).rejects.toBeInstanceOf(
      MercadoLivreHttpError,
    );
  });
});

describe('getClaimReturns (v2)', () => {
  it('reads status_money and the return shipments', async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      jsonResponse({
        id: 777001,
        status: 'delivered',
        status_money: 'retained',
        shipments: [{ shipment_id: '5550001', status: 'delivered', type: 'return' }],
      }),
    );
    const r = await api(fetchMock).getClaimReturns(9000001);
    expect(urlOf(fetchMock).pathname).toBe('/post-purchase/v2/claims/9000001/returns');
    expect(r?.status_money).toBe('retained');
    // Quoted id tolerated by `wireInt()`.
    expect(r?.shipments[0]?.shipment_id).toBe(5550001);
  });

  it('reads tracking_number, and a drifted one never fails the return', async () => {
    const shipments = [
      { shipment_id: 1, tracking_number: 'AB123456789BR' },
      { shipment_id: 2, tracking_number: 40000000001 },
      { shipment_id: 3, tracking_number: { codigo: 'x' } },
      { shipment_id: 4 },
      // Too big to be exact: a rounded code would be stored for good.
      { shipment_id: 5, tracking_number: 2 ** 53 + 2 },
      { shipment_id: 6, tracking_number: '90000000000000000001' },
    ];
    const fetchMock = vi.fn().mockResolvedValue(jsonResponse({ id: 1, shipments }));
    const r = await api(fetchMock).getClaimReturns(1);
    expect(r?.shipments.map((s) => [s.shipment_id, s.tracking_number])).toEqual([
      [1, 'AB123456789BR'],
      [2, '40000000001'],
      [3, null],
      [4, null],
      [5, null],
      [6, '90000000000000000001'],
    ]);
  });

  it('reads orders[] with the quantities MLB sends as decimal STRINGS', async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      jsonResponse({
        id: 777001,
        status: 'delivered',
        status_money: 'refunded',
        subtype: null,
        resource_type: 'order',
        shipments: [
          { shipment_id: 5550001, status: 'ready_to_ship', type: 'return_from_triage' },
          { shipment_id: 5550002, status: 'delivered', type: 'return' },
        ],
        orders: [
          {
            order_id: 2000000000000101,
            item_id: 'MLB0000000001',
            context_type: 'order',
            total_quantity: '2.0',
            return_quantity: '1.0',
            variation_id: 1,
          },
        ],
        intermediate_check: false,
      }),
    );
    const r = await api(fetchMock).getClaimReturns(9000001);
    expect(r?.subtype).toBeNull();
    expect(r?.orders[0]).toMatchObject({
      order_id: 2000000000000101,
      total_quantity: 2,
      return_quantity: 1,
    });
  });

  it('a drifted orders[] degrades to unknown (empty / null) instead of failing the return', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(jsonResponse({ id: 1, status_money: 'refunded', orders: 'x' }))
      .mockResolvedValueOnce(
        jsonResponse({
          id: 2,
          status_money: 'refunded',
          orders: [{ order_id: 3, total_quantity: 'um', return_quantity: '1.0' }],
        }),
      );
    const a = await api(fetchMock).getClaimReturns(1);
    expect(a?.orders).toEqual([]);
    expect(a?.status_money).toBe('refunded');
    const b = await api(fetchMock).getClaimReturns(2);
    // ÂNCORA: only the unreadable quantity is unknown — the rest of the entry still reads.
    expect(b?.orders[0]).toMatchObject({ order_id: 3, total_quantity: null, return_quantity: 1 });
  });

  it('maps a 404 (the claim has no return) to null', async () => {
    const fetchMock = vi.fn().mockResolvedValue(jsonResponse({ message: 'not found' }, 404));
    await expect(api(fetchMock).getClaimReturns(1)).resolves.toBeNull();
  });

  it('does NOT swallow a 500 — only a 404 means "no return"', async () => {
    const fetchMock = vi.fn().mockResolvedValue(jsonResponse({ message: 'boom' }, 500));
    await expect(api(fetchMock).getClaimReturns(1)).rejects.toBeInstanceOf(MercadoLivreHttpError);
  });
});

describe('getClaimReturnCost', () => {
  it('reads the amount', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValue(jsonResponse({ amount: '21.90', currency_id: 'BRL' }));
    const r = await api(fetchMock).getClaimReturnCost(9000001);
    expect(urlOf(fetchMock).pathname).toBe('/post-purchase/v1/claims/9000001/charges/return-cost');
    expect(r).toMatchObject({ amount: 21.9, currency_id: 'BRL' });
  });

  it('maps a 404 (not offered on this site) to null', async () => {
    const fetchMock = vi.fn().mockResolvedValue(jsonResponse({}, 404));
    await expect(api(fetchMock).getClaimReturnCost(1)).resolves.toBeNull();
  });
});

describe('getBillingOrderDetails', () => {
  const BODY = {
    results: [
      {
        order_id: 2000000000000101,
        details: [
          {
            charge_info: {
              detail_id: 1,
              transaction_detail: 'Tarifa de venda',
              detail_amount: 12.5,
              detail_type: 'CHARGE',
              detail_sub_type: 'CV',
            },
            sales_info: [{ order_id: 2000000000000101 }],
          },
        ],
      },
    ],
  };

  it('sends the ids comma-joined under order_ids and returns the per-order list', async () => {
    const fetchMock = vi.fn().mockResolvedValue(jsonResponse(BODY));
    const r = await api(fetchMock).getBillingOrderDetails(['2000000000000101', 2000000000000102]);
    const url = urlOf(fetchMock);
    expect(url.pathname).toBe('/billing/integration/group/ML/order/details');
    expect(url.searchParams.get('order_ids')).toBe('2000000000000101,2000000000000102');
    expect(r).toHaveLength(1);
    expect(r[0]?.details[0]?.charge_info?.transaction_detail).toBe('Tarifa de venda');
  });

  it('reads the real MLB envelope and links a BONUS to the CHARGE it cancels', async () => {
    const linha = (charge: Record<string, unknown>) => ({
      charge_info: {
        creation_date_time: '2026-11-01T10:00:00',
        debited_from_operation: 'INAPPLICABLE',
        legal_document_status: 'PROCESSED',
        status: null,
        status_description: null,
        ...charge,
      },
      discount_info: { charge_amount_without_discount: 10, discount_amount: 0, rebate: 0 },
      sales_info: [{ order_id: 2000000000000101, transaction_amount: 100 }],
      shipping_info: { pack_id: null, receiver_shipping_cost: 0, shipping_id: 1 },
      items_info: [{ item_id: 'MLB0000000001', item_amount: 1 }],
      document_info: { document_id: 1 },
      marketplace_info: { marketplace: 'CORE' },
      currency_info: { currency_id: 'BRL' },
    });
    const fetchMock = vi.fn().mockResolvedValue(
      jsonResponse({
        offset: 0,
        limit: 250,
        total: 1,
        last_id: 0,
        errors: [],
        results: [
          {
            order_id: 2000000000000101,
            payment_info: [{ payment_id: 1, status: 'refunded', money_release_status: 'released' }],
            sale_fee: { gross: 10, net: 10, rebate: 0, discount: 0, discount_reason: null },
            details: [
              linha({
                detail_id: 7001,
                detail_type: 'CHARGE',
                detail_sub_type: 'CVVML',
                transaction_detail: 'Custo por vender no Mercado Livre',
                detail_amount: 10,
                charge_bonified_id: null,
                status: 'BONUS_ON_BILL',
              }),
              linha({
                detail_id: 7002,
                detail_type: 'BONUS',
                detail_sub_type: 'BVVML',
                transaction_detail: 'Cancelamento do Custo por vender no Mercado Livre',
                detail_amount: 10,
                charge_bonified_id: 7001,
              }),
            ],
          },
        ],
      }),
    );
    const r = await api(fetchMock).getBillingOrderDetails(['2000000000000101']);
    expect(r[0]?.details.map((d) => d.charge_info?.charge_bonified_id)).toEqual([null, 7001]);
    // Both amounts positive — the type, not the sign, carries the direction.
    expect(r[0]?.details.map((d) => d.charge_info?.detail_amount)).toEqual([10, 10]);
  });

  it('accepts a bare array envelope as the same list', async () => {
    const fetchMock = vi.fn().mockResolvedValue(jsonResponse(BODY.results));
    const r = await api(fetchMock).getBillingOrderDetails(['2000000000000101']);
    expect(r).toHaveLength(1);
  });

  it('refuses an unrecognised envelope instead of reading it as "nothing billed"', async () => {
    const fetchMock = vi.fn().mockResolvedValue(jsonResponse({ data: [] }));
    await expect(api(fetchMock).getBillingOrderDetails(['1'])).rejects.toBeInstanceOf(
      MercadoLivreValidationError,
    );
  });

  it('refuses 0 or more than the cap before any request', async () => {
    const fetchMock = vi.fn();
    await expect(api(fetchMock).getBillingOrderDetails([])).rejects.toBeInstanceOf(RangeError);
    const demais = Array.from({ length: ML_BILLING_ORDER_DETAILS_MAX_IDS + 1 }, (_, i) => i + 1);
    await expect(api(fetchMock).getBillingOrderDetails(demais)).rejects.toBeInstanceOf(RangeError);
    expect(fetchMock).not.toHaveBeenCalled();
    // ÂNCORA: exactly the cap is allowed.
    fetchMock.mockResolvedValue(jsonResponse({ results: [] }));
    const noLimite = Array.from({ length: ML_BILLING_ORDER_DETAILS_MAX_IDS }, (_, i) => i + 1);
    await expect(api(fetchMock).getBillingOrderDetails(noLimite)).resolves.toEqual([]);
  });

  it('surfaces the missing "Faturamento" permission as an error, never as an empty list', async () => {
    const f403 = vi.fn().mockResolvedValue(jsonResponse({ message: 'forbidden' }, 403));
    await expect(api(f403).getBillingOrderDetails(['1'])).rejects.toBeInstanceOf(
      MercadoLivreHttpError,
    );
    const f401 = vi.fn().mockResolvedValue(jsonResponse({ message: 'unauthorized' }, 401));
    await expect(api(f401).getBillingOrderDetails(['1'])).rejects.toBeInstanceOf(
      MercadoLivreReauthRequiredError,
    );
  });
});

describe('mlClaimSchema — resolution and coverages (typed, tolerant)', () => {
  const BASE = {
    id: 9000001,
    resource_id: 2000000000000101,
    resource: 'order',
    date_created: '2026-12-01T10:00:00.000-03:00',
  };

  it('types benefited / applied_coverage and the coverages array', () => {
    const c = mlClaimSchema.parse({
      ...BASE,
      resolution: { reason: 'item_returned', benefited: ['complainant'], applied_coverage: true },
      coverages: [{ type: 'bpp', status: 'applied', amount: '10.5' }],
    });
    expect(c.resolution?.benefited).toEqual(['complainant']);
    expect(c.resolution?.applied_coverage).toBe(true);
    expect(c.coverages?.[0]).toMatchObject({ type: 'bpp', amount: 10.5 });
  });

  it('an unexpected shape degrades to null instead of failing the whole claim', () => {
    const c = mlClaimSchema.parse({
      ...BASE,
      resolution: { reason: 'x', benefited: 'complainant', applied_coverage: 'yes' },
      coverages: { not: 'an array' },
    });
    expect(c.resolution?.benefited).toBeNull();
    expect(c.resolution?.applied_coverage).toBeNull();
    expect(c.coverages).toBeNull();
    // ÂNCORA: the rest of the claim still parsed.
    expect(c.id).toBe(9000001);
  });

  it('related_entities tells "no return" ([]) from "not said" (null)', () => {
    const ler = (related_entities?: unknown) =>
      mlClaimSchema.parse({ ...BASE, related_entities }).related_entities;
    expect(ler(['return'])).toEqual(['return']);
    expect(ler([])).toEqual([]);
    expect(ler()).toBeNull();
    expect(ler('return')).toBeNull();
  });

  it('absent fields read as null', () => {
    const c = mlClaimSchema.parse({ ...BASE, resolution: { reason: 'x' } });
    expect(c.resolution?.applied_coverage).toBeNull();
    expect(c.coverages).toBeNull();
  });
});
