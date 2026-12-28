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
  mlClaimReturnSchema,
  mlClaimSchema,
  type MercadoLivreApi,
} from '@delfrance/integrations-mercado-livre';
import type { AlvoAuditoria } from '@delfrance/data/admin/auditoria-devolucao';
import {
  CANAL_AUDITORIA_DEVOLUCAO,
  ESCOPO_AUDITORIA_DEVOLUCAO,
  MOTIVO_AUDITORIA_INDISPONIVEL,
  ORIGEM_INCIDENTE,
  VEREDITO_REPUTACAO_DEVOLUCAO,
  VEREDITO_TARIFAS_DEVOLUCAO,
  aplicarConferenciaAuditoria,
  auditoriaDevolucaoInicial,
  auditoriaTemImpacto,
  type AuditoriaDevolucao,
} from '@delfrance/schemas';

import { MercadoLivreContaNotConfiguredError } from '../core/mercadoLivre';
import { makeItemEnsureUniqueId } from '../pedidos/orderIds';
import {
  ContaMercadoLivreDesconectadaError,
  REPETICAO_PADRAO,
  type PoliticaRepeticao,
  classificarFalhaLeitura,
  criarLeitorAuditoriaMl,
  ehLimiteDeChamadas,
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
  origem: {},
  entrada: {},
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

  it('more orders than the cap: reads the first 20, and the cut set can never conclude a negative', async () => {
    const pedidos: Record<string, Record<string, never>> = {};
    for (let i = 0; i < 21; i += 1) pedidos[String(2000000000 + i)] = {};
    const db = fakeDb({ [`pedidos/${PEDIDO}/orderML`]: pedidos });
    // The same claim answer as the 20-order near miss below — only the cap differs.
    const api = fakeApi({
      searchClaims: vi.fn(async () => ({ paging: {}, data: [claim(9000001)] })),
    });
    const r = await criarLeitorAuditoriaMl({ db, criarApi: async () => api })(alvo);
    expect(api.searchClaims).toHaveBeenCalledTimes(20);
    expect(r.referencias.orderIds).toHaveLength(20);
    // A claim or a charge on order 21 could exist: never naoAfetada / nenhuma.
    expect(r.reputacao.veredito).not.toBe(VEREDITO_REPUTACAO_DEVOLUCAO.naoAfetada);
    expect(r.tarifas.veredito).not.toBe(VEREDITO_TARIFAS_DEVOLUCAO.nenhuma);
  });

  it('NEAR MISS: exactly 20 orders is a complete set', async () => {
    const pedidos: Record<string, Record<string, never>> = {};
    for (let i = 0; i < 20; i += 1) pedidos[String(2000000000 + i)] = {};
    const db = fakeDb({ [`pedidos/${PEDIDO}/orderML`]: pedidos });
    const api = fakeApi({
      searchClaims: vi.fn(async () => ({ paging: {}, data: [claim(9000001)] })),
    });
    const r = await criarLeitorAuditoriaMl({ db, criarApi: async () => api })(alvo);
    expect(r.referencias.orderIds).toHaveLength(20);
    expect(r.reputacao.veredito).toBe(VEREDITO_REPUTACAO_DEVOLUCAO.naoAfetada);
  });

  it('falls back to numero only when the mirror is empty', async () => {
    const db = fakeDb({});
    const api = fakeApi();
    const r = await criarLeitorAuditoriaMl({ db, criarApi: async () => api })(alvo);
    expect(r.referencias.orderIds).toEqual([PACK]);
  });

  it('an empty claim search is a "no return" only for ids the mirror confirms', async () => {
    const ler = async (espelho: Parameters<typeof fakeDb>[0]) => {
      const api = fakeApi();
      const db = fakeDb(espelho);
      const r = await criarLeitorAuditoriaMl({ db, criarApi: async () => api })({
        ...alvo,
        entrada: null,
      });
      expect(api.searchClaims).toHaveBeenCalled();
      return r.temDevolucao;
    };
    expect(await ler({ [`pedidos/${PEDIDO}/orderML`]: { [ORDER_A]: {} } })).toBe(false);
    // `numero` is the PACK id here: no real order was searched.
    expect(await ler({})).toBeNull();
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

/* -------------------------------------------------------------------------- */
/*   Rate limits — the real MLB answers, as MOCK bodies                         */
/* -------------------------------------------------------------------------- */

/** The 429 body MLB sends on the v2 returns GET. */
const limite429 = (retryAfterSec: number | null = null) =>
  new MercadoLivreHttpError(
    'ML 429: Too Many Requests',
    429,
    { code: 429, error: 'too_many_requests_error', message: 'Too Many Requests', cause: null },
    retryAfterSec,
  );
/** The billing 400 that wraps an upstream rate limit. */
const limiteEmbrulhado400 = () =>
  new MercadoLivreHttpError(
    'ML 400: Error getting data from [REPORTING_CORE_API][ML_DETAILS_BY_ORDER][429]',
    400,
    {
      status: 400,
      type: 'BAD_REQUEST_ERROR',
      message: 'Error getting data from [REPORTING_CORE_API][ML_DETAILS_BY_ORDER][429]',
    },
  );

function politicaDeTeste(): PoliticaRepeticao & { esperas: number[] } {
  const esperas: number[] = [];
  return {
    ...REPETICAO_PADRAO,
    esperas,
    dormir: async (ms) => {
      esperas.push(ms);
    },
  };
}

/** A mock that throws `erros` in order, then resolves `valor`. */
function falhaDepois<T>(erros: Error[], valor: T) {
  let n = 0;
  return vi.fn(async () => {
    const erro = erros[n];
    n += 1;
    if (erro !== undefined) throw erro;
    return valor;
  });
}

describe('ehLimiteDeChamadas', () => {
  it('a 429 and the billing 400 that wraps [429] are rate limits', () => {
    expect(ehLimiteDeChamadas(limite429())).toBe(true);
    expect(ehLimiteDeChamadas(limiteEmbrulhado400())).toBe(true);
  });

  it('NEAR MISS: a plain 400, a 403 and a network failure are not', () => {
    expect(
      ehLimiteDeChamadas(
        new MercadoLivreHttpError('ML 400: bad', 400, { message: 'invalid order_ids' }),
      ),
    ).toBe(false);
    // A 4290 in the text is not the upstream status token.
    expect(
      ehLimiteDeChamadas(new MercadoLivreHttpError('ML 400', 400, { message: 'order 4290' })),
    ).toBe(false);
    expect(ehLimiteDeChamadas(http(403))).toBe(false);
    expect(ehLimiteDeChamadas(new MercadoLivreNetworkError('x'))).toBe(false);
  });

  it('a still-rate-limited read is the transient erro-do-canal — never a permission motive', () => {
    expect(classificarFalhaLeitura(limite429(), 'reputacao')).toBe(
      MOTIVO_AUDITORIA_INDISPONIVEL.erroDoCanal,
    );
    expect(classificarFalhaLeitura(limiteEmbrulhado400(), 'faturamento')).toBe(
      MOTIVO_AUDITORIA_INDISPONIVEL.erroDoCanal,
    );
  });
});

describe('criarLeitorAuditoriaMl — only the orders of the returned items', () => {
  const uid = (order: string, anuncio: string) => makeItemEnsureUniqueId(Number(order), anuncio, 0);
  const doPedido = (id: string) => ({ order_items: [{ item: { id, variation_id: null } }] });
  const devolve = (order: string, anuncio: string): AlvoAuditoria => ({
    ...alvo,
    origem: {
      itens: {
        p1: [{ ensureUniqueId: uid(ORDER_A, 'MLB1'), quantidade: 1 }],
        p2: [{ ensureUniqueId: uid(ORDER_B, 'MLB2'), quantidade: 1 }],
      },
    },
    entrada: {
      saidasRelacionadas: [PEDIDO],
      itens: {
        [order === ORDER_A ? 'p1' : 'p2']: [{ ensureUniqueId: uid(order, anuncio), quantidade: 1 }],
      },
    },
  });
  const reembolso = (order: string) =>
    mlClaimReturnSchema.parse({
      id: 1,
      status_money: 'refunded',
      date_closed: '2026-12-08T10:00:00.000-03:00',
      orders: [{ order_id: Number(order), total_quantity: '1.0', return_quantity: '1.0' }],
    });
  const cobranca = (order: string, valor: number) => ({
    order_id: Number(order),
    details: [
      {
        charge_info: {
          detail_id: valor,
          transaction_detail: 'Tarifa de devolução',
          detail_amount: valor,
          detail_type: 'CHARGE',
          detail_sub_type: 'CDSDB',
          creation_date_time: null,
          status: null,
        },
      },
    ],
  });
  const db = fakeDb({
    [`pedidos/${PEDIDO}/orderML`]: { [ORDER_A]: doPedido('MLB1'), [ORDER_B]: doPedido('MLB2') },
    [`pedidos/${PEDIDO}/incidentes`]: {
      a: { origem: ORIGEM_INCIDENTE.pedidoMercadoLivre, externalId: '11' },
      b: { origem: ORIGEM_INCIDENTE.pedidoMercadoLivre, externalId: '22' },
    },
  });
  const pedidoDaClaim: Record<number, string> = { 11: ORDER_A, 22: ORDER_B };

  function api(over: Partial<MercadoLivreApi> = {}) {
    return fakeApi({
      getClaim: vi.fn(async (id: number) => ({
        ...claim(id),
        resource_id: Number(pedidoDaClaim[id]),
      })),
      getClaimReturns: vi.fn(async (id: number) => reembolso(pedidoDaClaim[id]!)),
      getClaimAffectsReputation: vi.fn(async (id: number) => ({
        affects_reputation: id === 22 ? 'affected' : 'not_affected',
        has_incentive: null,
        due_date: null,
      })),
      getBillingOrderDetails: vi.fn(async (ids: readonly string[]) =>
        [cobranca(ORDER_A, 10), cobranca(ORDER_B, 25)].filter((l) =>
          ids.includes(String(l.order_id)),
        ),
      ) as unknown as MercadoLivreApi['getBillingOrderDetails'],
      ...over,
    });
  }

  it('two returns of one sale answer different amounts and reputations', async () => {
    const ler = criarLeitorAuditoriaMl({ db, criarApi: async () => api() });
    const a = await ler(devolve(ORDER_A, 'MLB1'));
    const b = await ler(devolve(ORDER_B, 'MLB2'));

    expect(a.escopo).toBe(ESCOPO_AUDITORIA_DEVOLUCAO.pedidos);
    expect(a.referencias).toMatchObject({ orderIds: [ORDER_A], claimIds: ['11'] });
    expect(a.tarifas.itens.map((i) => i.valorCentavos)).toEqual([1000]);
    expect(a.reputacao.veredito).toBe(VEREDITO_REPUTACAO_DEVOLUCAO.naoAfetada);

    expect(b.referencias).toMatchObject({ orderIds: [ORDER_B], claimIds: ['22'] });
    expect(b.tarifas.itens.map((i) => i.valorCentavos)).toEqual([2500]);
    expect(b.reputacao.veredito).toBe(VEREDITO_REPUTACAO_DEVOLUCAO.afetada);
  });

  it('asks nothing more about a claim of the other order once its return was read', async () => {
    const cliente = api();
    await criarLeitorAuditoriaMl({ db, criarApi: async () => cliente })(devolve(ORDER_A, 'MLB1'));
    expect(cliente.getClaimAffectsReputation).toHaveBeenCalledTimes(1);
    expect(cliente.getClaimAffectsReputation).toHaveBeenCalledWith(11);
    // Both orders are searched: a claim on the sibling may cover ours too.
    expect(cliente.searchClaims).toHaveBeenCalledTimes(2);
    expect(cliente.getBillingOrderDetails).toHaveBeenCalledWith([ORDER_A]);
  });

  /** Claim 11 is ours, old and harmless; 22 is filed on B, but its return covers A and B. */
  const sobreposta = (getClaimReturns: MercadoLivreApi['getClaimReturns']) =>
    api({
      searchClaims: vi.fn(async ({ order_id }: { order_id?: number }) => ({
        paging: {},
        data: [
          { ...claim(11), resource_id: Number(ORDER_A) },
          { ...claim(22), resource_id: Number(ORDER_B) },
        ].filter((c) => c.resource_id === order_id),
      })) as unknown as MercadoLivreApi['searchClaims'],
      getClaimReturns,
    });
  const semIncidentes = fakeDb({
    [`pedidos/${PEDIDO}/orderML`]: { [ORDER_A]: doPedido('MLB1'), [ORDER_B]: doPedido('MLB2') },
    [`pedidos/${PEDIDO}/incidentes`]: {},
  });

  it('finds a claim on the other order whose return also covers ours, not imported yet', async () => {
    const dosDois = {
      ...reembolso(ORDER_B),
      orders: [...reembolso(ORDER_A).orders, ...reembolso(ORDER_B).orders],
    };
    const r = await criarLeitorAuditoriaMl({
      db: semIncidentes,
      criarApi: async () =>
        sobreposta(vi.fn(async (id: number) => (id === 22 ? dosDois : reembolso(ORDER_A)))),
    })(devolve(ORDER_A, 'MLB1'));
    expect(r.referencias.claimIds).toEqual(['11', '22']);
    expect(r.reputacao.veredito).toBe(VEREDITO_REPUTACAO_DEVOLUCAO.afetada);
  });

  it('a claim left out while its return could not be read forbids a clean answer', async () => {
    const r = await criarLeitorAuditoriaMl({
      db: semIncidentes,
      criarApi: async () =>
        sobreposta(
          vi.fn(async (id: number) => {
            if (id === 22) throw http(500);
            return reembolso(ORDER_A);
          }),
        ),
    })(devolve(ORDER_A, 'MLB1'));
    expect(r.referencias.claimIds).toEqual(['11']);
    expect(r.reputacao).toMatchObject({
      veredito: VEREDITO_REPUTACAO_DEVOLUCAO.desconhecido,
      motivo: MOTIVO_AUDITORIA_INDISPONIVEL.erroDoCanal,
    });
  });

  it('audits a claim whose return does not name the orders it covers', async () => {
    const semId = mlClaimReturnSchema.parse({ ...reembolso(ORDER_B), orders: [] });
    const r = await criarLeitorAuditoriaMl({
      db: semIncidentes,
      criarApi: async () =>
        sobreposta(vi.fn(async (id: number) => (id === 22 ? semId : reembolso(ORDER_A)))),
    })(devolve(ORDER_A, 'MLB1'));
    expect(r.referencias.claimIds).toEqual(['11', '22']);
    // Every read answered: no failure code, so the shared fold can take this answer.
    expect(r.reputacao).toMatchObject({
      veredito: VEREDITO_REPUTACAO_DEVOLUCAO.afetada,
      motivo: null,
    });
    expect(r.tarifas.motivo).toBeNull();
  });

  it('a sale of many orders does not leave a narrowed audit incomplete', async () => {
    const outros = Array.from({ length: 25 }, (_, i) => String(3_000_000_000_000_000 + i));
    const r = await criarLeitorAuditoriaMl({
      db: fakeDb({
        [`pedidos/${PEDIDO}/orderML`]: {
          [ORDER_A]: doPedido('MLB1'),
          ...Object.fromEntries(outros.map((id, i) => [id, doPedido(`MLB9${String(i)}`)])),
        },
        [`pedidos/${PEDIDO}/incidentes`]: {},
      }),
      criarApi: async () => sobreposta(vi.fn(async () => reembolso(ORDER_A))),
    })(devolve(ORDER_A, 'MLB1'));
    expect(r.referencias.orderIds).toEqual([ORDER_A]);
    expect(r.reputacao.veredito).toBe(VEREDITO_REPUTACAO_DEVOLUCAO.naoAfetada);
  });

  /** The two checks of one audit, folded as the server stores them. */
  async function duasConferencias(primeira: MercadoLivreApi, segunda: MercadoLivreApi) {
    let bloco = auditoriaDevolucaoInicial({
      canal: alvo.canal,
      entradaId: 'ent-1',
      integracaoId: alvo.integracaoId,
      criadaEmUs: 1_765_000_000_000_000,
    });
    const blocos: AuditoriaDevolucao[] = [];
    for (const cliente of [primeira, segunda]) {
      const lido = await criarLeitorAuditoriaMl({
        db: semIncidentes,
        criarApi: async () => cliente,
      })(devolve(ORDER_A, 'MLB1'));
      bloco = aplicarConferenciaAuditoria(bloco, lido, bloco.criadaEmUs + blocos.length + 1);
      blocos.push(bloco);
    }
    return blocos as [AuditoriaDevolucao, AuditoriaDevolucao];
  }
  const semLerA22 = (daA: () => ReturnType<typeof reembolso>) =>
    vi.fn(async (id: number) => {
      if (id === 22) throw http(500);
      return daA();
    });

  it('a failed read on the other order never erases a charge already found', async () => {
    const [antes, depois] = await duasConferencias(
      sobreposta(vi.fn(async (id: number) => reembolso(pedidoDaClaim[id]!))),
      sobreposta(semLerA22(() => reembolso(ORDER_A))),
    );
    expect(antes.tarifas).toMatchObject({ veredito: 'cobradas', totalCentavos: 1000 });
    expect(depois.tarifas).toEqual(antes.tarifas);
    expect(depois.status).toBe('pendente');
    expect(auditoriaTemImpacto(depois)).toBe(true);
  });

  it('… nor an affected reputation, while a claim of ours is still open', async () => {
    const dosDois = {
      ...reembolso(ORDER_B),
      orders: [...reembolso(ORDER_A).orders, ...reembolso(ORDER_B).orders],
    };
    const comAberta = (devolucoes: MercadoLivreApi['getClaimReturns']) => ({
      ...sobreposta(devolucoes),
      searchClaims: vi.fn(async ({ order_id }: { order_id?: number }) => ({
        paging: {},
        data: [
          { ...claim(11, 'opened'), resource_id: Number(ORDER_A) },
          { ...claim(22), resource_id: Number(ORDER_B) },
        ].filter((c) => c.resource_id === order_id),
      })) as unknown as MercadoLivreApi['searchClaims'],
    });
    const [antes, depois] = await duasConferencias(
      comAberta(vi.fn(async (id: number) => (id === 22 ? dosDois : reembolso(ORDER_A)))),
      comAberta(semLerA22(() => reembolso(ORDER_A))),
    );
    expect(antes.reputacao.veredito).toBe(VEREDITO_REPUTACAO_DEVOLUCAO.afetada);
    expect(depois.reputacao).toEqual(antes.reputacao);
    expect(depois.status).toBe('pendente');
  });

  it('NEAR MISS: an item it cannot place reads the whole sale, and says so', async () => {
    const r = await criarLeitorAuditoriaMl({ db, criarApi: async () => api() })(
      devolve(ORDER_A, 'MLB-OUTRO'),
    );
    expect(r.escopo).toBe(ESCOPO_AUDITORIA_DEVOLUCAO.venda);
    expect(r.referencias).toMatchObject({ orderIds: [ORDER_A, ORDER_B], claimIds: ['11', '22'] });
    expect(r.tarifas.itens.map((i) => i.valorCentavos)).toEqual([1000, 2500]);
  });

  it('a claim it could not read at all still forbids a clean answer', async () => {
    const r = await criarLeitorAuditoriaMl({
      db,
      criarApi: async () =>
        api({
          getClaim: vi.fn(async () => {
            throw http(500);
          }),
        }),
    })(devolve(ORDER_A, 'MLB1'));
    expect(r.reputacao.veredito).not.toBe(VEREDITO_REPUTACAO_DEVOLUCAO.naoAfetada);
  });

  it('many claims of the other order do not use up the cap of ours', async () => {
    const incidentes: Record<string, Record<string, unknown>> = {};
    for (let id = 100; id < 112; id += 1) {
      incidentes[String(id)] = {
        origem: ORIGEM_INCIDENTE.pedidoMercadoLivre,
        externalId: String(id),
      };
    }
    const muitos = fakeDb({
      [`pedidos/${PEDIDO}/orderML`]: { [ORDER_A]: doPedido('MLB1'), [ORDER_B]: doPedido('MLB2') },
      [`pedidos/${PEDIDO}/incidentes`]: incidentes,
    });
    const daClaim = (id: number) => (id === 111 ? ORDER_A : ORDER_B);
    const r = await criarLeitorAuditoriaMl({
      db: muitos,
      criarApi: async () =>
        api({
          getClaim: vi.fn(async (id: number) => ({
            ...claim(id),
            resource_id: Number(daClaim(id)),
          })),
          getClaimReturns: vi.fn(async (id: number) => reembolso(daClaim(id))),
        }),
    })(devolve(ORDER_A, 'MLB1'));
    expect(r.referencias.claimIds).toEqual(['111']);
    expect(r.reputacao.veredito).toBe(VEREDITO_REPUTACAO_DEVOLUCAO.naoAfetada);
  });
});

describe('criarLeitorAuditoriaMl — retries a rate-limited read', () => {
  const db = () =>
    fakeDb({
      [`pedidos/${PEDIDO}/orderML`]: { [ORDER_A]: {} },
      [`pedidos/${PEDIDO}/incidentes`]: {},
    });
  const devolucaoTotal = {
    id: 777001,
    status: 'delivered',
    status_money: 'refunded',
    subtype: 'return_total',
    shipments: [],
    orders: [{ order_id: Number(ORDER_A), total_quantity: 1, return_quantity: 1 }],
    last_updated: null,
    date_closed: '2026-12-08T10:00:00.000-03:00',
  };

  it('a 429 on the returns GET is retried with backoff and the read then counts', async () => {
    const politica = politicaDeTeste();
    const getClaimReturns = falhaDepois([limite429(), limite429()], devolucaoTotal);
    const api = fakeApi({
      searchClaims: vi.fn(async () => ({ paging: {}, data: [claim(9000001)] })),
      getClaimReturns,
    });
    const r = await criarLeitorAuditoriaMl({
      db: db(),
      criarApi: async () => api,
      repeticao: politica,
    })(alvo);
    expect(getClaimReturns).toHaveBeenCalledTimes(3);
    expect(politica.esperas).toEqual([1000, 2000]);
    expect(r.referencias.returnSns).toEqual(['777001']);
  });

  it('the billing 400 wrapping [429] is retried, and Retry-After wins (capped at 10 s)', async () => {
    const politica = politicaDeTeste();
    const getBillingOrderDetails = falhaDepois(
      [limiteEmbrulhado400(), limite429(3), limite429(60)],
      [],
    );
    const api = fakeApi({ getBillingOrderDetails });
    await criarLeitorAuditoriaMl({ db: db(), criarApi: async () => api, repeticao: politica })(
      alvo,
    );
    expect(getBillingOrderDetails).toHaveBeenCalledTimes(4);
    expect(politica.esperas).toEqual([1000, 3000, 10_000]);
  });

  it('still rate-limited after the retries ⇒ erro-do-canal and pendente, never nenhuma', async () => {
    const politica = politicaDeTeste();
    const getClaimReturns = vi.fn(async () => {
      throw limite429();
    });
    const api = fakeApi({
      searchClaims: vi.fn(async () => ({ paging: {}, data: [claim(9000001)] })),
      getClaimReturns,
    });
    const r = await criarLeitorAuditoriaMl({
      db: db(),
      criarApi: async () => api,
      repeticao: politica,
    })(alvo);
    expect(getClaimReturns).toHaveBeenCalledTimes(1 + REPETICAO_PADRAO.maxRepeticoes);
    expect(r.tarifas.veredito).toBe(VEREDITO_TARIFAS_DEVOLUCAO.pendente);
  });

  it('billing still rate-limited ⇒ desconhecido + erro-do-canal (not sem-permissao-faturamento)', async () => {
    const politica = politicaDeTeste();
    const api = fakeApi({
      getBillingOrderDetails: vi.fn(async () => {
        throw limiteEmbrulhado400();
      }),
    });
    const r = await criarLeitorAuditoriaMl({
      db: db(),
      criarApi: async () => api,
      repeticao: politica,
    })(alvo);
    expect(r.tarifas.veredito).toBe(VEREDITO_TARIFAS_DEVOLUCAO.desconhecido);
    expect(r.tarifas.motivo).toBe(MOTIVO_AUDITORIA_INDISPONIVEL.erroDoCanal);
  });

  it('the pause budget is per CHECK: once spent, a rate-limited read fails at once', async () => {
    const base = politicaDeTeste();
    const politica: PoliticaRepeticao = { ...base, orcamentoEsperaMs: 4000 };
    const esperas = base.esperas;
    const getClaimReturns = vi.fn(async () => {
      throw limite429();
    });
    const getBillingOrderDetails = vi.fn(async () => {
      throw limite429();
    });
    const api = fakeApi({
      searchClaims: vi.fn(async () => ({ paging: {}, data: [claim(9000001)] })),
      getClaimReturns,
      getBillingOrderDetails,
    });
    await criarLeitorAuditoriaMl({ db: db(), criarApi: async () => api, repeticao: politica })(
      alvo,
    );
    // 1 s + 2 s spent on the returns read; its 4 s step no longer fits. The 1 s
    // left buys billing ONE retry; its 2 s step no longer fits.
    expect(esperas).toEqual([1000, 2000, 1000]);
    expect(getClaimReturns).toHaveBeenCalledTimes(3);
    expect(getBillingOrderDetails).toHaveBeenCalledTimes(2);
  });

  it('NEAR MISS: a 403 and a plain 500 are never retried', async () => {
    const politica = politicaDeTeste();
    const getBillingOrderDetails = vi.fn(async () => {
      throw http(403);
    });
    const getClaimReturns = vi.fn(async () => {
      throw http(500);
    });
    const api = fakeApi({
      searchClaims: vi.fn(async () => ({ paging: {}, data: [claim(9000001)] })),
      getClaimReturns,
      getBillingOrderDetails,
    });
    await criarLeitorAuditoriaMl({ db: db(), criarApi: async () => api, repeticao: politica })(
      alvo,
    );
    expect(getBillingOrderDetails).toHaveBeenCalledTimes(1);
    expect(getClaimReturns).toHaveBeenCalledTimes(1);
    expect(politica.esperas).toEqual([]);
  });
});
