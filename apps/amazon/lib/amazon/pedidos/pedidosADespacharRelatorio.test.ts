/**
 * The I/O half of the read-only "pedidos a despachar" report, against the app's
 * fake db (real collection handles, real context loader) and a scripted fetch
 * that refuses anything but the one list read (D11). Rows are synthetic.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { __resetAllReadCaches } from '@delfrance/data/admin/cache';
import { pollPedidosAmazonSchema } from '@delfrance/schemas';

import { __setRelogioDoCacheParaTestes } from '../core/contaCache';
import { FakeDb, asDb } from '../testing/fakeDb';
import {
  AGORA_MS,
  AMBIENTE_DESLIGADO,
  AMBIENTE_LIGADO,
  AUTORIZADO_EM_MS,
  DIA_MS,
  REFRESH_TOKEN_A,
  SPID_A,
  SPID_B,
  loggerEspiao,
  refDe,
  respostaJson,
  seedConta,
  seedCredencial,
} from '../testing/fixtures';
import { makePedidoIdAmazon } from './orderIds';
import {
  type DepsRelatorioDespachoAmazon,
  MAX_PAGINAS_DESPACHO_AMAZON,
  type OpcoesRelatorioDespachoAmazon,
  type ResultadoContaDespachoAmazon,
  executarRelatorioDespachoAmazon,
  relatorioDespachoIncompleto,
} from './pedidosADespacharRelatorio';

const PEDIDO_A = '111-0000000-0000001';
const PEDIDO_B = '111-0000000-0000002';
const PEDIDO_C = '111-0000000-0000003';

function linha(orderId: string, fulfillmentStatus = 'UNSHIPPED', fulfilledBy = 'MERCHANT') {
  return { orderId, fulfillment: { fulfillmentStatus, fulfilledBy } };
}

/** Pages served by the token `t-<n>`; every page but the last announces the next. */
function paginado(paginas: readonly (readonly unknown[])[]): (url: URL) => Response {
  return (url) => {
    const token = url.searchParams.get('paginationToken');
    const i = token === null ? 0 : Number(token.slice(2));
    const corpo: Record<string, unknown> = { orders: paginas[i] ?? [] };
    if (i < paginas.length - 1) corpo.pagination = { nextToken: `t-${String(i + 1)}` };
    return respostaJson(200, corpo);
  };
}

function montar() {
  const db = new FakeDb();
  const log = loggerEspiao();
  const h = {
    db,
    log,
    requisicoes: [] as URL[],
    lwa: 0,
    responder: paginado([[]]) as (url: URL) => Response,
    deps(over: Partial<DepsRelatorioDespachoAmazon> = {}): DepsRelatorioDespachoAmazon {
      const fetch: typeof globalThis.fetch = (input, init) => {
        const url = new URL(String(input));
        if ((init?.method ?? 'GET') !== 'GET') {
          h.lwa += 1;
          return Promise.reject(new Error('teste: nenhuma troca LWA esperada'));
        }
        h.requisicoes.push(url);
        return Promise.resolve(h.responder(url));
      };
      return {
        ambiente: AMBIENTE_LIGADO,
        agora: () => AGORA_MS,
        logger: log.logger,
        fetch,
        gerarCorrelationId: () => 'corr-1',
        ...over,
      };
    },
    rodar(
      opcoes: Partial<OpcoesRelatorioDespachoAmazon> = {},
      over: Partial<DepsRelatorioDespachoAmazon> = {},
    ) {
      return executarRelatorioDespachoAmazon(
        asDb(db),
        { contas: null, dias: 15, ...opcoes },
        h.deps(over),
      );
    },
  };
  return h;
}

type Harness = ReturnType<typeof montar>;

/** An active, connected conta with a fresh credential (no LWA call needed). */
function contaConectada(h: Harness, id: string, spid = SPID_A, nome = `Conta ${id}`) {
  seedConta(h.db, id, { nome, selling_partner_id: spid });
  seedCredencial(h.db, id);
}

function unica(contas: readonly ResultadoContaDespachoAmazon[]): ResultadoContaDespachoAmazon {
  const [c] = contas;
  if (c === undefined || contas.length !== 1) throw new Error('esperava exatamente uma conta');
  return c;
}

const chamadasDeRede: string[] = [];

