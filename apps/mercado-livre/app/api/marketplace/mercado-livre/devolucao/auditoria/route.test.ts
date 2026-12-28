import { beforeEach, describe, expect, it, vi } from 'vitest';
import { NextResponse } from 'next/server';
import { PERM } from '@delfrance/auth';
import {
  CANAL_AUDITORIA_DEVOLUCAO,
  MOTIVO_AUDITORIA_INDISPONIVEL,
  auditoriaDevolucaoInicial,
} from '@delfrance/schemas';
import { MercadoLivreConfigError } from '@/lib/marketplace/core/mercadoLivre';

const h = vi.hoisted(() => ({
  verifyCaller: vi.fn(),
  conferir: vi.fn(),
  criarLeitor: vi.fn(),
}));

vi.mock('@/lib/firebase/admin', () => ({ getAdminFirestore: () => ({ __db: true }) }));

vi.mock('@/lib/auth/verifyCaller', async (importActual) => {
  const actual = await importActual<typeof import('@/lib/auth/verifyCaller')>();
  return { ...actual, verifyCaller: h.verifyCaller };
});

vi.mock('@delfrance/data/admin/auditoria-devolucao', async (importActual) => ({
  ...(await importActual<typeof import('@delfrance/data/admin/auditoria-devolucao')>()),
  conferirAuditoriaDevolucao: h.conferir,
}));

vi.mock('@/lib/marketplace/devolucoes/auditoriaLeitura', async (importActual) => ({
  ...(await importActual<typeof import('@/lib/marketplace/devolucoes/auditoriaLeitura')>()),
  criarLeitorAuditoriaMl: h.criarLeitor,
}));

const { POST } = await import('./route');

function req(body: unknown): Request {
  return new Request('http://localhost:3006/api/marketplace/mercado-livre/devolucao/auditoria', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: typeof body === 'string' ? body : JSON.stringify(body),
  });
}

const OK = { integracaoId: 'int-ml-1', pedidoOrigemId: 'ped-origem-1', entradaId: 'ent-1' };
const LEITOR = vi.fn();
const AUDITORIA = auditoriaDevolucaoInicial({
  canal: CANAL_AUDITORIA_DEVOLUCAO.mercadoLivre,
  entradaId: OK.entradaId,
  integracaoId: OK.integracaoId,
  criadaEmUs: 1_700_000_000_000_000,
});

beforeEach(() => {
  vi.clearAllMocks();
  h.verifyCaller.mockResolvedValue({ caller: { uid: 'u1', permissions: undefined } });
  h.criarLeitor.mockReturnValue(LEITOR);
  h.conferir.mockResolvedValue({ auditoria: AUDITORIA, gravado: true, motivoAlvoInvalido: null });
});

describe('POST /devolucao/auditoria', () => {
  it('is gated on pedido-write — it writes the audit incidente', async () => {
    const res = await POST(req(OK));
    expect(res.status).toBe(200);
    expect(h.verifyCaller).toHaveBeenCalledWith(expect.anything(), PERM.pedido.write);
    expect(h.verifyCaller).not.toHaveBeenCalledWith(expect.anything(), PERM.pedido.read);
  });

  it('answers the auth failure as-is, never reaching the core', async () => {
    h.verifyCaller.mockResolvedValue({
      error: NextResponse.json({ error: 'no' }, { status: 403 }),
    });
    const res = await POST(req(OK));
    expect(res.status).toBe(403);
    expect(res.headers.get('Cache-Control')).toBe('no-store');
    expect(h.conferir).not.toHaveBeenCalled();
  });

  it('runs ONE check through the core with this channel, the ML reader and µs deps', async () => {
    const res = await POST(req(OK));
    expect(res.status).toBe(200);
    expect(res.headers.get('Cache-Control')).toBe('no-store');
    expect(await res.json()).toEqual({ auditoria: AUDITORIA });

    const [db, pedido, canal, ler, deps] = h.conferir.mock.calls[0] ?? [];
    expect(db).toEqual({ __db: true });
    expect(pedido).toEqual(OK);
    expect(canal).toBe(CANAL_AUDITORIA_DEVOLUCAO.mercadoLivre);
    expect(ler).toBe(LEITOR);
    const { agoraUs, increment } = deps as { agoraUs: number; increment: unknown };
    // µs, not ms: within a minute of now × 1000.
    expect(Math.abs(agoraUs - Date.now() * 1000)).toBeLessThan(60_000_000);
    expect(typeof increment).toBe('function');
  });

  it.each([
    ['not JSON', '{nope'],
    ['missing entradaId', { integracaoId: 'int-ml-1', pedidoOrigemId: 'p' }],
    ['an extra key (strict)', { ...OK, extra: 1 }],
    ['a path-forking id', { ...OK, entradaId: 'a/b' }],
  ])('400 for a body that is %s — before any read', async (_nome, body) => {
    const res = await POST(req(body));
    expect(res.status).toBe(400);
    expect(res.headers.get('Cache-Control')).toBe('no-store');
    expect(h.conferir).not.toHaveBeenCalled();
  });

  it('422 { error: motivoAlvoInvalido } when no audit exists for an invalid target', async () => {
    h.conferir.mockResolvedValue({
      auditoria: null,
      gravado: false,
      motivoAlvoInvalido: MOTIVO_AUDITORIA_INDISPONIVEL.pedidoNaoImportado,
    });
    const res = await POST(req(OK));
    expect(res.status).toBe(422);
    expect(await res.json()).toEqual({ error: MOTIVO_AUDITORIA_INDISPONIVEL.pedidoNaoImportado });
  });

  it('200 when an audit exists even though the target became invalid (closed as indisponivel)', async () => {
    h.conferir.mockResolvedValue({
      auditoria: AUDITORIA,
      gravado: true,
      motivoAlvoInvalido: MOTIVO_AUDITORIA_INDISPONIVEL.auditoriaNaoAplicavel,
    });
    const res = await POST(req(OK));
    expect(res.status).toBe(200);
  });

  it('maps a known ML/server error through the shared responder, no-store', async () => {
    h.conferir.mockRejectedValue(new MercadoLivreConfigError('sem segredo'));
    const res = await POST(req(OK));
    expect(res.status).toBe(500);
    expect(res.headers.get('Cache-Control')).toBe('no-store');
  });

  it('rethrows anything else', async () => {
    h.conferir.mockRejectedValue(new TypeError('bug'));
    await expect(POST(req(OK))).rejects.toThrow(TypeError);
  });
});
