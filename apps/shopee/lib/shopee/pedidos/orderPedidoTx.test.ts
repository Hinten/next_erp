import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { coerceToMicros } from '@delfrance/core/datetime';
import { deferred } from '@delfrance/data/testing';
import {
  CAPTURA_COMPRADOR_ESTADO,
  ESTADO_FRETE,
  ESTADO_PEDIDO,
  freteDoPedidoSchema,
  type ItemDoPedido,
} from '@delfrance/schemas';
import type { ShopeeOrderDetailRow } from '@delfrance/integrations-shopee';

import { FakeDb, asDb } from '../testing/fakeDb';
import { FIXTURE_ORDER_DETAIL_QTY2_SG, lerPedidoDetalhe } from '../fixtures/wireCorpus';
import { makeItemEnsureUniqueId, makePedidoIdShopee } from './orderIds';
import { mapearFreteInicialShopee, mesclarFreteInicialShopee } from './orderFreteMapping';
import {
  mapearPedidoShopee,
  microsDeSegundosShopee,
  type MapearPedidoShopeeArgs,
  type PedidoMapeadoShopee,
} from './orderMapping';
import { MOTIVO_ESTADO_SHOPEE } from './orderStatusMaps';
import { salvarPedidoShopee } from './orderPedidoTx';
import { registrarLinhasSemProduto } from './incidentesProduto';

const CONTA = 'int-1';
const ORDER_SN = '260910KJBHUJDM';
const PEDIDO_ID = makePedidoIdShopee(CONTA, ORDER_SN);
const PEDIDO_PATH = `pedidos/${PEDIDO_ID}`;
const UPDATE_TIME_S = 1_788_973_354;
const WATERMARK_US = microsDeSegundosShopee(UPDATE_TIME_S);
const NOW_US = 1_789_000_000_000_000;

function detalheSG(): ShopeeOrderDetailRow {
  return lerPedidoDetalhe(FIXTURE_ORDER_DETAIL_QTY2_SG).response.order_list[0]!;
}

function linha(patch: Record<string, unknown>): ShopeeOrderDetailRow {
  return { ...detalheSG(), ...patch } as ShopeeOrderDetailRow;
}

function itemDe(index: number, produtoUid: string | null = null): ItemDoPedido {
  return {
    produtoUid,
    ordem: index,
    ensureUniqueId: makeItemEnsureUniqueId(ORDER_SN, '12984093', index),
    mktplaceId: '12984093',
    sku: '123002002',
    gtin: null,
    nomeDeVenda: 'Cotton T-shirt Black,02',
    precoDeVenda: 15,
    descontoUnitario: 0,
    quantidade: 2,
    custo: null,
    timestamp: NOW_US,
    imposto: null,
    dfeReferenciado: null,
    ajusteRtc: null,
  };
}

function mapear(patch: Partial<MapearPedidoShopeeArgs> = {}): PedidoMapeadoShopee {
  const detalhe = patch.detalhe ?? detalheSG();
  const watermarkUs = patch.watermarkUs ?? WATERMARK_US;
  return mapearPedidoShopee({
    detalhe,
    itens: [itemDe(0)],
    descontoTotal: 0,
    frete: mapearFreteInicialShopee({ detalhe, escrow: null, watermarkUs }).frete,
    conta: {
      integracaoPedidoOuterRef: `documents/integracao/${CONTA}`,
      listaDePrecosOuterRef: 'documents/listaDePrecos/lp-1',
      operacaoPedidoOuterRef: 'documents/operacao/op-1',
      modalidadeFreteImportacao: null,
    },
    captura: { estado: CAPTURA_COMPRADOR_ESTADO.expirado, camposRecusados: ['regiao:nao-br'] },
    clientePedidoOuterRef: null,
    enderecoFiscalOuterRef: null,
    watermarkUs,
    ...patch,
  });
}

function salvar(db: FakeDb, mapeado = mapear(), watermarkUs = WATERMARK_US, nowUs = NOW_US) {
  return salvarPedidoShopee(asDb(db), { pedidoId: PEDIDO_ID, mapeado, watermarkUs, nowUs });
}

/** Every `console.warn` / `console.info` argument list, in order. */
const avisos: unknown[][] = [];
const infos: unknown[][] = [];

beforeEach(() => {
  vi.spyOn(console, 'warn').mockImplementation((...args: unknown[]) => {
    avisos.push(args);
  });
  vi.spyOn(console, 'info').mockImplementation((...args: unknown[]) => {
    infos.push(args);
  });
});
afterEach(() => {
  vi.restoreAllMocks();
  avisos.length = 0;
  infos.length = 0;
});

/* -------------------------------------------------------------------------- */
/*                                    CREATE                                   */
/* -------------------------------------------------------------------------- */

describe('salvarPedidoShopee — criação', () => {
  it('cria o pedido com o corpo mapeado inteiro', async () => {
    const db = new FakeDb();
    const r = await salvar(db);

    expect(r.acao).toBe('criado');
    expect(r.pedidoId).toBe(PEDIDO_ID);
    expect(r.itensGravados).toBeNull();

    const doc = db.store[PEDIDO_PATH]!.data;
    expect(doc.numero).toBe(ORDER_SN);
    expect(doc.estado).toBe(ESTADO_PEDIDO.pago); // READY_TO_SHIP
    expect(doc.ehSaida).toBe(true);
    expect(doc.lastMarketplaceUpdate).toBe(WATERMARK_US);
    expect(doc.ultimaModificacao).toBe(NOW_US);
    expect(doc.integracaoPedidoOuterRef).toBe(`documents/integracao/${CONTA}`);
    expect(doc.itensIds).toEqual(['NONE']);
    // ⚠️ The CREATE path writes the WHOLE mapped block and is not governed by
    // `CAMPOS_FRETE_ATUALIZAVEIS_SHOPEE`, so a brand-new pedido still carries
    // step 5's ORDER-level deadline even though step 7 owns refreshing it
    // (#1515). Without this a split order's first package delivery would be the
    // first time the field was ever written.
    expect((doc.freteInicial as Record<string, unknown>).prazoDespacho).toBe(
      microsDeSegundosShopee(1_789_405_354),
    );
  });

  it('⚠️ usa tx.create e NUNCA tx.set — o opLog é [get, create]', async () => {
    // Under OCC a concurrent create aborts us and the retry takes the update
    // path; if the engine ever failed to detect it, `create` fails loudly
    // instead of clobbering the winner. A `set` would clobber silently.
    const db = new FakeDb();
    await salvar(db);
    expect(db.opLog).toEqual([
      { op: 'get', path: PEDIDO_PATH },
      { op: 'create', path: PEDIDO_PATH },
    ]);
  });

  it('todo carimbo gravado é µs — lastMarketplaceUpdate === update_time × 1_000_000', async () => {
    const db = new FakeDb();
    await salvar(db);
    const doc = db.store[PEDIDO_PATH]!.data;
    expect(doc.lastMarketplaceUpdate).toBe(UPDATE_TIME_S * 1_000_000);
    expect(doc.timestamp).toBe(1_788_973_351 * 1_000_000);
  });

  it('marketplace.statusEm é IGUAL a lastMarketplaceUpdate no documento escrito', async () => {
    // Same instant, two readers: the watermark is the guard, `statusEm` is what
    // a screen renders. A later step moving one and not the other is visible
    // here rather than silent.
    const db = new FakeDb();
    await salvar(db);
    const doc = db.store[PEDIDO_PATH]!.data as Record<string, Record<string, unknown>>;
    expect(doc.marketplace!.statusEm).toBe(doc.lastMarketplaceUpdate as unknown as number);
  });

  it('TO_RETURN numa CRIAÇÃO semeia pago — não há estado a manter', async () => {
    const db = new FakeDb();
    const r = await salvar(db, mapear({ detalhe: linha({ order_status: 'TO_RETURN' }) }));
    expect(r.estadoEscrito).toBe(ESTADO_PEDIDO.pago);
    expect((db.store[PEDIDO_PATH]!.data.marketplace as Record<string, unknown>).status).toBe(
      'TO_RETURN',
    );
  });

  it('bloquearEmissaoNFe é true na criação de um pedido com region != "BR"', async () => {
    const db = new FakeDb();
    await salvar(db);
    expect(db.store[PEDIDO_PATH]!.data.bloquearEmissaoNFe).toBe(true);
  });

  it('num pedido BR com comprador mascarado, bloquearEmissaoNFe NÃO é escrito', async () => {
    // The masked case is carried by `capturaComprador` + the absent
    // `clientePedidoOuterRef`, which the NF-e orchestrator already refuses on.
    const db = new FakeDb();
    await salvar(
      db,
      mapear({
        detalhe: linha({ region: 'BR' }),
        captura: {
          estado: CAPTURA_COMPRADOR_ESTADO.pendente,
          camposRecusados: ['nome:mascarado', 'cpf_cnpj:ausente'],
        },
      }),
    );
    const doc = db.store[PEDIDO_PATH]!.data;
    expect(doc.bloquearEmissaoNFe).toBeNull();
    expect(doc.clientePedidoOuterRef).toBeNull();
    expect((doc.capturaComprador as Record<string, unknown>).estado).toBe('pendente');
  });

  it('capturaComprador abre com tentativas 1 e em = nowUs', async () => {
    const db = new FakeDb();
    await salvar(db);
    expect(db.store[PEDIDO_PATH]!.data.capturaComprador).toEqual({
      estado: CAPTURA_COMPRADOR_ESTADO.expirado,
      statusObservado: 'READY_TO_SHIP',
      em: NOW_US,
      tentativas: 1,
      camposRecusados: ['regiao:nao-br'],
    });
  });

  it('um create_time zerado cai para o relógio de parede, nunca para null', async () => {
    // `/pedidos` orders by `timestamp desc`; a null there sinks the pedido to
    // the bottom of the list for ever.
    const db = new FakeDb();
    await salvar(db, mapear({ detalhe: linha({ create_time: 0 }) }));
    expect(db.store[PEDIDO_PATH]!.data.timestamp).toBe(NOW_US);
  });

  it('um status desconhecido grava estado error e o error com o prefixo [shopee]', async () => {
    const db = new FakeDb();
    const r = await salvar(db, mapear({ detalhe: linha({ order_status: 'INVOICE_PENDING' }) }));
    expect(r.estadoEscrito).toBe(ESTADO_PEDIDO.error);
    expect(db.store[PEDIDO_PATH]!.data.error).toBe(
      '[shopee] status desconhecido: "INVOICE_PENDING"',
    );
  });

  it('não toca nenhum caminho fora de pedidos/ — este módulo não move estoque', async () => {
    const db = new FakeDb();
    await salvar(db, mapear({ detalhe: linha({ order_status: 'CANCELLED' }) }));
    expect(db.writes.map((w) => w.path)).toEqual([PEDIDO_PATH]);
    expect(db.caminhos.every((p) => p.startsWith('pedidos'))).toBe(true);
  });
});

