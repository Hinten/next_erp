import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Firestore } from 'firebase-admin/firestore';
import { MercadoLivreHttpError } from '@delfrance/integrations-mercado-livre';
import { CANAL_AUDITORIA_DEVOLUCAO } from '@delfrance/schemas';

const h = vi.hoisted(() => ({ listar: vi.fn(), conferir: vi.fn() }));

vi.mock('@delfrance/data/admin/auditoria-devolucao', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@delfrance/data/admin/auditoria-devolucao')>()),
  listarAuditoriasDevidas: h.listar,
  conferirAuditoriaDevolucao: h.conferir,
}));

const { reconferirAuditoriasDevolucaoMl } = await import('./auditoriaSweep');

const db = {} as Firestore;

function devida(n: number) {
  return {
    pedido: { integracaoId: 'int-ml-1', pedidoOrigemId: `ped-${n}`, entradaId: `ent-${n}` },
    auditoria: {},
  };
}

function deps(over: Partial<Parameters<typeof reconferirAuditoriasDevolucaoMl>[1]> = {}) {
  let agoraUs = 1_000;
  return {
    ler: vi.fn(),
    depsDeItem: vi.fn(() => ({ increment: (by: number) => by, agoraUs: (agoraUs += 1) })),
    agoraMs: () => 1_000_000,
    orcamentoMs: 60_000,
    limite: 3,
    logger: { warn: vi.fn() },
    ...over,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  h.conferir.mockResolvedValue({ auditoria: {}, gravado: true, motivoAlvoInvalido: null });
});

describe('reconferirAuditoriasDevolucaoMl', () => {
  it("lists this channel's due audits with the cap and checks each through the core", async () => {
    h.listar.mockResolvedValue([devida(1), devida(2)]);
    const d = deps();
    const r = await reconferirAuditoriasDevolucaoMl(db, d);

    expect(h.listar).toHaveBeenCalledWith(db, {
      canal: CANAL_AUDITORIA_DEVOLUCAO.mercadoLivre,
      agoraUs: 1_000_000_000,
      limite: 3,
    });
    expect(h.conferir).toHaveBeenCalledTimes(2);
    expect(h.conferir.mock.calls[0]?.[1]).toEqual(devida(1).pedido);
    expect(h.conferir.mock.calls[0]?.[2]).toBe(CANAL_AUDITORIA_DEVOLUCAO.mercadoLivre);
    expect(h.conferir.mock.calls[0]?.[3]).toBe(d.ler);
    expect(r).toMatchObject({ devidas: 2, processadas: 2, gravadas: 2, restantes: 0 });
    expect(r.limiteAtingido).toBe(false);
  });

  it('builds the deps PER ITEM — each check carries its own watermark', async () => {
    h.listar.mockResolvedValue([devida(1), devida(2)]);
    const d = deps();
    await reconferirAuditoriasDevolucaoMl(db, d);
    expect(d.depsDeItem).toHaveBeenCalledTimes(2);
    const relogios = h.conferir.mock.calls.map((c) => (c[4] as { agoraUs: number }).agoraUs);
    expect(relogios[0]).not.toBe(relogios[1]);
  });

  it('isolates a Mercado Livre or Firestore failure per item and moves on', async () => {
    h.listar.mockResolvedValue([devida(1), devida(2), devida(3)]);
    h.conferir
      .mockRejectedValueOnce(new MercadoLivreHttpError('ML 500', 500, null))
      .mockRejectedValueOnce(Object.assign(new Error('UNAVAILABLE'), { code: 14 }))
      .mockResolvedValueOnce({ auditoria: {}, gravado: false, motivoAlvoInvalido: null });
    const d = deps();
    const r = await reconferirAuditoriasDevolucaoMl(db, d);
    expect(r.falhas.map((f) => f.entradaId)).toEqual(['ent-1', 'ent-2']);
    expect(r).toMatchObject({ processadas: 1, gravadas: 0, limiteAtingido: true });
    expect(d.logger.warn).toHaveBeenCalledTimes(2);
  });

  it('rethrows anything else — a bug must not report a green run', async () => {
    h.listar.mockResolvedValue([devida(1), devida(2)]);
    h.conferir.mockRejectedValueOnce(new TypeError('bug'));
    await expect(reconferirAuditoriasDevolucaoMl(db, deps())).rejects.toThrow(TypeError);
    expect(h.conferir).toHaveBeenCalledTimes(1);
  });

  it('stops STARTING items when the budget is spent and reports what is left', async () => {
    h.listar.mockResolvedValue([devida(1), devida(2), devida(3)]);
    const tempos = [0, 0, 70_000];
    let i = 0;
    const r = await reconferirAuditoriasDevolucaoMl(
      db,
      deps({ agoraMs: () => tempos[Math.min(i++, tempos.length - 1)] ?? 0 }),
    );
    expect(h.conferir).toHaveBeenCalledTimes(1);
    expect(r.restantes).toBe(2);
    expect(r.processadas).toBe(1);
  });
});
