import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SUPERUSER_MASK } from '@delfrance/schemas';
import { shopeePreflightResult } from '@delfrance/schemas/shopee-preflight';
import { __resetAllReadCaches } from '@delfrance/data/admin/cache';
import {
  SHOPEE_GET_VARIATIONS_PATH,
  ShopeeNetworkError,
  type ShopeeClient,
} from '@delfrance/integrations-shopee';

import { ShopeeContaNotConfiguredError } from '@/lib/shopee/core/shopee';

const h = vi.hoisted(() => ({
  verify: vi.fn(),
  db: vi.fn(),
  active: vi.fn(),
  getUser: vi.fn(),
  loadCtx: vi.fn(),
}));
vi.mock('google-auth-library', () => ({
  OAuth2Client: class {
    verifyIdToken = h.verify;
  },
}));
vi.mock('@/lib/firebase/admin', () => ({
  getAdminFirestore: h.db,
  getAdminAuth: () => ({ getUser: h.getUser }),
}));
vi.mock('@delfrance/data/admin/cargo-claims', () => ({ cachedActiveSuperUser: h.active }));
vi.mock('@/lib/shopee/core/shopee', async (importActual) => {
  const actual = await importActual<typeof import('@/lib/shopee/core/shopee')>();
  return { ...actual, loadShopeeContext: h.loadCtx };
});
const { POST } = await import('./route');

const audience = 'https://shopee.example.invalid/api/internal/mcp/preflight';
const email = 'mcp@example.iam.gserviceaccount.com';
const identidade = {
  email,
  email_verified: true,
  aud: audience,
  iss: 'https://accounts.google.com',
};
const corpo = {
  uid: 'operador',
  integracaoId: 'conta',
  consulta: { tipo: 'categorias' } as Record<string, unknown>,
};
const pedido = (body: unknown = corpo, headers: Record<string, string> = {}) =>
  new Request(audience, {
    method: 'POST',
    headers: { authorization: 'Bearer ' + 'x'.repeat(25), ...headers },
    body: JSON.stringify(body),
  });

const no = (category_id: number, parent_category_id: number, has_children: boolean) => ({
  category_id,
  parent_category_id,
  has_children,
  original_category_name: `orig-${String(category_id)}`,
  display_category_name: `cat-${String(category_id)}`,
});

function contexto(
  conta: Record<string, unknown> = {},
  getCategory: () => Promise<unknown> = async () => ({
    category_list: [no(100, 0, true), no(200, 100, false)],
  }),
) {
  const client = { getCategory } as unknown as ShopeeClient;
  return {
    integracaoId: 'conta',
    conta: { ativo: true, shop_id: 555, ...conta },
    config: { variationsPath: null },
    createShopClient: () => client,
    variationsPath: SHOPEE_GET_VARIATIONS_PATH,
  };
}

beforeEach(() => {
  __resetAllReadCaches();
  vi.stubEnv('ERP_MCP_ENABLED', '1');
  vi.stubEnv('ERP_MCP_SHOPEE_URL', audience);
  vi.stubEnv('ERP_MCP_ML_SERVICE_ACCOUNT', email);
  h.verify.mockResolvedValue({ getPayload: () => identidade });
  h.active.mockResolvedValue(true);
  h.getUser.mockResolvedValue({
    disabled: false,
    customClaims: { permissions: String(SUPERUSER_MASK) },
  });
  h.loadCtx.mockResolvedValue(contexto());
});
afterEach(() => {
  vi.resetAllMocks();
  vi.unstubAllEnvs();
});