beforeEach(() => {
  __resetAllReadCaches();
  __setRelogioDoCacheParaTestes(() => AGORA_MS);
  vi.stubGlobal('fetch', (input: unknown) => {
    chamadasDeRede.push(String(input));
    return Promise.reject(new Error('teste: nenhuma chamada de rede é permitida'));
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
  __resetAllReadCaches();
  __setRelogioDoCacheParaTestes();
  expect(chamadasDeRede).toEqual([]);
  chamadasDeRede.length = 0;
});

describe('the read, per conta', () => {
  it('plans every page: create vs update by the pedido’s existence, the rest by motivo — and writes NOTHING', async () => {
    const h = montar();
    contaConectada(h, 'conta-1');
    h.db.seed(`pedidos/${makePedidoIdAmazon('conta-1', PEDIDO_B)}`, { estado: 'pago' });
    h.responder = paginado([
      [linha(PEDIDO_A), { semOrderId: true }],
      [linha(PEDIDO_B, 'PARTIALLY_SHIPPED'), linha(PEDIDO_C, 'SHIPPED'), linha(PEDIDO_A)],
    ]);
    const r = await h.rodar();
    expect(r.criadosDesde).toBe(new Date(AGORA_MS - 15 * DIA_MS).toISOString());
    const c = unica(r.contas);
    if (c.tipo !== 'lida') throw new Error(`esperava lida, veio ${c.tipo}`);
    expect(c.paginas).toBe(2);
    expect(c.truncada).toBe(false);
    expect(c.linhasInvalidas).toBe(1);
    expect(c.plano).toMatchObject({
      encontrados: 3,
      aDespachar: 2,
      criar: 1,
      atualizar: 1,
      ignoradosPorMotivo: { 'status-shipped': 1 },
    });
    expect(c.plano.alvos.map((a) => [a.chave, a.acao])).toEqual([
      [PEDIDO_A, 'criar'],
      [PEDIDO_B, 'atualizar'],
    ]);
    expect(relatorioDespachoIncompleto(r)).toBe(false);
    // Read-only: no document written (the stored access token was fresh), no LWA exchange.
    expect(h.db.escritas).toEqual([]);
    expect(h.lwa).toBe(0);
  });

  it('every page asks the SAME question: createdAfter fixed once, BR, the named filters, the token only after page 1', async () => {
    const h = montar();
    contaConectada(h, 'conta-1');
    h.responder = paginado([[linha(PEDIDO_A)], [linha(PEDIDO_B)]]);
    await h.rodar({ dias: 3 });
    expect(h.requisicoes).toHaveLength(2);
    const [p1, p2] = h.requisicoes;
    if (p1 === undefined || p2 === undefined) throw new Error('duas páginas');
    expect(p1.pathname).toBe('/orders/2026-01-01/orders');
    expect(Object.fromEntries(p1.searchParams)).toEqual({
      createdAfter: new Date(AGORA_MS - 3 * DIA_MS).toISOString(),
      marketplaceIds: 'A2Q3Y263D00KWC',
      fulfillmentStatuses: 'UNSHIPPED,PARTIALLY_SHIPPED',
      fulfilledBy: 'MERCHANT',
      includedData: 'FULFILLMENT',
      maxResultsPerPage: '100',
    });
    expect(Object.fromEntries(p2.searchParams)).toEqual({
      ...Object.fromEntries(p1.searchParams),
      paginationToken: 't-1',
    });
    // The call lines carry the report's flow.
    const fluxos = h.log.linhas.map((l) => l.meta?.fluxo).filter((f) => f !== undefined);
    expect(new Set(fluxos)).toEqual(new Set(['relatorio-despacho']));
  });

  it('stops at the page cap and says so (truncada ⇒ incomplete)', async () => {
    const h = montar();
    contaConectada(h, 'conta-1');
    h.responder = paginado(Array.from({ length: MAX_PAGINAS_DESPACHO_AMAZON + 3 }, () => []));
    const r = await h.rodar();
    const c = unica(r.contas);
    expect(c).toMatchObject({ tipo: 'lida', paginas: MAX_PAGINAS_DESPACHO_AMAZON, truncada: true });
    expect(h.requisicoes).toHaveLength(MAX_PAGINAS_DESPACHO_AMAZON);
    expect(relatorioDespachoIncompleto(r)).toBe(true);
  });

  it('a page announcing the token it was asked with ends the read (paginacao-repetida)', async () => {
    const h = montar();
    contaConectada(h, 'conta-1');
    h.responder = (url) =>
      respostaJson(200, {
        orders: [],
        pagination: { nextToken: url.searchParams.get('paginationToken') ?? 't-1' },
      });
    const c = unica((await h.rodar()).contas);
    expect(c).toMatchObject({ tipo: 'nao-lida', motivo: 'paginacao-repetida', paginasLidas: 2 });
  });

  it('a 429 is the conta’s outcome (pausa, by class name), never a retry loop', async () => {
    const h = montar();
    contaConectada(h, 'conta-1');
    h.responder = () => respostaJson(429, { errors: [{ code: 'QuotaExceeded' }] });
    const r = await h.rodar();
    expect(unica(r.contas)).toMatchObject({
      tipo: 'nao-lida',
      motivo: 'pausa',
      classe: 'AmazonThrottleError',
      paginasLidas: 0,
    });
    expect(h.requisicoes).toHaveLength(1);
    expect(relatorioDespachoIncompleto(r)).toBe(true);
  });
});

describe('what is never read', () => {
  it('a conta with a poll document is skipped with ZERO calls (poll-ativo); the next conta is read', async () => {
    const h = montar();
    contaConectada(h, 'conta-1', SPID_A, 'A');
    contaConectada(h, 'conta-2', SPID_B, 'B');
    h.db.seed('pollPedidosAmazon/conta-1', pollPedidosAmazonSchema.parse({ cursorMs: AGORA_MS }));
    h.responder = paginado([[linha(PEDIDO_A)]]);
    const r = await h.rodar();
    expect(r.contas.map((c) => [c.integracaoId, c.tipo])).toEqual([
      ['conta-1', 'pulada'],
      ['conta-2', 'lida'],
    ]);
    expect(r.contas[0]).toMatchObject({ motivo: 'poll-ativo' });
    expect(h.requisicoes).toHaveLength(1);
    // A skipped poll conta is not a failure.
    expect(relatorioDespachoIncompleto(r)).toBe(false);
  });

  it('the read switch off: every conta is chamadas-desligadas, zero requests', async () => {
    const h = montar();
    contaConectada(h, 'conta-1');
    const r = await h.rodar({}, { ambiente: AMBIENTE_DESLIGADO });
    expect(unica(r.contas)).toMatchObject({
      tipo: 'nao-lida',
      motivo: 'chamadas-desligadas',
      classe: 'ChamadasAmazonDesligadasError',
    });
    expect(h.requisicoes).toEqual([]);
    expect(relatorioDespachoIncompleto(r)).toBe(true);
  });

  it('no stored credential, or a parked one, is conta-indisponivel with the class that says which', async () => {
    const h = montar();
    seedConta(h.db, 'conta-1', { nome: 'A', selling_partner_id: SPID_A });
    seedConta(h.db, 'conta-2', { nome: 'B', selling_partner_id: SPID_B });
    seedCredencial(h.db, 'conta-2', {
      reconexaoPendente: {
        desdeMs: AGORA_MS - DIA_MS,
        status: 400,
        codigoLwa: 'invalid_grant',
        refCredencial: refDe(REFRESH_TOKEN_A, AUTORIZADO_EM_MS),
      },
    });
    const r = await h.rodar();
    expect(r.contas.map((c) => (c.tipo === 'nao-lida' ? [c.motivo, c.classe] : c.tipo))).toEqual([
      ['conta-indisponivel', 'CredencialAmazonAusenteError'],
      ['conta-indisponivel', 'ContaAmazonParadaError'],
    ]);
    expect(h.requisicoes).toEqual([]);
  });

  it('inactive contas are left out unless named; a named unknown or inactive conta is reported, never read', async () => {
    const h = montar();
    contaConectada(h, 'conta-1');
    seedConta(h.db, 'conta-2', { ativo: false, selling_partner_id: SPID_B });
    h.responder = paginado([[]]);
    const todas = await h.rodar();
    expect(todas.contas.map((c) => c.integracaoId)).toEqual(['conta-1']);

    const nomeadas = await h.rodar({ contas: ['conta-2', 'nao-existe'] });
    expect(nomeadas.contas.map((c) => (c.tipo === 'nao-lida' ? c.motivo : c.tipo))).toEqual([
      'conta-inativa',
      'conta-nao-listada',
    ]);
    expect(h.requisicoes).toHaveLength(1);
  });
});
