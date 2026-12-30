import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { __resetAllReadCaches } from '@delfrance/data/admin/cache';
import { MercadoLivreReauthRequiredError } from '@delfrance/integrations-mercado-livre';
import { INTEGRACAO_TIPO } from '@delfrance/schemas';
import { mlPreflightSchema } from '@delfrance/schemas/mercado-livre';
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
beforeEach(() => {
  __resetAllReadCaches();
});
afterEach(() => {
  __resetAllReadCaches();
  vi.restoreAllMocks();
});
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
        return Response.json({
          id: 'MLB12345',
          settings: { catalog_domain: 'MLB-T_SHIRTS' },
          path_from_root: [
            { id: 'MLB1', name: 'Roupas' },
            { id: 'MLB12345', name: 'Camisetas' },
          ],
        });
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
    expect(result.categorias).toMatchObject([
      { category_id: 'MLB12345', leaf: true, usaGuia: true, caminho: ['Roupas', 'Camisetas'] },
    ]);
    expect(result.guiasVinculo).toMatchObject([{ guia: { id: '501' } }]);
    expect(h.calls.filter((c) => c.path === '/catalog/charts/501')).toHaveLength(1);
    expect(h.calls.every((c) => c.method === 'GET')).toBe(true);
  });
  describe('what a published family already holds on ML', () => {
    async function audit(link: Record<string, unknown>, family: () => Response) {
      const h = chartHarness();
      h.db.seed('integracao', 'account', account);
      const query = (docs: unknown[]) => {
        const q = {
          where: () => q,
          limit: () => q,
          select: () => q,
          get: async () => ({ docs, size: docs.length }),
        };
        return q;
      };
      const collection = h.db.collection.bind(h.db);
      const db = {
        collection: (path: string) =>
          path === 'produtos/p/produtoMercadoLivre'
            ? query([
                {
                  id: 'a',
                  ref: { path: path + '/a' },
                  data: () => ({ contaOuterRef: 'integracao/account', attributes: null, ...link }),
                },
              ])
            : path === 'produtos'
              ? query([{}, {}])
              : collection(path),
        collectionGroup: () => query([{ get: () => 'MLB1' }, { get: () => 'MLB2' }]),
      } as unknown as Firestore;
      h.intercept = async (_method, path) => {
        const id = /^\/items\/(MLB\d)$/.exec(path)?.[1];
        if (id)
          return Response.json({
            id,
            seller_id: 7,
            status: 'active',
            family_id: 99,
            attributes: [
              { id: 'MODEL', value_id: null, value_name: 'Conjunto' },
              { id: 'COLOR', value_id: '283161', value_name: 'Azul-marinho' },
              { id: 'MATERIAL', value_name: 'Algodão' },
            ],
          });
        return path === '/user-products-families/99' ? family() : null;
      };
      const result = await readMlPreflight(db, h.api, {
        ...search,
        consulta: { tipo: 'anuncios', produtoId: 'p', linkDocId: null, categoria: null },
      });
      const reads = h.calls.filter((c) => c.path.startsWith('/user-products-families'));
      return { anuncio: result.anuncios![0]!, reads: reads.length };
    }
    const family = () =>
      Response.json({
        family_id: 99,
        attributes: [{ id: 'MODEL' }, { id: 'LINE' }],
        child_attributes_ids: ['COLOR'],
      });

    it('gives the shared attributes with their values, reading the family once', async () => {
      const { anuncio, reads } = await audit({ id: '99', isUserProductModel: true }, family);
      expect(anuncio.agrupamento).toEqual([
        { id: 'MODEL', value_id: null, value_name: 'Conjunto' },
        { id: 'LINE', value_id: null, value_name: null },
      ]);
      expect(reads).toBe(1);
    });
    it('reads no family for a listing in the old format', async () => {
      const { anuncio, reads } = await audit({ id: 'MLB1' }, family);
      expect(anuncio).not.toHaveProperty('agrupamento');
      expect(reads).toBe(0);
    });
    it('reports a family ML no longer has, and does not hide any other failure', async () => {
      const failing = (status: number) => () => Response.json({}, { status });
      const link = { id: '99', isUserProductModel: true };
      const { anuncio } = await audit(link, failing(404));
      expect(anuncio).not.toHaveProperty('agrupamento');
      expect(anuncio.pendencias.join(' ')).toContain('não encontrou a família');
      await expect(audit(link, failing(500))).rejects.toThrow();
    });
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

describe('category research for the MCP, with no product involved', () => {
  const consulta = { tipo: 'categorias' as const, termo: null, categoria: null };
  const research = (
    h: ReturnType<typeof chartHarness>,
    q: Partial<{ termo: string; categoria: string }>,
  ) =>
    readMlPreflight(h.db as unknown as Firestore, h.api, {
      ...search,
      consulta: { ...consulta, ...q },
    });
  /** Invented tree: MLB1 Roupas > MLB2 Vestidos (leaf). */
  function harness(suggestions: unknown[] = [{ category_id: 'MLB2', category_name: 'Vestidos' }]) {
    const h = chartHarness();
    h.db.seed('integracao', 'account', account);
    const routes: Record<string, () => unknown> = {
      '/sites/MLB/domain_discovery/search': () => suggestions,
      '/sites/MLB/categories': () => [{ id: 'MLB1', name: 'Roupas' }, { id: 'MLB9' }],
      '/categories/MLB1': () => ({
        id: 'MLB1',
        name: 'Roupas',
        path_from_root: [{ id: 'MLB1', name: 'Roupas' }],
        children_categories: [{ id: 'MLB2', name: 'Vestidos', total_items_in_this_category: 5 }],
      }),
      '/categories/MLB2/attributes': () => [
        { id: 'GENDER', name: 'Gênero', value_type: 'list', tags: { required: true } },
        { id: 'SIZE_GRID_ID', value_type: 'grid_id' },
      ],
    };
    h.intercept = async (_method, path) => {
      if (routes[path]) return Response.json(routes[path]());
      const id = /^\/categories\/(MLB\d+)$/.exec(path)?.[1];
      if (!id) return null;
      if (id === 'MLB404') return Response.json({}, { status: 404 });
      return Response.json({
        id,
        path_from_root: [
          { id: 'MLB1', name: 'Roupas' },
          { id, name: 'Vestidos' },
        ],
        children_categories: [],
      });
    };
    return h;
  }
  const paths = (h: ReturnType<typeof chartHarness>) => h.calls.map((c) => c.path);

  it('suggests in ML order with the full path, reading at most eight categories', async () => {
    const h = harness(
      Array.from({ length: 12 }, (_, i) => ({
        category_id: 'MLB' + String(20 - i),
        category_name: 'Vestidos',
      })),
    );
    const { navegacao, categorias } = await research(h, { termo: 'vestido infantil' });
    expect(categorias).toBeUndefined();
    expect(navegacao?.itens.map((i) => i.category_id)).toEqual(
      Array.from({ length: 8 }, (_, i) => 'MLB' + String(20 - i)),
    );
    expect(navegacao?.itens[0]).toEqual({
      category_id: 'MLB20',
      nome: 'Vestidos',
      caminho: ['Roupas', 'Vestidos'],
      leaf: true,
    });
    // The account check, the search and one read per suggestion.
    expect(h.calls).toHaveLength(10);
    expect(h.calls.every((c) => c.method === 'GET')).toBe(true);
    await research(h, { termo: 'vestido infantil' });
    expect(paths(h).slice(10)).toEqual(['/users/me']);
  });
  it('keeps a suggestion whose path cannot be read, without claiming it is a leaf', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const h = harness([{ category_id: 'MLB2' }, { category_id: 'MLB404', category_name: 'Saias' }]);
    expect((await research(h, { termo: 'saia' })).navegacao?.itens).toMatchObject([
      { category_id: 'MLB2', leaf: true },
      { category_id: 'MLB404', nome: 'Saias', caminho: null, leaf: null },
    ]);
  });
  it('does not hide a revoked login behind suggestions with no path', async () => {
    const h = harness();
    const { api } = h;
    vi.spyOn(api, 'getCategory').mockRejectedValue(
      new MercadoLivreReauthRequiredError('refresh_failed', 'morto'),
    );
    await expect(research(h, { termo: 'vestido' })).rejects.toThrow(
      MercadoLivreReauthRequiredError,
    );
  });
  it('walks the tree one level at a time and gives the attributes of a leaf', async () => {
    const h = harness();
    expect((await research(h, {})).navegacao).toEqual({
      caminho: null,
      itens: [
        { category_id: 'MLB1', nome: 'Roupas', caminho: null, leaf: null },
        { category_id: 'MLB9', nome: null, caminho: null, leaf: null },
      ],
    });
    const middle = await research(h, { categoria: 'MLB1' });
    expect(middle.categorias).toBeUndefined();
    expect(middle.navegacao).toEqual({
      caminho: ['Roupas'],
      itens: [{ category_id: 'MLB2', nome: 'Vestidos', caminho: null, leaf: null }],
    });
    // ML has no attributes for a category that is not a leaf.
    expect(paths(h)).not.toContain('/categories/MLB1/attributes');
    const leaf = await research(h, { categoria: 'MLB2' });
    expect(leaf.navegacao).toBeUndefined();
    expect(leaf.categorias).toMatchObject([
      {
        category_id: 'MLB2',
        leaf: true,
        usaGuia: true,
        caminho: ['Roupas', 'Vestidos'],
        atributos: [{ id: 'GENDER', required: true }],
      },
    ]);
    expect(h.calls.every((c) => c.method === 'GET')).toBe(true);
  });
  it('accepts a text or a category, never both, and nothing that is not an ML category', () => {
    const parse = (q: Record<string, unknown>) =>
      mlPreflightSchema.safeParse({ ...search, consulta: { ...consulta, ...q } }).success;
    expect(parse({})).toBe(true);
    expect(parse({ termo: 'vestido' })).toBe(true);
    expect(parse({ categoria: 'MLB2' })).toBe(true);
    for (const wrong of [
      { termo: 'vestido', categoria: 'MLB2' },
      { termo: 'v' },
      { termo: 'v'.repeat(121) },
      { categoria: '../users/me' },
      { categoria: 'MLA2' },
      { url: 'https://example.invalid' },
    ])
      expect(parse(wrong), JSON.stringify(wrong)).toBe(false);
  });
});
