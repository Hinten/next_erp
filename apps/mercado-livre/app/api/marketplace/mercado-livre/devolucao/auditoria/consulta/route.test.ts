import { beforeEach, describe, expect, it, vi } from 'vitest';
import { NextResponse } from 'next/server';
import { PERM } from '@delfrance/auth';
import { CANAL_AUDITORIA_DEVOLUCAO, MOTIVO_AUDITORIA_INDISPONIVEL } from '@delfrance/schemas';
import { MercadoLivreConfigError } from '@/lib/marketplace/core/mercadoLivre';

const h = vi.hoisted(() => ({
  verifyCaller: vi.fn(),
  consultar: vi.fn(),
  criarLeitor: vi.fn(),
}));

vi.mock('@/lib/firebase/admin', () => ({ getAdminFirestore: () => ({ __db: true }) }));

vi.mock('@/lib/auth/verifyCaller', async (importActual) => ({
  ...(await importActual<typeof import('@/lib/auth/verifyCaller')>()),
  verifyCaller: h.verifyCaller,
}));

vi.mock('@delfrance/data/admin/auditoria-devolucao', async (importActual) => ({
  ...(await importActual<typeof import('@delfrance/data/admin/auditoria-devolucao')>()),
  consultarDevolucaoNoCanal: h.consultar,
}));

vi.mock('@/lib/marketplace/devolucoes/auditoriaLeitura', async (importActual) => ({
  ...(await importActual<typeof import('@/lib/marketplace/devolucoes/auditoriaLeitura')>()),
  criarLeitorAuditoriaMl: h.criarLeitor,
}));

const { POST } = await import('./route');

function req(body: unknown): Request {
  return new Request(
    'http://localhost:3006/api/marketplace/mercado-livre/devolucao/auditoria/consulta',
    {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: typeof body === 'string' ? body : JSON.stringify(body),
    },
  );
}

const OK = { integracaoId: 'int-ml-1', pedidoOrigemId: 'ped-origem-1' };
const LEITOR = vi.fn();
const CONSULTA = { canal: CANAL_AUDITORIA_DEVOLUCAO.mercadoLivre, conferidoEmUs: 1 };

beforeEach(() => {
  vi.clearAllMocks();
  h.verifyCaller.mockResolvedValue({ caller: { uid: 'u1', permissions: undefined } });
  h.criarLeitor.mockReturnValue(LEITOR);
  h.consultar.mockResolvedValue({ ok: true, consulta: CONSULTA });
});

describe('POST /devolucao/auditoria/consulta', () => {
  it('is gated on pedido-write, and answers the auth failure as-is', async () => {
    h.verifyCaller.mockResolvedValue({
      error: NextResponse.json({ error: 'no' }, { status: 403 }),
    });
    const res = await POST(req(OK));
    expect(h.verifyCaller).toHaveBeenCalledWith(expect.anything(), PERM.pedido.write);
    expect(res.status).toBe(403);
    expect(res.headers.get('Cache-Control')).toBe('no-store');
    expect(h.consultar).not.toHaveBeenCalled();
  });

  it('asks through the core with this channel, the ML reader and a µs clock', async () => {
    const res = await POST(req(OK));
    expect(res.status).toBe(200);
    expect(res.headers.get('Cache-Control')).toBe('no-store');
    expect(await res.json()).toEqual({ consulta: CONSULTA });

    const [db, pedido, canal, ler, deps] = h.consultar.mock.calls[0] ?? [];
    expect(db).toEqual({ __db: true });
    expect(pedido).toEqual(OK);
    expect(canal).toBe(CANAL_AUDITORIA_DEVOLUCAO.mercadoLivre);
    expect(ler).toBe(LEITOR);
    // µs, not ms: within a minute of now × 1000.
    const { agoraUs } = deps as { agoraUs: number };
    expect(Math.abs(agoraUs - Date.now() * 1000)).toBeLessThan(60_000_000);
  });

  it.each([
    ['not JSON', '{nope'],
    ['missing pedidoOrigemId', { integracaoId: 'int-ml-1' }],
    ['carrying an entradaId (strict)', { ...OK, entradaId: 'ent-1' }],
    ['a path-forking id', { ...OK, pedidoOrigemId: 'a/b' }],
  ])('400 for a body that is %s — before any read', async (_nome, body) => {
    const res = await POST(req(body));
    expect(res.status).toBe(400);
    expect(res.headers.get('Cache-Control')).toBe('no-store');
    expect(h.consultar).not.toHaveBeenCalled();
  });

  it('422 { error } when ML shows no claim', async () => {
    const motivo = MOTIVO_AUDITORIA_INDISPONIVEL.semDevolucaoNoCanal;
    h.consultar.mockResolvedValue({ ok: false, motivo });
    const res = await POST(req(OK));
    expect(res.status).toBe(422);
    expect(await res.json()).toEqual({ error: motivo });
  });

  it('maps a known server error through the shared responder, and rethrows the rest', async () => {
    h.consultar.mockRejectedValueOnce(new MercadoLivreConfigError('sem segredo'));
    const res = await POST(req(OK));
    expect(res.status).toBe(500);
    expect(res.headers.get('Cache-Control')).toBe('no-store');
    h.consultar.mockRejectedValueOnce(new TypeError('bug'));
    await expect(POST(req(OK))).rejects.toThrow(TypeError);
  });
});
