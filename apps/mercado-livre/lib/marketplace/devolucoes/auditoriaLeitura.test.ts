/**
 * The Mercado Livre audit READER — what it reads and how each failure is
 * classified. A fake Firestore (just the two subcollections it lists) and a fake
 * API; every id and amount is a MOCK.
 */
import { describe, expect, it, vi } from 'vitest';
import type { Firestore } from 'firebase-admin/firestore';
import {
  MercadoLivreHttpError,
  MercadoLivreNetworkError,
  MercadoLivreReauthRequiredError,
  MercadoLivreValidationError,
  mlClaimSchema,
  type MercadoLivreApi,
} from '@delfrance/integrations-mercado-livre';
import type { AlvoAuditoria } from '@delfrance/data/admin/auditoria-devolucao';
import {
  CANAL_AUDITORIA_DEVOLUCAO,
  MOTIVO_AUDITORIA_INDISPONIVEL,
  ORIGEM_INCIDENTE,
  VEREDITO_REPUTACAO_DEVOLUCAO,
  VEREDITO_TARIFAS_DEVOLUCAO,
} from '@delfrance/schemas';

import { MercadoLivreContaNotConfiguredError } from '../core/mercadoLivre';
import {
  ContaMercadoLivreDesconectadaError,
  classificarFalhaLeitura,
  criarLeitorAuditoriaMl,
} from './auditoriaLeitura';

const PEDIDO = 'ped-origem-1';
const ORDER_A = '2000000000000101';
const ORDER_B = '2000000000000102';
const PACK = '2000000000000500';

function fakeDb(colecoes: Record<string, Record<string, Record<string, unknown>>>): Firestore {
  return {
    collection: (path: string) => ({
      get: async () => ({
        docs: Object.entries(colecoes[path] ?? {}).map(([id, data]) => ({ id, data: () => data })),
      }),
    }),
  } as unknown as Firestore;
}

const alvo: AlvoAuditoria = {
  canal: CANAL_AUDITORIA_DEVOLUCAO.mercadoLivre,
  integracaoId: 'int-ml-1',
  pedidoOrigemId: PEDIDO,
  entradaId: 'ent-1',
  origem: {},
  numeroPedido: PACK,
};

function claim(id: number, status = 'closed') {
  return mlClaimSchema.parse({
    id,
    resource_id: Number(ORDER_A),
    resource: 'order',
    status,
    date_created: '2026-12-01T10:00:00.000-03:00',
  });
}

function fakeApi(over: Partial<MercadoLivreApi> = {}): MercadoLivreApi {
  return {
    searchClaims: vi.fn(async () => ({ paging: {}, data: [] })),
    getClaim: vi.fn(async (id: number) => claim(id)),
    getClaimAffectsReputation: vi.fn(async () => ({
      affects_reputation: 'not_affected',
      has_incentive: null,
      due_date: null,
    })),
    getClaimReturns: vi.fn(async () => null),
    getClaimReturnCost: vi.fn(async () => null),
    getBillingOrderDetails: vi.fn(async () => [
      {
        order_id: Number(ORDER_A),
        details: [
          {
            charge_info: {
              detail_id: 1,
              transaction_detail: 'Tarifa de venda',
              detail_amount: 10,
              detail_type: 'CHARGE',
              detail_sub_type: 'CV',
              creation_date_time: null,
              status: null,
            },
          },
        ],
      },
    ]),
    ...over,
  } as unknown as MercadoLivreApi;
}

const http = (status: number) => new MercadoLivreHttpError(`ML ${status}`, status, null);

