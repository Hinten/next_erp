import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { __resetAllReadCaches } from '@delfrance/data/admin/cache';
import { intFreteCollection, integracaoCollection } from '@delfrance/data/admin/collections';
import {
  ESTADO_FRETE,
  ESTADO_PEDIDO,
  INTEGRACAO_FRETE,
  INTEGRACAO_TIPO,
  pagamentoSchema,
  MODALIDADE_FRETE,
  STATUS_PAGAMENTO,
  sumPagamentosPagos,
} from '@delfrance/schemas';
import type { ZodError } from 'zod';
import {
  ShopeeApiError,
  ShopeeNetworkError,
  ShopeeRateLimitError,
  ShopeeReauthRequiredError,
  ShopeeSchemaError,
  shopeePackageDetailRowSchema,
  type ShopeeClient,
  type ShopeeEscrowDetail,
  type ShopeeOrderDetail,
  type ShopeeOrderDetailRow,
} from '@delfrance/integrations-shopee';

import {
  CLASSE_DESPACHO_PENDENTE,
  RESOLUCAO_AVISO_DESPACHO,
  chaveAvisoDespachoPendente,
  executarAcoesDeAvisoDoDespacho,
  type EncerramentoDespachoShopee,
} from '../avisos/despachoAutomatico';
import {
  FIXTURE_ESCROW_DETAIL_QTY2_SG,
  FIXTURE_ORDER_DETAIL_QTY2_SG,
  lerEscrowDetalhe,
  lerPedidoDetalhe,
} from '../fixtures/wireCorpus';
import { FakeDb, asDb, type DocData } from '../testing/fakeDb';
import { totalDaNotaDoPedidoArmazenado } from './dinheiroShopee';
import { observadoDoPacoteDetalhe, type PacoteObservadoShopee } from './fretePushShopee';
import { salvarFreteShopee } from './freteTx';
import { SUBTIPO_PAGAMENTO_DIVERGENTE } from './incidentesProduto';
import { mapearItensShopee } from './itens';
import { calcularNotaShopee } from './notaShopee';
import { SUFIXO_CUPOM_SHOPEE, makePagamentoIdShopee, makePedidoIdShopee } from './orderIds';
import { microsDeSegundosShopee } from './orderMapping';

/**
 * The step-6 write is reached through a seam (#1514) so ONE test can inject a
 * real `ZodError` at exactly the place `pagamentoCollection.parse` raises one.
 *
 * ⚠️ Every other test in this file still runs through the REAL transaction: the
 * factory delegates to the original module unless `pag.erro` is set, so the
 * call-order, skip-matrix and log assertions below are about production code and
 * not about a double.
 */
const pag = vi.hoisted(() => ({ erro: null as unknown }));
vi.mock('./pagamentoTx', async (importOriginal) => {
  const real = await importOriginal<typeof import('./pagamentoTx')>();
  return {
    ...real,
    salvarPagamentosShopee: async (
      ...args: Parameters<typeof real.salvarPagamentosShopee>
    ): ReturnType<typeof real.salvarPagamentosShopee> => {
      if (pag.erro != null) throw pag.erro;
      return real.salvarPagamentosShopee(...args);
    },
  };
});

/**
 * Step 15b (#1744) — the two aviso resolvers, behind the same kind of
 * DELEGATING seam: it records their call ORDER and what the despacho one was
 * handed, and calls the real implementation unless `resolvedores.falha` is set
 * — so the step-14 tests below still run production code.
 */
const resolvedores = vi.hoisted(() => ({
  ordem: [] as string[],
  encerramentos: [] as EncerramentoDespachoShopee[],
  falha: null as unknown,
}));
vi.mock('../nfe/avisoNfe', async (importOriginal) => {
  const real = await importOriginal<typeof import('../nfe/avisoNfe')>();
  return {
    ...real,
    resolverAvisoNfeSeEncerrado: async (
      ...args: Parameters<typeof real.resolverAvisoNfeSeEncerrado>
    ): ReturnType<typeof real.resolverAvisoNfeSeEncerrado> => {
      resolvedores.ordem.push('resolver-nfe');
      return real.resolverAvisoNfeSeEncerrado(...args);
    },
  };
});
vi.mock('../avisos/despachoAutomatico', async (importOriginal) => {
  const real = await importOriginal<typeof import('../avisos/despachoAutomatico')>();
  return {
    ...real,
    resolverAvisosDeDespachoSeEncerrado: async (
      ...args: Parameters<typeof real.resolverAvisosDeDespachoSeEncerrado>
    ): ReturnType<typeof real.resolverAvisosDeDespachoSeEncerrado> => {
      resolvedores.ordem.push('resolver-despacho');
      resolvedores.encerramentos.push(args[1]);
      if (resolvedores.falha != null) throw resolvedores.falha;
      return real.resolverAvisosDeDespachoSeEncerrado(...args);
    },
  };
});

import {
  SHOPEE_ERRO_ORDER_NOT_FOUND,
  importarPedidoShopee,
  prepararImportacaoPedidoShopee,
} from './importarPedido';
import { avisarNfeShopee, chaveAvisoNfeShopee } from '../nfe/avisoNfe';
import { MOTIVO_NFE_SHOPEE } from '../nfe/errosNfe';
import { SHOPEE_ORDER_STATUS } from './orderStatusMaps';

const INT = 'int-1';
const SHOP = 987654;
const ORDER_SN = '260910KJBHUJDM';
const PEDIDO_ID = makePedidoIdShopee(INT, ORDER_SN);
const PEDIDO_PATH = `pedidos/${PEDIDO_ID}`;
const INTEGRACAO_PATH = integracaoCollection.resolvePath({});
const NOW_MS = 1_789_000_000_000;
const NOW_US = NOW_MS * 1000;
const UPDATE_TIME_S = 1_788_973_354;

/** The canonical algorithmically-valid fake documents. Never a real one. */
const CPF_FALSO = '12345678909';

function detalheSG(): ShopeeOrderDetailRow {
  return lerPedidoDetalhe(FIXTURE_ORDER_DETAIL_QTY2_SG).response.order_list[0]!;
}

function linha(patch: Record<string, unknown>): ShopeeOrderDetailRow {
  return { ...detalheSG(), ...patch } as ShopeeOrderDetailRow;
}

/** A BR-shaped order with a clear buyer — an inline vector, never a captured body. */
function detalheBR(patch: Record<string, unknown> = {}): ShopeeOrderDetailRow {
  return linha({
    region: 'BR',
    buyer_cpf_id: CPF_FALSO,
    recipient_address: {
      name: 'Comprador de Teste',
      phone: '11999999999',
      town: '',
      district: 'Centro',
      city: 'Sao Paulo',
      state: 'SP',
      region: 'BR',
      zipcode: '01001000',
      full_address: 'Praca da Se, 100, Centro, Sao Paulo, SP',
    },
    ...patch,
  });
}

/** Everything masked, exactly as Shopee sends it outside the unmask window. */
function detalheBRMascarado(): ShopeeOrderDetailRow {
  return detalheBR({
    buyer_cpf_id: '***********',
    recipient_address: { ...detalheBR().recipient_address, name: '****', full_address: '****' },
  });
}

interface Cenario {
  readonly db: FakeDb;
  readonly getOrderDetail: ReturnType<typeof vi.fn>;
  readonly getEscrowDetail: ReturnType<typeof vi.fn>;
  readonly deps: Parameters<typeof importarPedidoShopee>[2];
}

function cenario(
  over: { detalhe?: ShopeeOrderDetailRow; escrow?: ShopeeEscrowDetail } = {},
): Cenario {
  const db = new FakeDb();
  db.seed(`${INTEGRACAO_PATH}/${INT}`, {
    tipo: INTEGRACAO_TIPO.shopee,
    ativo: true,
    nome: 'Loja Sandbox',
    shop_id: SHOP,
    tabelaNormalOuterRef: 'documents/listaDePrecos/lp-1',
    operacaoOuterRef: 'documents/operacao/op-1',
  } satisfies DocData);

  const getOrderDetail = vi.fn(
    async (): Promise<ShopeeOrderDetail> => ({
      order_list: [over.detalhe ?? detalheSG()],
    }),
  );
  const getEscrowDetail = vi.fn(
    async (): Promise<ShopeeEscrowDetail> =>
      over.escrow ??
      ({
        order_sn: ORDER_SN,
        buyer_user_name: null,
        return_order_sn_list: null,
        order_income: null,
        buyer_payment_info: null,
      } as unknown as ShopeeEscrowDetail),
  );
  const client = { getOrderDetail, getEscrowDetail } as unknown as ShopeeClient;

  return {
    db,
    getOrderDetail,
    getEscrowDetail,
    deps: {
      clientFor: async () => client,
      // ViaCEP is IO; every vector here either has a mappable UF or asserts the
      // `sem-cep` arm, so a call would itself be the finding.
      viaCep: { buscarCep: vi.fn(async () => null) } as never,
    },
  };
}

function importar(c: Cenario, orderSn = ORDER_SN) {
  return importarPedidoShopee(
    asDb(c.db),
    { integracaoId: INT, shopId: SHOP, orderSn, nowMs: NOW_MS },
    c.deps,
  );
}

const avisos: unknown[][] = [];
const infos: unknown[][] = [];

beforeEach(() => {
  __resetAllReadCaches();
  vi.spyOn(console, 'warn').mockImplementation((...args: unknown[]) => {
    avisos.push(args);
  });
  vi.spyOn(console, 'info').mockImplementation((...args: unknown[]) => {
    infos.push(args);
  });
});
afterEach(() => {
  __resetAllReadCaches();
  vi.restoreAllMocks();
  avisos.length = 0;
  infos.length = 0;
  pag.erro = null;
  resolvedores.ordem.length = 0;
  resolvedores.encerramentos.length = 0;
  resolvedores.falha = null;
});

/* -------------------------------------------------------------------------- */
/*                              the happy path                                */
/* -------------------------------------------------------------------------- */

describe('importarPedidoShopee — o caminho feliz sobre a fixture SG', () => {
  it('cria o pedido inteiro a partir do detalhe re-buscado', async () => {
    const c = cenario();
    const r = await importar(c);

    expect(r).toMatchObject({
      kind: 'pedido',
      acao: 'criado',
      orderSn: ORDER_SN,
      pedidoId: PEDIDO_ID,
      orderStatus: 'READY_TO_SHIP',
      itensSemProduto: 1,
    });

    const doc = c.db.store[PEDIDO_PATH]!.data;
    expect(doc.numero).toBe(ORDER_SN);
    expect(doc.estado).toBe(ESTADO_PEDIDO.pago);
    // Region SG ⇒ the NF-e block is seeded on create.
    expect(doc.bloquearEmissaoNFe).toBe(true);
    expect(doc.lastMarketplaceUpdate).toBe(microsDeSegundosShopee(UPDATE_TIME_S));
    expect(doc.listaDePrecosOuterRef).toBe('documents/listaDePrecos/lp-1');
    expect(doc.operacaoPedidoOuterRef).toBe('documents/operacao/op-1');

    // A non-BR order can capture nothing, ever — there is no document on the
    // wire, so the diary says `expirado` rather than "wait".
    expect(doc.capturaComprador).toMatchObject({
      estado: 'expirado',
      camposRecusados: ['regiao:nao-br'],
    });
    expect(doc.clientePedidoOuterRef).toBeNull();
    expect(doc.enderecoFiscalOuterRef).toBeNull();

    // Freight: the buyer paid 1.99 while `actual_shipping_fee` is the zero-fill.
    const frete = doc.freteInicial as Record<string, unknown>;
    expect(frete.valorCobrado).toBe(1.99);
    // ⚠️ Step 5 SEEDS `iniciado` and step 7's backstop (#1515) immediately folds
    // the order's own `package_list[]` over it — the SG body carries
    // `LOGISTICS_READY` — so the estado the document ends this import with is
    // the FOLD's, not the seed's. That is the whole point of the backstop: the
    // pushes that would otherwise carry it are lossy.
    expect(frete.estado).toBe(ESTADO_FRETE.despachoAutorizado);
    expect(frete.prazoDespacho).toBe(microsDeSegundosShopee(1789405354));
    expect(frete.volumes).toHaveLength(1);
    // …and the per-package diary the same transaction wrote.
    expect(frete.pacotes).toHaveLength(1);

    // Step 9 has written no link doc, so the line lands unresolved…
    const itens = doc.itens as Record<string, unknown[]>;
    expect(Object.keys(itens)).toEqual(['NONE']);
    // …and gets exactly one incidente.
    expect(c.db.idsEm(`pedidos/${PEDIDO_ID}/incidentes`)).toHaveLength(1);
  });

  it('sempre RE-BUSCA o detalhe — o corpo do push nunca é usado', async () => {
    const c = cenario();
    await importar(c);
    expect(c.getOrderDetail).toHaveBeenCalledTimes(1);
    expect(c.getOrderDetail.mock.calls[0]![0]).toMatchObject({
      orderSnList: [ORDER_SN],
      requestOrderStatusPending: true,
    });
  });

  it('resolve o produto de cada linha com o MESMO sku que o item guarda', async () => {
    // ⚠️ The resolver and the mapper compute the sku independently, so a drift
    // would resolve on one string and store another. Pinned over the vectors
    // where the two rules differ.
    for (const [modelSku, itemSku, esperado] of [
      ['123002002', 'PAI-1', '123002002'],
      ['', 'PAI-1', 'PAI-1'],
      ['', '', null],
      [' ', 'PAI-1', ' '],
    ] as const) {
      const detalhe = linha({
        item_list: [{ ...detalheSG().item_list![0]!, model_sku: modelSku, item_sku: itemSku }],
      });
      const c = cenario({ detalhe });
      await importar(c);
      const mapeado = mapearItensShopee({
        detalhe,
        escrow: null,
        resolucoes: new Map(),
        modalidade: MODALIDADE_FRETE.fob,
        nowUs: NOW_US,
      });
      expect(mapeado.itens[0]!.sku).toBe(esperado);
      // The group query the resolver issued carries the same string (or none was
      // issued at all, when the sku is absent).
      const consultasSku = c.db.consultas.filter((q) => q.fonte === 'produtos');
      const skusConsultados = consultasSku.flatMap((q) =>
        q.clausulas.filter(([campo]) => campo === 'sku').map(([, valor]) => valor),
      );
      if (esperado === null) expect(skusConsultados).toEqual([]);
      else expect(skusConsultados.every((s) => s === esperado)).toBe(true);
    }
  });

  it('uma segunda execução com o MESMO carimbo é ignorada e não escreve nada', async () => {
    const c = cenario();
    await importar(c);
    const antes = structuredClone(c.db.store[PEDIDO_PATH]!.data);
    c.db.opLog.length = 0;
    c.db.writes.length = 0;

    const r = await importar(c);

    expect(r.acao).toBe('ignorado-sem-mudanca');
    expect(c.db.store[PEDIDO_PATH]!.data).toEqual(antes);
    expect(c.db.writes.filter((w) => w.path === PEDIDO_PATH)).toEqual([]);
    // The incidente is idempotent too: the same deterministic id, swallowed.
    expect(c.db.idsEm(`pedidos/${PEDIDO_ID}/incidentes`)).toHaveLength(1);
  });
});

