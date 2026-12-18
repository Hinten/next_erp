/**
 * The four reads behind "Auditar devolução no marketplace" (PR 2) plus the newly
 * typed claim `resolution` / `coverages`.
 *
 * ⚠️ Every body here is a MOCK written from ML's published reference — none of
 * these endpoints has a captured MLB response in the corpus yet (plan step 0).
 * The ids and amounts are invented.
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

  it('absent fields read as null', () => {
    const c = mlClaimSchema.parse({ ...BASE, resolution: { reason: 'x' } });
    expect(c.resolution?.applied_coverage).toBeNull();
    expect(c.coverages).toBeNull();
  });
});