describe('classificarFalhaLeitura', () => {
  it('billing 401/403 ⇒ sem-permissao-faturamento', () => {
    const r401 = new MercadoLivreReauthRequiredError('refresh_failed', 'x', 401);
    expect(classificarFalhaLeitura(r401, 'faturamento')).toBe(
      MOTIVO_AUDITORIA_INDISPONIVEL.semPermissaoFaturamento,
    );
    expect(classificarFalhaLeitura(http(403), 'faturamento')).toBe(
      MOTIVO_AUDITORIA_INDISPONIVEL.semPermissaoFaturamento,
    );
  });

  it('affects-reputation 403 ⇒ sem-permissao-metricas; its 404 ⇒ erro-do-canal', () => {
    expect(classificarFalhaLeitura(http(403), 'reputacao')).toBe(
      MOTIVO_AUDITORIA_INDISPONIVEL.semPermissaoMetricas,
    );
    expect(classificarFalhaLeitura(http(404), 'reputacao')).toBe(
      MOTIVO_AUDITORIA_INDISPONIVEL.erroDoCanal,
    );
  });

  it('5xx, network and drifted bodies ⇒ erro-do-canal', () => {
    expect(classificarFalhaLeitura(http(503), 'faturamento')).toBe(
      MOTIVO_AUDITORIA_INDISPONIVEL.erroDoCanal,
    );
    expect(classificarFalhaLeitura(new MercadoLivreNetworkError('x'), 'outro')).toBe(
      MOTIVO_AUDITORIA_INDISPONIVEL.erroDoCanal,
    );
    expect(classificarFalhaLeitura(new MercadoLivreValidationError('x', []), 'outro')).toBe(
      MOTIVO_AUDITORIA_INDISPONIVEL.erroDoCanal,
    );
  });

  it('a credential that cannot be minted is the whole conta, not one read', () => {
    const semToken = new MercadoLivreReauthRequiredError('no_token', 'x');
    expect(() => classificarFalhaLeitura(semToken, 'faturamento')).toThrow(
      ContaMercadoLivreDesconectadaError,
    );
  });

  it('anything that is not a Mercado Livre failure is rethrown untouched', () => {
    const bug = new TypeError('bug');
    expect(() => classificarFalhaLeitura(bug, 'outro')).toThrow(bug);
  });
});

