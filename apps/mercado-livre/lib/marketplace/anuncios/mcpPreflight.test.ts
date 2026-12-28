import { describe, expect, it } from 'vitest';
import { INTEGRACAO_TIPO } from '@delfrance/schemas';
import type { Firestore } from 'firebase-admin/firestore';
import { chartHarness } from '../size-charts/testing/chartHarness';
import { ConsultaInvalida, projectOwnedChart, readMlPreflight } from './mcpPreflight';

const account = { ativo: true, tipo: INTEGRACAO_TIPO.mercadoLivre, user_id: 7 };
const search = {
  uid: 'operator',
  integracaoId: 'account',
  consulta: {
    tipo: 'buscar' as const,
    dominio: 'MLB-T_SHIRTS',
    atributos: [],
    limite: 5,
    offset: 0,
  },
};
describe('read-only MCP access to ML', () => {
  it('checks all siblings, omits other sellers and verifies the selected guide once against ML', async () => {
    const h = chartHarness();
    h.db.seed('integracao', 'account', account);
    const refs = ['documents/integracao/account', 'integracao/account'];
    const docs = refs.map((contaOuterRef, i) => ({
      id: 'sibling' + i,
      ref: { path: 'produtos/p/produtoMercadoLivre/sibling' + i },
      data: () => ({
        contaOuterRef,
        id: 'MLB' + (i + 1),
        category_id: 'MLB12345',
        attributes: null,
      }),
    }));
    function query(rows: unknown[]) {
      return {
        where() {
          return this;
        },
        limit() {
          return this;
        },
        select() {
          return this;
        },
        get: async () => ({ docs: rows, size: rows.length }),
      };
    }
    const memoryCollection = h.db.collection.bind(h.db);
    const db = {
      collection: (path: string) =>
        path === 'produtos/p/produtoMercadoLivre'
          ? query(docs)
          : path === 'produtos'
            ? query([])
            : memoryCollection(path),
      collectionGroup: () => query([]),
    } as unknown as Firestore;
    h.intercept = async (_method, path) => {
      if (path === '/categories/MLB12345')
        return Response.json({ id: 'MLB12345', settings: { catalog_domain: 'MLB-T_SHIRTS' } });
      if (path === '/categories/MLB12345/attributes')
        return Response.json([{ id: 'SIZE_GRID_ID', value_type: 'grid_id' }]);
      // One `GET /items/{id}` per sibling: ML retired the `/items?ids=` Multiget.
      const sibling = /^\/items\/MLB([12])$/.exec(path);
      if (sibling)
        return Response.json({
          id: 'MLB' + sibling[1],
          seller_id: sibling[1] === '1' ? 7 : 8,
          price: '39.9',
          status: 'active',
          sold_quantity: 0,
        });
      return null;
    };
    const result = await readMlPreflight(db, h.api, {
      ...search,
      consulta: {
        tipo: 'anuncios',
        produtoId: 'p',
        linkDocId: null,
        categoria: null,
        tabMediId: 'table',
      },
    });
    expect(result.anuncios).toMatchObject([
      { id: 'MLB1', itens: [{ id: 'MLB1', preco: 39.9, vendas: 0 }] },
      { id: 'MLB2', itens: [] },
    ]);
    expect(result.anuncios?.[1]?.pendencias.join(' ')).toContain('confirmar');
    expect(result.guiasVinculo).toMatchObject([{ guia: { id: '501' } }]);
    expect(h.calls.filter((c) => c.path === '/catalog/charts/501')).toHaveLength(1);
    expect(h.calls.every((c) => c.method === 'GET')).toBe(true);
  });
  it('projects values and full row ids, excluding provider extras and computed SIZE from editable footwear measurements', () => {
    const remote = {
      ...chartHarness().remote,
      main_attribute_id: 'EU_SIZE',
      access_token: 'do not forward',
    };
    const projected = projectOwnedChart(remote, 7, '501');
    expect(projected).not.toHaveProperty('access_token');
    expect(projected.rows?.[0]).toMatchObject({
      id: '501:1',
      varianteUid: null,
      sizeCalculado: { id: 'SIZE', value_name: 'M' },
    });
    expect(projected.rows?.[0]?.attributes).toEqual([
      { id: 'CHEST', value_id: null, value_name: '90.5', unit_id: 'cm' },
    ]);
  });
  it.each([
    { seller_id: 8 },
    { seller_id: undefined },
    { site_id: 'MLA' },
    { id: '502' },
    { chart_status: 'INACTIVE' },
    { type: 'BRAND' },
    { rows: [{ id: '502:1' }] },
    { rows: [{ id: '501:1' }, { id: 1 }] },
  ])('rejects wrong ownership/site/status or inconsistent row ids (%j)', (patch) => {
    expect(() => projectOwnedChart({ ...chartHarness().remote, ...patch }, 7, '501')).toThrow(
      ConsultaInvalida,
    );
  });
  it('verifies the current account, excludes foreign sellers, and never returns arbitrary API fields', async () => {
    const h = chartHarness();
    h.db.seed('integracao', 'account', account);
    h.intercept = async (_method, path) =>
      path.endsWith('/search')
        ? Response.json({
            charts: [
              { ...h.remote, token: 'secret' },
              { ...h.remote, id: '502', seller_id: 8 },
              { ...h.remote, id: '503', type: 'BRAND' },
            ],
          })
        : null;
    const result = await readMlPreflight(h.db as unknown as Firestore, h.api, search);
    expect(result.busca).toEqual({
      guias: [{ id: '501', dominio: 'MLB-T_SHIRTS', nome: 'Shirts' }],
      proximo: null,
    });
    expect(h.calls.map((c) => [c.method, c.path])).toEqual([
      ['GET', '/users/me'],
      ['POST', '/catalog/charts/search'],
    ]);
  });
  it('fails closed before lookup for a different authenticated seller', async () => {
    const h = chartHarness();
    h.db.seed('integracao', 'account', { ...account, user_id: 8 });
    await expect(readMlPreflight(h.db as unknown as Firestore, h.api, search)).rejects.toThrow(
      ConsultaInvalida,
    );
    expect(h.calls.map((c) => c.path)).toEqual(['/users/me']);
  });
});