/* -------------------------------------------------------------------------- */
/*                            the watermark gate                               */
/* -------------------------------------------------------------------------- */

describe('salvarPedidoShopee — o watermark', () => {
  async function comPedidoCriado(): Promise<FakeDb> {
    const db = new FakeDb();
    await salvar(db);
    db.opLog.length = 0;
    db.writes.length = 0;
    return db;
  }

  it('descarta um carimbo ESTRITAMENTE mais velho, sem escrever nada', async () => {
    const db = await comPedidoCriado();
    const antes = { ...db.store[PEDIDO_PATH]!.data };
    const velho = microsDeSegundosShopee(UPDATE_TIME_S - 60);

    const r = await salvar(db, mapear({ watermarkUs: velho }), velho);

    expect(r.acao).toBe('ignorado-obsoleto');
    expect(r.watermarkUs).toBe(WATERMARK_US); // the STORED one, not the dropped payload's
    expect(db.writes).toEqual([]);
    expect(db.store[PEDIDO_PATH]!.data).toEqual(antes);
    // ADR 0011: a handler drops AND says so.
    expect(infos.length).toBeGreaterThan(0);
  });

  it('⚠️ um carimbo IGUAL é ACEITO e re-mapeado — o documento fica idêntico', async () => {
    // `>=`, not `>`: `UNPAID → PENDING → READY_TO_SHIP` inside one second share
    // one stamp, and `>` would drop the last two for ever. The replay is safe
    // because the mapper is pure, so it produces an EMPTY patch.
    const db = await comPedidoCriado();
    const antes = structuredClone(db.store[PEDIDO_PATH]!.data);

    const r = await salvar(db);

    expect(r.acao).toBe('ignorado-sem-mudanca');
    expect(db.store[PEDIDO_PATH]!.data).toEqual(antes);
    // The op log shows the read and NOTHING else — no update was even staged.
    expect(db.opLog).toEqual([{ op: 'get', path: PEDIDO_PATH }]);
    expect(db.writes).toEqual([]);
  });

  it('um carimbo mais NOVO é aceito e avança o watermark', async () => {
    const db = await comPedidoCriado();
    const novo = microsDeSegundosShopee(UPDATE_TIME_S + 60);

    const r = await salvar(
      db,
      mapear({ detalhe: linha({ update_time: UPDATE_TIME_S + 60 }), watermarkUs: novo }),
      novo,
    );

    expect(r.acao).toBe('atualizado');
    expect(db.store[PEDIDO_PATH]!.data.lastMarketplaceUpdate).toBe(novo);
  });

  it('⚠️ NEAR-MISS: coerceToMicros sobre SEGUNDOS mataria a comparação para sempre', async () => {
    // Asserted against the real helper, not against a comment: `coerceToMicros`
    // classifies by MAGNITUDE, so a Shopee `update_time` reads as milliseconds
    // and lands in 1970 — every later payload would then look OLDER than the
    // stored µs stamp and be dropped for ever.
    expect(microsDeSegundosShopee(UPDATE_TIME_S)).toBe(1_788_973_354_000_000);
    expect(coerceToMicros(UPDATE_TIME_S)).toBe(1_788_973_354_000);
    expect(coerceToMicros(UPDATE_TIME_S)).toBeLessThan(microsDeSegundosShopee(UPDATE_TIME_S));

    const db = await comPedidoCriado();
    const errado = coerceToMicros(UPDATE_TIME_S)!;
    const r = await salvar(db, mapear({ watermarkUs: errado }), errado);
    expect(r.acao).toBe('ignorado-obsoleto');
  });

  it('lê um lastMarketplaceUpdate ARMAZENADO em milissegundos (corpus legado)', async () => {
    // The stored side really does hold ms ints and ISO strings, which is why
    // `coerceToMicros` is right THERE and wrong on the wire value.
    const db = new FakeDb();
    db.seed(PEDIDO_PATH, {
      estado: ESTADO_PEDIDO.pago,
      lastMarketplaceUpdate: UPDATE_TIME_S * 1000 + 1000, // ms, one second NEWER
      itens: {},
    });
    const r = await salvar(db);
    expect(r.acao).toBe('ignorado-obsoleto');
  });
});

/* -------------------------------------------------------------------------- */
/*                                 monotonicity                                */
/* -------------------------------------------------------------------------- */

describe('salvarPedidoShopee — o estado', () => {
  function comEstado(estado: string, extra: Record<string, unknown> = {}): FakeDb {
    const db = new FakeDb();
    db.seed(PEDIDO_PATH, {
      estado,
      numero: ORDER_SN,
      itens: {},
      itensIds: [],
      lastMarketplaceUpdate: WATERMARK_US - 1_000_000,
      ultimaModificacao: NOW_US - 5_000_000,
      ...extra,
    });
    return db;
  }

  it('⚠️ um UNPAID atrasado NÃO desfaz um pago — mas o watermark e a flag avançam', async () => {
    const db = comEstado(ESTADO_PEDIDO.pago);
    const r = await salvar(db, mapear({ detalhe: linha({ order_status: 'UNPAID' }) }));

    expect(r.acao).toBe('atualizado');
    expect(r.estadoEscrito).toBeNull();
    expect(r.motivoEstado).toBe(MOTIVO_ESTADO_SHOPEE.regressivo);
    const doc = db.store[PEDIDO_PATH]!.data;
    expect(doc.estado).toBe(ESTADO_PEDIDO.pago);
    expect(doc.lastMarketplaceUpdate).toBe(WATERMARK_US);
    expect((doc.marketplace as Record<string, unknown>).status).toBe('UNPAID');
  });

  it('⚠️ PAR: o MESMO UNPAID que um pago recusa, um cancelado aceita — o veredito sai do ARMAZENADO', async () => {
    // The near-miss twin of the test above: identical incoming payload, opposite
    // verdict, decided only by what the snapshot holds. `UNPAID` is the one rung
    // that is regressive from every on-ladder state and writable only out of an
    // off-ladder one, so this is what proves the off-ladder branch is evaluated
    // BEFORE the monotonic comparison — and that the verdict is computed inside
    // the callback, from `tx.get`, rather than from the mapped body's own idea of
    // the estado. (The RACE that makes a re-derivation necessary is pinned once,
    // in the concurrency describe below; here the same verdict is driven
    // sequentially.)
    const db = comEstado(ESTADO_PEDIDO.cancelado);
    const r = await salvar(db, mapear({ detalhe: linha({ order_status: 'UNPAID' }) }));

    expect(r.estadoEscrito).toBe(ESTADO_PEDIDO.aguardandoConfirmacaoDePagamento);
    expect(r.estadoRessuscitado).toBe(true);
    expect(db.store[PEDIDO_PATH]!.data.estado).toBe(ESTADO_PEDIDO.aguardandoConfirmacaoDePagamento);
  });

  it('⚠️ cancelado → pago é ACEITO e registrado como ressuscitado', async () => {
    const db = comEstado(ESTADO_PEDIDO.cancelado);
    const r = await salvar(db);

    expect(r.estadoEscrito).toBe(ESTADO_PEDIDO.pago);
    expect(r.estadoRessuscitado).toBe(true);
    expect(db.store[PEDIDO_PATH]!.data.estado).toBe(ESTADO_PEDIDO.pago);
    expect(avisos.some((c) => String(c[0]).includes('ressuscitado'))).toBe(true);
  });

  it('um pedido em finalizado não recebe estado nenhum — fora da escada', async () => {
    const db = comEstado(ESTADO_PEDIDO.finalizado);
    const r = await salvar(db);
    expect(r.motivoEstado).toBe(MOTIVO_ESTADO_SHOPEE.foraDaEscada);
    expect(db.store[PEDIDO_PATH]!.data.estado).toBe(ESTADO_PEDIDO.finalizado);
  });

  it('um CANCELLED escreve cancelado e não move estoque', async () => {
    const db = comEstado(ESTADO_PEDIDO.pago);
    await salvar(db, mapear({ detalhe: linha({ order_status: 'CANCELLED' }) }));
    expect(db.store[PEDIDO_PATH]!.data.estado).toBe(ESTADO_PEDIDO.cancelado);
    expect(db.writes.map((w) => w.path)).toEqual([PEDIDO_PATH]);
  });

  it('a importação seguinte com status conhecido limpa o error que NÓS escrevemos', async () => {
    const db = comEstado(ESTADO_PEDIDO.pago, {
      error: '[shopee] status desconhecido: "INVOICE_PENDING"',
    });
    await salvar(db);
    expect(db.store[PEDIDO_PATH]!.data.error).toBeNull();
  });

  it('⚠️ NEAR-MISS: um error de OUTRO writer (sem o prefixo) não é limpo', async () => {
    const db = comEstado(ESTADO_PEDIDO.pago, { error: 'NF-e rejeitada: cStat 539' });
    await salvar(db);
    expect(db.store[PEDIDO_PATH]!.data.error).toBe('NF-e rejeitada: cStat 539');
  });
});