/* -------------------------------------------------------------------------- */
/*                                  the buyer                                  */
/* -------------------------------------------------------------------------- */

describe('importarPedidoShopee — o comprador', () => {
  it('um pedido BR com nome e CPF limpos cria o cliente UMA vez e o vincula', async () => {
    const c = cenario({ detalhe: detalheBR() });
    await importar(c);

    const doc = c.db.store[PEDIDO_PATH]!.data;
    const clientes = c.db.idsEm('clientes');
    expect(clientes).toHaveLength(1);
    expect(doc.clientePedidoOuterRef).toBe(`documents/clientes/${clientes[0]!}`);
    expect(doc.enderecoFiscalOuterRef).toBe(
      `documents/clientes/${clientes[0]!}/enderecos/${c.db.idsEm(`clientes/${clientes[0]!}/enderecos`)[0]!}`,
    );
    expect(doc.capturaComprador).toMatchObject({ estado: 'capturado', camposRecusados: [] });
    // A BR order is not blocked.
    expect(doc.bloquearEmissaoNFe).toBeNull();
  });

  it('o endereço guarda o full_address INTEIRO, sem re-dividir por vírgula', async () => {
    const c = cenario({ detalhe: detalheBR() });
    await importar(c);
    const clienteId = c.db.idsEm('clientes')[0]!;
    const enderecoId = c.db.idsEm(`clientes/${clienteId}/enderecos`)[0]!;
    const endereco = c.db.store[`clientes/${clienteId}/enderecos/${enderecoId}`]!.data;
    expect(endereco.logradouro).toBe('Praca da Se, 100, Centro, Sao Paulo, SP');
    expect(endereco.estado).toBe('SP');
  });

  it('⚠️ uma re-importação MASCARADA não desvincula o cliente já ligado', async () => {
    const c = cenario({ detalhe: detalheBR() });
    await importar(c);
    const doc = c.db.store[PEDIDO_PATH]!.data;
    const refCliente = doc.clientePedidoOuterRef;
    const clientesAntes = c.db.idsEm('clientes').length;

    // The next delivery is masked AND newer, so it is accepted and rewrites the
    // flag — but must touch neither buyer link.
    c.getOrderDetail.mockResolvedValue({
      order_list: [
        { ...detalheBRMascarado(), update_time: UPDATE_TIME_S + 60, order_status: 'SHIPPED' },
      ],
    });
    const r = await importar(c);

    expect(r.acao).toBe('atualizado');
    const depois = c.db.store[PEDIDO_PATH]!.data;
    expect(depois.clientePedidoOuterRef).toBe(refCliente);
    expect(depois.enderecoFiscalOuterRef).toBe(doc.enderecoFiscalOuterRef);
    // No junk cliente was minted for the masked delivery.
    expect(c.db.idsEm('clientes')).toHaveLength(clientesAntes);
  });

  it('⚠️ o diário é um DIÁRIO, não um portão: um EXPIRADO armazenado não impede a captura seguinte', async () => {
    // W4/R4's load-bearing sentence, and the one mutation that survived every
    // other assertion in this file: gating `resolverComprador` on the stored
    // `capturaComprador.estado === 'expirado'` would make a pedido whose first
    // delivery arrived masked and out of the window NEVER capture its buyer —
    // no cliente, no endereço, no NF-e — even when a later `get_order_detail`
    // returns the name and the CPF in the clear. Silent and permanent.
    //
    // Delivery 1: masked AND `SHIPPED` (a status in STATUS_SHOPEE_FORA_DA_JANELA),
    // so the stored diary really says `expirado` and there is a real latch to
    // survive.
    const c = cenario({
      detalhe: { ...detalheBRMascarado(), order_status: 'SHIPPED' } as ShopeeOrderDetailRow,
    });
    await importar(c);
    expect(c.db.store[PEDIDO_PATH]!.data.capturaComprador).toMatchObject({
      estado: 'expirado',
    });
    expect(c.db.store[PEDIDO_PATH]!.data.clientePedidoOuterRef).toBeNull();
    expect(c.db.idsEm('clientes')).toEqual([]);

    // Delivery 2: the SAME order, newer, with the buyer UNMASKED.
    c.getOrderDetail.mockResolvedValue({
      order_list: [{ ...detalheBR(), update_time: UPDATE_TIME_S + 60, order_status: 'SHIPPED' }],
    });
    await importar(c);

    const depois = c.db.store[PEDIDO_PATH]!.data;
    expect(depois.clientePedidoOuterRef).not.toBeNull();
    expect(depois.enderecoFiscalOuterRef).not.toBeNull();
    expect(c.db.idsEm('clientes')).toHaveLength(1);
    // ⚠️ And the diary is the OTHER fact, pinned separately: the record moves to
    // `capturado` because something WAS captured. The two are independent —
    // `orderPedidoTx.test.ts` pins the latch, this pins that the latch never
    // decides whether an attempt happens.
    expect(depois.capturaComprador).toMatchObject({ estado: 'capturado' });
  });

  it('um comprador MASCARADO num pedido novo escreve NADA e só carimba o diário', async () => {
    const c = cenario({ detalhe: detalheBRMascarado() });
    await importar(c);

    const doc = c.db.store[PEDIDO_PATH]!.data;
    expect(c.db.idsEm('clientes')).toEqual([]);
    expect(doc.clientePedidoOuterRef).toBeNull();
    expect(doc.enderecoFiscalOuterRef).toBeNull();
    expect(doc.capturaComprador).toMatchObject({
      estado: 'pendente',
      camposRecusados: ['nome:mascarado', 'cpf_cnpj:mascarado'],
    });
  });

  it('um CEP presente mas INVÁLIDO é recusado com o motivo nomeado, e o pedido continua', async () => {
    // ⚠️ The vector is a zipcode that PASSES the usable-value predicate (it is
    // non-empty and carries no `*`) and then fails `sanitizeCep`. An empty one
    // never reaches the builder at all — `enderecoDeShopee` gates on it — and
    // the reason there is already in `camposRecusados` under the buyer's own
    // fields, so this is the arm that would otherwise be silent.
    const c = cenario({
      detalhe: detalheBR({
        recipient_address: { ...detalheBR().recipient_address, zipcode: 'SEM-CEP' },
      }),
    });
    const r = await importar(c);

    expect(r.acao).toBe('criado');
    const doc = c.db.store[PEDIDO_PATH]!.data;
    expect(doc.enderecoFiscalOuterRef).toBeNull();
    // The cliente still linked — fill-once is PER FIELD.
    expect(doc.clientePedidoOuterRef).not.toBeNull();
    expect((doc.capturaComprador as Record<string, unknown>).camposRecusados).toContain(
      'endereco:sem-cep',
    );
  });

  it('nenhum log carrega CPF, nome ou endereço do comprador', async () => {
    const c = cenario({ detalhe: detalheBR() });
    await importar(c);
    const tudo = JSON.stringify([...avisos, ...infos]);
    expect(tudo).not.toContain(CPF_FALSO);
    expect(tudo).not.toContain('Comprador de Teste');
    expect(tudo).not.toContain('Praca da Se');
    expect(tudo).not.toContain('11999999999');
  });
});

/* -------------------------------------------------------------------------- */
/*                            lifecycle transitions                            */
/* -------------------------------------------------------------------------- */

describe('importarPedidoShopee — o ciclo de vida', () => {
  it('CANCELLED depois de pago escreve cancelado', async () => {
    const c = cenario();
    await importar(c);
    c.getOrderDetail.mockResolvedValue({
      order_list: [linha({ order_status: 'CANCELLED', update_time: UPDATE_TIME_S + 60 })],
    });

    const r = await importar(c);
    expect(r.acao).toBe('atualizado');
    expect(c.db.store[PEDIDO_PATH]!.data.estado).toBe(ESTADO_PEDIDO.cancelado);
  });

  it('⚠️ UNPAID depois de pago NÃO desfaz o estado, mas a flag e o watermark avançam', async () => {
    const c = cenario();
    await importar(c);
    const novo = UPDATE_TIME_S + 60;
    c.getOrderDetail.mockResolvedValue({
      order_list: [linha({ order_status: 'UNPAID', update_time: novo })],
    });

    await importar(c);
    const doc = c.db.store[PEDIDO_PATH]!.data;
    expect(doc.estado).toBe(ESTADO_PEDIDO.pago);
    expect(doc.lastMarketplaceUpdate).toBe(microsDeSegundosShopee(novo));
    expect((doc.marketplace as Record<string, unknown>).status).toBe('UNPAID');
  });

  it('uma entrega ATRASADA é descartada como obsoleta', async () => {
    const c = cenario();
    await importar(c);
    c.getOrderDetail.mockResolvedValue({
      order_list: [linha({ order_status: 'UNPAID', update_time: UPDATE_TIME_S - 60 })],
    });

    const r = await importar(c);
    expect(r.acao).toBe('ignorado-obsoleto');
    expect((c.db.store[PEDIDO_PATH]!.data.marketplace as Record<string, unknown>).status).toBe(
      'READY_TO_SHIP',
    );
  });
});

/* -------------------------------------------------------------------------- */
/*                              the wire failures                              */
/* -------------------------------------------------------------------------- */

function erroApi(code: string, kind: 'other' | 'transient' = 'other'): ShopeeApiError {
  return new ShopeeApiError(`shopee respondeu ${code}`, {
    code,
    kind,
    httpStatus: 200,
    path: '/api/v2/order/get_order_detail',
  });
}

describe('importarPedidoShopee — as falhas de wire', () => {
  it('order_not_found devolve "ignorado-inexistente" e NÃO relança', async () => {
    const c = cenario();
    c.getOrderDetail.mockRejectedValue(erroApi(SHOPEE_ERRO_ORDER_NOT_FOUND));

    const r = await importar(c);
    expect(r).toMatchObject({
      acao: 'ignorado-inexistente',
      pedidoId: null,
      orderStatus: null,
      detail: 'ignorado-inexistente:order_not_found',
    });
    expect(c.db.writes).toEqual([]);
  });

  it('uma order ausente do order_list também vira "ignorado-inexistente"', async () => {
    // Shopee may answer with FEWER rows than asked for; reconcile by `order_sn`,
    // never by position — a `[0]` read here would import the WRONG order.
    const c = cenario();
    c.getOrderDetail.mockResolvedValue({ order_list: [linha({ order_sn: 'OUTRA-ORDER' })] });

    const r = await importar(c);
    expect(r.acao).toBe('ignorado-inexistente');
    expect(r.detail).toBe('ignorado-inexistente:ausente-no-order_list');
    expect(c.db.writes).toEqual([]);
  });

  it('uma falha do get_escrow_detail é CONTIDA — o pedido é gravado com os preços do detalhe', async () => {
    const c = cenario();
    c.getEscrowDetail.mockRejectedValue(erroApi('error_server', 'transient'));

    const r = await importar(c);
    expect(r.acao).toBe('criado');
    const itens = (
      c.db.store[PEDIDO_PATH]!.data.itens as Record<string, { precoDeVenda: number }[]>
    ).NONE!;
    // 15 per unit, straight off the detail.
    expect(itens[0]!.precoDeVenda).toBe(15);
  });

  it('um ShopeeSchemaError do escrow é contido e NOMEIA kit_items', async () => {
    const c = cenario();
    c.getEscrowDetail.mockRejectedValue(
      new ShopeeSchemaError('corpo inesperado', {
        campos: ['response.order_income.items.0.kit_items.original_product_id'],
        httpStatus: 200,
        path: '/api/v2/payment/get_escrow_detail',
      }),
    );

    const r = await importar(c);
    expect(r.acao).toBe('criado');
    const linhaDeLog = avisos.find((a) => String(a[0]).includes('escrow ilegível'));
    expect(linhaDeLog).toBeDefined();
    expect((linhaDeLog![1] as Record<string, unknown>).kitItems).toBe(true);
  });

  it('⚠️ NEAR-MISS: um reauth do escrow NÃO é contido — ele RELANÇA', async () => {
    // `ShopeeReauthRequiredError` EXTENDS `ShopeeApiError`, so a containment
    // written as a single `instanceof ShopeeApiError` would import the order at
    // detail-only prices and report success on a dead grant.
    const c = cenario();
    const reauth = new ShopeeReauthRequiredError('token morto', {
      code: 'error_auth',
      kind: 'reauth',
      httpStatus: 200,
      path: '/api/v2/payment/get_escrow_detail',
    });
    c.getEscrowDetail.mockRejectedValue(reauth);

    await expect(importar(c)).rejects.toBe(reauth);
    expect(c.db.writes.filter((w) => w.path === PEDIDO_PATH)).toEqual([]);
  });

  it('⚠️ NEAR-MISS: um rate limit do escrow também RELANÇA', async () => {
    const c = cenario();
    const limite = new ShopeeRateLimitError('devagar', {
      code: 'error_burst_limit',
      kind: 'burst',
      httpStatus: 200,
      path: '/api/v2/payment/get_escrow_detail',
    });
    c.getEscrowDetail.mockRejectedValue(limite);
    await expect(importar(c)).rejects.toBe(limite);
  });

  it('um reauth do DETALHE é relançado intacto — este módulo não converte erros', async () => {
    const c = cenario();
    const reauth = new ShopeeReauthRequiredError('token morto', {
      code: 'error_auth',
      kind: 'reauth',
      httpStatus: 200,
      path: '/api/v2/order/get_order_detail',
    });
    c.getOrderDetail.mockRejectedValue(reauth);
    await expect(importar(c)).rejects.toBe(reauth);
  });

  it('uma falha de rede do detalhe é relançada', async () => {
    const c = cenario();
    const rede = new ShopeeNetworkError('sem resposta');
    c.getOrderDetail.mockRejectedValue(rede);
    await expect(importar(c)).rejects.toBe(rede);
  });

  it('um order_not_found do ESCROW é contido, não confundido com o do detalhe', async () => {
    const c = cenario();
    c.getEscrowDetail.mockRejectedValue(erroApi(SHOPEE_ERRO_ORDER_NOT_FOUND));
    const r = await importar(c);
    expect(r.acao).toBe('criado');
  });
});

