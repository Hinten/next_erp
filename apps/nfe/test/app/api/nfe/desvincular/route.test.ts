/**
 * Route tests for POST /api/nfe/desvincular — the HTTP contract of "Desvincular
 * NF-e". vi.mock auth + the orchestrator service, so only the route is under
 * test: the permission it asks for, the body it accepts, the caller's uid it
 * hands on, and how each failure maps.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@/lib/nfe/auth', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/nfe/auth')>();
  return { ...actual, verifyCaller: vi.fn() };
});
vi.mock('@/lib/firebase/admin', () => ({ getAdminFirestore: vi.fn(() => ({})) }));
vi.mock('@/lib/nfe/orchestrator', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/nfe/orchestrator')>();
  return { ...actual, desvincularNFe: vi.fn() };
});

import { PERM, verifyCaller } from '@/lib/nfe/auth';
import { desvincularNFe, NFeDesvinculoError, NFePedidoNotFoundError } from '@/lib/nfe/orchestrator';

import { POST } from '../../../../../app/api/nfe/desvincular/route';

const CHAVE = '35260514200166000187550010000000071000000018';

function req(body: unknown = { pedidoId: 'PED-1', nfeId: 's1', chave: CHAVE }): Request {
  return new Request('http://localhost/api/nfe/desvincular', {
    method: 'POST',
    headers: { authorization: 'Bearer t', 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
}

beforeEach(() => {
  vi.mocked(verifyCaller).mockResolvedValue({ caller: { uid: 'u-1', permissions: '0xff' } });
});

afterEach(() => {
  vi.clearAllMocks();
});

describe('POST /api/nfe/desvincular', () => {
  it('asks for fiscal.write AND pedido.write — it writes a fiscal doc and creates a pedido', async () => {
    vi.mocked(desvincularNFe).mockResolvedValue({
      pedidoCopiaId: `desvinc-${CHAVE}`,
      numeroCopia: 'VEN-000042',
      chave: CHAVE,
      reused: false,
    });
    await POST(req());
    expect(verifyCaller).toHaveBeenCalledWith(
      expect.any(Request),
      PERM.fiscal.write | PERM.pedido.write,
    );
  });

  it('200 hands the caller uid to the move and returns the copy', async () => {
    const result = {
      pedidoCopiaId: `desvinc-${CHAVE}`,
      numeroCopia: 'VEN-000042',
      chave: CHAVE,
      reused: true,
    };
    vi.mocked(desvincularNFe).mockResolvedValue(result);
    const res = await POST(req());
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual(result);
    expect(desvincularNFe).toHaveBeenCalledWith(expect.anything(), {
      pedidoId: 'PED-1',
      nfeId: 's1',
      chave: CHAVE,
      uid: 'u-1',
    });
  });

  it('409 carries the refusal code and its pt-BR reason', async () => {
    vi.mocked(desvincularNFe).mockRejectedValue(
      new NFeDesvinculoError('Há uma carta de correção em andamento.', 'CCE_PENDENTE'),
    );
    const res = await POST(req());
    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({
      error: 'Há uma carta de correção em andamento.',
      code: 'CCE_PENDENTE',
    });
  });

  it('404 when the pedido or NF-e is missing', async () => {
    vi.mocked(desvincularNFe).mockRejectedValue(new NFePedidoNotFoundError('PED-1'));
    expect((await POST(req())).status).toBe(404);
  });

  it.each([
    ['a malformed chave', { pedidoId: 'PED-1', nfeId: 's1', chave: '123' }],
    ['no chave', { pedidoId: 'PED-1', nfeId: 's1' }],
    [
      'an unknown key (the uid is never taken from the body)',
      {
        pedidoId: 'PED-1',
        nfeId: 's1',
        chave: CHAVE,
        uid: 'outro',
      },
    ],
  ])('400 for %s, without calling the move', async (_nome, body) => {
    expect((await POST(req(body))).status).toBe(400);
    expect(desvincularNFe).not.toHaveBeenCalled();
  });

  it('an auth failure is answered before the body is read', async () => {
    vi.mocked(verifyCaller).mockResolvedValue({
      error: new Response(null, { status: 403 }) as never,
    });
    expect((await POST(req())).status).toBe(403);
    expect(desvincularNFe).not.toHaveBeenCalled();
  });
});
