/**
 * `runShopeeAuditoriaSweep` — the daily re-check's body. The shared core is
 * replaced through the runner's seams; the core's own behaviour is
 * `packages/data`'s to test. ⚠️ MOCK ids only.
 */
import { describe, expect, it, vi } from 'vitest';

import { ShopeeConfigError, ShopeeNetworkError } from '@delfrance/integrations-shopee';
import type {
  AuditoriaDevida,
  ConferenciaAuditoria,
} from '@delfrance/data/admin/auditoria-devolucao';
import {
  CANAL_AUDITORIA_DEVOLUCAO,
  STATUS_AUDITORIA_DEVOLUCAO,
  type AuditoriaDevolucao,
} from '@delfrance/schemas';

import { FakeDb, asDb } from '../testing/fakeDb';
import { LIMITE_AUDITORIAS_POR_TICK, runShopeeAuditoriaSweep } from './auditoriaSweep';

const NOW_MS = 1_796_083_200_000;

function devida(entradaId: string): AuditoriaDevida {
  return {
    pedido: { integracaoId: 'conta-teste', pedidoOrigemId: `pedido-${entradaId}`, entradaId },
    auditoria: {} as AuditoriaDevolucao,
  };
}

function conferencia(
  status: AuditoriaDevolucao['status'] | null,
  gravado = true,
): ConferenciaAuditoria {
  return {
    auditoria: status === null ? null : ({ status } as AuditoriaDevolucao),
    gravado,
    motivoAlvoInvalido: null,
  } as ConferenciaAuditoria;
}

function logger() {
  return { info: vi.fn(), warn: vi.fn() };
}

describe('runShopeeAuditoriaSweep', () => {
  it('lista as devidas do canal shopee com o relógio em µs e o limite, e confere cada uma', async () => {
    const listar = vi.fn(async () => [devida('a'), devida('b'), devida('c')]);
    const conferir = vi
      .fn()
      .mockResolvedValueOnce(conferencia(STATUS_AUDITORIA_DEVOLUCAO.pendente))
      .mockResolvedValueOnce(conferencia(STATUS_AUDITORIA_DEVOLUCAO.concluida, false))
      .mockResolvedValueOnce(conferencia(null, false));
    const ler = vi.fn();
    const criarLeitor = vi.fn(() => ler);

    const r = await runShopeeAuditoriaSweep(asDb(new FakeDb()), {
      nowMs: NOW_MS,
      listar: listar as never,
      conferir: conferir as never,
      criarLeitor: criarLeitor as never,
    });

    expect(listar).toHaveBeenCalledWith(expect.anything(), {
      canal: CANAL_AUDITORIA_DEVOLUCAO.shopee,
      agoraUs: NOW_MS * 1000,
      limite: LIMITE_AUDITORIAS_POR_TICK,
    });
    // ONE reader (and so ONE metric cache) for the whole tick.
    expect(criarLeitor).toHaveBeenCalledTimes(1);
    expect(conferir).toHaveBeenCalledTimes(3);
    expect(conferir.mock.calls[0]?.[2]).toBe(CANAL_AUDITORIA_DEVOLUCAO.shopee);
    expect(conferir.mock.calls[0]?.[3]).toBe(ler);
    expect(r).toEqual({
      devidas: 3,
      conferidas: 3,
      gravadas: 1,
      porStatus: {
        [STATUS_AUDITORIA_DEVOLUCAO.pendente]: 1,
        [STATUS_AUDITORIA_DEVOLUCAO.concluida]: 1,
      },
      alvosInvalidos: 1,
      erros: [],
    });
  });

  it('um erro por item da Shopee é CONTIDO: o item seguinte ainda roda', async () => {
    const log = logger();
    const conferir = vi
      .fn()
      .mockRejectedValueOnce(new ShopeeNetworkError('caiu'))
      .mockResolvedValueOnce(conferencia(STATUS_AUDITORIA_DEVOLUCAO.pendente));
    const r = await runShopeeAuditoriaSweep(asDb(new FakeDb()), {
      nowMs: NOW_MS,
      logger: log,
      listar: (async () => [devida('a'), devida('b')]) as never,
      conferir: conferir as never,
      criarLeitor: (() => vi.fn()) as never,
    });
    expect(conferir).toHaveBeenCalledTimes(2);
    expect(r.conferidas).toBe(1);
    expect(r.erros).toEqual([{ entradaId: 'a', erro: 'ShopeeNetworkError' }]);
    expect(log.warn).toHaveBeenCalledTimes(1);
  });

  it('ShopeeConfigError (NOSSO) e um bug FALHAM o tique — nunca contidos', async () => {
    for (const erro of [new ShopeeConfigError('env ausente'), new TypeError('bug')]) {
      await expect(
        runShopeeAuditoriaSweep(asDb(new FakeDb()), {
          nowMs: NOW_MS,
          listar: (async () => [devida('a'), devida('b')]) as never,
          conferir: vi.fn().mockRejectedValue(erro) as never,
          criarLeitor: (() => vi.fn()) as never,
        }),
      ).rejects.toBe(erro);
    }
  });

  it('nada devido → nada conferido', async () => {
    const conferir = vi.fn();
    const r = await runShopeeAuditoriaSweep(asDb(new FakeDb()), {
      nowMs: NOW_MS,
      limite: 5,
      listar: (async () => []) as never,
      conferir: conferir as never,
      criarLeitor: (() => vi.fn()) as never,
    });
    expect(conferir).not.toHaveBeenCalled();
    expect(r.devidas).toBe(0);
  });
});