/* -------------------------------------------------------------------------- */
/*                                   a conta                                   */
/* -------------------------------------------------------------------------- */

describe('importarPedidoShopee — a conta', () => {
  it('uma conta sem tabela nem operação grava null nos dois refs', async () => {
    const c = cenario();
    c.db.seed(`${INTEGRACAO_PATH}/${INT}`, {
      tipo: INTEGRACAO_TIPO.shopee,
      ativo: true,
      nome: 'Loja Sandbox',
      shop_id: SHOP,
    });
    __resetAllReadCaches();

    await importar(c);
    const doc = c.db.store[PEDIDO_PATH]!.data;
    expect(doc.listaDePrecosOuterRef).toBeNull();
    expect(doc.operacaoPedidoOuterRef).toBeNull();
    // The integração ref itself is derived from the id, never from the document.
    expect(doc.integracaoPedidoOuterRef).toBe(`documents/integracao/${INT}`);
  });
});

/* -------------------------------------------------------------------------- */
/*                    os pagamentos (#1514, step 6)                            */
/* -------------------------------------------------------------------------- */

const PAGAMENTOS_PATH = `${PEDIDO_PATH}/pagamentos`;
const PAGAMENTO_ID = makePagamentoIdShopee(INT, ORDER_SN);

/**
 * Um `ZodError` DE VERDADE, vindo do schema de verdade — nunca um `Error`
 * qualquer com o nome trocado, que provaria só que um `throw` propaga.
 */
function zodErrorReal(): ZodError {
  const r = pagamentoSchema.safeParse({ valor: -1 });
  if (r.success) {
    throw new Error('o schema aceitou um valor negativo — este teste perdeu a âncora');
  }
  return r.error;
}

describe('importarPedidoShopee — os pagamentos', () => {
  it('grava o pagamento DEPOIS do pedido e ANTES dos incidentes', async () => {
    const c = cenario();
    const r = await importar(c);

    expect(r.acaoPagamentos).toBe('criado');
    expect(r.pagamentosGravados).toBe(1);
    expect(c.db.idsEm(PAGAMENTOS_PATH)).toEqual([PAGAMENTO_ID]);

    // ⚠️ A ORDEM é a asserção: o pedido tem de existir antes (a transação de
    // pagamento recusa um ancestral ausente) e os incidentes vêm depois, porque
    // eles leem o snapshot que a transação do pedido enxergou.
    const ordem = c.db.caminhos;
    const iPedido = ordem.indexOf(PEDIDO_PATH);
    const iPagamento = ordem.indexOf(PAGAMENTOS_PATH);
    const iIncidente = ordem.findIndex((p) => p.includes('/incidentes'));
    expect(iPedido).toBeGreaterThanOrEqual(0);
    expect(iPagamento).toBeGreaterThan(iPedido);
    expect(iIncidente).toBeGreaterThan(iPagamento);
  });

  it('⚠️ `ignorado-sem-mudanca` no pedido NÃO pula o pagamento', async () => {
    const c = cenario();
    await importar(c);
    c.db.caminhos.length = 0;

    const r = await importar(c);

    // O escrow não tem relógio próprio: as tarifas podem andar enquanto a linha
    // da order não anda, então a segunda entrega TEM de entrar.
    expect(r.acao).toBe('ignorado-sem-mudanca');
    expect(c.db.caminhos).toContain(PAGAMENTOS_PATH);
    expect(r.acaoPagamentos).toBe('ignorado-sem-mudanca');
    expect(r.pagamentosGravados).toBe(0);
  });

  it('`ignorado-obsoleto` no pedido PULA o pagamento inteiro', async () => {
    const c = cenario();
    await importar(c);
    c.getOrderDetail.mockResolvedValue({
      order_list: [linha({ order_status: 'UNPAID', update_time: UPDATE_TIME_S - 60 })],
    });
    c.db.caminhos.length = 0;

    const r = await importar(c);

    expect(r.acao).toBe('ignorado-obsoleto');
    expect(r.acaoPagamentos).toBeNull();
    expect(r.pagamentosGravados).toBe(0);
    expect(c.db.caminhos).not.toContain(PAGAMENTOS_PATH);
  });

  it('`ignorado-inexistente` nunca chega no pagamento', async () => {
    const c = cenario();
    c.getOrderDetail.mockRejectedValue(erroApi(SHOPEE_ERRO_ORDER_NOT_FOUND));

    const r = await importar(c);

    expect(r.acao).toBe('ignorado-inexistente');
    expect(r.acaoPagamentos).toBeNull();
    expect(r.pagamentosGravados).toBe(0);
    expect(c.db.caminhos).not.toContain(PAGAMENTOS_PATH);
  });

  it('⚠️ um ZodError da escrita do pagamento PROPAGA — este módulo não converte erro nenhum', async () => {
    const c = cenario();
    const erro = zodErrorReal();
    // Âncora: o objeto injetado é mesmo o que o schema de escrita produz.
    expect(erro.name).toBe('ZodError');
    expect(erro.issues.length).toBeGreaterThan(0);
    pag.erro = erro;

    // Regra 6: nada é capturado aqui. Quem decide a disposição é o braço da
    // notificação (`disposicaoDaFalhaDeImportacao` PARQUEIA um ZodError).
    await expect(importar(c)).rejects.toBe(erro);
    // O pedido já tinha sido gravado — o parque é sobre a notificação, não um
    // rollback que o Firestore não tem.
    expect(c.db.store[PEDIDO_PATH]).toBeDefined();
  });

  it('a linha de log do import carrega os números do pagamento e NENHUM dado sensível', async () => {
    const c = cenario({ detalhe: detalheBR(), escrow: escrowSGCom() });
    await importar(c);

    const linhaDoImport = infos.find((args) => String(args[0]).includes('pedido importado'));
    expect(linhaDoImport).toBeDefined();
    const campos = linhaDoImport![1] as Record<string, unknown>;
    expect(campos.acaoPagamentos).toBe('criado');
    expect(campos.pagamentos).toBe(1);
    expect(campos.gruposPagamento).toEqual(expect.arrayContaining(['dados']));
    // FOB (the conta has no modalidade): the NF-e and the pagamento exclude the
    // 1,99 of freight the buyer paid; the pedido keeps it.
    expect(campos.somaPagante).toBe(30);
    expect(campos.divergenciaDeSoma).toBe(0);
    expect(campos.totalDaNota).toBe(30);
    expect(campos.valorCobrado).toBe(31.99);
    expect(campos).toHaveProperty('tarifas');
    expect(campos).toHaveProperty('tarifasBrutas');
    // BR ⇒ a contagem de `payment_info` viaja (item 22 do registro settle-live).
    expect(campos.entradasPaymentInfo).toBe(0);

    // …e num pedido SG a chave nem aparece: "não se aplica" e "não veio nenhuma"
    // são fatos diferentes.
    const d = cenario();
    infos.length = 0;
    await importar(d);
    const sg = infos.find((args) => String(args[0]).includes('pedido importado'))![1] as Record<
      string,
      unknown
    >;
    expect(Object.prototype.hasOwnProperty.call(sg, 'entradasPaymentInfo')).toBe(false);

    // Nenhum log desta suíte carrega um CNPJ, um código de autorização ou um
    // campo do comprador.
    const tudo = [...infos, ...avisos]
      .map((args) => args.map((a) => (typeof a === 'string' ? a : JSON.stringify(a))).join(' '))
      .join('\n');
    expect(tudo.length).toBeGreaterThan(0);
    // ⚠️ As âncoras da borda são obrigatórias e são a parte interessante: esta
    // linha de log carrega carimbos em MICROssegundos (16 dígitos), e um
    // `/\d{14}/` solto casaria dentro de qualquer um deles — um teste vermelho
    // por um µs legítimo é um teste que alguém desliga. O alvo é um CNPJ, que
    // tem exatamente 14 dígitos e não vive dentro de um número maior.
    expect(tudo).not.toMatch(/(?<!\d)\d{14}(?!\d)/);
    expect(tudo).not.toContain(CPF_FALSO);
    expect(tudo).not.toContain('AUT-');
    expect(tudo).not.toContain('buyer_');
  });

  it('Σ pagante do resultado bate com o vNF do pedido GRAVADO — o frete fora sob FOB', async () => {
    const c = cenario({ escrow: escrowSGCom() });
    await importar(c);
    const pedido = c.db.store[PEDIDO_PATH]!.data;
    const pagamento = c.db.store[`${PAGAMENTOS_PATH}/${PAGAMENTO_ID}`]!.data;
    expect(pagamento.valor).toBe(totalDaNotaDoPedidoArmazenado(pedido).totalDaNota);
    // ⚠️ NEAR-MISS: the pedido's valorCobrado carries the freight under every
    // modalidade, so it is NOT what the pagamento sums to under FOB.
    expect(pagamento.valor).not.toBe(pedido.valorCobrado);
  });

  it('⚠️ pago e SEM escrow: o pagamento ancora no total_amount e a NF-e recusa (865/866) em vez de emitir', async () => {
    // The default escrow body carries no `order_income`: nothing says what the
    // buyer paid toward the lines, so the pagamento states the order's
    // total_amount (31,99, freight included) against a vNF of 30 under FOB.
    const c = cenario();
    await importar(c);
    const pedido = c.db.store[PEDIDO_PATH]!.data;
    const pagamento = c.db.store[`${PAGAMENTOS_PATH}/${PAGAMENTO_ID}`]!.data;
    expect(pagamento.valor).toBe(31.99);
    expect(totalDaNotaDoPedidoArmazenado(pedido).totalDaNota).toBe(30);
    const campos = linhaDoImport(0);
    expect(campos.dinheiroProvisorio).toBe(true);
    expect(campos.divergenciaDeSoma).toBe(1.99);
  });
});

/* -------------------------------------------------------------------------- */
/*     the order's money end to end — legacy parity, Lucas's decision of      */
/*     2026-11-24: lines at what the buyer paid, offsets as discount, a floor  */
/* -------------------------------------------------------------------------- */

/**
 * The SG escrow body with its money patched — the committed fixture's ids, so
 * the escrow row still pairs with the detail line. Amounts only.
 */
function escrowSGCom(
  over: { renda?: Record<string, unknown>; linha?: Record<string, unknown> } = {},
): ShopeeEscrowDetail {
  const base = lerEscrowDetalhe(FIXTURE_ESCROW_DETAIL_QTY2_SG).response;
  const renda = base.order_income!;
  return {
    ...base,
    order_income: {
      ...renda,
      ...over.renda,
      items: (renda.items ?? []).map((i) => ({ ...i, ...over.linha })),
    },
  } as ShopeeEscrowDetail;
}

const INCIDENTE_DIVERGENTE_PATH = `${PEDIDO_PATH}/incidentes/${SUBTIPO_PAGAMENTO_DIVERGENTE}`;