/* -------------------------------------------------------------------------- */
/*                        the field groups on an update                        */
/* -------------------------------------------------------------------------- */

describe('salvarPedidoShopee — os grupos de campos', () => {
  function pedidoArmazenado(extra: Record<string, unknown> = {}): FakeDb {
    const db = new FakeDb();
    db.seed(PEDIDO_PATH, {
      estado: ESTADO_PEDIDO.pago,
      numero: ORDER_SN,
      itens: {},
      itensIds: [],
      valorCobrado: 1,
      descontoTotal: 0,
      lastMarketplaceUpdate: WATERMARK_US - 1_000_000,
      ultimaModificacao: NOW_US - 5_000_000,
      ...extra,
    });
    return db;
  }

  it('hasUserInteraction CONGELA itens, valorCobrado, descontoTotal e freteInicial', async () => {
    const db = pedidoArmazenado({ hasUserInteraction: true, freteInicial: null });
    await salvar(db);

    const doc = db.store[PEDIDO_PATH]!.data;
    expect(doc.itens).toEqual({});
    expect(doc.itensIds).toEqual([]);
    expect(doc.valorCobrado).toBe(1);
    expect(doc.freteInicial).toBeNull();
  });

  it('⚠️ hasUserInteraction NÃO congela o ESTADO — um CANCELLED ainda cancela', async () => {
    // Freezing the estado would hold a stock reservation on a cancelled sale for
    // ever. The operator owns the line-up, not the sale.
    const db = pedidoArmazenado({ hasUserInteraction: true });
    await salvar(db, mapear({ detalhe: linha({ order_status: 'CANCELLED' }) }));
    const doc = db.store[PEDIDO_PATH]!.data;
    expect(doc.estado).toBe(ESTADO_PEDIDO.cancelado);
    expect(doc.lastMarketplaceUpdate).toBe(WATERMARK_US);
    expect((doc.marketplace as Record<string, unknown>).status).toBe('CANCELLED');
  });

  it('o CONJUNTO de linhas é append-only: a identidade da linha armazenada sobrevive', async () => {
    const jaGravado = {
      ...itemDe(0, 'prod-antigo'),
      precoDeVenda: 99,
      custo: 7,
      imposto: { origem: '0' as const },
    };
    const db = pedidoArmazenado({
      itens: { 'prod-antigo': [jaGravado] },
      itensIds: ['prod-antigo'],
    });

    await salvar(db, mapear({ itens: [itemDe(0), itemDe(1)] }));

    const doc = db.store[PEDIDO_PATH]!.data as Record<string, Record<string, ItemDoPedido[]>>;
    // ⚠️ The produto binding an operator may have made by hand is what the merge
    // must never touch, together with the line's identity and the ERP-side
    // money. The incoming line carries `produtoUid: null` and would land in
    // 'NONE' if the row had been replaced.
    expect(doc.itens!['prod-antigo']).toHaveLength(1);
    expect(doc.itens!['prod-antigo']![0]).toMatchObject({
      produtoUid: 'prod-antigo',
      ordem: 0,
      ensureUniqueId: jaGravado.ensureUniqueId,
      custo: 7,
      imposto: { origem: '0' },
      timestamp: jaGravado.timestamp,
    });
    // …no line is removed, and only the genuinely new one is appended.
    expect(doc.itens!['NONE']).toHaveLength(1);
    expect(doc.itens!['NONE']![0]!.ordem).toBe(1);
  });

  it('⚠️ o DINHEIRO da linha é REFRESCADO — o escrow chega tarde e a refinação tem de pousar', async () => {
    // The escrow is the authority for the buyer-side offsets and for a bundle line's
    // real money, and it is routinely absent on the FIRST delivery (an unpaid
    // order has none; a contained escrow failure and a refused kit parse look the
    // same). If the re-priced line were dropped, the pedido would keep a
    // provisional price for ever WHILE the same `tx.update` refreshes
    // `valorCobrado` from the escrow — a header and a line set that contradict
    // each other permanently, and `pedidoTotal` reads the LINES.
    const jaGravado = { ...itemDe(0, 'prod-antigo'), precoDeVenda: 0, descontoUnitario: 0 };
    const db = pedidoArmazenado({
      itens: { 'prod-antigo': [jaGravado] },
      itensIds: ['prod-antigo'],
    });

    const reprecificado = { ...itemDe(0), precoDeVenda: 90, descontoUnitario: 10, quantidade: 3 };
    await salvar(db, mapear({ itens: [reprecificado] }));

    const doc = db.store[PEDIDO_PATH]!.data as Record<string, Record<string, ItemDoPedido[]>>;
    expect(doc.itens!['prod-antigo']![0]).toMatchObject({
      precoDeVenda: 90,
      descontoUnitario: 10,
      quantidade: 3,
      // …still ours, still in the same bucket.
      produtoUid: 'prod-antigo',
      ensureUniqueId: jaGravado.ensureUniqueId,
    });
    expect(doc.itens!['NONE']).toBeUndefined();
    // …and the refresh is REPORTED rather than silently absorbed.
    expect(avisos.some((c) => String(c[0]).includes('campos atualizados'))).toBe(true);
  });

  it('⚠️ NEAR-MISS: uma linha IDÊNTICA não reescreve itens nem avisa', async () => {
    // The refresh must be driven by a real difference, not by the re-import
    // itself — otherwise every replay would rewrite the whole `itens` map and
    // no equal-stamp delivery could ever be `ignorado-sem-mudanca`.
    const armazenado = { ...itemDe(0, 'prod-antigo') };
    const db = pedidoArmazenado({
      itens: { 'prod-antigo': [armazenado] },
      itensIds: ['prod-antigo'],
    });

    await salvar(db, mapear({ itens: [itemDe(0)] }));

    const doc = db.store[PEDIDO_PATH]!.data as Record<string, Record<string, ItemDoPedido[]>>;
    expect(doc.itens).toEqual({ 'prod-antigo': [armazenado] });
    expect(avisos.some((c) => String(c[0]).includes('campos atualizados'))).toBe(false);
  });

  describe('linhas LEGADAS — gravadas pelo importador Flutter sem ensureUniqueId', () => {
    // The Flutter Shopee importer never set `ensureUniqueId` and stored
    // `order_item_id` as `mktplaceId`. Before the adoption arm, every legacy
    // pedido's first post-cutover delivery APPENDED a second copy of each line
    // (46 pedidos on 2026-12-14), and `onPedidoEstoqueSync` (#795) moves stock
    // for a legacy pedido whose lines grow.
    const ORDER_ITEM_ID_DO_FIXTURE = '846056136';

    function linhaLegada(patch: Partial<ItemDoPedido> = {}): ItemDoPedido {
      return {
        ...itemDe(0, 'prod-legado'),
        ensureUniqueId: null,
        mktplaceId: ORDER_ITEM_ID_DO_FIXTURE,
        precoDeVenda: 99,
        custo: 7,
        ...patch,
      };
    }

    function avisoDeLegadas(): Record<string, unknown> | undefined {
      const chamada = avisos.find((c) => String(c[0]).includes('linhas sem ensureUniqueId'));
      return chamada?.[1] as Record<string, unknown> | undefined;
    }

    it('⚠️ a linha legada é ADOTADA, nunca duplicada — uma linha só, com a identidade nova', async () => {
      const legada = linhaLegada();
      const db = pedidoArmazenado({
        itens: { 'prod-legado': [legada] },
        itensIds: ['prod-legado'],
      });

      await salvar(db, mapear({ itens: [itemDe(0)] }));

      const doc = db.store[PEDIDO_PATH]!.data as Record<string, unknown>;
      expect(doc.itens).toEqual({
        'prod-legado': [
          {
            ...legada,
            // the fresh identity…
            ensureUniqueId: itemDe(0).ensureUniqueId,
            mktplaceId: '12984093',
            // …and the Shopee-owned refresh a line recognised by id gets.
            precoDeVenda: 15,
          },
        ],
      });
      expect(doc.itensIds).toEqual(['prod-legado']);
      expect(avisoDeLegadas()).toEqual({ orderSn: ORDER_SN, adotadas: 1, legadasRestantes: 0 });
    });

    it('a entrega SEGUINTE reconhece a linha adotada pelo id — nada muda, nada é anexado', async () => {
      const db = pedidoArmazenado({
        itens: { 'prod-legado': [linhaLegada()] },
        itensIds: ['prod-legado'],
      });
      await salvar(db, mapear({ itens: [itemDe(0)] }));
      const depoisDaPrimeira = structuredClone(db.store[PEDIDO_PATH]!.data.itens);
      avisos.length = 0;

      await salvar(db, mapear({ itens: [itemDe(0)] }));

      expect(db.store[PEDIDO_PATH]!.data.itens).toEqual(depoisDaPrimeira);
      expect(avisoDeLegadas()).toBeUndefined();
    });

    /** The import's next step, fed what the transaction returned (Codex P2 on #2471). */
    async function incidentesDe(db: FakeDb, itensGravados: unknown): Promise<string[]> {
      const item = itemDe(0);
      await registrarLinhasSemProduto(asDb(db), {
        pedidoId: PEDIDO_ID,
        orderSn: ORDER_SN,
        linhas: [{ item, itemId: 1, modelId: null, via: null }],
        itensGravados: itensGravados as never,
        nowUs: NOW_US,
      });
      return Object.keys(db.store).filter((k) => k.startsWith(`${PEDIDO_PATH}/incidentes/`));
    }

    it('⚠️ a linha ADOTADA mantém o produto legado ⇒ nenhum incidente "não vinculado"', async () => {
      // The resolver answered nothing (`itemDe(0)` has no produto) but the legacy
      // line was bound: the adopted line is bound, so nothing is to be raised.
      const db = pedidoArmazenado({
        itens: { 'prod-legado': [linhaLegada()] },
        itensIds: ['prod-legado'],
      });

      const r = await salvar(db, mapear({ itens: [itemDe(0)] }));

      expect(r.acao).toBe('atualizado');
      expect(r.itensGravados).toEqual(db.store[PEDIDO_PATH]!.data.itens);
      expect(await incidentesDe(db, r.itensGravados)).toEqual([]);
    });

    it('⚠️ NEAR-MISS: uma linha ANEXADA sem produto ainda levanta o incidente', async () => {
      const db = pedidoArmazenado({
        itens: { 'prod-legado': [linhaLegada({ mktplaceId: '999' })] },
        itensIds: ['prod-legado'],
      });

      const r = await salvar(db, mapear({ itens: [itemDe(0)] }));

      expect(await incidentesDe(db, r.itensGravados)).toEqual([
        `${PEDIDO_PATH}/incidentes/shopee-prod-${itemDe(0).ensureUniqueId!}`,
      ]);
    });

    it('⚠️ NEAR-MISS: order_item_id diferente na mesma ordem NÃO é adotada — anexa e avisa', async () => {
      const outra = linhaLegada({ mktplaceId: '999' });
      const db = pedidoArmazenado({ itens: { 'prod-legado': [outra] }, itensIds: ['prod-legado'] });

      await salvar(db, mapear({ itens: [itemDe(0)] }));

      const doc = db.store[PEDIDO_PATH]!.data as Record<string, Record<string, ItemDoPedido[]>>;
      expect(doc.itens!['prod-legado']).toEqual([outra]);
      expect(doc.itens!['NONE']).toHaveLength(1);
      expect(avisoDeLegadas()).toEqual({ orderSn: ORDER_SN, adotadas: 0, legadasRestantes: 1 });
    });

    it('⚠️ NEAR-MISS: uma linha sem mktplaceId (de operador) não é adotada por posição', async () => {
      const doOperador = linhaLegada({ mktplaceId: null });
      const db = pedidoArmazenado({
        itens: { 'prod-legado': [doOperador] },
        itensIds: ['prod-legado'],
      });

      await salvar(db, mapear({ itens: [itemDe(0)] }));

      const doc = db.store[PEDIDO_PATH]!.data as Record<string, Record<string, ItemDoPedido[]>>;
      expect(doc.itens!['prod-legado']).toEqual([doOperador]);
      expect(doc.itens!['NONE']).toHaveLength(1);
    });

    it('um pedido JÁ duplicado antes da correção não piora — e o log o conta para o reparo', async () => {
      // The fix stops NEW duplication; removing a copy already stored is the
      // repair's job, because a removal moves stock (`onPedidoEstoqueSync`).
      const legada = linhaLegada();
      const anexada = itemDe(0, 'prod-legado');
      const db = pedidoArmazenado({
        itens: { 'prod-legado': [legada, anexada] },
        itensIds: ['prod-legado'],
      });

      await salvar(db, mapear({ itens: [itemDe(0)] }));

      const doc = db.store[PEDIDO_PATH]!.data as Record<string, Record<string, ItemDoPedido[]>>;
      expect(doc.itens!['prod-legado']).toHaveLength(2);
      expect(doc.itens!['NONE']).toBeUndefined();
      expect(avisoDeLegadas()).toEqual({ orderSn: ORDER_SN, adotadas: 0, legadasRestantes: 1 });
    });
  });

  it('hasUserInteraction ainda congela o dinheiro da linha', async () => {
    // The refresh lives INSIDE the `!congelado` block, so an operator who edited
    // the pedido keeps their numbers.
    const jaGravado = { ...itemDe(0, 'prod-antigo'), precoDeVenda: 99 };
    const db = pedidoArmazenado({
      hasUserInteraction: true,
      itens: { 'prod-antigo': [jaGravado] },
      itensIds: ['prod-antigo'],
    });

    await salvar(db, mapear({ itens: [{ ...itemDe(0), precoDeVenda: 90 }] }));

    const doc = db.store[PEDIDO_PATH]!.data as Record<string, Record<string, ItemDoPedido[]>>;
    expect(doc.itens!['prod-antigo']![0]!.precoDeVenda).toBe(99);
  });

  it('o frete é mesclado sem tocar estado nem codRastreio', async () => {
    const db = pedidoArmazenado({
      freteInicial: {
        estado: ESTADO_FRETE.postado,
        modalidade: '1',
        codRastreio: 'BR123',
        valorCobrado: null,
      },
    });
    await salvar(db);
    const frete = db.store[PEDIDO_PATH]!.data.freteInicial as Record<string, unknown>;
    expect(frete.estado).toBe(ESTADO_FRETE.postado);
    expect(frete.codRastreio).toBe('BR123');
    expect(frete.valorCobrado).toBe(1.99);
  });

  it('preencher-uma-vez: um outer ref já gravado NUNCA é sobrescrito', async () => {
    const db = pedidoArmazenado({
      clientePedidoOuterRef: 'documents/clientes/cli-existente',
      integracaoPedidoOuterRef: 'documents/integracao/outra',
    });
    await salvar(db, mapear({ clientePedidoOuterRef: 'documents/clientes/cli-novo' }));

    const doc = db.store[PEDIDO_PATH]!.data;
    expect(doc.clientePedidoOuterRef).toBe('documents/clientes/cli-existente');
    expect(doc.integracaoPedidoOuterRef).toBe('documents/integracao/outra');
  });

  it('⚠️ uma importação MASCARADA não desvincula um cliente já ligado', async () => {
    // Structural, not a guard: a masked import supplies `null` for both buyer
    // refs, so the fill-once loop skips them and there is nothing to unlink.
    const db = pedidoArmazenado({
      clientePedidoOuterRef: 'documents/clientes/cli-existente',
      enderecoFiscalOuterRef: 'documents/clientes/cli-existente/enderecos/end-1',
    });
    await salvar(
      db,
      mapear({
        clientePedidoOuterRef: null,
        enderecoFiscalOuterRef: null,
        captura: {
          estado: CAPTURA_COMPRADOR_ESTADO.pendente,
          camposRecusados: ['nome:mascarado'],
        },
      }),
    );
    const doc = db.store[PEDIDO_PATH]!.data;
    expect(doc.clientePedidoOuterRef).toBe('documents/clientes/cli-existente');
    expect(doc.enderecoFiscalOuterRef).toBe('documents/clientes/cli-existente/enderecos/end-1');
  });

  it('preencher-uma-vez é POR CAMPO: o endereço entra mesmo com o cliente já ligado', async () => {
    const db = pedidoArmazenado({
      clientePedidoOuterRef: 'documents/clientes/cli-existente',
      enderecoFiscalOuterRef: null,
    });
    await salvar(
      db,
      mapear({
        clientePedidoOuterRef: 'documents/clientes/cli-novo',
        enderecoFiscalOuterRef: 'documents/clientes/cli-existente/enderecos/end-9',
      }),
    );
    const doc = db.store[PEDIDO_PATH]!.data;
    expect(doc.clientePedidoOuterRef).toBe('documents/clientes/cli-existente');
    expect(doc.enderecoFiscalOuterRef).toBe('documents/clientes/cli-existente/enderecos/end-9');
  });

  it('⚠️ bloquearEmissaoNFe nunca é escrito nem limpo numa ATUALIZAÇÃO', async () => {
    const comBloqueio = pedidoArmazenado({ bloquearEmissaoNFe: true });
    await salvar(comBloqueio, mapear({ detalhe: linha({ region: 'BR' }) }));
    expect(comBloqueio.store[PEDIDO_PATH]!.data.bloquearEmissaoNFe).toBe(true);

    const semBloqueio = pedidoArmazenado({ bloquearEmissaoNFe: null });
    await salvar(semBloqueio);
    expect(semBloqueio.store[PEDIDO_PATH]!.data.bloquearEmissaoNFe).toBeNull();
  });

  it('ultimaModificacao é monotônico — um carimbo mais novo de outro writer sobrevive', async () => {
    const futuro = NOW_US + 10_000_000;
    const db = pedidoArmazenado({ ultimaModificacao: futuro });
    await salvar(db, mapear({ detalhe: linha({ order_status: 'CANCELLED' }) }));
    expect(db.store[PEDIDO_PATH]!.data.ultimaModificacao).toBe(futuro);
  });

  it('⚠️ capturaComprador: uma vez EXPIRADO, continua expirado', async () => {
    const db = pedidoArmazenado({
      capturaComprador: {
        estado: CAPTURA_COMPRADOR_ESTADO.expirado,
        statusObservado: 'CANCELLED',
        em: NOW_US - 1_000,
        tentativas: 4,
        camposRecusados: ['nome:mascarado'],
      },
    });
    await salvar(
      db,
      mapear({
        detalhe: linha({ region: 'BR' }),
        captura: { estado: CAPTURA_COMPRADOR_ESTADO.pendente, camposRecusados: [] },
      }),
    );
    const captura = db.store[PEDIDO_PATH]!.data.capturaComprador as Record<string, unknown>;
    expect(captura.estado).toBe(CAPTURA_COMPRADOR_ESTADO.expirado);
    expect(captura.tentativas).toBe(5);
  });

  it('⚠️ NEAR-MISS: uma entrega que REALMENTE captura levanta um expirado armazenado', async () => {
    // The precedence, stated as a pair with the test above: `expirado` latches
    // against a payload that captured NOTHING (`pendente` there), and loses to
    // one that captured something. Otherwise a pedido masked out of the window
    // on its first delivery and unmasked later would end up with a linked
    // cliente and a diary saying nothing was ever captured.
    const db = pedidoArmazenado({
      capturaComprador: {
        estado: CAPTURA_COMPRADOR_ESTADO.expirado,
        statusObservado: 'SHIPPED',
        em: NOW_US - 1_000,
        tentativas: 2,
        camposRecusados: ['nome:mascarado'],
      },
    });
    await salvar(
      db,
      mapear({
        detalhe: linha({ region: 'BR', order_status: 'SHIPPED' }),
        clientePedidoOuterRef: 'documents/clientes/cli-real',
        captura: { estado: CAPTURA_COMPRADOR_ESTADO.capturado, camposRecusados: [] },
      }),
    );
    const captura = db.store[PEDIDO_PATH]!.data.capturaComprador as Record<string, unknown>;
    expect(captura.estado).toBe(CAPTURA_COMPRADOR_ESTADO.capturado);
    expect(captura.camposRecusados).toEqual([]);
  });

  it('⚠️ capturaComprador: uma vez CAPTURADO, uma entrega MASCARADA não o rebaixa a expirado', async () => {
    // Shopee re-masks the buyer once the order leaves the unmask window, and
    // `SHIPPED`/`COMPLETED` is where every finished BR order ends — so without
    // the latch this is the TERMINAL record of every successfully captured BR
    // order, saying "the window closed with NO capture" while the cliente is
    // linked. The buyer refusals go with the latch: a field that was captured
    // was not refused.
    const db = pedidoArmazenado({
      clientePedidoOuterRef: 'documents/clientes/cli-real',
      enderecoFiscalOuterRef: 'documents/clientes/cli-real/enderecos/end-1',
      capturaComprador: {
        estado: CAPTURA_COMPRADOR_ESTADO.capturado,
        statusObservado: 'READY_TO_SHIP',
        em: NOW_US - 1_000,
        tentativas: 1,
        camposRecusados: [],
      },
    });
    await salvar(
      db,
      mapear({
        detalhe: linha({ region: 'BR', order_status: 'SHIPPED' }),
        clientePedidoOuterRef: null,
        enderecoFiscalOuterRef: null,
        captura: {
          estado: CAPTURA_COMPRADOR_ESTADO.expirado,
          camposRecusados: ['nome:mascarado', 'cpf_cnpj:mascarado'],
        },
      }),
    );
    const captura = db.store[PEDIDO_PATH]!.data.capturaComprador as Record<string, unknown>;
    expect(captura.estado).toBe(CAPTURA_COMPRADOR_ESTADO.capturado);
    expect(captura.camposRecusados).toEqual([]);
    expect(captura.statusObservado).toBe('SHIPPED');
    expect(db.store[PEDIDO_PATH]!.data.clientePedidoOuterRef).toBe('documents/clientes/cli-real');
  });

  it('⚠️ NEAR-MISS: o mesmo payload mascarado sobre um PENDENTE vira expirado', async () => {
    // The half that gives the latch its meaning — the state is decided by what
    // is STORED, not by the payload, and a pedido that captured nothing still
    // expires on the same delivery that leaves a captured one alone.
    const db = pedidoArmazenado({
      capturaComprador: {
        estado: CAPTURA_COMPRADOR_ESTADO.pendente,
        statusObservado: 'READY_TO_SHIP',
        em: NOW_US - 1_000,
        tentativas: 1,
        camposRecusados: ['nome:mascarado'],
      },
    });
    await salvar(
      db,
      mapear({
        detalhe: linha({ region: 'BR', order_status: 'SHIPPED' }),
        captura: {
          estado: CAPTURA_COMPRADOR_ESTADO.expirado,
          camposRecusados: ['nome:mascarado', 'cpf_cnpj:mascarado'],
        },
      }),
    );
    const captura = db.store[PEDIDO_PATH]!.data.capturaComprador as Record<string, unknown>;
    expect(captura.estado).toBe(CAPTURA_COMPRADOR_ESTADO.expirado);
    expect(captura.camposRecusados).toEqual(['nome:mascarado', 'cpf_cnpj:mascarado']);
  });

  it('⚠️ o latch CAPTURADO não engole um `endereco:*` — o pedido segue sem endereço fiscal', async () => {
    // The `endereco:sem-cep` half is IO-observed, not a buyer-field verdict, and
    // it is reachable exactly here: a pedido whose cliente is linked but whose
    // endereço is not re-runs the endereço step on every delivery. Dropping it
    // with the buyer refusals would silence the only record that this pedido can
    // never be fiscalizado.
    const db = pedidoArmazenado({
      clientePedidoOuterRef: 'documents/clientes/cli-real',
      enderecoFiscalOuterRef: null,
      capturaComprador: {
        estado: CAPTURA_COMPRADOR_ESTADO.capturado,
        statusObservado: 'READY_TO_SHIP',
        em: NOW_US - 1_000,
        tentativas: 1,
        camposRecusados: ['endereco:sem-cep'],
      },
    });
    await salvar(
      db,
      mapear({
        detalhe: linha({ region: 'BR', order_status: 'SHIPPED' }),
        clientePedidoOuterRef: null,
        enderecoFiscalOuterRef: null,
        captura: {
          estado: CAPTURA_COMPRADOR_ESTADO.expirado,
          camposRecusados: ['nome:mascarado'],
        },
        camposRecusadosExtra: ['endereco:sem-cep'],
      }),
    );
    const captura = db.store[PEDIDO_PATH]!.data.capturaComprador as Record<string, unknown>;
    expect(captura.estado).toBe(CAPTURA_COMPRADOR_ESTADO.capturado);
    expect(captura.camposRecusados).toEqual(['endereco:sem-cep']);
  });

  it('tentativas conta ENTREGAS NOVAS, não redeliveries do mesmo carimbo', async () => {
    const db = new FakeDb();
    await salvar(db);
    expect(
      (db.store[PEDIDO_PATH]!.data.capturaComprador as Record<string, unknown>).tentativas,
    ).toBe(1);

    // The same payload again — a Cloud Tasks retry — must not move the counter,
    // or no replay could ever be recognised as a no-op.
    await salvar(db);
    expect(
      (db.store[PEDIDO_PATH]!.data.capturaComprador as Record<string, unknown>).tentativas,
    ).toBe(1);

    const novo = microsDeSegundosShopee(UPDATE_TIME_S + 30);
    await salvar(db, mapear({ watermarkUs: novo }), novo);
    expect(
      (db.store[PEDIDO_PATH]!.data.capturaComprador as Record<string, unknown>).tentativas,
    ).toBe(2);
  });

  it('nenhum log carrega dado do comprador — só ids, nomes de campo e números', async () => {
    const db = pedidoArmazenado({ estado: ESTADO_PEDIDO.cancelado });
    await salvar(db);
    const tudo = JSON.stringify([...avisos, ...infos]);
    expect(tudo).not.toContain('Rua Redacted');
    expect(tudo).not.toContain('****');
    expect(tudo).not.toContain('12345678909');
  });
});

