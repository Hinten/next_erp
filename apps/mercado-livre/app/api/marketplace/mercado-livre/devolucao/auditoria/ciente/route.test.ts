import { beforeEach, describe, expect, it, vi } from 'vitest';
import { PERM } from '@delfrance/auth';
import { CANAL_AUDITORIA_DEVOLUCAO, auditoriaDevolucaoInicial } from '@delfrance/schemas';

const h = vi.hoisted(() => ({ verifyCaller: vi.fn(), ciente: vi.fn() }));

vi.mock('@/lib/firebase/admin', () => ({ getAdminFirestore: () => ({ __db: true }) }));

vi.mock('@/lib/auth/verifyCaller', async (importActual) => {
  const actual = await importActual<typeof import('@/lib/auth/verifyCaller')>();
  return { ...actual, verifyCaller: h.verifyCaller };
});

vi.mock('@delfrance/data/admin/auditoria-devolucao', async (importActual) => ({
  ...(await importActual<typeof import('@delfrance/data/admin/auditoria-devolucao')>()),
  registrarCienteAuditoria: h.ciente,
}));

const { POST } = await import('./route');

function req(body: unknown): Request {
  return new Request(
    'http://localhost:3006/api/marketplace/mercado-livre/devolucao/auditoria/ciente',
    {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: typeof body === 'string' ? body : JSON.stringify(body),
    },
  );
}

const OK = { integracaoId: 'int-ml-1', pedidoOrigemId: 'ped-origem-1', entradaId: 'ent-1' };
const AUDITORIA = {
  ...auditoriaDevolucaoInicial({
    canal: CANAL_AUDITORIA_DEVOLUCAO.mercadoLivre,
    entradaId: OK.entradaId,
    integracaoId: OK.integracaoId,
    criadaEmUs: 1_700_000_000_000_000,
  }),
  cienteEm: 1_700_000_100_000_000,
};

beforeEach(() => {
  vi.clearAllMocks();
  h.verifyCaller.mockResolvedValue({ caller: { uid: 'u1', permissions: undefined } });
  h.ciente.mockResolvedValue(AUDITORIA);
});

describe('POST /devolucao/auditoria/ciente', () => {
  it('is gated on pedido-write and answers the stored block, no-store', async () => {
    const res = await POST(req(OK));
    expect(h.verifyCaller).toHaveBeenCalledWith(expect.anything(), PERM.pedido.write);
    expect(res.status).toBe(200);
    expect(res.headers.get('Cache-Control')).toBe('no-store');
    expect(await res.json()).toEqual({ auditoria: AUDITORIA });
    const [db, pedido, deps] = h.ciente.mock.calls[0] ?? [];
    expect(db).toEqual({ __db: true });
    expect(pedido).toEqual(OK);
    expect(Math.abs((deps as { agoraUs: number }).agoraUs - Date.now() * 1000)).toBeLessThan(
      60_000_000,
    );
  });

  it('404 when there is no audit for that devolução', async () => {
    h.ciente.mockResolvedValue(null);
    const res = await POST(req(OK));
    expect(res.status).toBe(404);
    expect(res.headers.get('Cache-Control')).toBe('no-store');
  });

  it('400 for an invalid body, before any read', async () => {
    const res = await POST(req({ integracaoId: 'x' }));
    expect(res.status).toBe(400);
    expect(h.ciente).not.toHaveBeenCalled();
  });
});