describe('Shopee CIF — invoice_values', () => {
  const exemplo = {
    original_price: 100,
    seller_discount: 10,
    shopee_discount: 8,
    voucher_from_seller: 5,
    voucher_from_shopee: 6,
    pix_discount_seller: 2,
    pix_discount_shopee: 4,
    buyer_paid_shipping_fee: 10,
    buyer_transaction_fee: 3,
    buyer_service_fee: 1.5,
    coins: 5,
    payment_promotion: 2,
    buyer_total_amount: 72.5,
    Comission_service_fee: 15,
    commision_fee: 12,
    service_fee: 3,
    Invoice_expected_value: 81,
  };
  const detalhe = (invoice_values: unknown) =>
    detalheBR({
      invoice_values,
      item_list: [
        {
          ...detalheSG().item_list![0],
          model_quantity_purchased: 2,
          model_original_price: 50,
          model_discounted_price: 15,
        },
      ],
    });
  it('CIF requests the breakdown, stores the fiscal amount and keeps settlement separate', async () => {
    const c = cenario({ detalhe: detalhe([exemplo]), escrow: escrowSGCom() });
    c.db.seed(`${INTEGRACAO_PATH}/${INT}`, {
      ...c.db.store[`${INTEGRACAO_PATH}/${INT}`]!.data,
      modalidadeFreteImportacao: MODALIDADE_FRETE.cif,
    });
    __resetAllReadCaches();
    await importar(c);
    expect(c.getOrderDetail.mock.calls[0]![0].responseOptionalFields).toContain('invoice_values');
    expect(c.db.store[PEDIDO_PATH]!.data.notaShopee).toMatchObject({
      vProd: 100,
      vDesc: 32,
      vFrete: 10,
      vOutro: 3,
      vNF: 81,
      itens: [{ quantidade: 2, unitario: 50 }],
    });
    expect(c.db.store[`${PAGAMENTOS_PATH}/${PAGAMENTO_ID}`]!.data.valor).toBe(31.99);
    expect((await importar(c)).acao).toBe('ignorado-sem-mudanca');
    c.getOrderDetail.mockResolvedValue({
      order_list: [detalhe([{ ...exemplo, Invoice_expected_value: 81.01 }])],
    });
    await importar(c);
    expect(c.db.store[PEDIDO_PATH]!.data.notaShopee).toMatchObject({
      erro: expect.stringContaining('invoice_expected_value'),
    });
  });

  it('retries without the field only if the provider explicitly rejects invoice_values', async () => {
    const c = cenario();
    c.db.seed(`${INTEGRACAO_PATH}/${INT}`, {
      ...c.db.store[`${INTEGRACAO_PATH}/${INT}`]!.data,
      modalidadeFreteImportacao: MODALIDADE_FRETE.cif,
    });
    __resetAllReadCaches();
    c.getOrderDetail.mockRejectedValueOnce(
      new ShopeeApiError('invalid field', {
        code: 'order.error_param',
        kind: 'other',
        httpStatus: 200,
        path: '/api/v2/order/get_order_detail',
        providerMessage: 'unsupported field invoice_values',
      }),
    );
    await importar(c);
    expect(c.getOrderDetail).toHaveBeenCalledTimes(2);
    expect(c.getOrderDetail.mock.calls[1]![0]).not.toHaveProperty('responseOptionalFields');
    expect(c.db.store[PEDIDO_PATH]!.data.notaShopee ?? null).toBeNull();
    const erro = erroApi('order.error_param');
    c.getOrderDetail.mockRejectedValueOnce(erro);
    await expect(importar(c)).rejects.toBe(erro);
    expect(c.getOrderDetail).toHaveBeenCalledTimes(3);
  });

  it('FOB keeps the default request and ignores even an unsolicited breakdown', async () => {
    const c = cenario({ detalhe: detalhe([exemplo]), escrow: escrowSGCom() });
    await importar(c);
    expect(c.getOrderDetail.mock.calls[0]![0]).not.toHaveProperty('responseOptionalFields');
    expect(c.db.store[PEDIDO_PATH]!.data.notaShopee ?? null).toBeNull();
  });

  const calcular = (dados: unknown) =>
    calcularNotaShopee(
      detalhe(dados),
      [{ ensureUniqueId: 'a', quantidade: 2 }],
      MODALIDADE_FRETE.cif,
    );
  it('caps 40 at 34 and accepts quoted values and the formula spelling', () => {
    expect(
      calcular([
        {
          ...exemplo,
          seller_discount: 0,
          pix_discount_seller: 0,
          shopee_discount: 15,
          voucher_from_shopee: 10,
          pix_discount_shopee: 15,
          commission_fee: 24,
          service_fee: 10,
          commision_fee: undefined,
          Comission_service_fee: undefined,
          buyer_paid_shipping_fee: '60.00',
          buyer_transaction_fee: 10,
          Invoice_expected_value: undefined,
          invoice_expected_value: 131,
        },
      ]),
    ).toMatchObject({ vDesc: 39, vNF: 131 });
  });
  it('uses explicit zero freight and uncapped discounts below the limit', () => {
    expect(
      calcular([
        { ...exemplo, buyer_paid_shipping_fee: 0, shopee_discount: 0, Invoice_expected_value: 76 },
      ]),
    ).toMatchObject({ vFrete: 0, vDesc: 27, vNF: 76 });
  });
  it('rejects ambiguous, incomplete or inconsistent breakdowns', () => {
    for (const dados of [
      [],
      [exemplo, exemplo],
      [{ ...exemplo, buyer_paid_shipping_fee: undefined }],
      [{ ...exemplo, original_price: 99, Invoice_expected_value: 80 }],
      [{ ...exemplo, commission_fee: 11 }],
    ]) {
      expect(calcular(dados)).toHaveProperty('erro');
    }
  });
});