/* -------------------------------------------------------------------------- */
/*                    the SCOPE of the field-by-field comparisons              */
/* -------------------------------------------------------------------------- */

describe('salvarPedidoShopee — o escopo das comparações', () => {
  /**
   * The patch is built by comparing each field against the snapshot, so those
   * comparisons decide which edits are silently never written (#1372's shape).
   * Each case below is an equal pair and its near-miss, driven through the real
   * transaction rather than through the private helpers.
   */
  async function segundaRodada(mapeado: PedidoMapeadoShopee) {
    const db = new FakeDb();
    await salvar(db);
    db.writes.length = 0;
    // Same stamp on purpose: an equal watermark is ACCEPTED and re-mapped, so
    // whatever this run writes came from a field comparison and from nothing
    // else.
    const r = await salvar(db, mapeado);
    return { db, r };
  }

  it('o PAR IGUAL: o mesmo payload não escreve nada', async () => {
    const { r, db } = await segundaRodada(mapear());
    expect(r.acao).toBe('ignorado-sem-mudanca');
    expect(db.writes).toEqual([]);
  });

  it('41 — um re-import cuja ÚNICA diferença é prazoDespacho produz patch VAZIO', async () => {
    // ⚠️ The ownership move of step 7 (#1515), from step 5's side.
    // `ship_by_date` is read by NOTHING else in the mapper, so this payload
    // differs from the first round in exactly one field — and that field left
    // `CAMPOS_FRETE_ATUALIZAVEIS_SHOPEE`, so the freight comparison must not
    // see it. Before the move this wrote the whole block on every delivery of a
    // split order, fighting the per-package fold.
    const outroPrazo = 1_789_500_000;
    const mapeado = mapear({ detalhe: linha({ ship_by_date: outroPrazo }) });
    // ÂNCORA: the mapped deadline really is different — otherwise the test is
    // an equal pair wearing a near-miss's title.
    expect(mapeado.dados.freteInicial.prazoDespacho).toBe(microsDeSegundosShopee(outroPrazo));
    expect(mapeado.dados.freteInicial.prazoDespacho).not.toBe(
      mapear().dados.freteInicial.prazoDespacho,
    );

    const { r, db } = await segundaRodada(mapeado);

    expect(r.acao).toBe('ignorado-sem-mudanca');
    expect(db.writes).toEqual([]);
    // …and the stored deadline is still the FIRST round's, untouched.
    const frete = db.store[PEDIDO_PATH]!.data.freteInicial as Record<string, unknown>;
    expect(frete.prazoDespacho).toBe(microsDeSegundosShopee(1_789_405_354));
  });

  it('42 — um re-import PRESERVA `pacotes` e `estado` do frete armazenado', async () => {
    // The mirror of the convergence case, from step 5's side: step 7 owns the
    // diary and the freight estado, and this transaction reaches the block
    // through `{ ...existente }`. A delivery that DOES move a step-5 field must
    // carry both over byte-identically.
    const diario = [
      {
        numero: 'OFG242672552205937',
        estado: ESTADO_FRETE.postado,
        estadoMarketplace: 'LOGISTICS_PICKUP_DONE',
        codRastreio: 'BR000000001BR',
        canalId: '11006',
        prazoDespacho: microsDeSegundosShopee(1_789_405_354),
        atualizadoEm: WATERMARK_US,
        fonte: 'get_package_detail',
      },
    ];
    const db = new FakeDb();
    await salvar(db);
    const antes = db.store[PEDIDO_PATH]!.data.freteInicial as Record<string, unknown>;
    db.seed(PEDIDO_PATH, {
      ...db.store[PEDIDO_PATH]!.data,
      freteInicial: { ...antes, estado: ESTADO_FRETE.postado, pacotes: diario },
    });
    db.writes.length = 0;

    // A second delivery that really does move a step-5 field (the buyer's
    // freight charge arrives with the escrow), so the block IS rewritten.
    const r = await salvar(
      db,
      mapear({
        frete: mapearFreteInicialShopee({
          detalhe: detalheSG(),
          escrow: {
            order_sn: ORDER_SN,
            order_income: { buyer_paid_shipping_fee: 7.5, buyer_total_amount: 37.5 },
          } as never,
          watermarkUs: WATERMARK_US,
        }).frete,
      }),
    );

    expect(r.acao).toBe('atualizado');
    const depois = db.store[PEDIDO_PATH]!.data.freteInicial as Record<string, unknown>;
    // ÂNCORA: the write really happened and really touched this block.
    expect(depois.valorCobrado).toBe(7.5);
    // …and step 7's two fields came through the spread untouched.
    expect(depois.estado).toBe(ESTADO_FRETE.postado);
    expect(depois.pacotes).toEqual(diario);
  });

  it('⚠️ NEAR-MISS: pendingTerms null e [] são DISTINTOS', async () => {
    // "we did not ask" and "we asked and there are none" are different facts,
    // and a comparison that folded them would never write the transition.
    const { r, db } = await segundaRodada(mapear({ detalhe: linha({ pending_terms: [] }) }));
    expect(r.acao).toBe('atualizado');
    expect(
      (db.store[PEDIDO_PATH]!.data.marketplace as Record<string, unknown>).pendingTerms,
    ).toEqual([]);
  });

  it('⚠️ NEAR-MISS: uma ORDEM diferente em camposRecusados conta como mudança', async () => {
    // The producer is deterministic, so a reordering means the verdict itself
    // changed. Folding the array into a set would hide exactly that.
    const { r, db } = await segundaRodada(
      mapear({
        captura: {
          estado: CAPTURA_COMPRADOR_ESTADO.expirado,
          camposRecusados: ['regiao:nao-br', 'endereco:sem-cep'],
        },
      }),
    );
    expect(r.acao).toBe('atualizado');
    expect(
      (db.store[PEDIDO_PATH]!.data.capturaComprador as Record<string, unknown>).camposRecusados,
    ).toEqual(['regiao:nao-br', 'endereco:sem-cep']);
  });

  it('⚠️ NEAR-MISS: um volume que muda SÓ o pesoBruto é uma mudança', async () => {
    const { r, db } = await segundaRodada(
      mapear({
        detalhe: linha({
          package_list: [
            {
              ...detalheSG().package_list![0]!,
              parcel_chargeable_weight_gram: 1200,
            },
          ],
        }),
      }),
    );
    expect(r.acao).toBe('atualizado');
    const frete = db.store[PEDIDO_PATH]!.data.freteInicial as Record<string, unknown>;
    expect((frete.volumes as { pesoBruto: number }[])[0]!.pesoBruto).toBe(1.2);
  });

  it('⚠️ NEAR-MISS: um cancelReason que só muda de "" para texto é uma mudança', async () => {
    const { r, db } = await segundaRodada(
      mapear({ detalhe: linha({ cancel_reason: 'BUYER_CHANGED_MIND' }) }),
    );
    expect(r.acao).toBe('atualizado');
    expect((db.store[PEDIDO_PATH]!.data.marketplace as Record<string, unknown>).cancelReason).toBe(
      'BUYER_CHANGED_MIND',
    );
  });
});