describe('quem pode chamar', () => {
  it('sem token, desligado ou sem URL própria: 401, sem verificar nada', async () => {
    expect((await POST(new Request(audience, { method: 'POST' }))).status).toBe(401);
    for (const nome of ['ERP_MCP_ENABLED', 'ERP_MCP_SHOPEE_URL', 'ERP_MCP_ML_SERVICE_ACCOUNT']) {
      vi.stubEnv(nome, undefined);
      expect((await POST(pedido())).status).toBe(401);
      vi.stubEnv('ERP_MCP_ENABLED', '1');
      vi.stubEnv('ERP_MCP_SHOPEE_URL', audience);
    }
    expect(h.verify).not.toHaveBeenCalled();
  });

  it('a URL do backend do Mercado Livre não autoriza este', async () => {
    vi.stubEnv('ERP_MCP_SHOPEE_URL', undefined);
    vi.stubEnv('ERP_MCP_ML_URL', audience);
    expect((await POST(pedido())).status).toBe(401);
  });

  it.each([
    { email: 'outra@example.iam.gserviceaccount.com' },
    { email_verified: false },
    { aud: 'https://ml.example.invalid/api/internal/mcp/preflight' },
    { iss: 'https://tokens.example.invalid' },
  ])('exige a identidade exata %j', async (parte) => {
    h.verify.mockResolvedValue({ getPayload: () => ({ ...identidade, ...parte }) });
    expect((await POST(pedido())).status).toBe(403);
    expect(h.db).not.toHaveBeenCalled();
  });

  it('assinatura inválida: 403', async () => {
    h.verify.mockRejectedValue(new TypeError('assinatura'));
    expect((await POST(pedido())).status).toBe(403);
  });

  it('corpo grande demais: 413, antes de ler o corpo', async () => {
    expect((await POST(pedido(corpo, { 'content-length': '48001' }))).status).toBe(413);
    expect(h.db).not.toHaveBeenCalled();
  });

  it('corpo inválido, caminho injetado ou verbo de escrita: 422, sem Firestore', async () => {
    for (const body of [
      { ...corpo, integracaoId: 'a/b/c' },
      { ...corpo, consulta: { tipo: 'publicar', produtoId: 'P' } },
      { ...corpo, consulta: { tipo: 'categoria', categoryId: '200' } },
    ])
      expect((await POST(pedido(body))).status).toBe(422);
    expect(h.db).not.toHaveBeenCalled();
  });

  it.each([
    ['que não é superusuário ativo', () => h.active.mockResolvedValue(false)],
    ['com login desativado', () => h.getUser.mockResolvedValue({ disabled: true })],
    ['sem a máscara completa', () => h.getUser.mockResolvedValue({ disabled: false })],
  ])('operador %s: 403, sem abrir a conta', async (_nome, preparar) => {
    preparar();
    expect((await POST(pedido())).status).toBe(403);
    expect(h.loadCtx).not.toHaveBeenCalled();
  });
});

describe('a conta e a resposta', () => {
  it('conta inativa ou sem loja: 403', async () => {
    for (const conta of [{ ativo: false }, { shop_id: null }]) {
      h.loadCtx.mockResolvedValue(contexto(conta));
      expect((await POST(pedido())).status).toBe(403);
    }
  });

  it('conta de outro canal ou falha da Shopee: 502, sem vazar a causa', async () => {
    h.loadCtx.mockRejectedValueOnce(new ShopeeContaNotConfiguredError('segredo'));
    const outra = await POST(pedido());
    expect(outra.status).toBe(502);
    expect(await outra.text()).not.toContain('segredo');
    h.loadCtx.mockResolvedValue(
      contexto({}, () => Promise.reject(new ShopeeNetworkError('fora do ar'))),
    );
    expect((await POST(pedido())).status).toBe(502);
  });

  it('responde com a loja da conta, no contrato compartilhado e sem cache', async () => {
    const res = await POST(pedido());
    expect(res.status).toBe(200);
    expect(res.headers.get('cache-control')).toBe('private, no-store');
    expect(shopeePreflightResult.parse(await res.json())).toMatchObject({
      shopId: 555,
      raizes: [{ categoryId: 100, name: 'cat-100', isLeaf: false }],
      anuncios: null,
    });
  });
});