describe('importarPedidoShopee — o dinheiro da ordem (paridade com o legado)', () => {
  it('a modalidade da CONTA semeia o bloco no CREATE; CIF põe o frete na nota e no pagamento', async () => {
    const c = cenario({ escrow: escrowSGCom() });
    c.db.seed(`${INTEGRACAO_PATH}/${INT}`, {
      ...c.db.store[`${INTEGRACAO_PATH}/${INT}`]!.data,
      modalidadeFreteImportacao: MODALIDADE_FRETE.cif,
    });
    __resetAllReadCaches();

    await importar(c);

    const pedido = c.db.store[PEDIDO_PATH]!.data;
    expect((pedido.freteInicial as Record<string, unknown>).modalidade).toBe(MODALIDADE_FRETE.cif);
    const pagamento = c.db.store[`${PAGAMENTOS_PATH}/${PAGAMENTO_ID}`]!.data;
    expect(pagamento.valor).toBe(31.99);
    expect(totalDaNotaDoPedidoArmazenado(pedido).totalDaNota).toBe(31.99);
  });

  it('⚠️ NEAR-MISS: a conta mudada para FOB depois NÃO reescreve o bloco gravado — o dinheiro segue o CIF', async () => {
    const c = cenario({ escrow: escrowSGCom() });
    const conta = c.db.store[`${INTEGRACAO_PATH}/${INT}`]!.data;
    c.db.seed(`${INTEGRACAO_PATH}/${INT}`, {
      ...conta,
      modalidadeFreteImportacao: MODALIDADE_FRETE.cif,
    });
    __resetAllReadCaches();
    await importar(c);

    c.db.seed(`${INTEGRACAO_PATH}/${INT}`, {
      ...conta,
      modalidadeFreteImportacao: MODALIDADE_FRETE.fob,
    });
    __resetAllReadCaches();
    const r = await importar(c);

    expect(r.acao).toBe('ignorado-sem-mudanca');
    const pedido = c.db.store[PEDIDO_PATH]!.data;
    expect((pedido.freteInicial as Record<string, unknown>).modalidade).toBe(MODALIDADE_FRETE.cif);
    expect(c.db.store[`${PAGAMENTOS_PATH}/${PAGAMENTO_ID}`]!.data.valor).toBe(31.99);
  });

  it('o piso: o desconto é reduzido até a nota chegar a 50 % do original, e o resto vira o pagamento-cupom', async () => {
    // Line total 30 at quantity 2, a Shopee voucher of 28 ⇒ the buyer paid
    // 2 + 1,99 of freight = 3,99. Floor = max(5, 50 % × 30, 1,99) = 15.
    const c = cenario({
      escrow: escrowSGCom({
        renda: { buyer_total_amount: 3.99 },
        linha: { discount_from_voucher_shopee: 28 },
      }),
    });

    await importar(c);

    const pedido = c.db.store[PEDIDO_PATH]!.data;
    const linhaGravada = (pedido.itens as Record<string, Record<string, unknown>[]>).NONE![0]!;
    expect(linhaGravada.precoDeVenda).toBe(15);
    expect(linhaGravada.descontoUnitario).toBe(7.5);
    expect(totalDaNotaDoPedidoArmazenado(pedido).totalDaNota).toBe(15);
    // ⚠️ The STORED pedido total is the derive over those lines + the freight
    // (what an operator save recomputes) — never `buyer_total_amount` (3,99).
    expect(pedido.valorCobrado).toBe(16.99);

    const cupomId = makePagamentoIdShopee(INT, ORDER_SN, SUFIXO_CUPOM_SHOPEE);
    expect(c.db.idsEm(PAGAMENTOS_PATH).sort()).toEqual([PAGAMENTO_ID, cupomId].sort());
    const comprador = c.db.store[`${PAGAMENTOS_PATH}/${PAGAMENTO_ID}`]!.data;
    const cupom = c.db.store[`${PAGAMENTOS_PATH}/${cupomId}`]!.data;
    // FOB: the buyer leg is what the buyer paid minus the freight.
    expect(comprador.valor).toBe(2);
    expect(cupom).toMatchObject({
      valor: 13,
      forma_de_pagamento: 99,
      descricaoPagamento: 'Cupom de desconto Shopee',
      id: `${ORDER_SN}-desconto`,
    });
    const campos = linhaDoImport(0);
    expect(campos.pisoAplicado).toBe(true);
    expect(campos.divergenciaDeSoma).toBe(0);
  });

  it('⚠️ NEAR-MISS: um voucher que deixa a nota no piso ou acima não toca o desconto e não cria cupom', async () => {
    // A voucher of 15 over the line total of 30 ⇒ the goods total is 15, the
    // floor exactly; the buyer paid 15 + 1,99.
    const c = cenario({
      escrow: escrowSGCom({
        renda: { buyer_total_amount: 16.99 },
        linha: { discount_from_voucher_shopee: 15 },
      }),
    });

    await importar(c);

    const pedido = c.db.store[PEDIDO_PATH]!.data;
    const linhaGravada = (pedido.itens as Record<string, Record<string, unknown>[]>).NONE![0]!;
    expect(linhaGravada.descontoUnitario).toBe(7.5);
    expect(c.db.idsEm(PAGAMENTOS_PATH)).toEqual([PAGAMENTO_ID]);
    expect(c.db.store[`${PAGAMENTOS_PATH}/${PAGAMENTO_ID}`]!.data.valor).toBe(15);
    expect(linhaDoImport(0).pisoAplicado).toBe(false);
  });

  it('o comprador pagou ACIMA das linhas: pagamento = total da nota e UM incidente, idempotente', async () => {
    const c = cenario({ escrow: escrowSGCom({ renda: { buyer_total_amount: 35 } }) });

    await importar(c);

    expect(c.db.store[`${PAGAMENTOS_PATH}/${PAGAMENTO_ID}`]!.data.valor).toBe(30);
    // The stored pedido total is the lines + freight (31,99), never the 35 paid.
    expect(c.db.store[PEDIDO_PATH]!.data.valorCobrado).toBe(31.99);
    const incidente = c.db.store[INCIDENTE_DIVERGENTE_PATH]!.data;
    expect(incidente.subtipo).toBe(SUBTIPO_PAGAMENTO_DIVERGENTE);
    expect(linhaDoImport(0).pagamentoDivergente).toBe(true);

    // The redelivery keeps the first row — a deterministic id, `create` swallowed.
    infos.length = 0;
    await importar(c);
    expect(
      c.db.idsEm(`${PEDIDO_PATH}/incidentes`).filter((id) => id === SUBTIPO_PAGAMENTO_DIVERGENTE),
    ).toHaveLength(1);
    expect(linhaDoImport(0).pagamentoDivergente).toBe(false);
  });

  it('⚠️ NEAR-MISS: o pedido que FECHA não abre o incidente', async () => {
    const c = cenario({ escrow: escrowSGCom() });
    await importar(c);
    expect(c.db.store[INCIDENTE_DIVERGENTE_PATH]).toBeUndefined();
    expect(linhaDoImport(0).pagamentoDivergente).toBe(false);
  });

  /** The stored pedido's line, its total, its freight, and the primary pagamento. */
  function dinheiroGravado(c: Cenario) {
    const pedido = c.db.store[PEDIDO_PATH]!.data;
    const linhaGravada = (pedido.itens as Record<string, Record<string, unknown>[]>).NONE![0]!;
    return {
      precoDeVenda: linhaGravada.precoDeVenda,
      descontoUnitario: linhaGravada.descontoUnitario,
      valorCobrado: pedido.valorCobrado,
      descontoTotal: pedido.descontoTotal,
      frete: (pedido.freteInicial as Record<string, unknown>).valorCobrado,
      vNF: totalDaNotaDoPedidoArmazenado(pedido).totalDaNota,
      pagamento: c.db.store[`${PAGAMENTOS_PATH}/${PAGAMENTO_ID}`]!.data.valor,
    };
  }

  it('⚠️ uma entrega PAGA com o escrow em falha (contida) NÃO reescreve o dinheiro que o escrow fechou', async () => {
    // Delivery 1: line total 30 at quantity 2, a Shopee voucher of 6 and an
    // un-itemized offset of 1, free shipping ⇒ the buyer paid 23.
    const c = cenario({
      escrow: escrowSGCom({
        renda: { buyer_total_amount: 23, buyer_paid_shipping_fee: 0 },
        linha: { discount_from_voucher_shopee: 6 },
      }),
    });
    await importar(c);
    const fechado = {
      precoDeVenda: 15,
      descontoUnitario: 3,
      valorCobrado: 23,
      descontoTotal: 1,
      frete: 0,
      vNF: 23,
      pagamento: 23,
    };
    expect(dinheiroGravado(c)).toEqual(fechado);

    // Delivery 2: a NEWER order clock, and `get_escrow_detail` fails in transit.
    c.getOrderDetail.mockResolvedValue({
      order_list: [linha({ order_status: 'SHIPPED', update_time: UPDATE_TIME_S + 60 })],
    });
    c.getEscrowDetail.mockRejectedValueOnce(new ShopeeNetworkError('sem resposta'));
    infos.length = 0;
    const r = await importar(c);

    expect(r.acao).toBe('atualizado');
    // The detail would have said 15 / 0, no `descontoTotal`, 31,99, freight 1,99
    // (the estimate) and a pagamento of 31,99 — none of it lands.
    expect(dinheiroGravado(c)).toEqual(fechado);
    expect(linhaDoImport(0).dinheiroProvisorio).toBe(true);
    expect(linhaDoImport(0).divergenciaDeSoma).toBe(0);

    // ⚠️ NEAR-MISS — delivery 3: the escrow answers again, with a DIFFERENT
    // voucher, and the money is re-taken: the freeze is for provisional money
    // only, never a latch.
    c.getOrderDetail.mockResolvedValue({
      order_list: [linha({ order_status: 'SHIPPED', update_time: UPDATE_TIME_S + 120 })],
    });
    c.getEscrowDetail.mockResolvedValue(
      escrowSGCom({
        renda: { buyer_total_amount: 22, buyer_paid_shipping_fee: 0 },
        linha: { discount_from_voucher_shopee: 8 },
      }),
    );
    await importar(c);
    expect(dinheiroGravado(c)).toEqual({
      ...fechado,
      descontoUnitario: 4,
      descontoTotal: 0,
      valorCobrado: 22,
      vNF: 22,
      pagamento: 22,
    });
  });

  /**
   * The Codex review vector on PR #2224, on the SG fixture's line (30 at
   * quantity 2, Σ original 30): a voucher of 12 and free shipping, so the buyer
   * paid 18. The floor is `max(5, 15, the shipping cost)`, so the SHIPPING COST
   * decides whether it binds — and that figure moves between deliveries.
   */
  function escrowComCusto(custoDoFrete: number): ShopeeEscrowDetail {
    return escrowSGCom({
      renda: {
        buyer_total_amount: 18,
        buyer_paid_shipping_fee: 0,
        actual_shipping_fee: custoDoFrete,
      },
      linha: { discount_from_voucher_shopee: 12 },
    });
  }

  const CUPOM_ID = makePagamentoIdShopee(INT, ORDER_SN, SUFIXO_CUPOM_SHOPEE);

  /** A newer delivery of the same order with the given shipping cost. */
  async function entregaComCusto(c: Cenario, segundos: number, custoDoFrete: number) {
    c.getOrderDetail.mockResolvedValue({
      order_list: [linha({ order_status: 'SHIPPED', update_time: UPDATE_TIME_S + segundos })],
    });
    c.getEscrowDetail.mockResolvedValue(escrowComCusto(custoDoFrete));
    infos.length = 0;
    return importar(c);
  }

  /** What the NF-e would sum (its own predicate), read back from the stored subcollection. */
  function somaPaganteGravada(c: Cenario): number {
    return sumPagamentosPagos(
      c.db.idsEm(PAGAMENTOS_PATH).map((id) => {
        const p = c.db.store[`${PAGAMENTOS_PATH}/${id}`]!.data;
        return { valor: p.valor as number, status_pagamento: p.status_pagamento as number | null };
      }),
    );
  }

  it('⚠️ o piso deixa de valer numa entrega COM escrow: o cupom é estornado (valor mantido) e Σ pagante = vNF', async () => {
    // Delivery 1: a shipping cost of 20 sets the floor at 20, above the 18 paid
    // ⇒ the discount is reduced to 5 per unit, vNF 20, cupom 2.
    const c = cenario({ escrow: escrowComCusto(20) });
    await importar(c);
    expect(dinheiroGravado(c)).toMatchObject({ descontoUnitario: 5, vNF: 20, pagamento: 18 });
    expect(c.db.store[`${PAGAMENTOS_PATH}/${CUPOM_ID}`]!.data).toMatchObject({
      valor: 2,
      status_pagamento: STATUS_PAGAMENTO.aprovado,
    });
    expect(linhaDoImport(0).divergenciaDeSoma).toBe(0);

    // Delivery 2: the actual shipping cost is 8 ⇒ floor 15, NOT binding. The
    // pedido re-takes its lines (vNF 18); the cupom is RETIRED, never deleted.
    const r2 = await entregaComCusto(c, 60, 8);
    expect(r2.acao).toBe('atualizado');
    expect(dinheiroGravado(c)).toMatchObject({ descontoUnitario: 6, vNF: 18, pagamento: 18 });
    const cupom = c.db.store[`${PAGAMENTOS_PATH}/${CUPOM_ID}`]!.data;
    expect(cupom.status_pagamento).toBe(STATUS_PAGAMENTO.estornado);
    expect(cupom.valor).toBe(2);
    expect(c.db.idsEm(PAGAMENTOS_PATH).sort()).toEqual([PAGAMENTO_ID, CUPOM_ID].sort());
    // ⚠️ The pair that matters, read back from what is STORED.
    expect(somaPaganteGravada(c)).toBe(18);
    expect(linhaDoImport(0).somaPagante).toBe(18);
    expect(linhaDoImport(0).divergenciaDeSoma).toBe(0);
    expect(linhaDoImport(0).movimentoCupom).toBe('retirado');

    // A byte-identical replay of the retired state writes nothing.
    const replay = await entregaComCusto(c, 60, 8);
    expect(replay.acao).toBe('ignorado-sem-mudanca');
    expect(replay.acaoPagamentos).toBe('ignorado-sem-mudanca');
    expect(replay.pagamentosGravados).toBe(0);
    expect(linhaDoImport(0).movimentoCupom).toBeNull();

    // Delivery 3: the shipping cost is 22 ⇒ the floor binds AGAIN (vNF 22) and
    // the cupom is re-activated at its new value.
    await entregaComCusto(c, 120, 22);
    expect(dinheiroGravado(c)).toMatchObject({ descontoUnitario: 4, vNF: 22, pagamento: 18 });
    expect(c.db.store[`${PAGAMENTOS_PATH}/${CUPOM_ID}`]!.data).toMatchObject({
      valor: 4,
      status_pagamento: STATUS_PAGAMENTO.aprovado,
    });
    expect(somaPaganteGravada(c)).toBe(22);
    expect(linhaDoImport(0).divergenciaDeSoma).toBe(0);
    expect(linhaDoImport(0).movimentoCupom).toBe('reativado');
    // ⚠️ An expected path: not the loud warn meant for a reversed order coming back.
    expect(avisos.filter((a) => String(a[0]).includes('ressuscitado'))).toEqual([]);
  });

  it('⚠️ NEAR-MISS: a entrega seguinte com o escrow em FALHA não retira o cupom — o dinheiro é provisório', async () => {
    const c = cenario({ escrow: escrowComCusto(20) });
    await importar(c);

    c.getOrderDetail.mockResolvedValue({
      order_list: [linha({ order_status: 'SHIPPED', update_time: UPDATE_TIME_S + 60 })],
    });
    c.getEscrowDetail.mockRejectedValueOnce(new ShopeeNetworkError('sem resposta'));
    infos.length = 0;
    await importar(c);

    expect(linhaDoImport(0).dinheiroProvisorio).toBe(true);
    expect(c.db.store[`${PAGAMENTOS_PATH}/${CUPOM_ID}`]!.data).toMatchObject({
      valor: 2,
      status_pagamento: STATUS_PAGAMENTO.aprovado,
    });
    expect(dinheiroGravado(c)).toMatchObject({ vNF: 20, pagamento: 18 });
    expect(somaPaganteGravada(c)).toBe(20);
    expect(linhaDoImport(0).divergenciaDeSoma).toBe(0);
    expect(linhaDoImport(0).movimentoCupom).toBeNull();
  });

  it('⚠️ PENDING com escrow → READY_TO_SHIP com o escrow em FALHA → o latch → o piso ainda valendo: Σ pagante = vNF a cada passo', async () => {
    // Delivery 1: a PAID `PENDING` (usable pay_time) whose escrow answered with
    // a shipping cost of 20 — the floor binds, and BOTH the buyer leg and the
    // cupom are born at `em_processo_aprovacao`, outside Σ until the order is
    // approved.
    const c = cenario({
      detalhe: linha({ order_status: 'PENDING' }),
      escrow: escrowComCusto(20),
    });
    await importar(c);
    expect(dinheiroGravado(c)).toMatchObject({ vNF: 20, pagamento: 18 });
    expect(c.db.store[`${PAGAMENTOS_PATH}/${CUPOM_ID}`]!.data).toMatchObject({
      valor: 2,
      status_pagamento: STATUS_PAGAMENTO.em_processo_aprovacao,
    });

    // Delivery 2: READY_TO_SHIP, the escrow call fails (contained) — the money
    // is provisional, the pedido keeps vNF 20 and nothing maps the cupom. It
    // moves into Σ WITH the buyer leg.
    c.getOrderDetail.mockResolvedValue({
      order_list: [linha({ order_status: 'READY_TO_SHIP', update_time: UPDATE_TIME_S + 60 })],
    });
    c.getEscrowDetail.mockRejectedValueOnce(new ShopeeNetworkError('sem resposta'));
    infos.length = 0;
    await importar(c);
    expect(linhaDoImport(0).dinheiroProvisorio).toBe(true);
    expect(c.db.store[`${PAGAMENTOS_PATH}/${CUPOM_ID}`]!.data.status_pagamento).toBe(
      STATUS_PAGAMENTO.aprovado,
    );
    expect(dinheiroGravado(c)).toMatchObject({ vNF: 20, pagamento: 18 });
    expect(somaPaganteGravada(c)).toBe(20);
    expect(linhaDoImport(0).divergenciaDeSoma).toBe(0);

    // An operator edits the header: the latch. Delivery 3 is escrow-backed and
    // the floor still binds — nothing may leave Σ short of the latched vNF.
    c.db.store[PEDIDO_PATH]!.data.hasUserInteraction = true;
    await entregaComCusto(c, 120, 20);
    expect(dinheiroGravado(c)).toMatchObject({ vNF: 20, pagamento: 18 });
    expect(c.db.store[`${PAGAMENTOS_PATH}/${CUPOM_ID}`]!.data).toMatchObject({
      valor: 2,
      status_pagamento: STATUS_PAGAMENTO.aprovado,
    });
    expect(somaPaganteGravada(c)).toBe(20);
    expect(linhaDoImport(0).divergenciaDeSoma).toBe(0);
  });

  /**
   * The Codex vector on PR #2224, inline amounts only: a BR order under FOB
   * (the conta has no modalidade), goods 50 (2 × 25), freight 10 the buyer
   * paid, and a combined payment of two entries that sum to the
   * freight-INCLUSIVE 60.
   */
  function detalheCombinado(patch: Record<string, unknown> = {}): ShopeeOrderDetailRow {
    const item = (detalheSG().item_list ?? [])[0]!;
    return detalheBR({
      total_amount: 60,
      estimated_shipping_fee: 10,
      payment_method: 'Combined Payment',
      payment_info: [
        { payment_method: 'pix', payment_amount: 30, card_brand: '', transaction_id: 'AUT-PIX' },
        {
          payment_method: 'credit_card',
          payment_amount: 30,
          card_brand: 'visa',
          transaction_id: 'AUT-CC',
        },
      ],
      item_list: [{ ...item, model_discounted_price: 25, model_original_price: 25 }],
      ...patch,
    });
  }

  function escrowCombinado(): ShopeeEscrowDetail {
    return escrowSGCom({
      renda: { buyer_total_amount: 60, buyer_paid_shipping_fee: 10, estimated_shipping_fee: 10 },
      linha: { discounted_price: 50, original_price: 50, selling_price: 50 },
    });
  }

  it('⚠️ o vetor do Codex (PR #2224): combinado criado no dinheiro PROVISÓRIO, o escrow responde ⇒ o irmão é retirado e Σ pagante = vNF; o replay não grava; a provisória seguinte não ressuscita', async () => {
    const IRMAO_ID = makePagamentoIdShopee(INT, ORDER_SN, '-1');
    const pagamento = (c: Cenario, id: string) => c.db.store[`${PAGAMENTOS_PATH}/${id}`]!.data;
    const c = cenario({ detalhe: detalheCombinado(), escrow: escrowCombinado() });

    // Delivery 1 — the FIRST import, `get_escrow_detail` fails (contained): the
    // buyer leg is the detail's freight-inclusive 60, the entries fit it, and
    // two legs are created. Provisional money does not close (the NF-e
    // refuses rather than emits).
    c.getEscrowDetail.mockRejectedValueOnce(new ShopeeNetworkError('sem resposta'));
    await importar(c);
    expect(linhaDoImport(0).dinheiroProvisorio).toBe(true);
    expect(c.db.idsEm(PAGAMENTOS_PATH).sort()).toEqual([PAGAMENTO_ID, IRMAO_ID].sort());
    expect(pagamento(c, PAGAMENTO_ID).valor).toBe(30);
    expect(pagamento(c, IRMAO_ID).valor).toBe(30);
    expect(dinheiroGravado(c).vNF).toBe(50);
    expect(linhaDoImport(0).divergenciaDeSoma).toBe(10);

    // Delivery 2 — a newer order clock and the escrow answers: buyer leg
    // 60 − 10 = 50, and the SAME entries collapse. The primary re-takes 50 and
    // the sibling is RETIRED, its 30 kept.
    c.getOrderDetail.mockResolvedValue({
      order_list: [detalheCombinado({ update_time: UPDATE_TIME_S + 60 })],
    });
    infos.length = 0;
    const r2 = await importar(c);
    expect(r2.acaoPagamentos).toBe('atualizado');
    expect(dinheiroGravado(c)).toMatchObject({ vNF: 50, pagamento: 50 });
    expect(pagamento(c, IRMAO_ID)).toMatchObject({
      valor: 30,
      status_pagamento: STATUS_PAGAMENTO.estornado,
    });
    // ⚠️ The pair that matters, read back from what is STORED.
    expect(somaPaganteGravada(c)).toBe(50);
    expect(linhaDoImport(0).somaPagante).toBe(50);
    expect(linhaDoImport(0).divergenciaDeSoma).toBe(0);
    expect(linhaDoImport(0).pernasRetiradas).toBe(1);
    expect(linhaDoImport(0).pernasReativadas).toBe(0);

    // Delivery 3 — the byte-identical replay writes nothing.
    infos.length = 0;
    const replay = await importar(c);
    expect(replay.acao).toBe('ignorado-sem-mudanca');
    expect(replay.acaoPagamentos).toBe('ignorado-sem-mudanca');
    expect(replay.pagamentosGravados).toBe(0);
    expect(linhaDoImport(0).pernasRetiradas).toBe(0);

    // Delivery 4 — newer, `READY_TO_SHIP`, the escrow fails again: provisional
    // money maps the sibling again (the entries fit 60), and `aprovado` would
    // resurrect it — Σ 80 against 50, for ever.
    c.getOrderDetail.mockResolvedValue({
      order_list: [detalheCombinado({ update_time: UPDATE_TIME_S + 120 })],
    });
    c.getEscrowDetail.mockRejectedValueOnce(new ShopeeNetworkError('sem resposta'));
    infos.length = 0;
    avisos.length = 0;
    await importar(c);
    expect(linhaDoImport(0).dinheiroProvisorio).toBe(true);
    expect(pagamento(c, IRMAO_ID).status_pagamento).toBe(STATUS_PAGAMENTO.estornado);
    expect(dinheiroGravado(c)).toMatchObject({ vNF: 50, pagamento: 50 });
    expect(somaPaganteGravada(c)).toBe(50);
    expect(linhaDoImport(0).divergenciaDeSoma).toBe(0);
    expect(linhaDoImport(0).pernasReativadas).toBe(0);
    expect(avisos.filter((a) => String(a[0]).includes('ressuscitado'))).toEqual([]);
  });

  it('⚠️ depois da retirada: uma entrega SEM payment_info com a perna do comprador movida fecha Σ = vNF; o combinado que volta a fechar REATIVA o irmão (o log diz `pernasReativadas`)', async () => {
    const IRMAO_ID = makePagamentoIdShopee(INT, ORDER_SN, '-1');
    const pagamento = (c: Cenario, id: string) => c.db.store[`${PAGAMENTOS_PATH}/${id}`]!.data;
    const c = cenario({ detalhe: detalheCombinado(), escrow: escrowCombinado() });

    // Deliveries 1–2 of the Codex vector: two legs on provisional money, then
    // the escrow answers and the sibling is retired (50 + 30@estornado).
    c.getEscrowDetail.mockRejectedValueOnce(new ShopeeNetworkError('sem resposta'));
    await importar(c);
    c.getOrderDetail.mockResolvedValue({
      order_list: [detalheCombinado({ update_time: UPDATE_TIME_S + 60 })],
    });
    infos.length = 0;
    await importar(c);
    expect(linhaDoImport(0).pernasRetiradas).toBe(1);

    // Delivery 3 — SHIPPED, `payment_info` gone (settle-live item 22), and the
    // escrow's buyer total moves to 58: the vNF follows it down. The retired
    // sibling is no detail to lose, so the primary re-takes the buyer leg.
    c.getOrderDetail.mockResolvedValue({
      order_list: [
        detalheCombinado({
          order_status: 'SHIPPED',
          update_time: UPDATE_TIME_S + 120,
          payment_info: [],
        }),
      ],
    });
    c.getEscrowDetail.mockResolvedValue(
      escrowSGCom({
        renda: { buyer_total_amount: 58, buyer_paid_shipping_fee: 10, estimated_shipping_fee: 10 },
        linha: { discounted_price: 50, original_price: 50, selling_price: 50 },
      }),
    );
    infos.length = 0;
    await importar(c);
    expect(dinheiroGravado(c)).toMatchObject({ vNF: 48, pagamento: 48 });
    expect(pagamento(c, IRMAO_ID).status_pagamento).toBe(STATUS_PAGAMENTO.estornado);
    expect(somaPaganteGravada(c)).toBe(48);
    expect(linhaDoImport(0).divergenciaDeSoma).toBe(0);

    // Delivery 4 — the escrow's buyer leg is 50 again and two entries of 25
    // FIT it: the sibling is mapped, re-takes 25 and comes back into Σ.
    c.getOrderDetail.mockResolvedValue({
      order_list: [
        detalheCombinado({
          order_status: 'SHIPPED',
          update_time: UPDATE_TIME_S + 180,
          payment_info: [
            {
              payment_method: 'pix',
              payment_amount: 25,
              card_brand: '',
              transaction_id: 'AUT-PIX',
            },
            {
              payment_method: 'credit_card',
              payment_amount: 25,
              card_brand: 'visa',
              transaction_id: 'AUT-CC',
            },
          ],
        }),
      ],
    });
    c.getEscrowDetail.mockResolvedValue(escrowCombinado());
    infos.length = 0;
    await importar(c);
    expect(linhaDoImport(0).pernasReativadas).toBe(1);
    expect(linhaDoImport(0).pernasRetiradas).toBe(0);
    expect(pagamento(c, IRMAO_ID)).toMatchObject({
      valor: 25,
      status_pagamento: STATUS_PAGAMENTO.aprovado,
    });
    expect(dinheiroGravado(c)).toMatchObject({ vNF: 50, pagamento: 25 });
    expect(somaPaganteGravada(c)).toBe(50);
    expect(linhaDoImport(0).divergenciaDeSoma).toBe(0);
    // An expected path: never the loud warn meant for a reversed order.
    expect(avisos.filter((a) => String(a[0]).includes('ressuscitado'))).toEqual([]);
  });
});

