/**
 * `POST /api/marketplace/shopee/devolucao/auditoria/consulta` — the ROUTE's contract.
 * The core (`consultarDevolucaoNoCanal`) is mocked; its suite in `packages/data` owns
 * "writes nothing" and the refusals.
 *
 * ⚠️ Fixture ids only. Nothing here reaches a network or a real Firestore.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { PERM } from '@delfrance/auth';
import { ShopeeConfigError } from '@delfrance/integrations-shopee';
import {
  CANAL_AUDITORIA_DEVOLUCAO,
  MOTIVO_AUDITORIA_INDISPONIVEL,
  VEREDITO_REPUTACAO_DEVOLUCAO,
  VEREDITO_TARIFAS_DEVOLUCAO,
} from '@delfrance/schemas';

import { FakeDb, asDb } from '@/lib/shopee/testing/fakeDb';

const h = vi.hoisted(() => ({
  verifyIdToken: vi.fn(),
  consultar: vi.fn(),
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
  return { ...actual, consultarDevolucaoNoCanal: h.consultar };
});

const { POST } = await import('./route');
const { CODIGO_CORPO_INVALIDO } = await import('@/lib/shopee/devolucoes/rotaAuditoria');

const URL_ROTA = 'http://localhost:3009/api/marketplace/shopee/devolucao/auditoria/consulta';
const CORPO = { integracaoId: 'int-1', pedidoOrigemId: 'pedido-origem-1' };
const CONSULTA = {
  canal: CANAL_AUDITORIA_DEVOLUCAO.shopee,
  tarifas: { veredito: VEREDITO_TARIFAS_DEVOLUCAO.pendente },
  reputacao: { veredito: VEREDITO_REPUTACAO_DEVOLUCAO.pendente },
};

function autorizar(bits: bigint): void {
  h.verifyIdToken.mockResolvedValue({ uid: 'u1', permissions: bits.toString() });
}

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
  h.consultar.mockReset();
  h.db.atual = asDb(new FakeDb());
  autorizar(PERM.pedido.write);
});

describe('auth', () => {
  it('sem Bearer ⇒ 401, no-store, e o core não roda', async () => {
    const res = await chamar(CORPO, {});
    expect(res.status).toBe(401);
    expect(res.headers.get('Cache-Control')).toBe('no-store');
    expect(h.consultar).not.toHaveBeenCalled();
  });

  it('só `pedido.read` ⇒ 403', async () => {
    autorizar(PERM.pedido.read);
    const res = await chamar(CORPO);
    expect(res.status).toBe(403);
    expect(h.consultar).not.toHaveBeenCalled();
  });
});

describe('o corpo', () => {
  it.each([
    ['JSON quebrado', '{"integracaoId":'],
    ['um campo faltando', { integracaoId: 'int-1' }],
    ['uma entradaId (contrato estrito)', { ...CORPO, entradaId: 'entrada-1' }],
    ['um id com barra', { ...CORPO, pedidoOrigemId: 'a/b' }],
  ])('%s ⇒ 400 com o código, e o core não roda', async (_nome, corpo) => {
    const res = await chamar(corpo);
    expect(res.status).toBe(400);
    expect(res.headers.get('Cache-Control')).toBe('no-store');
    expect(((await res.json()) as { code: string }).code).toBe(CODIGO_CORPO_INVALIDO);
    expect(h.consultar).not.toHaveBeenCalled();
  });
});

describe('a resposta', () => {
  it('200 { consulta } — o core recebe o corpo, o canal shopee e um relógio em µs', async () => {
    h.consultar.mockResolvedValue({ ok: true, consulta: CONSULTA });
    const antes = Date.now() * 1000;
    const res = await chamar(CORPO);
    expect(res.status).toBe(200);
    expect(res.headers.get('Cache-Control')).toBe('no-store');
    expect(await res.json()).toEqual({ consulta: CONSULTA });

    const [, pedido, canal, ler, deps] = h.consultar.mock.calls[0] as [
      unknown,
      unknown,
      unknown,
      unknown,
      { agoraUs: number },
    ];
    expect(pedido).toEqual(CORPO);
    expect(canal).toBe(CANAL_AUDITORIA_DEVOLUCAO.shopee);
    expect(typeof ler).toBe('function');
    expect(deps.agoraUs).toBeGreaterThanOrEqual(antes);
    expect(deps.agoraUs).toBeLessThanOrEqual(Date.now() * 1000);
  });

  it('recusa do core ⇒ 422 com o motivo', async () => {
    h.consultar.mockResolvedValue({
      ok: false,
      motivo: MOTIVO_AUDITORIA_INDISPONIVEL.semDevolucaoNoCanal,
    });
    const res = await chamar(CORPO);
    expect(res.status).toBe(422);
    expect(res.headers.get('Cache-Control')).toBe('no-store');
    expect(await res.json()).toEqual({ error: MOTIVO_AUDITORIA_INDISPONIVEL.semDevolucaoNoCanal });
  });

  it('ShopeeConfigError (nosso) vai pelo mapeador compartilhado — nunca um 200', async () => {
    h.consultar.mockRejectedValue(new ShopeeConfigError('SHOPEE_PARTNER_ID ausente'));
    const res = await chamar(CORPO);
    expect(res.status).toBeGreaterThanOrEqual(500);
    expect(res.headers.get('Cache-Control')).toBe('no-store');
  });

  it('um erro que não é da Shopee é RELANÇADO', async () => {
    h.consultar.mockRejectedValue(new TypeError('bug'));
    await expect(chamar(CORPO)).rejects.toThrow(TypeError);
  });
});