describe('criarLeitorAuditoriaMl', () => {
  it('reads the orders from the orderML mirror (numero may be a pack) and searches claims per order', async () => {
    const db = fakeDb({
      [`pedidos/${PEDIDO}/orderML`]: { [ORDER_B]: {}, [ORDER_A]: {} },
      [`pedidos/${PEDIDO}/incidentes`]: {},
    });
    const api = fakeApi();
    const r = await criarLeitorAuditoriaMl({ db, criarApi: async () => api })(alvo);

    expect(api.searchClaims).toHaveBeenCalledWith({ order_id: Number(ORDER_A), limit: 30 });
    expect(api.searchClaims).toHaveBeenCalledWith({ order_id: Number(ORDER_B), limit: 30 });
    expect(api.getBillingOrderDetails).toHaveBeenCalledWith([ORDER_A, ORDER_B]);
    expect(r.referencias.orderIds).toEqual([ORDER_A, ORDER_B]);
    // Never the pack id when the mirror answered.
    expect(r.referencias.orderIds).not.toContain(PACK);
  });

  it('falls back to numero only when the mirror is empty', async () => {
    const db = fakeDb({});
    const api = fakeApi();
    const r = await criarLeitorAuditoriaMl({ db, criarApi: async () => api })(alvo);
    expect(r.referencias.orderIds).toEqual([PACK]);
  });

  it("adds the claims of the origin's ML claim incidentes the search missed — and only those", async () => {
    const db = fakeDb({
      [`pedidos/${PEDIDO}/orderML`]: { [ORDER_A]: {} },
      [`pedidos/${PEDIDO}/incidentes`]: {
        a: { origem: ORIGEM_INCIDENTE.pedidoMercadoLivre, externalId: '9000002' },
        b: { origem: ORIGEM_INCIDENTE.pedidoMercadoLivre, externalId: '9000001' },
        // Not an ML claim incidente — a Shopee return and the audit itself.
        c: { origem: ORIGEM_INCIDENTE.pedidoShopee, externalId: '123' },
        d: { origem: ORIGEM_INCIDENTE.outros, externalId: 'ent-1' },
      },
    });
    const api = fakeApi({
      searchClaims: vi.fn(async () => ({ paging: {}, data: [claim(9000001)] })),
    });
    const r = await criarLeitorAuditoriaMl({ db, criarApi: async () => api })(alvo);
    expect(api.getClaim).toHaveBeenCalledTimes(1);
    expect(api.getClaim).toHaveBeenCalledWith(9000002);
    expect(r.referencias.claimIds).toEqual(['9000001', '9000002']);
    expect(r.reputacao.veredito).toBe(VEREDITO_REPUTACAO_DEVOLUCAO.naoAfetada);
    expect(r.tarifas.veredito).toBe(VEREDITO_TARIFAS_DEVOLUCAO.nenhuma);
  });

  it('a billing 403 is desconhecido + sem-permissao-faturamento, never nenhuma', async () => {
    const db = fakeDb({ [`pedidos/${PEDIDO}/orderML`]: { [ORDER_A]: {} } });
    const api = fakeApi({
      searchClaims: vi.fn(async () => ({ paging: {}, data: [claim(9000001)] })),
      getBillingOrderDetails: vi.fn(async () => {
        throw http(403);
      }),
    });
    const r = await criarLeitorAuditoriaMl({ db, criarApi: async () => api })(alvo);
    expect(r.tarifas.veredito).toBe(VEREDITO_TARIFAS_DEVOLUCAO.desconhecido);
    expect(r.tarifas.motivo).toBe(MOTIVO_AUDITORIA_INDISPONIVEL.semPermissaoFaturamento);
  });

  it('a failed claim search makes the set incomplete — no naoAfetada', async () => {
    const db = fakeDb({ [`pedidos/${PEDIDO}/orderML`]: { [ORDER_A]: {} } });
    const api = fakeApi({
      searchClaims: vi.fn(async () => {
        throw http(500);
      }),
    });
    const r = await criarLeitorAuditoriaMl({ db, criarApi: async () => api })(alvo);
    expect(r.reputacao.veredito).toBe(VEREDITO_REPUTACAO_DEVOLUCAO.desconhecido);
    expect(r.reputacao.motivo).toBe(MOTIVO_AUDITORIA_INDISPONIVEL.erroDoCanal);
  });

  it('a conta that cannot authenticate ⇒ motivoIndisponivel conta-desconectada', async () => {
    const db = fakeDb({});
    for (const erro of [
      new MercadoLivreReauthRequiredError('no_token', 'sem credencial'),
      new MercadoLivreContaNotConfiguredError('sumiu'),
    ]) {
      const r = await criarLeitorAuditoriaMl({
        db,
        criarApi: async () => {
          throw erro;
        },
      })(alvo);
      expect(r.motivoIndisponivel).toBe(MOTIVO_AUDITORIA_INDISPONIVEL.contaDesconectada);
      expect(r.tarifas.veredito).toBe(VEREDITO_TARIFAS_DEVOLUCAO.desconhecido);
    }
  });

  it('a token that dies MID-read is the whole conta too', async () => {
    const db = fakeDb({ [`pedidos/${PEDIDO}/orderML`]: { [ORDER_A]: {} } });
    const api = fakeApi({
      getBillingOrderDetails: vi.fn(async () => {
        throw new MercadoLivreReauthRequiredError('refresh_failed', 'invalid_grant', 400);
      }),
    });
    const r = await criarLeitorAuditoriaMl({ db, criarApi: async () => api })(alvo);
    expect(r.motivoIndisponivel).toBe(MOTIVO_AUDITORIA_INDISPONIVEL.contaDesconectada);
  });

  it('a non-ML failure (a bug) propagates', async () => {
    const db = fakeDb({});
    const api = fakeApi({
      getBillingOrderDetails: vi.fn(async () => {
        throw new TypeError('bug');
      }),
    });
    await expect(criarLeitorAuditoriaMl({ db, criarApi: async () => api })(alvo)).rejects.toThrow(
      TypeError,
    );
  });
});