/* -------------------------------------------------------------------------- */
/*                 step 7 — the code-3 BACKSTOP and its convergence            */
/* -------------------------------------------------------------------------- */

/** The SG body's own package, and the channel it rides. */
const PACOTE_SG = 'OFG242672552205937';
const CANAL_SG = 11006;
const SHIP_BY_DATE_S = 1789405354;

/** What a `get_package_detail` pull would observe for that same package. */
function observadoDoPull(over: Record<string, unknown> = {}) {
  return observadoDoPacoteDetalhe(
    shopeePackageDetailRowSchema.parse({
      order_sn: ORDER_SN,
      package_number: PACOTE_SG,
      fulfillment_status: 'LOGISTICS_READY',
      logistics_channel_id: CANAL_SG,
      ship_by_date: SHIP_BY_DATE_S,
      update_time: UPDATE_TIME_S,
      ...over,
    }),
  )!;
}

function freteDoPedido(db: FakeDb): Record<string, unknown> {
  return db.store[PEDIDO_PATH]!.data.freteInicial as Record<string, unknown>;
}

function salvarFrete(db: FakeDb, observados: PacoteObservadoShopee[], nowUs = NOW_US) {
  return salvarFreteShopee(asDb(db), {
    pedidoId: PEDIDO_ID,
    orderSn: ORDER_SN,
    observados,
    relogioDaOrdemUs: null,
    prazoDaOrdemUs: null,
    nowUs,
  });
}

describe('importarPedidoShopee — o frete (passo 7)', () => {
  it('35 — grava o frete DEPOIS do pedido e DEPOIS dos pagamentos', async () => {
    const c = cenario();

    const r = await importar(c);

    expect(r.acaoFrete).toBe('atualizado');
    expect(r.pacotesGravados).toBe(1);

    // ⚠️ A ORDEM é a asserção: a transação de frete recusa um pedido ausente, e
    // ela é a TERCEIRA — o pagamento tem de ter entrado antes, senão um
    // `ZodError` do frete pararia a importação com o dinheiro por gravar.
    const escritas = c.db.writes.map((w) => w.path);
    const iPedido = escritas.indexOf(PEDIDO_PATH);
    const iPagamento = escritas.findIndex((p) => p.startsWith(`${PAGAMENTOS_PATH}/`));
    const iFrete = escritas.lastIndexOf(PEDIDO_PATH);
    expect(iPedido).toBe(0);
    expect(iPagamento).toBeGreaterThan(iPedido);
    expect(iFrete).toBeGreaterThan(iPagamento);
    // …e a última escrita no pedido é mesmo a do frete.
    expect(Object.keys(c.db.patches.at(-1)!.patch).sort()).toEqual([
      'freteInicial',
      'ultimaModificacao',
    ]);
  });

  it('35 — o diário sai do `package_list[]` que a MESMA chamada já trouxe — nenhuma chamada nova', async () => {
    const c = cenario();

    await importar(c);

    // O backstop não busca nada: uma segunda chamada Shopee aqui seria o custo
    // que ele existe para não pagar.
    expect(c.getOrderDetail).toHaveBeenCalledTimes(1);
    expect(c.getEscrowDetail).toHaveBeenCalledTimes(1);

    const frete = freteDoPedido(c.db);
    const pacotes = frete.pacotes as Record<string, unknown>[];
    expect(pacotes).toHaveLength(1);
    expect(pacotes[0]).toMatchObject({
      numero: PACOTE_SG,
      estadoMarketplace: 'LOGISTICS_READY',
      estado: ESTADO_FRETE.despachoAutorizado,
      canalId: String(CANAL_SG),
      // ⚠️ R2: uma order de UM pacote herda o prazo da ORDEM — em µs, convertido
      // uma vez na fronteira. Um valor em segundos aqui cairia em 1970.
      prazoDespacho: microsDeSegundosShopee(SHIP_BY_DATE_S),
      atualizadoEm: microsDeSegundosShopee(UPDATE_TIME_S),
      fonte: 'get_order_detail',
    });
    // `get_order_detail` não carrega rastreio nenhum — e um null nunca apaga.
    expect(pacotes[0]!.codRastreio).toBeNull();
  });

  it('36 — `ignorado-sem-mudanca` no pedido NÃO pula o frete', async () => {
    const c = cenario();
    await importar(c);
    // ⚠️ A entrega seguinte difere em UMA coisa só: o `logistics_status` do
    // PACOTE. Nada que `mesmoFrete` compare mudou — os sete campos refrescáveis
    // não incluem nenhum deles, e `mapearFreteInicialShopee` nem lê esse campo —
    // então o pedido responde `ignorado-sem-mudanca` enquanto o pacote andou.
    // É exatamente por isso que esse desfecho não pula o braço do frete.
    const pacote = detalheSG().package_list![0]!;
    c.getOrderDetail.mockResolvedValue({
      order_list: [
        linha({ package_list: [{ ...pacote, logistics_status: 'LOGISTICS_PICKUP_DONE' }] }),
      ],
    });
    c.db.caminhos.length = 0;
    c.db.writes.length = 0;

    const r = await importar(c);

    expect(r.acao).toBe('ignorado-sem-mudanca');
    expect(r.acaoFrete).toBe('atualizado');
    expect(r.pacotesGravados).toBe(1);
    expect(freteDoPedido(c.db).estado).toBe(ESTADO_FRETE.postado);
    // O pedido FOI escrito — pela transação do frete, e só por ela.
    expect(c.db.writes.filter((w) => w.path === PEDIDO_PATH)).toHaveLength(1);
    expect(Object.keys(c.db.patches.at(-1)!.patch).sort()).toEqual([
      'freteInicial',
      'ultimaModificacao',
    ]);
  });

  it('36 — ⚠️ QUASE-ERRO: a fonte de fidelidade MENOR ainda SOBRESCREVE o token', async () => {
    // A propriedade real, pinada porque a prova de convergência do relatório de
    // desenho a descreve como "a chamada do pacote ganha": ganha o RELÓGIO e a
    // FONTE, não o token. `estadoMarketplace` é take-new-when-present por
    // desenho (§5.4: um fill-or-keep no token tornaria a máquina de estados de
    // mão única e um `PICKUP_RETRY` depois de um `PICKUP_FAILED` inalcançável),
    // então um detalhe de ORDER mais velho que o pull realmente reescreve o
    // token — e o diário volta a dizer READY. As duas redes que contêm o dano
    // são a escada (o estado do BLOCO não regride) e o relógio/fonte, que não
    // são re-carimbados. Se um dia as duas leituras divergirem ao vivo (item 28
    // do registro), isto é o que acontece.
    const c = cenario();
    await importar(c);
    await salvarFrete(c.db, [observadoDoPull({ fulfillment_status: 'LOGISTICS_PICKUP_DONE' })]);
    expect(freteDoPedido(c.db).estado).toBe(ESTADO_FRETE.postado);

    const r = await importar(c);

    expect(r.acaoFrete).toBe('atualizado');
    const pacotes = freteDoPedido(c.db).pacotes as Record<string, unknown>[];
    expect(pacotes[0]!.estadoMarketplace).toBe('LOGISTICS_READY');
    // Rede 1: o estado do BLOCO não anda para trás.
    expect(freteDoPedido(c.db).estado).toBe(ESTADO_FRETE.postado);
    // Rede 2: nem o relógio nem a fonte do pull são re-carimbados.
    expect(pacotes[0]!.fonte).toBe('get_package_detail');
  });

  it('36 — `ignorado-obsoleto` no pedido PULA o frete inteiro', async () => {
    const c = cenario();
    await importar(c);
    c.getOrderDetail.mockResolvedValue({
      order_list: [linha({ order_status: 'UNPAID', update_time: UPDATE_TIME_S - 60 })],
    });
    c.db.writes.length = 0;

    const r = await importar(c);

    expect(r.acao).toBe('ignorado-obsoleto');
    expect(r.acaoFrete).toBeNull();
    expect(r.pacotesGravados).toBe(0);
    expect(c.db.writes).toEqual([]);
  });

  it('36 — `ignorado-inexistente` nunca chega no frete', async () => {
    const c = cenario();
    c.getOrderDetail.mockRejectedValue(erroApi(SHOPEE_ERRO_ORDER_NOT_FOUND));

    const r = await importar(c);

    expect(r.acao).toBe('ignorado-inexistente');
    expect(r.acaoFrete).toBeNull();
    expect(r.pacotesGravados).toBe(0);
  });

  it('37 — CONVERGÊNCIA: uma escrita do PULL e depois um import ⇒ patch vazio, ZERO escritas', async () => {
    const c = cenario();
    await importar(c);

    // A entrega por push: o MESMO estado físico, pela fonte de fidelidade maior,
    // trazendo o rastreio que o detalhe da order não tem.
    const push = await salvarFrete(c.db, [observadoDoPull({ tracking_number: 'BR000000001BR' })]);
    expect(push.acao).toBe('atualizado');
    expect(push.campos).toEqual(['freteInicial.codRastreio', 'freteInicial.pacotes']);

    c.db.writes.length = 0;
    const antes = structuredClone(c.db.store[PEDIDO_PATH]!.data);

    const r = await importar(c);

    // ⚠️ A prova de §7.2: a mesma tabela lê os dois vocabulários, o rastreio
    // sobrevive por fill-or-keep e a fonte de fidelidade MENOR não re-carimba o
    // relógio — então o documento fica byte-idêntico.
    expect(r.acaoFrete).toBe('ignorado-sem-mudanca');
    expect(c.db.writes.filter((w) => w.path === PEDIDO_PATH)).toEqual([]);
    expect(c.db.store[PEDIDO_PATH]!.data).toEqual(antes);
    expect(freteDoPedido(c.db).codRastreio).toBe('BR000000001BR');
  });

  it('38 — a ordem INVERSA: import, depois pull ⇒ exatamente UMA escrita, e depois estável', async () => {
    const c = cenario();
    await importar(c);
    c.db.writes.length = 0;

    const primeira = await salvarFrete(c.db, [
      observadoDoPull({ tracking_number: 'BR000000001BR' }),
    ]);
    expect(primeira.acao).toBe('atualizado');
    expect(c.db.writes.filter((w) => w.path === PEDIDO_PATH)).toHaveLength(1);
    // A fonte de fidelidade MAIOR carimba o relógio do PACOTE e toma a fonte.
    const linhaDoDiario = (freteDoPedido(c.db).pacotes as Record<string, unknown>[])[0]!;
    expect(linhaDoDiario.fonte).toBe('get_package_detail');

    const segunda = await salvarFrete(
      c.db,
      [observadoDoPull({ tracking_number: 'BR000000001BR' })],
      NOW_US + 900_000_000,
    );

    expect(segunda.acao).toBe('ignorado-sem-mudanca');
    expect(c.db.writes.filter((w) => w.path === PEDIDO_PATH)).toHaveLength(1);
  });

  it('38 — dois imports seguidos, sem o pacote andar, não escrevem nada no segundo', async () => {
    const c = cenario();
    await importar(c);
    c.db.writes.length = 0;

    const r = await importar(c);

    expect(r.acao).toBe('ignorado-sem-mudanca');
    expect(r.acaoFrete).toBe('ignorado-sem-mudanca');
    expect(c.db.writes.filter((w) => w.path === PEDIDO_PATH)).toEqual([]);
  });

  it('39 — a linha de log carrega acaoFrete/estadoFrete/pacotes e NENHUM payload de pacote', async () => {
    const c = cenario();
    await importar(c);

    const linhaDoImport = infos.find((args) => String(args[0]).includes('pedido importado'));
    const campos = linhaDoImport![1] as Record<string, unknown>;
    expect(campos.acaoFrete).toBe('atualizado');
    expect(campos.estadoFrete).toBe(ESTADO_FRETE.despachoAutorizado);
    expect(campos.motivoFrete).toBeNull();
    expect(campos.pacotes).toBe(1);
    expect(campos.tokensFreteDesconhecidos).toEqual([]);

    // ⚠️ Nada do pacote em si: o `get_order_detail.package_list[]` carrega um
    // `shipping_carrier` e um `product_location_id`, e nenhum dos dois é um id
    // que um log deste canal deva repetir.
    const tudo = [...infos, ...avisos]
      .map((args) => args.map((a) => (typeof a === 'string' ? a : JSON.stringify(a))).join(' '))
      .join('\n');
    expect(tudo).toContain('pedido importado');
    expect(tudo).not.toContain('Standard Express');
    expect(tudo).not.toContain('SGZ');
    expect(tudo).not.toContain('shipping_carrier');
  });
});

