/**
 * `POST /api/marketplace/shopee/devolucao/auditoria/ciente` — the ROUTE's
 * contract: PERM bit, body ladder (400), 200 / 404 mapping of the shared core's
 * `registrarCienteAuditoria`, `Cache-Control: no-store`. The core is mocked —
 * `packages/data` owns its idempotence and the aviso resolution.
 *
 * ⚠️ Fixture ids only.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { PERM } from '@delfrance/auth';
import { STATUS_AUDITORIA_DEVOLUCAO } from '@delfrance/schemas';

import { FakeDb, asDb } from '@/lib/shopee/testing/fakeDb';

const h = vi.hoisted(() => ({
  verifyIdToken: vi.fn(),
  ciente: vi.fn(),
  db: { atual: null as unknown },
}));

vi.mock('@/lib/firebase/admin', () => ({
  getAdminAuth: () => ({ verifyIdToken: h.verifyIdToken }),
  getAdminFirestore: () => h.db.atual,
  getAdminApp: () => {
    throw new Error('o app admin REAL não pode ser usado por este teste');
  },
  tryGetAdminBucket: () => null,
}));

vi.mock('@delfrance/data/admin/auditoria-devolucao', async (importActual) => {
  const actual = await importActual<typeof import('@delfrance/data/admin/auditoria-devolucao')>();
  return { ...actual, registrarCienteAuditoria: h.ciente };
});

const { POST } = await import('./route');
const { CODIGO_AUDITORIA_INEXISTENTE, CODIGO_CORPO_INVALIDO } =
  await import('@/lib/shopee/devolucoes/rotaAuditoria');

const URL_ROTA = 'http://localhost:3009/api/marketplace/shopee/devolucao/auditoria/ciente';
const CORPO = { integracaoId: 'int-1', pedidoOrigemId: 'pedido-origem-1', entradaId: 'entrada-1' };

function chamar(corpo: unknown, headers: Record<string, string> = { authorization: 'Bearer t' }) {
  return POST(
    new Request(URL_ROTA, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...headers },
      body: typeof corpo === 'string' ? corpo : JSON.stringify(corpo),
    }),
  );
}

beforeEach(() => {
  h.verifyIdToken.mockReset();
  h.ciente.mockReset();
  h.db.atual = asDb(new FakeDb());
  h.verifyIdToken.mockResolvedValue({ uid: 'u1', permissions: PERM.pedido.write.toString() });
});

describe('ciente', () => {
  it('sem Bearer ⇒ 401 e nada registrado', async () => {
    const res = await chamar(CORPO, {});
    expect(res.status).toBe(401);
    expect(h.ciente).not.toHaveBeenCalled();
  });

  it('só `pedido.read` ⇒ 403', async () => {
    h.verifyIdToken.mockResolvedValue({ uid: 'u1', permissions: PERM.pedido.read.toString() });
    expect((await chamar(CORPO)).status).toBe(403);
    expect(h.ciente).not.toHaveBeenCalled();
  });

  it('corpo inválido ⇒ 400', async () => {
    const res = await chamar({ integracaoId: 'int-1' });
    expect(res.status).toBe(400);
    expect(((await res.json()) as { code: string }).code).toBe(CODIGO_CORPO_INVALIDO);
    expect(h.ciente).not.toHaveBeenCalled();
  });

  it('200 { auditoria } com o relógio em µs', async () => {
    const auditoria = { status: STATUS_AUDITORIA_DEVOLUCAO.concluida, cienteEm: 1 };
    h.ciente.mockResolvedValue(auditoria);
    const antes = Date.now() * 1000;
    const res = await chamar(CORPO);
    expect(res.status).toBe(200);
    expect(res.headers.get('Cache-Control')).toBe('no-store');
    expect(await res.json()).toEqual({ auditoria });
    const [, pedido, deps] = h.ciente.mock.calls[0] as [unknown, unknown, { agoraUs: number }];
    expect(pedido).toEqual(CORPO);
    expect(deps.agoraUs).toBeGreaterThanOrEqual(antes);
  });

  it('sem auditoria ⇒ 404 com o código', async () => {
    h.ciente.mockResolvedValue(null);
    const res = await chamar(CORPO);
    expect(res.status).toBe(404);
    expect(res.headers.get('Cache-Control')).toBe('no-store');
    expect(((await res.json()) as { code: string }).code).toBe(CODIGO_AUDITORIA_INEXISTENTE);
  });
});