/* -------------------------------------------------------------------------- */
/*            the two freight refs (Lucas, 2026-11-18): int_frete + entrega     */
/* -------------------------------------------------------------------------- */

describe('salvarPedidoShopee — as refs do frete: int_frete da conta e endereço de entrega', () => {
  /** The conta's ACTIVE int_frete doc, as the importer stamps it (R). */
  const REF_CONTA = 'documents/int_frete/shopee-int-1';
  /** A LEGACY ref a migrated pedido carries (S) — another doc id entirely. */
  const REF_LEGADA = 'documents/int_frete/LegacyAutoId0000001';
  const ENDERECO = 'documents/clientes/cli-1/enderecos/end-1';
  const OUTRO_ENDERECO = 'documents/clientes/cli-1/enderecos/end-2';
  const NOVO_US = microsDeSegundosShopee(UPDATE_TIME_S + 60);

  /** The mapper's block with R stamped on it — exactly what the importer hands over. */
  function freteComRef(ref: string | null, watermarkUs = WATERMARK_US) {
    return {
      ...mapearFreteInicialShopee({ detalhe: detalheSG(), escrow: null, watermarkUs }).frete,
      integracaoFreteOuterRef: ref,
    };
  }

  function freteGravado(db: FakeDb): Record<string, unknown> {
    return db.store[PEDIDO_PATH]!.data.freteInicial as Record<string, unknown>;
  }

  const PRAZO_US = WATERMARK_US + 86_400_000_000;

  /**
   * A stored block carrying every field the first-fill rebuild must CARRY —
   * step 7's diary (`pacotes`, optional with NO default, so a dropped key is
   * erased) and deadline, a LEGACY ref, the block's own clock — already
   * schema-parsed, so one whole-object comparison names any field it drops.
   */
  function blocoRico() {
    return freteDoPedidoSchema.parse({
      estado: ESTADO_FRETE.postado,
      modalidade: '1',
      externalOptionIntegracao: 'shopee',
      externalId: 'PKG-1',
      codRastreio: 'BR123',
      valorCobrado: 5,
      integracaoFreteOuterRef: REF_LEGADA,
      enderecoFreteOuterReference: null,
      prazoDespacho: PRAZO_US,
      ultimaModificacao: WATERMARK_US - 2_000_000,
      pacotes: [
        {
          numero: 'PKG-1',
          estado: ESTADO_FRETE.postado,
          estadoMarketplace: 'LOGISTICS_PICKUP_DONE',
          codRastreio: 'BR123',
          canalId: '90021',
          prazoDespacho: PRAZO_US,
          atualizadoEm: WATERMARK_US - 2_000_000,
          fonte: 'get_package_detail',
        },
      ],
    });
  }

  /** A stored pedido as a test needs it, with a stored freight block. */
  function armazenado(extra: Record<string, unknown> = {}, bloco: Record<string, unknown> = {}) {
    const db = new FakeDb();
    db.seed(PEDIDO_PATH, {
      estado: ESTADO_PEDIDO.pago,
      numero: ORDER_SN,
      itens: {},
      itensIds: [],
      valorCobrado: 1,
      descontoTotal: 0,
      lastMarketplaceUpdate: WATERMARK_US - 1_000_000,
      ultimaModificacao: NOW_US - 5_000_000,
      freteInicial: {
        estado: ESTADO_FRETE.postado,
        modalidade: '1',
        externalOptionIntegracao: 'shopee',
        codRastreio: 'BR123',
        valorCobrado: 5,
        integracaoFreteOuterRef: null,
        enderecoFreteOuterReference: null,
        ...bloco,
      },
      ...extra,
    });
    return db;
  }

  it('a CRIAÇÃO grava R e o endereço de entrega = o fiscal, no bloco inteiro', async () => {
    const db = new FakeDb();
    const r = await salvar(
      db,
      mapear({ frete: freteComRef(REF_CONTA), enderecoFiscalOuterRef: ENDERECO }),
    );
    expect(r.acao).toBe('criado');
    const doc = db.store[PEDIDO_PATH]!.data;
    expect(freteGravado(db).integracaoFreteOuterRef).toBe(REF_CONTA);
    expect(freteGravado(db).enderecoFreteOuterReference).toBe(ENDERECO);
    expect(doc.enderecoFiscalOuterRef).toBe(ENDERECO);
  });

  it('QUASE-ERRO: uma CRIAÇÃO sem int_frete ativo nem endereço grava as duas refs NULAS', async () => {
    // The SG / masked order: nothing resolved, and the pedido is what it was
    // before the reversal — `null`, never a derived `shopee-<id>`.
    const db = new FakeDb();
    await salvar(db, mapear({ frete: freteComRef(null), enderecoFiscalOuterRef: null }));
    expect(freteGravado(db).integracaoFreteOuterRef).toBeNull();
    expect(freteGravado(db).enderecoFreteOuterReference).toBeNull();
  });

  it('⚠️ SÓ pedidos NOVOS: uma atualização com R mapeada MANTÉM a ref NULA gravada', async () => {
    // Imported before the reversal: the stored ref is `null`. The newer delivery
    // carries R and DOES rewrite the block (its `ultimaModificacao` moves), and
    // the ref must still not be backfilled.
    const db = new FakeDb();
    await salvar(db, mapear({ frete: freteComRef(null) }));
    const r = await salvar(
      db,
      mapear({ frete: freteComRef(REF_CONTA, NOVO_US), watermarkUs: NOVO_US }),
      NOVO_US,
    );
    expect(r.acao).toBe('atualizado');
    // ÂNCORA: the block really was rewritten by this transaction.
    expect(freteGravado(db).ultimaModificacao).toBe(NOVO_US);
    expect(freteGravado(db).integracaoFreteOuterRef).toBeNull();
  });

  it('⚠️ SÓ pedidos NOVOS: a ref LEGADA gravada (S) sobrevive a uma R diferente', async () => {
    const db = armazenado({}, { integracaoFreteOuterRef: REF_LEGADA });
    const r = await salvar(db, mapear({ frete: freteComRef(REF_CONTA) }));
    expect(r.acao).toBe('atualizado');
    // ÂNCORA: the merge ran over this block (the buyer's figure moved 5 → 1.99).
    expect(freteGravado(db).valorCobrado).toBe(1.99);
    expect(freteGravado(db).integracaoFreteOuterRef).toBe(REF_LEGADA);
  });

  it('uma REPETIÇÃO do mesmo payload é ignorado-sem-mudanca — e uma R que mudou no meio também', async () => {
    const db = new FakeDb();
    await salvar(db, mapear({ frete: freteComRef(REF_CONTA), enderecoFiscalOuterRef: ENDERECO }));
    db.writes.length = 0;

    const igual = await salvar(
      db,
      mapear({ frete: freteComRef(REF_CONTA), enderecoFiscalOuterRef: ENDERECO }),
    );
    expect(igual.acao).toBe('ignorado-sem-mudanca');
    expect(db.writes).toEqual([]);

    // QUASE-ERRO: the conta's doc changed (another active one is newer) — the
    // pedido does not follow it, and the comparison does not even look.
    const outraRef = await salvar(
      db,
      mapear({
        frete: freteComRef('documents/int_frete/OutroDoc000000001'),
        enderecoFiscalOuterRef: ENDERECO,
      }),
    );
    expect(outraRef.acao).toBe('ignorado-sem-mudanca');
    expect(db.writes).toEqual([]);
    expect(freteGravado(db).integracaoFreteOuterRef).toBe(REF_CONTA);
  });

  it('o endereço de entrega entra SÓ na transação que preenche o fiscal PELA PRIMEIRA vez', async () => {
    // Masked first (no fiscal), unmasked later: this is that later delivery.
    const db = armazenado({ enderecoFiscalOuterRef: null });
    const r = await salvar(db, mapear({ enderecoFiscalOuterRef: ENDERECO }));
    expect(r.acao).toBe('atualizado');
    expect(r.gruposAplicados).toContain('preencher-uma-vez');
    const doc = db.store[PEDIDO_PATH]!.data;
    expect(doc.enderecoFiscalOuterRef).toBe(ENDERECO);
    expect(freteGravado(db).enderecoFreteOuterReference).toBe(ENDERECO);
    // The rebuild is over the block this transaction holds: step 7's fields stay.
    expect(freteGravado(db).estado).toBe(ESTADO_FRETE.postado);
    expect(freteGravado(db).codRastreio).toBe('BR123');

    // QUASE-ERRO: a LATER delivery naming another endereço fills neither — the
    // fiscal one is already set, so this is not the first fill.
    const r2 = await salvar(
      db,
      mapear({ enderecoFiscalOuterRef: OUTRO_ENDERECO, watermarkUs: NOVO_US }),
      NOVO_US,
    );
    expect(r2.acao).toBe('atualizado');
    expect(db.store[PEDIDO_PATH]!.data.enderecoFiscalOuterRef).toBe(ENDERECO);
    expect(freteGravado(db).enderecoFreteOuterReference).toBe(ENDERECO);
  });

  it('⚠️ SEM backfill: um fiscal JÁ gravado com a entrega vazia não é tocado', async () => {
    const db = armazenado({ enderecoFiscalOuterRef: OUTRO_ENDERECO });
    const r = await salvar(
      db,
      mapear({ enderecoFiscalOuterRef: ENDERECO, watermarkUs: NOVO_US }),
      NOVO_US,
    );
    expect(r.acao).toBe('atualizado');
    // ÂNCORA: the block was rewritten (by the merge) — and kept its empty ref.
    expect(freteGravado(db).ultimaModificacao).toBe(NOVO_US);
    expect(freteGravado(db).enderecoFreteOuterReference).toBeNull();
    expect(db.store[PEDIDO_PATH]!.data.enderecoFiscalOuterRef).toBe(OUTRO_ENDERECO);
  });

  it('QUASE-ERRO: uma entrega JÁ gravada sobrevive ao primeiro preenchimento do fiscal', async () => {
    const MANUAL = 'documents/clientes/cli-9/enderecos/end-manual';
    const db = armazenado(
      { enderecoFiscalOuterRef: null },
      { enderecoFreteOuterReference: MANUAL },
    );
    await salvar(db, mapear({ enderecoFiscalOuterRef: ENDERECO }));
    expect(db.store[PEDIDO_PATH]!.data.enderecoFiscalOuterRef).toBe(ENDERECO);
    expect(freteGravado(db).enderecoFreteOuterReference).toBe(MANUAL);
  });

  it('⚠️ CONGELADO (hasUserInteraction): o primeiro fiscal ainda leva a entrega — e o dinheiro fica', async () => {
    const jaGravado = { ...itemDe(0, 'prod-antigo'), precoDeVenda: 99 };
    const db = armazenado({
      hasUserInteraction: true,
      enderecoFiscalOuterRef: null,
      itens: { 'prod-antigo': [jaGravado] },
      itensIds: ['prod-antigo'],
      freteInicial: blocoRico(),
    });
    // The mapped block carries R: the rebuild must not take it from there.
    const r = await salvar(
      db,
      mapear({ frete: freteComRef(REF_CONTA), enderecoFiscalOuterRef: ENDERECO }),
    );
    expect(r.acao).toBe('atualizado');
    const doc = db.store[PEDIDO_PATH]!.data;
    expect(doc.enderecoFiscalOuterRef).toBe(ENDERECO);
    expect(freteGravado(db).enderecoFreteOuterReference).toBe(ENDERECO);
    // The freeze still holds over everything else: the lines, the money and the
    // block's own figures are the stored ones.
    expect(r.gruposAplicados).not.toContain('dados');
    expect(doc.itens).toEqual({ 'prod-antigo': [jaGravado] });
    expect(doc.valorCobrado).toBe(1);
    expect(freteGravado(db).valorCobrado).toBe(5);
    expect(freteGravado(db).estado).toBe(ESTADO_FRETE.postado);
    expect(freteGravado(db).integracaoFreteOuterRef).toBe(REF_LEGADA);
    // The WHOLE block: the stored one plus the delivery ref and nothing else —
    // a rebuild that dropped `pacotes`, `prazoDespacho`, the legacy ref or the
    // block clock (all re-defaulted or erased by the parse) fails here.
    expect(freteGravado(db)).toEqual({ ...blocoRico(), enderecoFreteOuterReference: ENDERECO });
  });

  it('LIVRE: o rebuild do primeiro preenchimento é a MESCLA desta transação + a entrega, campo a campo', async () => {
    const db = armazenado({ enderecoFiscalOuterRef: null, freteInicial: blocoRico() });
    const mapeado = mapear({ frete: freteComRef(REF_CONTA), enderecoFiscalOuterRef: ENDERECO });
    const r = await salvar(db, mapeado);
    expect(r.acao).toBe('atualizado');
    // ÂNCORAS: the merge's refreshed fields, not the stored ones — the base is
    // the block this transaction already holds.
    expect(freteGravado(db).valorCobrado).toBe(1.99);
    expect(freteGravado(db).ultimaModificacao).toBe(WATERMARK_US);
    expect(freteGravado(db).integracaoFreteOuterRef).toBe(REF_LEGADA);
    expect(freteGravado(db)).toEqual(
      freteDoPedidoSchema.parse({
        ...mesclarFreteInicialShopee(blocoRico(), mapeado.dados.freteInicial),
        enderecoFreteOuterReference: ENDERECO,
      }),
    );
  });

  it('⚠️ um bloco gravado que NÃO valida pula SÓ a entrega — o resto da entrega ainda grava', async () => {
    // A legacy block a frozen pedido never had rewritten: the rebuild would
    // fail the freight schema and the `update()` would throw the whole delivery
    // (here a CANCELLED) away over a convenience ref.
    const blocoLegado = {
      estado: ESTADO_FRETE.postado,
      externalOptionIntegracao: 'shopee',
      valorCobrado: 'cinco',
      enderecoFreteOuterReference: null,
    };
    const db = armazenado({
      hasUserInteraction: true,
      enderecoFiscalOuterRef: null,
      freteInicial: blocoLegado,
    });
    const r = await salvar(
      db,
      mapear({ detalhe: linha({ order_status: 'CANCELLED' }), enderecoFiscalOuterRef: ENDERECO }),
    );
    expect(r.acao).toBe('atualizado');
    const doc = db.store[PEDIDO_PATH]!.data;
    expect(doc.estado).toBe(ESTADO_PEDIDO.cancelado);
    expect(doc.enderecoFiscalOuterRef).toBe(ENDERECO);
    expect(doc.freteInicial).toEqual(blocoLegado);
    const aviso = avisos.find((a) => String(a[0]).includes('endereço de entrega não preenchido'));
    expect(aviso?.[1]).toEqual({
      orderSn: ORDER_SN,
      pedidoId: PEDIDO_ID,
      campos: ['valorCobrado: invalid_type'],
    });
    // Paths only — never the value that failed.
    expect(JSON.stringify(aviso)).not.toContain('cinco');
  });

  it('sem bloco gravado, nenhum bloco é fabricado para a entrega — congelado ou não', async () => {
    // Frozen: nothing writes the block at all, so it stays absent.
    const congelado = armazenado({
      hasUserInteraction: true,
      enderecoFiscalOuterRef: null,
      freteInicial: null,
    });
    await salvar(
      congelado,
      mapear({ frete: freteComRef(REF_CONTA), enderecoFiscalOuterRef: ENDERECO }),
    );
    expect(congelado.store[PEDIDO_PATH]!.data.enderecoFiscalOuterRef).toBe(ENDERECO);
    expect(congelado.store[PEDIDO_PATH]!.data.freteInicial).toBeNull();

    // Unfrozen: the merge writes the mapped block, WITHOUT either create-only ref.
    const livre = armazenado({ enderecoFiscalOuterRef: null, freteInicial: null });
    await salvar(
      livre,
      mapear({ frete: freteComRef(REF_CONTA), enderecoFiscalOuterRef: ENDERECO }),
    );
    expect(livre.store[PEDIDO_PATH]!.data.enderecoFiscalOuterRef).toBe(ENDERECO);
    expect(freteGravado(livre).valorCobrado).toBe(1.99); // ÂNCORA: the block landed
    expect(freteGravado(livre).integracaoFreteOuterRef).toBeNull();
    expect(freteGravado(livre).enderecoFreteOuterReference).toBeNull();
  });

  it('regra 7: duas entregas que viram o fiscal vazio — a perdedora re-deriva do SEU tx.get e não preenche nada', async () => {
    // Both read an empty fiscal ref. A's commit is held until B lands; A then
    // ABORTS, re-reads, finds the fiscal ref B wrote, and fills neither — so the
    // fiscal and the delivery refs stay PAIRED on B's value.
    const db = armazenado({ enderecoFiscalOuterRef: null });
    const portao = deferred();
    let segurou = false;
    db.occ.beforeCommit = (ctx) => {
      const ehA = ctx.writes.some(
        (w) => (w.data as Record<string, unknown>).enderecoFiscalOuterRef === ENDERECO,
      );
      if (!ehA || segurou) return undefined;
      segurou = true;
      return portao.promise;
    };

    const runA = salvar(db, mapear({ enderecoFiscalOuterRef: ENDERECO }));
    const runB = salvar(db, mapear({ enderecoFiscalOuterRef: OUTRO_ENDERECO }));
    await runB;
    portao.resolve();
    const a = await runA;

    expect(db.occ.txLog.filter((e) => e.phase === 'abort')).toHaveLength(1);
    expect(a.acao).toBe('ignorado-sem-mudanca');
    expect(db.store[PEDIDO_PATH]!.data.enderecoFiscalOuterRef).toBe(OUTRO_ENDERECO);
    expect(freteGravado(db).enderecoFreteOuterReference).toBe(OUTRO_ENDERECO);
  });
});