/* -------------------------------------------------------------------------- */
/*      step 14 (#1522) — o gancho que resolve o aviso de NF-e (R-k)          */
/* -------------------------------------------------------------------------- */

const AVISO_NFE_PATH = `avisos/${chaveAvisoNfeShopee(INT, PEDIDO_ID)}`;

/**
 * Abre o aviso de NF-e do pedido pelo PRODUTOR real, como o handler do passo
 * 14 faria. A criação não usa o incremento — só uma repetição o usaria.
 */
async function abrirAvisoNfe(db: FakeDb): Promise<void> {
  await avisarNfeShopee(
    asDb(db),
    {
      integracaoId: INT,
      pedidoId: PEDIDO_ID,
      numero: ORDER_SN,
      motivo: MOTIVO_NFE_SHOPEE.cnpjDivergente,
      excerto: null,
    },
    { increment: (by: number) => ({ __increment: by }), nowMs: NOW_MS },
  );
  expect(db.store[AVISO_NFE_PATH]!.data.resolvidoEm).toBeNull();
}

function avisoNfe(db: FakeDb): Record<string, unknown> {
  return db.store[AVISO_NFE_PATH]!.data;
}

/** A order SG com o seu pacote movido para `logistics_status`. */
function comPacote(logisticsStatus: string, patch: Record<string, unknown> = {}) {
  const pacote = detalheSG().package_list![0]!;
  return linha({ package_list: [{ ...pacote, logistics_status: logisticsStatus }], ...patch });
}

describe('importarPedidoShopee — o gancho do aviso de NF-e (passo 14)', () => {
  it('um frete ESCRITO no conjunto de remoção resolve o aviso aberto com `frete-despachado` (mutante 56)', async () => {
    const c = cenario();
    await importar(c);
    await abrirAvisoNfe(c.db);
    c.getOrderDetail.mockResolvedValue({ order_list: [comPacote('LOGISTICS_PICKUP_DONE')] });

    const r = await importar(c);

    expect(r.acaoFrete).toBe('atualizado');
    expect(freteDoPedido(c.db).estado).toBe(ESTADO_FRETE.postado);
    expect(avisoNfe(c.db)).toMatchObject({
      resolvidoEm: NOW_US,
      resolucaoMotivo: 'frete-despachado',
    });
    // A linha do SEGUNDO import — a do primeiro diz `false`, e é o par.
    const linhasDoImport = infos.filter((args) => String(args[0]).includes('pedido importado'));
    expect(linhasDoImport).toHaveLength(2);
    expect((linhasDoImport[0]![1] as Record<string, unknown>).avisoNfeResolvido).toBe(false);
    expect((linhasDoImport[1]![1] as Record<string, unknown>).avisoNfeResolvido).toBe(true);
  });

  it('a RE-importação de uma order cujo pacote JÁ está no conjunto de remoção (`ignorado-sem-mudanca`) resolve o aviso (R2-1)', async () => {
    // O PAR do quase-erro abaixo: a mesma re-importação sem escrita de frete,
    // mas de um pacote que a Shopee já pôs em `postado`. O gancho recebe o
    // estado mesmo assim — é o que torna real a nova tentativa depois de uma
    // resolução que falhou.
    const c = cenario();
    c.getOrderDetail.mockResolvedValue({ order_list: [comPacote('LOGISTICS_PICKUP_DONE')] });
    await importar(c);
    await abrirAvisoNfe(c.db);

    const r = await importar(c);

    expect(r.acaoFrete).toBe('ignorado-sem-mudanca');
    expect(freteDoPedido(c.db).estado).toBe(ESTADO_FRETE.postado);
    expect(avisoNfe(c.db)).toMatchObject({
      resolvidoEm: NOW_US,
      resolucaoMotivo: 'frete-despachado',
    });
  });

  it('QUASE-ERRO: a RE-importação de uma order PRÉ-despacho (`despachoAutorizado`, sem escrita de frete) não resolve e nem LÊ o aviso', async () => {
    const c = cenario();
    await importar(c);
    await abrirAvisoNfe(c.db);
    c.db.caminhos.length = 0;

    const r = await importar(c);

    expect(r.acaoFrete).toBe('ignorado-sem-mudanca');
    expect(freteDoPedido(c.db).estado).toBe(ESTADO_FRETE.despachoAutorizado);
    expect(c.db.caminhos).not.toContain(AVISO_NFE_PATH);
    expect(avisoNfe(c.db).resolvidoEm).toBeNull();
  });

  it('QUASE-ERRO: um frete ESCRITO fora do conjunto de remoção (`cancelado`) não resolve e nem LÊ o aviso', async () => {
    const c = cenario();
    await importar(c);
    await abrirAvisoNfe(c.db);
    c.db.caminhos.length = 0;
    // O PAR do caso acima: a mesma escrita de frete, mas num estado que não
    // prova despacho nenhum — um pacote invalidado nunca saiu do depósito.
    c.getOrderDetail.mockResolvedValue({ order_list: [comPacote('LOGISTICS_INVALID')] });

    const r = await importar(c);

    expect(r.acaoFrete).toBe('atualizado');
    expect(freteDoPedido(c.db).estado).toBe(ESTADO_FRETE.cancelado);
    expect(c.db.caminhos).not.toContain(AVISO_NFE_PATH);
    expect(avisoNfe(c.db).resolvidoEm).toBeNull();
  });

  it('a order CANCELLED resolve o aviso com `pedido-cancelado`', async () => {
    const c = cenario();
    await importar(c);
    await abrirAvisoNfe(c.db);
    c.getOrderDetail.mockResolvedValue({
      order_list: [
        linha({ order_status: SHOPEE_ORDER_STATUS.cancelled, update_time: UPDATE_TIME_S + 60 }),
      ],
    });

    await importar(c);

    expect(avisoNfe(c.db)).toMatchObject({
      resolvidoEm: NOW_US,
      resolucaoMotivo: 'pedido-cancelado',
    });
  });

  it('⚠️ o braço CANCELLED não espera uma escrita de frete: um aviso aberto DEPOIS do cancelamento fecha no import seguinte', async () => {
    // O caso que o braço existe para cobrir: o passo 14 julga o XML ANTES de
    // ler a order na Shopee, então um `xml-invalido` pode ser aberto sobre um
    // pedido já cancelado — e a re-importação seguinte da MESMA order não muda
    // o frete (`ignorado-sem-mudanca`). Esperar uma escrita de frete deixaria
    // esse aviso de pé para sempre.
    const c = cenario();
    await importar(c);
    c.getOrderDetail.mockResolvedValue({
      order_list: [
        linha({ order_status: SHOPEE_ORDER_STATUS.cancelled, update_time: UPDATE_TIME_S + 60 }),
      ],
    });
    await importar(c);
    await abrirAvisoNfe(c.db);

    const r = await importar(c);

    expect(r.acaoFrete).toBe('ignorado-sem-mudanca');
    expect(avisoNfe(c.db)).toMatchObject({
      resolvidoEm: NOW_US,
      resolucaoMotivo: 'pedido-cancelado',
    });
  });

  it('⚠️ QUASE-ERRO: IN_CANCEL não resolve — o pedido de cancelamento ainda pode ser recusado', async () => {
    const c = cenario();
    await importar(c);
    await abrirAvisoNfe(c.db);
    c.getOrderDetail.mockResolvedValue({
      order_list: [
        linha({ order_status: SHOPEE_ORDER_STATUS.inCancel, update_time: UPDATE_TIME_S + 60 }),
      ],
    });

    await importar(c);

    expect(avisoNfe(c.db).resolvidoEm).toBeNull();
  });

  it('⚠️ uma falha do Firestore na resolução SOBE, e a RE-importação resolve (mutante 57, R2-1)', async () => {
    const c = cenario();
    await importar(c);
    await abrirAvisoNfe(c.db);
    const falha = Object.assign(new Error('UNAVAILABLE'), { code: 14 });
    c.db.falhasDeUpdate.set(AVISO_NFE_PATH, falha);
    c.getOrderDetail.mockResolvedValue({ order_list: [comPacote('LOGISTICS_PICKUP_DONE')] });

    await expect(importar(c)).rejects.toBe(falha);
    // A transação do frete já tinha commitado, e o aviso segue aberto.
    expect(freteDoPedido(c.db).estado).toBe(ESTADO_FRETE.postado);
    expect(avisoNfe(c.db).resolvidoEm).toBeNull();

    // A fila re-entrega a MESMA order: o frete volta `ignorado-sem-mudanca`, e o
    // gancho tenta a resolução de novo — agora com sucesso.
    c.db.falhasDeUpdate.delete(AVISO_NFE_PATH);
    const r = await importar(c);

    expect(r.acaoFrete).toBe('ignorado-sem-mudanca');
    expect(avisoNfe(c.db)).toMatchObject({
      resolvidoEm: NOW_US,
      resolucaoMotivo: 'frete-despachado',
    });
  });
});

/* -------------------------------------------------------------------------- */
/*     step 15b (#1744) — o resolvedor dos avisos de despacho (R-k)            */
/* -------------------------------------------------------------------------- */

/** Announcement 1573's first Turbo channel — a fixture of the wire's own list. */
const CANAL_TURBO = 90011;

/** The SG order with its ONE package moved onto a Turbo channel. */
function detalheTurbo(patch: Record<string, unknown> = {}): ShopeeOrderDetailRow {
  const pacote = detalheSG().package_list![0]!;
  return linha({ package_list: [{ ...pacote, logistics_channel_id: CANAL_TURBO }], ...patch });
}

const AVISO_DESPACHO_NFE_PATH = `avisos/${chaveAvisoDespachoPendente(
  INT,
  PEDIDO_ID,
  PACOTE_SG,
  CLASSE_DESPACHO_PENDENTE.nfe,
)}`;

/**
 * Abre o aviso `despachoAutomaticoPendente` (classe `nfe`) do pacote pelo
 * EXECUTOR real do produtor, como o gancho do push faria. A criação não usa o
 * incremento.
 */
async function abrirAvisoDespachoNfe(db: FakeDb): Promise<void> {
  await executarAcoesDeAvisoDoDespacho(
    asDb(db),
    {
      integracaoId: INT,
      pedidoId: PEDIDO_ID,
      orderSn: ORDER_SN,
      packageNumber: PACOTE_SG,
      linha: shopeePackageDetailRowSchema.parse({
        order_sn: ORDER_SN,
        package_number: PACOTE_SG,
        fulfillment_status: 'LOGISTICS_READY',
        logistics_channel_id: CANAL_TURBO,
        invoice_pending: { status: 'pending' },
      }),
      nowMs: NOW_MS,
      estadoFreteConfirmado: null,
    },
    [{ tipo: 'abrir-despacho', classe: CLASSE_DESPACHO_PENDENTE.nfe, motivo: 'nfe-pendente' }],
    { increment: (by: number) => ({ __increment: by }), nowMs: NOW_MS },
  );
  expect(avisoDespachoNfe(db).resolvidoEm).toBeNull();
}

function avisoDespachoNfe(db: FakeDb): Record<string, unknown> {
  return db.store[AVISO_DESPACHO_NFE_PATH]!.data;
}

/** The `i`-th import's ONE log line. */
function linhaDoImport(i: number): Record<string, unknown> {
  const linhas = infos.filter((args) => String(args[0]).includes('pedido importado'));
  return linhas[i]![1] as Record<string, unknown>;
}

