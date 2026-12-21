import { describe, expect, it, vi } from 'vitest';
import { createMercadoLivreApi } from '../src/api';

const query = {
  sellerId: 73,
  domainId: 'MLB-T_SHIRTS',
  offset: 10,
  limit: 5,
  attributes: [{ id: 'GENDER', values: [{ id: '1' }] }],
};
describe('catalog/charts/search', () => {
  it('uses the seller, site, SPECIFIC type, template attributes and bounded page', async () => {
    const fetch = vi.fn(async (_url: string | URL | Request, _init?: RequestInit) =>
      Response.json({ charts: [{ id: 5 }], paging: { total: '100' } }),
    );
    const api = createMercadoLivreApi({ fetch, getAccessToken: async () => 'test' });
    expect(await api.searchSizeCharts(query)).toEqual({
      charts: [{ id: 5 }],
      paging: { total: 100 },
    });
    const [url, init] = fetch.mock.calls[0]!;
    const address = new URL(String(url));
    expect(address.pathname).toBe('/catalog/charts/search');
    expect(Object.fromEntries(address.searchParams)).toEqual({ offset: '10', limit: '5' });
    expect(init?.method).toBe('POST');
    expect(new Headers(init?.headers).get('x-caller-id')).toBe('73');
    expect(JSON.parse(String(init?.body))).toEqual({
      site_id: 'MLB',
      seller_id: 73,
      domain_id: 'T_SHIRTS',
      type: 'SPECIFIC',
      attributes: query.attributes,
    });
  });
  it('does not treat a malformed 200 as an empty page', async () => {
    const api = createMercadoLivreApi({
      fetch: async () => Response.json({ charts: [{ id: null }] }),
      getAccessToken: async () => 'test',
    });
    await expect(api.searchSizeCharts(query)).rejects.toThrow();
  });
});