/* -------------------------------------------------------------------------- */
/*                        concurrency — the REAL OccEngine                     */
/* -------------------------------------------------------------------------- */

describe('salvarPedidoShopee — duas tarefas code-3 concorrentes', () => {
  it('produz UM pedido, UMA criação e exatamente UM abort', async () => {
    // Two deliveries of the same order land at once — a push and the backfill's
    // synthetic twin, or two Cloud Tasks attempts. Both compute the same
    // deterministic id, so both read and write the same document. The loser must
    // ABORT, re-run its callback against the winner's committed state and take
    // the UPDATE path; if its body were applied verbatim, the create would
    // either throw ALREADY_EXISTS or clobber the winner.
    const db = new FakeDb();
    const portao = deferred();
    const novo = microsDeSegundosShopee(UPDATE_TIME_S + 30);
    let segurou = false;
    // ⚠️ The held run is identified by WHAT IT IS ABOUT TO WRITE, never by
    // `ctx.label` — labels follow transaction-open order, which is an artefact
    // of whichever await chain got there first rather than of the test's intent
    // (the engine's own header says so). Holding the NEWER payload makes the
    // outcome deterministic: the older one commits the create, the newer one
    // aborts, re-reads and takes the update path.
    db.occ.beforeCommit = (ctx) => {
      const ehONovo = ctx.writes.some(
        (w) => (w.data as Record<string, unknown>).lastMarketplaceUpdate === novo,
      );
      if (!ehONovo || segurou) return undefined;
      segurou = true;
      return portao.promise;
    };

    const runA = salvar(db);
    const runB = salvar(db, mapear({ watermarkUs: novo }), novo);

    await Promise.race([runA, runB]);
    portao.resolve();
    const [a, b] = await Promise.all([runA, runB]);

    expect(a.pedidoId).toBe(b.pedidoId);
    // Exactly one abort, and both attempts eventually commit.
    expect(db.occ.txLog.filter((e) => e.phase === 'abort')).toHaveLength(1);
    expect(db.occ.txLog.filter((e) => e.phase === 'commit')).toHaveLength(2);
    // ⚠️ `opLog` logs at STAGING time, so the loser's discarded `create` is
    // visible here — and that is the evidence the retry really happened: two
    // creates were STAGED, one was thrown away by the abort, and the re-run took
    // the update path. `db.writes` is the COMMITTED side.
    expect(db.opLog.filter((o) => o.op === 'create')).toHaveLength(2);
    expect(db.opLog.filter((o) => o.op === 'update')).toHaveLength(1);
    expect(db.opLog.filter((o) => o.op === 'set')).toHaveLength(0);
    // ONE document, and exactly two committed writes to it — never two creates,
    // never a lost update.
    expect(db.writes.map((w) => w.path)).toEqual([PEDIDO_PATH, PEDIDO_PATH]);
    expect(db.idsEm('pedidos')).toEqual([PEDIDO_ID]);
    expect([a.acao, b.acao].sort()).toEqual(['atualizado', 'criado']);
    // The winner's watermark is the NEWER of the two, whichever ran second.
    expect(db.store[PEDIDO_PATH]!.data.lastMarketplaceUpdate).toBe(novo);
  });
});