describe('importarPedidoShopee — o resolvedor do despacho (passo 15b)', () => {
  it('roda DEPOIS do de NF-e, com o estado CONFIRMADO, o status VERBATIM e a MESMA projeção de pacotes que o frete gravou', async () => {
    const cen = cenario();

    await importar(cen);

    expect(resolvedores.ordem).toEqual(['resolver-nfe', 'resolver-despacho']);
    expect(resolvedores.encerramentos).toHaveLength(1);
    const enc = resolvedores.encerramentos[0]!;
    expect(enc).toMatchObject({
      integracaoId: INT,
      pedidoId: PEDIDO_ID,
      estadoConfirmado: ESTADO_FRETE.despachoAutorizado,
      orderStatus: detalheSG().order_status,
    });
    expect(enc.pacotes).toEqual([
      expect.objectContaining({
        packageNumber: PACOTE_SG,
        fulfillmentStatus: 'LOGISTICS_READY',
        logisticsChannelId: CANAL_SG,
      }),
    ]);
    // ⚠️ A MESMA projeção: os pacotes que o resolvedor julga são as linhas que o
    // diário do frete acabou de guardar — nunca uma segunda leitura do detalhe.
    const diario = freteDoPedido(cen.db).pacotes as Record<string, unknown>[];
    expect(enc.pacotes.map((p) => p.packageNumber)).toEqual(diario.map((d) => d.numero));
  });

  it('65 — uma RE-importação cujo frete volta `ignorado-sem-mudanca` AINDA chama o resolvedor', async () => {
    const cen = cenario();
    await importar(cen);

    const r = await importar(cen);

    expect(r.acaoFrete).toBe('ignorado-sem-mudanca');
    // ⚠️ Um resolvedor só no `atualizado` nunca re-tentaria uma resolução que
    // falhou depois de o frete ter commitado.
    expect(resolvedores.encerramentos).toHaveLength(2);
    expect(resolvedores.encerramentos[1]).toEqual(resolvedores.encerramentos[0]);
  });

  it('QUASE-ERRO: `ignorado-obsoleto` no pedido não chama nenhum dos dois, e `ignorado-inexistente` nunca chega', async () => {
    const cen = cenario();
    await importar(cen);
    cen.getOrderDetail.mockResolvedValue({
      order_list: [linha({ order_status: 'UNPAID', update_time: UPDATE_TIME_S - 60 })],
    });
    resolvedores.ordem.length = 0;

    const r = await importar(cen);

    expect(r.acao).toBe('ignorado-obsoleto');
    expect(resolvedores.ordem).toEqual([]);

    const cen2 = cenario();
    cen2.getOrderDetail.mockRejectedValue(erroApi(SHOPEE_ERRO_ORDER_NOT_FOUND));
    expect((await importar(cen2)).acao).toBe('ignorado-inexistente');
    expect(resolvedores.ordem).toEqual([]);
  });

  it('65 — uma falha do Firestore ao resolver o despacho SOBE: a importação rejeita e a redelivery repete (O43)', async () => {
    // §2.6 "failures propagate": engolida, a falha deixaria o aviso aberto e a
    // redelivery — que é quem re-tenta a resolução — nunca aconteceria.
    const cen = cenario({ detalhe: detalheTurbo() });
    const falha = Object.assign(new Error('UNAVAILABLE'), { code: 14 });
    resolvedores.falha = falha;

    await expect(importar(cen)).rejects.toBe(falha);
    // O frete já tinha commitado: a falha é só a do resolvedor.
    expect(freteDoPedido(cen.db).pacotes).toHaveLength(1);

    resolvedores.falha = null;
    const r = await importar(cen);

    // A re-importação chama o resolvedor de novo, com o frete inalterado.
    expect(r.acaoFrete).toBe('ignorado-sem-mudanca');
    expect(resolvedores.encerramentos).toHaveLength(2);
    expect(resolvedores.encerramentos[1]).toEqual(resolvedores.encerramentos[0]);
  });

  it('pedido com DOIS pacotes: o resolvedor recebe OS DOIS, na projeção do diário, em ordem (O44)', async () => {
    const pacote = detalheSG().package_list![0]!;
    const cen = cenario({
      detalhe: linha({
        package_list: [
          { ...pacote, package_number: 'OFG000000000001', logistics_channel_id: CANAL_TURBO },
          { ...pacote, package_number: 'OFG000000000002', logistics_channel_id: CANAL_TURBO },
        ],
      }),
    });

    await importar(cen);

    expect(resolvedores.encerramentos).toHaveLength(1);
    const numeros = resolvedores.encerramentos[0]!.pacotes.map((p) => p.packageNumber);
    expect(numeros).toEqual(['OFG000000000001', 'OFG000000000002']);
    // A MESMA projeção que o frete gravou — nunca uma segunda leitura.
    const diario = freteDoPedido(cen.db).pacotes as Record<string, unknown>[];
    expect(numeros).toEqual(diario.map((d) => d.numero));
  });

  it('uma order SEM pacote Turbo não LÊ aviso nenhum — o resolvedor novo não encarece a importação', async () => {
    const cen = cenario();

    await importar(cen);

    // ÂNCORA: o resolvedor RODOU — o silêncio abaixo é o portão do canal.
    expect(resolvedores.ordem).toContain('resolver-despacho');
    expect(cen.db.caminhos.filter((p) => /^avisos(\/|$)/.test(p))).toEqual([]);
    expect(linhaDoImport(0)).toMatchObject({ despachoResolvidos: 0, etiquetaResolvida: false });
  });

  it('65 — ⚠️ uma order Turbo CANCELLED fecha o aviso de despacho aberto, inclusive numa RE-importação sem escrita de frete', async () => {
    const cen = cenario({ detalhe: detalheTurbo() });
    await importar(cen);
    cen.getOrderDetail.mockResolvedValue({
      order_list: [
        detalheTurbo({
          order_status: SHOPEE_ORDER_STATUS.cancelled,
          update_time: UPDATE_TIME_S + 60,
        }),
      ],
    });
    await importar(cen);
    // Aberto DEPOIS do cancelamento: só a re-importação seguinte pode fechá-lo.
    await abrirAvisoDespachoNfe(cen.db);

    const r = await importar(cen);

    expect(r.acaoFrete).toBe('ignorado-sem-mudanca');
    // O status da order chega VERBATIM — um `null` aqui (o do push) nunca fecharia.
    expect(resolvedores.encerramentos.at(-1)!.orderStatus).toBe(SHOPEE_ORDER_STATUS.cancelled);
    // RT8 pelo lado do chamador: a chave que o abridor escreveu é a que o
    // resolvedor recomputa a partir do pacote observado no detalhe.
    expect(avisoDespachoNfe(cen.db)).toMatchObject({
      resolvidoEm: NOW_US,
      resolucaoMotivo: RESOLUCAO_AVISO_DESPACHO.pedidoCancelado,
    });
    expect(linhaDoImport(2)).toMatchObject({ despachoResolvidos: 1, etiquetaResolvida: false });
  });
});

/* -------------------------------------------------------------------------- */
/*          the conta's int_frete doc + the delivery address (2026-11-18)      */
/* -------------------------------------------------------------------------- */

describe('importarPedidoShopee — o int_frete da conta e o endereço de entrega', () => {
  const INT_FRETE_PATH = intFreteCollection.resolvePath({});
  const BACK_REF = `documents/integracao/${INT}`;
  /** A migrated conta's doc keeps its legacy AUTO id — never `shopee-<id>`. */
  const ID_LEGADO = 'LegacyAutoId0000001';

  function semearIntFrete(c: Cenario, id: string, over: DocData = {}): void {
    c.db.seed(`${INT_FRETE_PATH}/${id}`, {
      tipo: INTEGRACAO_FRETE.shopee,
      contaShopeeFreteOuterRef: BACK_REF,
      ativo: true,
      nome: 'Loja Sandbox',
      dataCadastro: 1_700_000_000_000,
      ...over,
    } satisfies DocData);
  }

  function freteDoPedido(c: Cenario): Record<string, unknown> {
    return c.db.store[PEDIDO_PATH]!.data.freteInicial as Record<string, unknown>;
  }

  it('um int_frete ATIVO da conta vira a ref do pedido CRIADO', async () => {
    const c = cenario();
    semearIntFrete(c, `shopee-${INT}`);
    const r = await importar(c);
    expect(r.acao).toBe('criado');
    // ⚠️ Survives step 7's backstop too, which rebuilds the block right after.
    expect(freteDoPedido(c).integracaoFreteOuterRef).toBe(`documents/int_frete/shopee-${INT}`);
  });

  it('a linha de log diz SE havia um int_frete ativo — um booleano, nunca o id', async () => {
    const c = cenario();
    semearIntFrete(c, `shopee-${INT}`);
    await importar(c);
    expect(linhaDoImport(0).intFreteAtivo).toBe(true);
    const tudo = JSON.stringify(linhaDoImport(0));
    expect(tudo).not.toContain('int_frete/');
    expect(tudo).not.toContain(`shopee-${INT}`);

    // QUASE-ERRO: no active doc logs `false`, never an absent key.
    infos.length = 0;
    await importar(cenario());
    expect(linhaDoImport(0).intFreteAtivo).toBe(false);
  });

  it('QUASE-ERRO: a ref é a do doc ENCONTRADO — um id legado nunca vira `shopee-<id>`', async () => {
    const c = cenario();
    semearIntFrete(c, ID_LEGADO);
    await importar(c);
    expect(freteDoPedido(c).integracaoFreteOuterRef).toBe(`documents/int_frete/${ID_LEGADO}`);
  });

  it('só um doc INATIVO ⇒ ref nula, e o pedido é criado do mesmo jeito', async () => {
    const c = cenario();
    semearIntFrete(c, `shopee-${INT}`, { ativo: false });
    const r = await importar(c);
    expect(r.acao).toBe('criado');
    expect(freteDoPedido(c).integracaoFreteOuterRef).toBeNull();
  });

  it('o doc de OUTRA conta, ou de outro TIPO com a nossa back-ref, ⇒ ref nula', async () => {
    const c = cenario();
    semearIntFrete(c, 'shopee-int-2', { contaShopeeFreteOuterRef: 'documents/integracao/int-2' });
    semearIntFrete(c, 'mercadoLivre-int-1', { tipo: INTEGRACAO_FRETE.mercadoLivre });
    await importar(c);
    expect(freteDoPedido(c).integracaoFreteOuterRef).toBeNull();
  });

  it('nenhum doc (conta incompleta: o gatilho nunca criou um) ⇒ importa com ref nula', async () => {
    const c = cenario();
    const r = await importar(c);
    expect(r).toMatchObject({ kind: 'pedido', acao: 'criado', pedidoId: PEDIDO_ID });
    expect(freteDoPedido(c).integracaoFreteOuterRef).toBeNull();
  });

  it('dois docs ATIVOS ⇒ vence o `dataCadastro` mais NOVO — nem o primeiro encontrado, nem o menor id', async () => {
    // Seeded so the three candidate rules name DIFFERENT docs: the legacy doc
    // is found first (the double answers in insertion order) AND has the
    // lexically lower id ('L' < 's' — the legacy `.first()` and the core's
    // tie-break), while `shopee-<id>` is the NEWER one.
    const c = cenario();
    semearIntFrete(c, ID_LEGADO, { dataCadastro: 1_700_000_000_000 });
    semearIntFrete(c, `shopee-${INT}`, { dataCadastro: 1_700_000_000_001 });
    await importar(c);
    expect(freteDoPedido(c).integracaoFreteOuterRef).toBe(`documents/int_frete/shopee-${INT}`);
  });

  it('a consulta é EXATAMENTE tipo + back-ref + ativo, sem cache, ANTES de qualquer transação e fora delas', async () => {
    const c = cenario();
    semearIntFrete(c, `shopee-${INT}`);
    const consultasAoAbrir: number[] = [];
    const doIntFrete = () => c.db.consultasCompletas.filter((q) => q.fonte === INT_FRETE_PATH);
    const original = c.db.runTransaction.bind(c.db);
    vi.spyOn(c.db, 'runTransaction').mockImplementation((fn, opcoes) => {
      consultasAoAbrir.push(doIntFrete().length);
      return original(fn, opcoes);
    });

    await importar(c);

    expect(doIntFrete()).toEqual([
      {
        fonte: INT_FRETE_PATH,
        clausulas: [
          ['tipo', '==', INTEGRACAO_FRETE.shopee],
          ['contaShopeeFreteOuterRef', '==', BACK_REF],
          ['ativo', '==', true],
        ],
        ordens: [],
        limite: null,
        apos: null,
      },
    ]);
    // Every transaction of the import (pedido, pagamentos, frete) opened AFTER
    // the lookup, and none of them read the collection.
    expect(consultasAoAbrir.length).toBeGreaterThan(0);
    expect(consultasAoAbrir.every((n) => n === 1)).toBe(true);
    expect(c.db.leiturasEmTransacao.filter((p) => p.startsWith(INT_FRETE_PATH))).toEqual([]);

    // Uncached: its answer feeds a write, so the next import asks again.
    await importar(c);
    expect(doIntFrete()).toHaveLength(2);
  });

  it('prepararImportacaoPedidoShopee com um doc ativo NÃO escreve nada — e já traz a ref', async () => {
    const c = cenario();
    semearIntFrete(c, `shopee-${INT}`);
    const preparado = await prepararImportacaoPedidoShopee(
      asDb(c.db),
      { integracaoId: INT, shopId: SHOP, orderSn: ORDER_SN, nowMs: NOW_MS },
      c.deps,
    );
    expect(preparado.kind).toBe('preparo');
    if (preparado.kind !== 'preparo') return;
    // ÂNCORA: the lookup ran and its answer is on the mapped block…
    expect(preparado.preparo.frete.integracaoFreteOuterRef).toBe(
      `documents/int_frete/shopee-${INT}`,
    );
    // …and the read-only half wrote and staged nothing.
    expect(c.db.writes).toEqual([]);
    expect(c.db.opLog.filter((o) => o.op !== 'get')).toEqual([]);
  });

  it('o endereço de entrega = o fiscal na CRIAÇÃO quando o endereço resolve', async () => {
    const c = cenario({ detalhe: detalheBR() });
    await importar(c);
    const doc = c.db.store[PEDIDO_PATH]!.data;
    // ÂNCORA: the buyer step really resolved an endereço.
    expect(typeof doc.enderecoFiscalOuterRef).toBe('string');
    expect(freteDoPedido(c).enderecoFreteOuterReference).toBe(doc.enderecoFiscalOuterRef);
  });

  it('QUASE-ERRO: numa order SG (nenhum endereço) a entrega fica NULA', async () => {
    const c = cenario();
    await importar(c);
    expect(c.db.store[PEDIDO_PATH]!.data.enderecoFiscalOuterRef).toBeNull();
    expect(freteDoPedido(c).enderecoFreteOuterReference).toBeNull();
  });

  it('mascarada e depois LIMPA: a entrega entra junto com o PRIMEIRO fiscal, e a ref da conta não', async () => {
    // Imported masked (no endereço, and no int_frete doc yet); the conta's doc
    // appears, then the buyer unmasks on a newer delivery.
    const c = cenario({ detalhe: detalheBRMascarado() });
    await importar(c);
    expect(freteDoPedido(c).enderecoFreteOuterReference).toBeNull();
    semearIntFrete(c, `shopee-${INT}`);

    c.getOrderDetail.mockResolvedValue({
      order_list: [{ ...detalheBR(), update_time: UPDATE_TIME_S + 60 }],
    });
    const r = await importar(c);

    expect(r.acao).toBe('atualizado');
    const doc = c.db.store[PEDIDO_PATH]!.data;
    expect(typeof doc.enderecoFiscalOuterRef).toBe('string');
    expect(freteDoPedido(c).enderecoFreteOuterReference).toBe(doc.enderecoFiscalOuterRef);
    // Only NEW pedidos get the conta's ref: this one existed before the doc did.
    expect(freteDoPedido(c).integracaoFreteOuterRef).toBeNull();
  });
});
