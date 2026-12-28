import { describe, expect, it } from 'vitest';
import {
  CANAL_AUDITORIA_DEVOLUCAO,
  ESTADO_PEDIDO,
  INTEGRACAO_TIPO,
  STATUS_AUDITORIA_DEVOLUCAO,
  idIncidenteAuditoriaDevolucao,
  incidenteAuditoriaDevolucaoInicial,
  MODALIDADE_FRETE,
  seedFreteInicial,
  efeitoEstoquePedido,
  itemDoPedidoSchema,
  pedidoSchema,
  type ItemDoPedido,
  type Pedido,
} from '@delfrance/schemas';
import { createFakeDevolucaoPort } from './fakePort';
import { PedidoConflictError } from './usecases';
import { PEDIDO_COUNTER_PATH } from './numero';
import {
  CAMPOS_ESTOQUE_SYNC,
  calcularAlteracoesEstoque,
  planSincronizacaoEstoque,
} from './estoquePlan';
import { DUPLICAR_PEDIDO_STRIP_KEYS } from './duplicar';
import { planejarCopiasDeEndereco } from './enderecoCopy';
import { chaveFake, nfeAprovadaFake } from './procNFeFake';
import { notasDeOrigemDe, type NotaDeOrigem } from './referenciaDevolucao';
import {
  DEVOLUCAO_INTEGRAL_STRIP_KEYS,
  DevolucaoInvalidaError,
  PEDIDO_PATH,
  buildDevolucaoIntegralSeed,
  buildDevolucaoPedido,
  criarEntradaDevolucaoIntegral,
  criarSaidaComDevolucao,
  estadoInicialDevolucaoIntegral,
  novosOriginsDeTroca,
  prepareDevolucaoSave,
  registrarIncidenteDeDevolucaoIntegral,
  registrarIncidentesDeTroca,
  resolveDevolucaoOperacao,
} from './devolucao';

const NOW = 1_700_000_000_000_000; // the fake port's default µs clock

const item = (produtoUid: string | null, quantidade: number, precoDeVenda = 10): ItemDoPedido =>
  ({ produtoUid, quantidade, precoDeVenda }) as unknown as ItemDoPedido;

/**
 * A sale line as a writer that persisted the resolved imposto would store it:
 * SAÍDA CFOPs, which win over the operação's at emission. No writer stamps one
 * today (see `itemDaDevolucao`); these pin that one cannot reach a devolução.
 * Fully parsed, so a whole-line `toEqual` also catches a clone that drops more
 * than the imposto.
 */
const IMPOSTO_DA_VENDA = {
  origem: '0',
  cfop: '5102',
  cfopInterestadual: '6102',
  NCM: '61091000',
  unidade: 'UN',
} as const;
const linhaDaVenda = (produtoUid: string, quantidade: number, precoDeVenda: number): ItemDoPedido =>
  itemDoPedidoSchema.parse({
    produtoUid,
    quantidade,
    precoDeVenda,
    sku: `SKU-${produtoUid}`,
    nomeDeVenda: `Camiseta ${produtoUid}`,
    descontoUnitario: 1,
    custo: 12,
    imposto: IMPOSTO_DA_VENDA,
  });

/** Resolved saída form values, as the PedidoForm resolver would hand them over. */
const saidaValues = (over: Record<string, unknown> = {}): Pedido =>
  pedidoSchema.parse({
    ehSaida: true,
    estado: 'pago',
    itens: { p1: [item('p1', 1, 100)] },
    itensIds: ['p1'],
    clientePedidoOuterRef: 'documents/clientes/c1',
    enderecoFiscalOuterRef: 'documents/clientes/c1/enderecos/e1',
    listaDePrecosOuterRef: 'documents/listaDePrecos/l1',
    vendedorPedidoOuterRef: 'documents/usuarios/u1',
    integracaoPedidoOuterRef: null,
    ...over,
  });

const OPERACAO_DEVOLUCAO = { tipo: 0, nome: 'Devolução', ehFiscal: true, finNFe: 4 };

const AUTO_COMENTARIO_RE =
  /^Incidente criado automaticamente pelo sistema em \d{2}\/\d{2}\/\d{4} as \d{2}:\d{2}\.$/;

describe('prepareDevolucaoSave', () => {
  const itensDev = {
    o1: { p1: [item('p1', 1, 50)] },
    o2: { p2: [item('p2', 2, 30)] },
    NONE: { p3: [item('p3', 1, 20)] },
  };

  it('collects the origin ids only (never the NONE avulso bucket) + baselines', async () => {
    const { port } = createFakeDevolucaoPort({
      docs: {
        'pedidos/o1': { numero: 'VEN-000001', entradasRelacionadas: null },
        'pedidos/o2': { numero: 'VEN-000002' },
      },
    });
    const prepared = await prepareDevolucaoSave(port, {
      values: saidaValues({ itensDevolvidos: itensDev }),
    });
    expect(prepared).not.toBeNull();
    expect(prepared?.originIds).toEqual(['o1', 'o2']);
    expect([...(prepared?.originBaselines.keys() ?? [])]).toEqual(['o1', 'o2']);
    expect(prepared?.temOutraDevolucao).toBe(false);
  });

  it('excludes the empty-string key like NONE (it would make an invalid doc ref)', async () => {
    const { port } = createFakeDevolucaoPort({
      docs: { 'pedidos/o1': { numero: 'VEN-000001' } },
    });
    const prepared = await prepareDevolucaoSave(port, {
      values: saidaValues({
        itensDevolvidos: { ...itensDev, '': { p9: [item('p9', 1, 5)] } },
      }),
    });
    expect(prepared?.originIds).toEqual(['o1', 'o2']);
  });

  it('flags temOutraDevolucao when an origin already links an entrada', async () => {
    const { port } = createFakeDevolucaoPort({
      docs: {
        'pedidos/o1': { entradasRelacionadas: ['dev-old'] },
        'pedidos/o2': { entradasRelacionadas: [] },
      },
    });
    const prepared = await prepareDevolucaoSave(port, {
      values: saidaValues({ itensDevolvidos: itensDev }),
    });
    expect(prepared?.temOutraDevolucao).toBe(true);
  });

  it('keeps a missing origin in originIds but with no baseline (legacy-faithful)', async () => {
    const { port } = createFakeDevolucaoPort({
      docs: { 'pedidos/o1': { numero: 'VEN-000001' } }, // o2 does not exist
    });
    const prepared = await prepareDevolucaoSave(port, {
      values: saidaValues({ itensDevolvidos: itensDev }),
    });
    expect(prepared?.originIds).toEqual(['o1', 'o2']);
    expect(prepared?.originBaselines.has('o2')).toBe(false);
    expect(prepared?.temOutraDevolucao).toBe(false);
  });

  it('returns null when the pedido is not a saída or has no itensDevolvidos', async () => {
    const { port } = createFakeDevolucaoPort();
    await expect(
      prepareDevolucaoSave(port, {
        values: saidaValues({ ehSaida: false, itensDevolvidos: itensDev }),
      }),
    ).resolves.toBeNull();
    await expect(
      prepareDevolucaoSave(port, { values: saidaValues({ itensDevolvidos: null }) }),
    ).resolves.toBeNull();
    await expect(
      prepareDevolucaoSave(port, { values: saidaValues({ itensDevolvidos: {} }) }),
    ).resolves.toBeNull();
  });
});

describe('resolveDevolucaoOperacao', () => {
  it("resolves the integração's operacaoDevolucaoOuterRef", async () => {
    const { port } = createFakeDevolucaoPort({
      docs: {
        'integracao/i1': {
          depositoOuterRef: 'depositos/d1',
          operacaoDevolucaoOuterRef: 'documents/operacao/opDev',
        },
        'operacao/opDev': OPERACAO_DEVOLUCAO,
      },
      operacaoEntradaPadrao: { id: 'opFallback', data: { nome: 'Entrada' } },
    });
    const info = await resolveDevolucaoOperacao(port, {
      integracaoOuterRef: 'documents/integracao/i1',
    });
    expect(info).toEqual({
      outerRef: 'documents/operacao/opDev',
      id: 'opDev',
      nome: 'Devolução',
      fiscalCapable: true,
      auditarMarketplace: false,
    });
  });

  it('falls back to the default entrada operação (no integração / dangling chain)', async () => {
    const padrao = { id: 'opE', data: { nome: 'Entrada padrão', ehFiscal: true, finNFe: 4 } };
    // No integração ref at all.
    const a = createFakeDevolucaoPort({ operacaoEntradaPadrao: padrao });
    expect(await resolveDevolucaoOperacao(a.port, { integracaoOuterRef: null })).toMatchObject({
      id: 'opE',
      nome: 'Entrada padrão',
      outerRef: 'documents/operacao/opE',
    });
    // Integração exists but its operação doc is gone.
    const b = createFakeDevolucaoPort({
      docs: {
        'integracao/i1': {
          depositoOuterRef: 'depositos/d1',
          operacaoDevolucaoOuterRef: 'documents/operacao/gone',
        },
      },
      operacaoEntradaPadrao: padrao,
    });
    expect(
      await resolveDevolucaoOperacao(b.port, { integracaoOuterRef: 'documents/integracao/i1' }),
    ).toMatchObject({ id: 'opE' });
  });

  it('is all-null / not fiscal-capable when nothing resolves', async () => {
    const { port } = createFakeDevolucaoPort();
    expect(await resolveDevolucaoOperacao(port, { integracaoOuterRef: null })).toEqual({
      outerRef: null,
      id: null,
      nome: null,
      fiscalCapable: false,
      auditarMarketplace: false,
    });
  });

  it('fiscalCapable truth table: needs ehFiscal !== false AND finNFe === 4', async () => {
    const capable = async (data: Record<string, unknown>): Promise<boolean> => {
      const { port } = createFakeDevolucaoPort({
        operacaoEntradaPadrao: { id: 'op', data: { nome: 'X', ...data } },
      });
      return (await resolveDevolucaoOperacao(port, { integracaoOuterRef: null })).fiscalCapable;
    };
    expect(await capable({ ehFiscal: false, finNFe: 4 })).toBe(false);
    expect(await capable({ ehFiscal: true, finNFe: 1 })).toBe(false);
    expect(await capable({ ehFiscal: true, finNFe: 4 })).toBe(true);
  });
});

describe('prepareDevolucaoSave — the origin references (#1683)', () => {
  const CH1 = chaveFake(1);
  const CH2 = chaveFake(2);

  it('reads every origin NF-e (latest first) and counts the items left without a complete reference', async () => {
    const { port } = createFakeDevolucaoPort({
      docs: { 'pedidos/o1': {}, 'pedidos/o2': {} },
      nfesAprovadasByPedido: {
        o1: [nfeAprovadaFake(CH1, [{ cProd: 'p1', vUnCom: 50 }])],
        // o2's nota has no XML (a legacy aprovada) → its item keeps nItem null.
        o2: [nfeAprovadaFake(CH2, null)],
      },
    });
    const prepared = await prepareDevolucaoSave(port, {
      values: saidaValues({
        itensDevolvidos: {
          o1: { p1: [item('p1', 1, 50)] },
          o2: { p2: [item('p2', 1, 30)] },
          NONE: { p3: [item('p3', 1, 20)] },
        },
      }),
    });
    expect(prepared?.notasDeOrigem.get('o1')?.map((n) => n.chave)).toEqual([CH1]);
    expect(prepared?.notasDeOrigem.has('NONE')).toBe(false);
    // o2 (no XML) and the avulso p3 (no origin) — o1's item is complete.
    expect(prepared?.entradas.map((e) => e.referenciasPendentes)).toEqual([0, 1, 1]);
  });

  it('zero pending when every returned item matched its origin line', async () => {
    const { port } = createFakeDevolucaoPort({
      docs: { 'pedidos/o1': {} },
      nfesAprovadasByPedido: { o1: [nfeAprovadaFake(CH1, [{ cProd: 'p1', vUnCom: 50 }])] },
    });
    const prepared = await prepareDevolucaoSave(port, {
      values: saidaValues({ itensDevolvidos: { o1: { p1: [item('p1', 1, 50)] } } }),
    });
    expect(prepared?.entradas[0]?.referenciasPendentes).toBe(0);
  });
});

describe('fake port hasNFe', () => {
  it('falls back to the aprovadas map, overridable per pedido', async () => {
    const { port } = createFakeDevolucaoPort({
      nfesAprovadasByPedido: { o1: [{ chave: 'CH1' }] },
      hasNFeByPedido: { o2: true },
    });
    expect(await port.hasNFe('o1')).toBe(true); // via the aprovadas map
    expect(await port.hasNFe('o2')).toBe(true); // explicit override (non-aprovada NF-e)
    expect(await port.hasNFe('o3')).toBe(false);
  });
});

describe('buildDevolucaoPedido', () => {
  const SEM_NOTAS: ReadonlyMap<string, readonly NotaDeOrigem[]> = new Map();

  it('re-keys items by produtoUid across all buckets (incl. NONE), dropping qty <= 0', () => {
    const { port } = createFakeDevolucaoPort();
    const doc = buildDevolucaoPedido(port, {
      saida: saidaValues(),
      itensDevolvidos: {
        o1: { p1: [item('p1', 1, 50)] },
        o2: { p1: [item('p1', 2, 50)], p2: [item('p2', 0, 30)] },
        NONE: { p3: [item('p3', 1, 20)], NONE: [item(null, 1, 5)] },
      },
      operacaoOuterRef: 'documents/operacao/opDev',
      notasDeOrigem: SEM_NOTAS,
      saidasRelacionadas: ['o1', 'o2'],
    });
    const itens = doc.itens as Record<string, ItemDoPedido[]>;
    // Same produto under two origins → merged, origin order preserved.
    expect(itens.p1?.map((i) => i.quantidade)).toEqual([1, 2]);
    expect(itens.p3).toHaveLength(1);
    // No-produto avulso item lands in the NONE bucket; qty-0 p2 is dropped.
    expect(itens.NONE).toHaveLength(1);
    expect(itens.p2).toBeUndefined();
    expect(doc.itensIds).toEqual(['p1', 'p3', 'NONE']);
  });

  it('builds an entrada pago copying the saída refs, with derived totals + port.now stamps', () => {
    const { port } = createFakeDevolucaoPort();
    const doc = buildDevolucaoPedido(port, {
      saida: saidaValues({ integracaoPedidoOuterRef: 'documents/integracao/i1' }),
      itensDevolvidos: { o1: { p1: [item('p1', 2, 50)] } },
      operacaoOuterRef: 'documents/operacao/opDev',
      notasDeOrigem: SEM_NOTAS,
      saidasRelacionadas: ['o1'],
    });
    expect(doc.ehSaida).toBe(false);
    expect(doc.estado).toBe('pago');
    expect(doc.clientePedidoOuterRef).toBe('documents/clientes/c1');
    expect(doc.enderecoFiscalOuterRef).toBe('documents/clientes/c1/enderecos/e1');
    expect(doc.listaDePrecosOuterRef).toBe('documents/listaDePrecos/l1');
    expect(doc.vendedorPedidoOuterRef).toBe('documents/usuarios/u1');
    expect(doc.integracaoPedidoOuterRef).toBe('documents/integracao/i1');
    expect(doc.operacaoPedidoOuterRef).toBe('documents/operacao/opDev');
    expect(doc.saidasRelacionadas).toEqual(['o1']);
    expect(doc.valorCobrado).toBe(100); // (50 − 0) × 2, the derived total
    expect(doc.timestamp).toBe(NOW);
    expect(doc.ultimaModificacao).toBe(NOW);
    // Schema defaults are filled — nullable fields are null, never undefined.
    expect(doc.numero).toBeNull();
    expect(doc.freteInicial).toBeNull();
  });

  it('references each item to ITS origin line, per item, never per nota (VC02-14, #1683)', () => {
    const CH1 = chaveFake(1);
    const CH2 = chaveFake(2);
    const { port } = createFakeDevolucaoPort();
    // The same produto p1 returned from TWO origins: after the re-key both
    // lines share one list, and each must still point at its own nota.
    const herdada = { chaveAcesso: chaveFake(9), nItem: 4 };
    const doc = buildDevolucaoPedido(port, {
      saida: saidaValues(),
      itensDevolvidos: {
        o1: { p1: [{ ...item('p1', 1, 50), dfeReferenciado: herdada }] },
        o2: { p1: [item('p1', 2, 50)], p2: [item('p2', 1, 30)] },
        NONE: { p3: [{ ...item('p3', 1, 20), dfeReferenciado: herdada }] },
      },
      operacaoOuterRef: null,
      notasDeOrigem: new Map([
        ['o1', notasDeOrigemDe([nfeAprovadaFake(CH1, [{ cProd: 'p1', vUnCom: 50 }])])],
        [
          'o2',
          notasDeOrigemDe([
            nfeAprovadaFake(CH2, [
              { cProd: 'p2', vUnCom: 30 },
              { cProd: 'p1', vUnCom: 50 },
            ]),
          ]),
        ],
      ]),
      saidasRelacionadas: ['o1', 'o2'],
    });
    const itens = doc.itens as Record<string, ItemDoPedido[]>;
    expect(itens.p1?.map((i) => i.dfeReferenciado)).toEqual([
      { chaveAcesso: CH1, nItem: 1 },
      { chaveAcesso: CH2, nItem: 2 },
    ]);
    expect(itens.p2?.[0]?.dfeReferenciado).toEqual({ chaveAcesso: CH2, nItem: 1 });
    // The avulso item has no origin: the reference it was cloned with is dropped.
    expect(itens.p3?.[0]?.dfeReferenciado).toBeNull();
    // Note level stays empty — 1010 refuses NFref beside item references.
    expect(doc.chNFeReferenciadas).toBeNull();
  });

  it('an origin without an approved NF-e drops the inherited reference too, and NFref stays null', () => {
    const { port } = createFakeDevolucaoPort();
    const doc = buildDevolucaoPedido(port, {
      saida: saidaValues(),
      itensDevolvidos: {
        o1: { p1: [{ ...item('p1', 1, 50), dfeReferenciado: { chaveAcesso: 'X', nItem: 1 } }] },
      },
      operacaoOuterRef: null,
      notasDeOrigem: SEM_NOTAS,
      saidasRelacionadas: ['o1'],
    });
    const itens = doc.itens as Record<string, ItemDoPedido[]>;
    expect(itens.p1?.[0]?.dfeReferenciado).toBeNull();
    expect(doc.chNFeReferenciadas).toBeNull();
    expect(doc.operacaoPedidoOuterRef).toBeNull();
  });

  it("clears every cloned line's stamped imposto — its saída CFOP would beat the devolução operação's (cStat 327)", () => {
    const { port } = createFakeDevolucaoPort();
    const daOrigem = linhaDaVenda('p1', 1, 50);
    const avulsa = linhaDaVenda('p3', 1, 20);
    const doc = buildDevolucaoPedido(port, {
      saida: saidaValues(),
      itensDevolvidos: { o1: { p1: [daOrigem] }, NONE: { p3: [avulsa] } },
      operacaoOuterRef: 'documents/operacao/opDev',
      notasDeOrigem: SEM_NOTAS,
      saidasRelacionadas: ['o1'],
    });
    const itens = doc.itens as Record<string, ItemDoPedido[]>;
    // Only the imposto goes (the reference has its own tests above): the rest
    // of the line is the returned goods and survives verbatim.
    expect(itens.p1).toEqual([{ ...daOrigem, imposto: null, dfeReferenciado: null }]);
    expect(itens.p3).toEqual([{ ...avulsa, imposto: null, dfeReferenciado: null }]);
    // Cleared on a copy: `criarSaidaComDevolucao` writes this same
    // `itensDevolvidos` onto the saída in the same transaction.
    expect(daOrigem.imposto).toEqual(IMPOSTO_DA_VENDA);
  });
});

describe('criarSaidaComDevolucao', () => {
  const itensDev = {
    o1: { p1: [item('p1', 1, 50)] },
    o2: { p2: [item('p2', 2, 30)] },
  };

  async function setup(mutate?: (docs: Map<string, Record<string, unknown> | null>) => void) {
    const fake = createFakeDevolucaoPort({
      docs: {
        'counters/pedido': { value: 10 },
        'pedidos/o1': saidaValues({
          numero: 'VEN-000001',
          entradasRelacionadas: ['prev'],
          itens: itensDev.o1,
          dataRemocaoEstoque: NOW,
          integracaoPedidoOuterRef: 'documents/integracao/i1',
        }),
        'pedidos/o2': saidaValues({
          numero: 'VEN-000002',
          itens: itensDev.o2,
          estoqueAplicado: { depositoId: 'd2', ehSaida: true, reservado: { p2: 2 } },
          integracaoPedidoOuterRef: 'documents/integracao/i2',
        }),
        'integracao/i1': {
          depositoOuterRef: 'depositos/d1',
          operacaoDevolucaoOuterRef: 'documents/operacao/opDev',
        },
        'integracao/i2': {
          depositoOuterRef: 'depositos/d2',
          operacaoDevolucaoOuterRef: 'documents/operacao/op2',
        },
        'operacao/opDev': OPERACAO_DEVOLUCAO,
        'operacao/op2': { ...OPERACAO_DEVOLUCAO, nome: 'Retorno' },
      },
      operacaoEntradaPadrao: { id: 'opDev', data: OPERACAO_DEVOLUCAO },
    });
    const values = saidaValues({ itensDevolvidos: itensDev });
    const prepared = await prepareDevolucaoSave(fake.port, { values });
    if (prepared === null) throw new Error('prepared must not be null');
    mutate?.(fake.docs);
    return { ...fake, values, prepared };
  }

  it('creates saída + devolução + origin links in exactly one transaction', async () => {
    const { port, docs, txWrites, values, prepared } = await setup();
    const result = await criarSaidaComDevolucao(port, {
      values,
      prepared,
      saidaOperacaoNome: 'Venda',
    });

    expect(txWrites).toHaveLength(1);
    expect(docs.get(PEDIDO_COUNTER_PATH)).toEqual({ value: 13 });
    expect(result.saidaNumero).toBe('VEN-000011');
    expect(result.devolucoes.map((e) => e.numero)).toEqual(['DEV-000012', 'RET-000013']);
    const [first, second] = result.devolucoes.map((e) => e.id);
    expect(docs.get(PEDIDO_PATH(second!))).toMatchObject({
      integracaoPedidoOuterRef: 'documents/integracao/i2',
      operacaoPedidoOuterRef: 'documents/operacao/op2',
      saidasRelacionadas: ['o2'],
      estado: 'iniciado',
      itensIds: ['p2'],
      valorCobrado: 60,
    });

    // Origin links: union preserves the pre-existing entry.
    expect(docs.get(PEDIDO_PATH('o1'))).toMatchObject({
      entradasRelacionadas: ['prev', first!],
      ultimaModificacao: NOW,
    });
    expect(docs.get(PEDIDO_PATH('o2'))).toMatchObject({
      entradasRelacionadas: [second!],
    });

    // Both docs written by this transaction carry a creation stamp. `values`
    // is PedidoForm state, which seeds `timestamp: null` — leaving the saída
    // undated would sink it to the bottom of the `timestamp desc` /pedidos
    // default while its own paired devolução sorted normally (#159).
    expect(docs.get(PEDIDO_PATH(result.saidaId))).toMatchObject({ timestamp: NOW });
    expect(docs.get(PEDIDO_PATH(first!))).toMatchObject({ timestamp: NOW });

    const saida = docs.get(PEDIDO_PATH(result.saidaId));
    expect(saida).toMatchObject({ numero: 'VEN-000011', ehSaida: true });
    expect(saida?.entradasRelacionadas).toEqual([first, second]);

    const devolucao = docs.get(PEDIDO_PATH(first!));
    expect(devolucao).toMatchObject({ numero: 'DEV-000012', ehSaida: false, estado: 'pago' });
    expect(devolucao?.saidasRelacionadas).toEqual(['o1']);
    expect(devolucao?.itensIds).toEqual(['p1']);
  });

  it('copies a changed address only for the replacement, keeping the sale address for the return', async () => {
    const fake = createFakeDevolucaoPort({
      docs: {
        'counters/pedido': { value: 10 },
        'pedidos/o1': saidaValues({
          numero: 'VEN-000001',
          integracaoPedidoOuterRef: 'documents/integracao/i1',
        }),
        'integracao/i1': {
          depositoOuterRef: 'depositos/d1',
          operacaoDevolucaoOuterRef: 'documents/operacao/opDev',
        },
        'operacao/opDev': OPERACAO_DEVOLUCAO,
        'clientes/c1/enderecos/e1': { nome: 'Origem', timestamp: 1, ultimaModificacao: 2 },
      },
      operacaoEntradaPadrao: { id: 'opDev', data: OPERACAO_DEVOLUCAO },
    });
    const values = saidaValues({
      clientePedidoOuterRef: 'documents/clientes/c2',
      enderecoFiscalOuterRef: 'documents/clientes/c1/enderecos/e1',
      itensDevolvidos: { o1: { p1: [item('p1', 1, 50)] } },
    });
    const prepared = await prepareDevolucaoSave(fake.port, { values });
    if (prepared === null) throw new Error('prepared must not be null');
    const enderecoCopyPlan = planejarCopiasDeEndereco(values, () => 'copy');
    const result = await criarSaidaComDevolucao(fake.port, {
      values,
      prepared,
      saidaOperacaoNome: 'Venda',
      enderecoCopyPlan,
    });

    expect(fake.docs.get('clientes/c2/enderecos/copy')).toMatchObject({ nome: 'Origem' });
    expect(fake.docs.get(PEDIDO_PATH(result.saidaId))?.enderecoFiscalOuterRef).toBe(
      'documents/clientes/c2/enderecos/copy',
    );
    expect(fake.docs.get(PEDIDO_PATH(result.devolucoes[0]!.id))?.enderecoFiscalOuterRef).toBe(
      'documents/clientes/c1/enderecos/e1',
    );
  });

  it.each([
    ['operacao/opDev', { ...OPERACAO_DEVOLUCAO, tipo: 1 }],
    ['operacao/opDev', { ...OPERACAO_DEVOLUCAO, finNFe: 1 }],
    ['operacao/opDev', { ...OPERACAO_DEVOLUCAO, ativo: false }],
    ['operacao/opDev', { ...OPERACAO_DEVOLUCAO, movimentaEstoque: false }],
    [
      'integracao/i1',
      { depositoOuterRef: 'depositos/d1', operacaoDevolucaoOuterRef: 'operacao/op2' },
    ],
    ['integracao/i1', { depositoOuterRef: null }],
  ] as const)(
    'aborts the whole exchange if %s can no longer receive stock',
    async (path, change) => {
      const { port, values, prepared, txWrites } = await setup((docs) => docs.set(path, change));
      await expect(
        criarSaidaComDevolucao(port, { values, prepared, saidaOperacaoNome: 'Venda' }),
      ).rejects.toBeInstanceOf(DevolucaoInvalidaError);
      expect(txWrites).toHaveLength(0);
    },
  );

  it('rejects with PedidoConflictError (zero writes) when an origin drifted', async () => {
    const { port, docs, txWrites, values, prepared } = await setup((d) => {
      const o1 = { ...(d.get('pedidos/o1') ?? {}), numero: 'VEN-999999' };
      d.set('pedidos/o1', o1);
    });
    await expect(
      criarSaidaComDevolucao(port, { values, prepared, saidaOperacaoNome: 'Venda' }),
    ).rejects.toBeInstanceOf(PedidoConflictError);
    expect(txWrites).toHaveLength(0);
    expect(docs.get(PEDIDO_COUNTER_PATH)).toEqual({ value: 10 });
    expect(docs.get(PEDIDO_PATH('o2'))).toMatchObject({ entradasRelacionadas: null });
  });

  it('ignores stamp-only (ultimaModificacao/timestamp) differences', async () => {
    const { port, txWrites, values, prepared } = await setup((d) => {
      const o1 = { ...(d.get('pedidos/o1') ?? {}), ultimaModificacao: 123, timestamp: 456 };
      d.set('pedidos/o1', o1);
    });
    await criarSaidaComDevolucao(port, { values, prepared, saidaOperacaoNome: 'Venda' });
    expect(txWrites).toHaveLength(1);
  });

  it('rejects with PedidoConflictError when an origin was deleted after prepare', async () => {
    const { port, values, prepared } = await setup((d) => {
      d.delete('pedidos/o1');
    });
    const err = await criarSaidaComDevolucao(port, {
      values,
      prepared,
      saidaOperacaoNome: 'Venda',
    }).then(
      () => null,
      (e: unknown) => e,
    );
    expect(err).toBeInstanceOf(PedidoConflictError);
    expect((err as PedidoConflictError).current).toBeNull();
  });
});

describe('return balance across exchanges and full returns', () => {
  function setup() {
    const venda = saidaValues({
      estado: ESTADO_PEDIDO.finalizado,
      estoqueAplicado: { depositoId: 'd1', ehSaida: true, removido: { p1: 2 } },
      integracaoPedidoOuterRef: 'documents/integracao/i1',
      listaDePrecosOuterRef: 'documents/listaDePrecos/original',
      itens: { p1: [item('p1', 2, 50)] },
      descontoTotal: 4,
      freteInicial: {
        ...seedFreteInicial(MODALIDADE_FRETE.fob, true),
        valorCobrado: 9.5,
        enderecoFreteOuterReference: 'documents/clientes/c1/enderecos/entrega',
      },
    });
    const fake = createFakeDevolucaoPort({
      docs: {
        'pedidos/o1': venda,
        'integracao/i1': {
          depositoOuterRef: 'depositos/d1',
          operacaoDevolucaoOuterRef: 'operacao/opDev',
        },
        'operacao/opDev': OPERACAO_DEVOLUCAO,
        'integracao/loja': { operacaoDevolucaoOuterRef: 'operacao/outra' },
      },
      nfesAprovadasByPedido: { o1: [nfeAprovadaFake(chaveFake(3), [{ cProd: 'p1', vUnCom: 50 }])] },
    });
    const values = saidaValues({
      integracaoPedidoOuterRef: 'documents/integracao/loja',
      enderecoFiscalOuterRef: 'documents/clientes/c1/enderecos/novo',
      itens: { p2: [item('p2', 1, 50)] },
      itensDevolvidos: { o1: { p1: [item('p1', 1, 50)] } },
    });
    async function trocar() {
      const prepared = await prepareDevolucaoSave(fake.port, { values });
      const result = await criarSaidaComDevolucao(fake.port, {
        prepared: prepared!,
        values,
        saidaOperacaoNome: 'Venda',
      });
      const id = result.devolucoes[0]!.id;
      return {
        id,
        entrada: pedidoSchema.parse(fake.docs.get(PEDIDO_PATH(id))),
        saida: fake.docs.get(PEDIDO_PATH(result.saidaId)),
      };
    }
    return { ...fake, trocar, values };
  }

  function historicoCombinado(quantidadeOutraVenda = 1, avulsa = 0) {
    const fake = setup();
    const { docs } = fake;
    const venda = { ...docs.get('pedidos/o1'), entradasRelacionadas: ['antiga'] };
    docs.set('pedidos/o1', venda);
    docs.set('pedidos/o2', { ...venda, numero: 'VEN-2' });
    const buckets = {
      o1: { p1: [item('p1', 1, 50)] },
      o2: { p1: [item('p1', quantidadeOutraVenda, 50)] },
      ...(avulsa ? { NONE: { p1: [item('p1', avulsa, 50)] } } : {}),
    };
    docs.set(
      'pedidos/troca',
      saidaValues({
        entradasRelacionadas: ['antiga'],
        itensDevolvidos: buckets,
      }),
    );
    docs.set(
      'pedidos/antiga',
      buildDevolucaoPedido(fake.port, {
        saida: fake.values,
        itensDevolvidos: buckets,
        operacaoOuterRef: 'documents/operacao/opDev',
        notasDeOrigem: new Map(),
        saidasRelacionadas: ['o1', 'o2'],
      }),
    );
    return fake;
  }

  it('deducts only each sale’s share of the same product on a combined historical receipt', async () => {
    const { port, docs, txWrites, trocar } = historicoCombinado();
    await trocar();
    await expect(trocar()).rejects.toThrow(/acima do saldo/);

    const seed = await buildDevolucaoIntegralSeed(port, { originId: 'o2', usuarioRef: null });
    const values = pedidoSchema.parse(seed.values);
    const salvar = () =>
      criarEntradaDevolucaoIntegral(port, {
        originId: 'o2',
        originBaseline: seed.originBaseline,
        values,
      });
    await expect(salvar()).rejects.toThrow(/acima do saldo/);
    values.itens.p1![0]!.quantidade = 1;
    const { entradaId } = await salvar();
    expect(docs.get(PEDIDO_PATH(entradaId))?.saidasRelacionadas).toEqual(['o2']);
    expect(txWrites).toHaveLength(2);
  });

  it('catches up the original discount when the old shared receipt applied none', async () => {
    const { trocar } = historicoCombinado();
    const { entrada } = await trocar();
    expect(entrada).toMatchObject({ descontoTotal: 4, valorCobrado: 55.5 });
    expect(50 + entrada.valorCobrado! - entrada.freteInicial!.valorCobrado!).toBe(96);
  });

  it('attributes an uneven receipt discount by value, including standalone lines in the base', async () => {
    const { docs, trocar } = historicoCombinado(2, 1);
    docs.set('pedidos/antiga', { ...docs.get('pedidos/antiga'), descontoTotal: 6 });
    // This sale accounts for 50 of 200, so 1.50 of its 4.00 was already applied.
    expect((await trocar()).entrada.descontoTotal).toBe(2.5);
  });

  it.each([50.004, 50.01])(
    'checks the historical subtotal at cent precision (%s)',
    async (price) => {
      const { docs, trocar } = historicoCombinado();
      docs.set('pedidos/troca', {
        ...docs.get('pedidos/troca'),
        itensDevolvidos: {
          o1: { p1: [item('p1', 1, 50)] },
          o2: { p1: [item('p1', 1, price)] },
        },
      });
      if (price === 50.004) expect((await trocar()).entrada.descontoTotal).toBe(4);
      else await expect(trocar()).rejects.toThrow(/identificar.*antiga/);
    },
  );

  it('counts a shared one-cent discount exactly once across the two sales', async () => {
    const { docs, trocar, values } = historicoCombinado();
    docs.set('pedidos/antiga', { ...docs.get('pedidos/antiga'), descontoTotal: 0.01 });
    const primeira = (await trocar()).entrada;
    values.itensDevolvidos = { o2: { p1: [item('p1', 1, 50)] } };
    const segunda = (await trocar()).entrada;
    expect([primeira.descontoTotal, segunda.descontoTotal].sort()).toEqual([3.99, 4]);
  });

  it('keeps an uneven shared return and standalone units separate for the same product', async () => {
    const { trocar, values } = historicoCombinado(2, 1);
    await trocar();
    values.itensDevolvidos = { o2: { p1: [item('p1', 1, 50)] } };
    await expect(trocar()).rejects.toThrow(/acima do saldo.*VEN-2/);
  });

  it('uses invoice keys to split a shared receipt even without the old exchange order', async () => {
    const { docs, trocar } = historicoCombinado();
    docs.delete('pedidos/troca');
    docs.set('pedidos/antiga', {
      ...docs.get('pedidos/antiga'),
      itens: {
        p1: [3, 4].map((n) => ({
          ...item('p1', 1, 50),
          dfeReferenciado: { chaveAcesso: chaveFake(n), nItem: 1 },
        })),
      },
    });
    expect((await trocar()).entrada.descontoTotal).toBe(4);
    await expect(trocar()).rejects.toThrow(/acima do saldo/);
  });

  it('stops an ambiguous shared receipt instead of guessing a split', async () => {
    const { docs, trocar, txWrites } = historicoCombinado();
    docs.delete('pedidos/troca');
    await expect(trocar()).rejects.toThrow(/identificar.*antiga/);
    expect(txWrites).toHaveLength(0);
  });

  it('checks the historical exchange buckets inside the transaction', async () => {
    const { port, docs, trocar, txWrites } = historicoCombinado();
    const transact = port.transact;
    port.transact = async (args) => {
      docs.set('pedidos/troca', {
        ...docs.get('pedidos/troca'),
        itensDevolvidos: {
          o1: { p1: [item('p1', 1, 50)] },
          o2: { p1: [item('p1', 2, 50)] },
        },
      });
      await transact(args);
    };
    await expect(trocar()).rejects.toThrow(/identificar.*antiga/);
    expect(txWrites).toHaveLength(0);
  });

  function comOperacaoExcluida() {
    const fake = setup();
    fake.docs.set('integracao/i1', {
      depositoOuterRef: 'depositos/d1',
      operacaoDevolucaoOuterRef: 'operacao/excluida',
    });
    fake.port.findOperacaoEntradaPadrao = async () => ({ id: 'opDev', data: OPERACAO_DEVOLUCAO });
    return fake;
  }

  it('commits the active default when the configured operation is still missing', async () => {
    const { trocar } = comOperacaoExcluida();
    expect((await trocar()).entrada.operacaoPedidoOuterRef).toBe('documents/operacao/opDev');
  });

  it.each(['restore', 'clear', 'replace'])(
    'rejects a stale default after a configuration change (%s)',
    async (change) => {
      const { port, docs, values, txWrites } = comOperacaoExcluida();
      const prepared = await prepareDevolucaoSave(port, { values });
      if (change === 'restore') docs.set('operacao/excluida', OPERACAO_DEVOLUCAO);
      else
        docs.set('integracao/i1', {
          depositoOuterRef: 'depositos/d1',
          operacaoDevolucaoOuterRef: change === 'clear' ? null : 'operacao/opDev',
        });
      await expect(
        criarSaidaComDevolucao(port, {
          prepared: prepared!,
          values,
          saidaOperacaoNome: 'Venda',
        }),
      ).rejects.toThrow(DevolucaoInvalidaError);
      expect(txWrites).toHaveLength(0);
    },
  );

  it('stops when the configured operation is cleared after the dialog', async () => {
    const { port, docs, values, txWrites } = setup();
    const prepared = await prepareDevolucaoSave(port, { values });
    docs.set('integracao/i1', { depositoOuterRef: 'depositos/d1' });
    await expect(
      criarSaidaComDevolucao(port, {
        prepared: prepared!,
        values,
        saidaOperacaoNome: 'Venda',
      }),
    ).rejects.toThrow(DevolucaoInvalidaError);
    expect(txWrites).toHaveLength(0);
  });

  it('receives only returned units with the original invoice, account, address, discount and FOB charge', async () => {
    const { trocar } = setup();
    const { entrada, saida } = await trocar();
    expect(saida).toMatchObject({
      integracaoPedidoOuterRef: 'documents/integracao/loja',
      freteInicial: null,
    });
    expect(entrada).toMatchObject({
      integracaoPedidoOuterRef: 'documents/integracao/i1',
      operacaoPedidoOuterRef: 'documents/operacao/opDev',
      listaDePrecosOuterRef: 'documents/listaDePrecos/original',
      enderecoFiscalOuterRef: 'documents/clientes/c1/enderecos/e1',
      itens: { p1: [{ quantidade: 1, dfeReferenciado: { chaveAcesso: chaveFake(3), nItem: 1 } }] },
      freteInicial: { modalidade: MODALIDADE_FRETE.fob, valorCobrado: 9.5, ehReverso: true },
      descontoTotal: 2,
      valorCobrado: 57.5,
      estoqueAplicado: null,
    });
    const plan = {
      alteracoes: calcularAlteracoesEstoque(
        entrada.itens,
        new Map([
          ['p1', {}],
          ['p2', {}],
        ]),
      ),
      efeito: efeitoEstoquePedido({
        estado: entrada.estado,
        estadoFrete: entrada.freteInicial!.estado,
        ehSaida: entrada.ehSaida,
        movimentaEstoque: true,
        movimentaIndisponivelEstoque: true,
        jaMovimentado: false,
      }),
      depositoId: 'd1',
      operacaoId: 'opDev',
      ehSaida: entrada.ehSaida,
      pedidoNumero: entrada.numero,
      agora: NOW,
    };
    const first = planSincronizacaoEstoque({ ...plan, aplicado: entrada.estoqueAplicado });
    expect(first.deltas).toMatchObject([
      { produtoId: 'p1', deltaQuantidade: 1, deltaReservada: 0 },
    ]);
    expect(planSincronizacaoEstoque({ ...plan, aplicado: first.aplicadoDepois }).deltas).toEqual(
      [],
    );
  });

  it('preserves a one-cent order discount across separate partial returns', async () => {
    const { trocar, docs } = setup();
    docs.set('pedidos/o1', { ...docs.get('pedidos/o1'), descontoTotal: 0.01 });
    const primeira = await trocar();
    const segunda = await trocar();
    expect(primeira.entrada.descontoTotal + segunda.entrada.descontoTotal).toBe(0.01);
  });

  it('returns freight only once and refuses more units than sold', async () => {
    const { trocar, txWrites } = setup();
    await trocar();
    expect((await trocar()).entrada).toMatchObject({ freteInicial: null, valorCobrado: 48 });
    await expect(trocar()).rejects.toThrow(DevolucaoInvalidaError);
    expect(txWrites).toHaveLength(2);
  });

  it('releases the quantity and freight when the prior receipt is cancelled', async () => {
    const { trocar, docs } = setup();
    const { id, entrada } = await trocar();
    docs.set(PEDIDO_PATH(id), { ...entrada, estado: ESTADO_PEDIDO.cancelado });
    expect((await trocar()).entrada.freteInicial?.valorCobrado).toBe(9.5);
  });

  it('rechecks a trigger-only removal change even though the editor ignores stock fields', async () => {
    const { port, docs, txWrites } = setup();
    const seed = await buildDevolucaoIntegralSeed(port, { originId: 'o1', usuarioRef: null });
    docs.set('pedidos/o1', { ...seed.originBaseline, estoqueAplicado: null });
    await expect(
      criarEntradaDevolucaoIntegral(port, {
        originId: 'o1',
        originBaseline: seed.originBaseline,
        values: pedidoSchema.parse(seed.values),
      }),
    ).rejects.toThrow(PedidoConflictError);
    expect(txWrites).toHaveLength(0);
  });

  it('does not add stock when exchanging a sale that only reserved the product', async () => {
    const { docs, trocar } = setup();
    docs.set('pedidos/o1', {
      ...docs.get('pedidos/o1'),
      estoqueAplicado: { depositoId: 'd1', ehSaida: true, reservado: { p1: 2 } },
    });
    const { entrada } = await trocar();
    expect(entrada.estado).toBe(ESTADO_PEDIDO.iniciado);
    expect(
      efeitoEstoquePedido({
        estado: entrada.estado,
        estadoFrete: entrada.freteInicial!.estado,
        ehSaida: entrada.ehSaida,
        movimentaEstoque: true,
        movimentaIndisponivelEstoque: true,
        jaMovimentado: false,
      }),
    ).toEqual({ adicionar: false, reservar: false, remover: false });
  });

  it('uses the committed operation for the full receipt and prevents a second receipt', async () => {
    const { port, docs, txWrites, trocar } = setup();
    const seed = await buildDevolucaoIntegralSeed(port, { originId: 'o1', usuarioRef: null });
    docs.set('operacao/opDev', { ...OPERACAO_DEVOLUCAO, nome: 'Retorno' });
    const result = await criarEntradaDevolucaoIntegral(port, {
      originId: 'o1',
      originBaseline: seed.originBaseline,
      values: pedidoSchema.parse(seed.values),
    });
    expect(result).toMatchObject({
      numero: 'RET-000001',
      operacao: { nome: 'Retorno', fiscalCapable: true },
    });
    expect(docs.get(PEDIDO_PATH(result.entradaId))).toMatchObject({
      estado: 'pago',
      ehSaida: false,
      valorCobrado: 105.5,
      operacaoPedidoOuterRef: 'documents/operacao/opDev',
      freteInicial: { valorCobrado: 9.5, ehReverso: true },
    });
    await expect(trocar()).rejects.toThrow(DevolucaoInvalidaError);
    expect(txWrites).toHaveLength(1);
  });

  it('stops both a stale full return and an overlapping new one after a partial exchange', async () => {
    const { trocar, port, txWrites } = setup();
    async function preparar() {
      const seed = await buildDevolucaoIntegralSeed(port, { originId: 'o1', usuarioRef: null });
      return () =>
        criarEntradaDevolucaoIntegral(port, {
          originId: 'o1',
          originBaseline: seed.originBaseline,
          values: pedidoSchema.parse(seed.values),
        });
    }
    const stale = await preparar();
    await trocar();
    await expect(stale()).rejects.toThrow(PedidoConflictError);
    await expect((await preparar())()).rejects.toThrow(DevolucaoInvalidaError);
    expect(txWrites).toHaveLength(1);
  });
});

describe('novosOriginsDeTroca', () => {
  const oldItens = { o1: { p1: [item('p1', 1)] } };

  it('returns every non-NONE key when there was no previous map', () => {
    expect(novosOriginsDeTroca(null, { o1: {}, o2: {}, NONE: {} })).toEqual(['o1', 'o2']);
    expect(novosOriginsDeTroca(undefined, { o1: {} })).toEqual(['o1']);
  });

  it('is empty for identical keys / null new map', () => {
    expect(novosOriginsDeTroca(oldItens, { o1: {} })).toEqual([]);
    expect(novosOriginsDeTroca(oldItens, null)).toEqual([]);
  });

  it('returns exactly the added origin, never NONE or the empty key', () => {
    expect(novosOriginsDeTroca(oldItens, { o1: {}, o2: {}, NONE: {}, '': {} })).toEqual(['o2']);
  });
});

describe('registrarIncidentesDeTroca', () => {
  it('writes one troca incidente per origin, pointing back at the saída', async () => {
    const { port, committed } = createFakeDevolucaoPort();
    await registrarIncidentesDeTroca(port, {
      saidaPedidoId: 'sd1',
      saidaNumero: 'VEN-000011',
      originIds: ['o1', 'o2'],
    });
    expect(committed).toHaveLength(2);
    expect(committed[0]).toEqual({
      type: 'set',
      path: 'pedidos/o1/incidentes/id1',
      data: {
        origem: 3,
        tipo: 't',
        motivoDoIncidente: 'Troca criada com o pedido #VEN-000011',
        comentarios: expect.stringMatching(AUTO_COMENTARIO_RE) as unknown,
        externalId: 'sd1',
        timestamp: NOW,
        ultimaModificacao: NOW,
      },
    });
    expect(committed[1]).toMatchObject({ path: 'pedidos/o2/incidentes/id2' });
  });

  it('falls back to the saída id in the motivo when there is no numero', async () => {
    const { port, committed } = createFakeDevolucaoPort();
    await registrarIncidentesDeTroca(port, {
      saidaPedidoId: 'sd1',
      saidaNumero: null,
      originIds: ['o1'],
    });
    expect(committed[0]).toMatchObject({
      data: { motivoDoIncidente: 'Troca criada com o pedido #sd1' },
    });
  });

  it('writes nothing for an empty origin list (re-save with no new origin)', async () => {
    const { port, committed } = createFakeDevolucaoPort();
    await registrarIncidentesDeTroca(port, {
      saidaPedidoId: 'sd1',
      saidaNumero: 'VEN-000011',
      originIds: [],
    });
    expect(committed).toEqual([]);
  });
});

describe('the clone strip lists cover every server-owned estoque field', () => {
  // ⚠️ This guard exists because the obvious test could not catch the bug.
  // The strip-key assertion below LOOPS OVER `DEVOLUCAO_INTEGRAL_STRIP_KEYS`
  // itself, so a key MISSING from that list is simply never checked — it
  // passed green for as long as the list was wrong.
  //
  // Anchoring on `CAMPOS_ESTOQUE_SYNC` instead makes the property real: it is
  // the independent source of truth for "the estoque sync owns it end to end",
  // and since #1168 all three are `serverOwnedFields`, so a clone carrying any
  // of them is a PERMISSION_DENIED on the create rather than a stale value.
  //
  // Both clone paths are checked together because they drifted apart:
  // `duplicar` spreads the constant, `devolucao` hand-listed 8 keys and nulled
  // `estoqueAplicado` alone.
  it.each([
    ['duplicar', DUPLICAR_PEDIDO_STRIP_KEYS],
    ['devolucao integral', DEVOLUCAO_INTEGRAL_STRIP_KEYS],
  ])(`%s strips all of CAMPOS_ESTOQUE_SYNC`, (_nome, chaves) => {
    for (const campo of CAMPOS_ESTOQUE_SYNC) {
      expect(chaves).toContain(campo);
    }
  });
});

describe('estadoInicialDevolucaoIntegral', () => {
  it.each([
    [{ estoqueAplicado: { ehSaida: true, removido: { componente: 2 } } }, ESTADO_PEDIDO.pago],
    [{ dataRemocaoEstoque: NOW }, ESTADO_PEDIDO.pago],
    [{ dataIndisponivelEstoque: NOW }, ESTADO_PEDIDO.iniciado],
    [{ estoqueAplicado: { ehSaida: true, removido: { p1: 0 } } }, ESTADO_PEDIDO.iniciado],
    [
      { estoqueAplicado: { ehSaida: true, reservado: { p1: 1 } }, dataRemocaoEstoque: NOW },
      ESTADO_PEDIDO.iniciado,
    ],
    [{ estoqueAplicado: { ehSaida: false, adicionado: { p1: 1 } } }, ESTADO_PEDIDO.iniciado],
  ] as const)('uses physical removal evidence %o to seed %s', (stock, esperado) => {
    expect(
      estadoInicialDevolucaoIntegral({ ...stock, ehSaida: true, estado: ESTADO_PEDIDO.pago }),
    ).toBe(esperado);
  });

  it('adds only cancelled sales to the exchange states', () => {
    for (const estado of Object.values(ESTADO_PEDIDO)) {
      const inicial = estadoInicialDevolucaoIntegral({ ehSaida: true, estado });
      if (estado === ESTADO_PEDIDO.cancelado) expect(inicial).toBe(ESTADO_PEDIDO.cancelado);
      else if (['pago', 'estornadoParcialmente', 'finalizado'].includes(estado)) {
        expect(inicial).toBe(ESTADO_PEDIDO.iniciado);
      } else expect(inicial).toBeNull();
      expect(estadoInicialDevolucaoIntegral({ ehSaida: false, estado })).toBeNull();
    }
  });
});

describe('buildDevolucaoIntegralSeed', () => {
  const origin = {
    ehSaida: true,
    estado: 'pago',
    numero: 'VEN-000010',
    itens: { p1: [item('p1', 3, 25)] },
    itensIds: ['p1'],
    clientePedidoOuterRef: 'documents/clientes/c1',
    integracaoPedidoOuterRef: 'documents/integracao/i1',
    entradasRelacionadas: ['x'],
    saidasRelacionadas: ['y'],
    itensDevolvidos: { o0: { p1: [item('p1', 1, 25)] } },
    estoqueAplicado: { depositoId: 'd1', ehSaida: true, removido: { p1: 3 } },
    devolucaoAbertaEm: NOW,
    disputaAbertaEm: NOW,
    bloqueiosLiberados: [],
    // ⚠️ Both legacy markers, set. An origin the estoque sync has touched is
    // the ordinary case, and until #1168 they rode through into the clone —
    // survivable only while they were client-writable.
    dataIndisponivelEstoque: 1_700_000_000_000_000,
    dataRemocaoEstoque: 1_700_000_000_000_001,
    observacoesInternas: 'nota interna',
    error: 'boom',
    dtImpressao: 111,
    lastMarketplaceUpdate: 222,
    ultimaModificacao: 333,
    timestamp: 444,
    foiImpresso: true,
    // The prepayment the ORIGIN settles (#331): carried over, the entrada would
    // emit it as its own gPagAntecipado and abate it a second time.
    chNFePagamentoAntecipado: ['35260514200166000187550010000000071000000011'],
  };

  function setup(estado = origin.estado) {
    return createFakeDevolucaoPort({
      docs: {
        'pedidos/o1': { ...origin, estado },
        'integracao/i1': {
          depositoOuterRef: 'depositos/d1',
          operacaoDevolucaoOuterRef: 'documents/operacao/opDev',
        },
        'operacao/opDev': OPERACAO_DEVOLUCAO,
      },
      nfesAprovadasByPedido: {
        o1: [nfeAprovadaFake(chaveFake(2), [{ cProd: 'X' }, { cProd: 'p1', vUnCom: 25 }])],
      },
    });
  }

  it.each([
    [MODALIDADE_FRETE.fob, 12.34, 87.34],
    [MODALIDADE_FRETE.fob, 0, 75],
    [MODALIDADE_FRETE.cif, 12.34, 75],
    [MODALIDADE_FRETE.semTransporte, 12.34, 75],
  ] as const)(
    'seeds freight %s with original amount %s and a clean receipt',
    async (modalidade, valorCobrado, total) => {
      const { port, docs } = setup();
      docs.set('pedidos/o1', {
        ...origin,
        integracaoPedidoOuterRef: 'integracao/i1',
        listaDePrecosOuterRef: 'listaDePrecos/venda',
        clientePedidoOuterRef: 'clientes/c1',
        enderecoFiscalOuterRef: '',
        valorCobrado: 999,
        bloquearEmissaoNFe: true,
        freteInicial: {
          ...seedFreteInicial(modalidade, true),
          valorCobrado,
          enderecoFreteOuterReference: 'clientes/c1/enderecos/entrega',
          externalId: 'remessa',
          codRastreio: 'BR',
          printLabelId: 'etiqueta',
          custoFinal: 5,
        },
      });
      const { values } = await buildDevolucaoIntegralSeed(port, {
        originId: 'o1',
        usuarioRef: null,
      });
      expect(values).toMatchObject({
        integracaoPedidoOuterRef: 'documents/integracao/i1',
        listaDePrecosOuterRef: 'documents/listaDePrecos/venda',
        operacaoPedidoOuterRef: 'documents/operacao/opDev',
        enderecoFiscalOuterRef: 'documents/clientes/c1/enderecos/entrega',
        valorCobrado: total,
        bloquearEmissaoNFe: null,
      });
      expect(values.freteInicial).toEqual(
        modalidade === MODALIDADE_FRETE.fob
          ? { ...seedFreteInicial(modalidade, false), valorCobrado }
          : null,
      );
    },
  );

  it('keeps the sale and return cancelled and preserves the fiscal reference at save', async () => {
    const { port, docs } = setup(ESTADO_PEDIDO.cancelado);
    const { values } = await buildDevolucaoIntegralSeed(port, { originId: 'o1', usuarioRef: null });
    expect(values.estado).toBe(ESTADO_PEDIDO.cancelado);
    const { entradaId } = await criarEntradaDevolucaoIntegral(port, {
      originId: 'o1',
      originBaseline: docs.get('pedidos/o1')!,
      values: pedidoSchema.parse({ ...values, estado: ESTADO_PEDIDO.pago }),
    });
    expect(docs.get(PEDIDO_PATH(entradaId))).toMatchObject({
      ehSaida: false,
      estado: ESTADO_PEDIDO.cancelado,
      devolucaoAbertaEm: null,
      disputaAbertaEm: null,
      bloqueiosLiberados: null,
      saidasRelacionadas: ['o1'],
      itens: { p1: [{ quantidade: 3, dfeReferenciado: { chaveAcesso: chaveFake(2), nItem: 2 } }] },
    });
    expect(docs.get('pedidos/o1')).toMatchObject({
      estado: ESTADO_PEDIDO.cancelado,
      devolucaoAbertaEm: NOW,
      disputaAbertaEm: NOW,
      bloqueiosLiberados: [],
      entradasRelacionadas: ['x', entradaId],
    });
  });

  it('rejects an ineligible origin even through a direct link', async () => {
    const { port } = setup(ESTADO_PEDIDO.fraude);
    await expect(
      buildDevolucaoIntegralSeed(port, { originId: 'o1', usuarioRef: null }),
    ).rejects.toBeInstanceOf(PedidoConflictError);
  });

  it('strips the state/print/error/notes metadata back to defaults', async () => {
    const { port } = setup();
    const { values } = await buildDevolucaoIntegralSeed(port, {
      originId: 'o1',
      usuarioRef: 'documents/usuarios/u9',
    });
    expect(values.estado).toBe('pago');
    // `foiImpresso` pairs with `dtImpressao` and refills to the schema default
    // `false` — carrying the origin's `true` over would mark a never-printed
    // entrada as printed.
    expect(values.foiImpresso).toBe(false);
    const refilledToNull = DEVOLUCAO_INTEGRAL_STRIP_KEYS.filter(
      (k) => k !== 'estado' && k !== 'foiImpresso',
    );
    for (const key of refilledToNull) {
      expect(values[key]).toBeNull();
    }
    // Named explicitly: the loop above only checks what the list already holds,
    // so it cannot notice a key missing from it.
    expect(values.chNFePagamentoAntecipado).toBeNull();
  });

  it('seeds an entrada with the origin items, each referencing its origin line, + the resolved operação', async () => {
    const { port } = setup();
    const { values, operacao, originNumero } = await buildDevolucaoIntegralSeed(port, {
      originId: 'o1',
      usuarioRef: 'documents/usuarios/u9',
    });
    expect(values.ehSaida).toBe(false);
    expect(values.vendedorPedidoOuterRef).toBe('documents/usuarios/u9');
    // Per item, never per nota (VC02-14 + 1010, #1683): the det nItem comes
    // from the origin's XML (p1 is its SECOND line), not from the item's position.
    expect(values.chNFeReferenciadas).toBeNull();
    expect(values.operacaoPedidoOuterRef).toBe('documents/operacao/opDev');
    expect(values.clientePedidoOuterRef).toBe('documents/clientes/c1');
    const itens = values.itens as Record<string, ItemDoPedido[]>;
    expect(itens.p1?.map((i) => [i.quantidade, i.precoDeVenda])).toEqual([[3, 25]]);
    expect(itens.p1?.[0]?.dfeReferenciado).toEqual({ chaveAcesso: chaveFake(2), nItem: 2 });
    // Deliberate cleanup: no origin links / stock snapshot / numero on the seed.
    expect(values.entradasRelacionadas).toBeNull();
    expect(values.saidasRelacionadas).toBeNull();
    expect(values.itensDevolvidos).toBeNull();
    expect(values.estoqueAplicado).toBeNull();
    expect(values.numero).toBeNull();
    expect(operacao).toMatchObject({ id: 'opDev', fiscalCapable: true });
    expect(originNumero).toBe('VEN-000010');
  });

  it("clears every cloned line's stamped imposto, keeping the rest of the line", async () => {
    const linhas = [linhaDaVenda('p1', 3, 25), linhaDaVenda('p1', 1, 25)];
    const outra = linhaDaVenda('p2', 2, 40);
    const { port } = createFakeDevolucaoPort({
      docs: {
        'pedidos/o1': { ...origin, itens: { p1: linhas, p2: [outra] }, itensIds: ['p1', 'p2'] },
        'integracao/i1': {
          depositoOuterRef: 'depositos/d1',
          operacaoDevolucaoOuterRef: 'documents/operacao/opDev',
        },
        'operacao/opDev': OPERACAO_DEVOLUCAO,
      },
    });
    const { values } = await buildDevolucaoIntegralSeed(port, {
      originId: 'o1',
      usuarioRef: 'documents/usuarios/u9',
    });
    // The origin has no approved NF-e here, so the reference is null as well.
    expect(values.itens).toEqual({
      p1: linhas.map((l) => ({ ...l, imposto: null, dfeReferenciado: null })),
      p2: [{ ...outra, imposto: null, dfeReferenciado: null }],
    });
  });

  it('throws PedidoConflictError when the origin no longer exists', async () => {
    const { port } = createFakeDevolucaoPort();
    await expect(
      buildDevolucaoIntegralSeed(port, { originId: 'gone', usuarioRef: null }),
    ).rejects.toBeInstanceOf(PedidoConflictError);
  });
});

describe('criarEntradaDevolucaoIntegral', () => {
  const entradaValues = (): Pedido =>
    saidaValues({
      ehSaida: false,
      estado: 'iniciado',
      itensDevolvidos: null,
      operacaoPedidoOuterRef: 'documents/operacao/opDev',
      integracaoPedidoOuterRef: 'documents/integracao/i1',
    });

  it.each([
    [false, ESTADO_PEDIDO.cancelado],
    [true, ESTADO_PEDIDO.pago],
    [false, ESTADO_PEDIDO.fraude],
  ] as const)(
    'rejects a stale cancellation flag (%s) or ineligible state (%s) before minting',
    async (origemCancelada, estado) => {
      const { port, txWrites } = createFakeDevolucaoPort({
        docs: { 'pedidos/o1': { ehSaida: true, estado } },
      });
      await expect(
        criarEntradaDevolucaoIntegral(port, {
          originId: 'o1',
          originBaseline: {
            ehSaida: true,
            estado: origemCancelada ? ESTADO_PEDIDO.cancelado : ESTADO_PEDIDO.pago,
          },
          values: entradaValues(),
        }),
      ).rejects.toBeInstanceOf(PedidoConflictError);
      expect(txWrites).toHaveLength(0);
    },
  );

  it('mints the numero, writes the entrada and union-updates the origin atomically', async () => {
    const { port, docs, txWrites } = createFakeDevolucaoPort({
      docs: {
        'counters/pedido': { value: 5 },
        'integracao/i1': { depositoOuterRef: 'depositos/d1' },
        'operacao/opDev': OPERACAO_DEVOLUCAO,
        'pedidos/o1': {
          ehSaida: true,
          estado: 'pago',
          itens: entradaValues().itens,
          numero: 'VEN-000001',
          entradasRelacionadas: ['prev'],
        },
      },
    });
    const { entradaId, numero } = await criarEntradaDevolucaoIntegral(port, {
      values: entradaValues(),
      originBaseline: docs.get('pedidos/o1') ?? {},
      originId: 'o1',
    });
    expect(txWrites).toHaveLength(1);
    expect(numero).toBe('DEV-000006');
    expect(docs.get(PEDIDO_COUNTER_PATH)).toEqual({ value: 6 });
    expect(docs.get(PEDIDO_PATH(entradaId))).toMatchObject({
      numero: 'DEV-000006',
      ehSaida: false,
      saidasRelacionadas: ['o1'],
      // Stamped at write time (#159). The seed reached the form through
      // DEVOLUCAO_INTEGRAL_STRIP_KEYS, which drops `timestamp` and re-parses so
      // the schema default refills it as null — so the coalesce here is what
      // keeps the entrada out of the bottom of the `timestamp desc` list.
      timestamp: NOW,
    });
    expect(docs.get(PEDIDO_PATH('o1'))).toMatchObject({
      entradasRelacionadas: ['prev', entradaId],
      ultimaModificacao: NOW,
    });
  });

  it('copies a cross-customer address in the same integral-return transaction', async () => {
    const { port, docs } = createFakeDevolucaoPort({
      docs: {
        'counters/pedido': { value: 5 },
        'integracao/i1': { depositoOuterRef: 'depositos/d1' },
        'operacao/opDev': OPERACAO_DEVOLUCAO,
        'pedidos/o1': {
          ehSaida: true,
          estado: 'pago',
          numero: 'VEN-000001',
          itens: entradaValues().itens,
        },
        'clientes/c1/enderecos/e1': { nome: 'Origem', timestamp: 1, ultimaModificacao: 2 },
      },
    });
    const values = entradaValues();
    const changed = {
      ...values,
      clientePedidoOuterRef: 'documents/clientes/c2',
      enderecoFiscalOuterRef: 'documents/clientes/c1/enderecos/e1',
    } as Pedido;
    const enderecoCopyPlan = planejarCopiasDeEndereco(changed, () => 'copy');
    const result = await criarEntradaDevolucaoIntegral(port, {
      values: changed,
      originBaseline: docs.get('pedidos/o1') ?? {},
      originId: 'o1',

      enderecoCopyPlan,
    });

    expect(docs.get('clientes/c2/enderecos/copy')).toMatchObject({ nome: 'Origem' });
    expect(docs.get(PEDIDO_PATH(result.entradaId))?.enderecoFiscalOuterRef).toBe(
      'documents/clientes/c2/enderecos/copy',
    );
  });

  it('rejects with PedidoConflictError (zero writes) when the origin is gone', async () => {
    const { port, docs, txWrites } = createFakeDevolucaoPort({
      docs: { 'counters/pedido': { value: 5 } },
    });
    await expect(
      criarEntradaDevolucaoIntegral(port, {
        values: entradaValues(),
        originBaseline: docs.get('pedidos/o1') ?? {},
        originId: 'o1',
      }),
    ).rejects.toBeInstanceOf(PedidoConflictError);
    expect(txWrites).toHaveLength(0);
    expect(docs.get(PEDIDO_COUNTER_PATH)).toEqual({ value: 5 });
  });
});

describe('registrarIncidenteDeDevolucaoIntegral', () => {
  it('writes one devolução incidente on the origin, pointing at the entrada', async () => {
    const { port, committed } = createFakeDevolucaoPort();
    await registrarIncidenteDeDevolucaoIntegral(port, {
      originId: 'o1',
      entradaId: 'ent1',
      entradaNumero: 'DEV-000006',
    });
    expect(committed).toEqual([
      {
        type: 'set',
        path: 'pedidos/o1/incidentes/id1',
        data: {
          origem: 4,
          tipo: 'returns',
          motivoDoIncidente: 'Devolução criada com o pedido #DEV-000006',
          comentarios: expect.stringMatching(AUTO_COMENTARIO_RE) as unknown,
          externalId: 'ent1',
          timestamp: NOW,
          ultimaModificacao: NOW,
        },
      },
    ]);
  });

  it('falls back to the entrada id in the motivo when there is no numero', async () => {
    const { port, committed } = createFakeDevolucaoPort();
    await registrarIncidenteDeDevolucaoIntegral(port, {
      originId: 'o1',
      entradaId: 'ent1',
      entradaNumero: null,
    });
    expect(committed[0]).toMatchObject({
      data: { motivoDoIncidente: 'Devolução criada com o pedido #ent1' },
    });
  });
});

describe('"Auditar devolução no marketplace" — the pending stub on the origin', () => {
  const OPERACAO_AUDITADA = { ...OPERACAO_DEVOLUCAO, auditarDevolucaoMarketplace: true };
  const contaDoTipo = (tipo: number) => ({
    tipo,
    depositoOuterRef: 'depositos/d1',
    operacaoDevolucaoOuterRef: 'documents/operacao/opDev',
  });
  const stubPath = (origemId: string, entradaId: string) =>
    `pedidos/${origemId}/incidentes/${idIncidenteAuditoriaDevolucao(entradaId)}`;

  describe('criarEntradaDevolucaoIntegral', () => {
    const entradaValues = (integracao = 'documents/integracao/i1'): Pedido =>
      saidaValues({
        ehSaida: false,
        estado: 'iniciado',
        itensDevolvidos: null,
        operacaoPedidoOuterRef: 'documents/operacao/opDev',
        integracaoPedidoOuterRef: integracao,
      });

    async function criar(args: {
      operacao: Record<string, unknown>;
      contas: Record<string, Record<string, unknown>>;
      origemConta?: string | null;
      entradaConta?: string;
      entradasAnteriores?: Record<string, Record<string, unknown>>;
    }) {
      const origemConta = args.origemConta === undefined ? 'i1' : args.origemConta;
      const fake = createFakeDevolucaoPort({
        docs: {
          'counters/pedido': { value: 5 },
          'operacao/opDev': args.operacao,
          ...Object.fromEntries(
            Object.entries(args.contas).map(([id, conta]) => [`integracao/${id}`, conta]),
          ),
          ...Object.fromEntries(
            Object.entries(args.entradasAnteriores ?? {}).map(([id, doc]) => [
              `pedidos/${id}`,
              doc,
            ]),
          ),
          'pedidos/o1': {
            ehSaida: true,
            estado: 'pago',
            itens: entradaValues().itens,
            numero: 'VEN-000001',
            entradasRelacionadas: args.entradasAnteriores
              ? Object.keys(args.entradasAnteriores)
              : null,
            integracaoPedidoOuterRef:
              origemConta === null ? null : `documents/integracao/${origemConta}`,
          },
        },
      });
      const created = await criarEntradaDevolucaoIntegral(fake.port, {
        values: entradaValues(`documents/integracao/${args.entradaConta ?? 'i1'}`),
        originBaseline: fake.docs.get('pedidos/o1') ?? {},
        originId: 'o1',
      });
      return { ...fake, created };
    }

    it.each([
      [INTEGRACAO_TIPO.mercadoLivre, CANAL_AUDITORIA_DEVOLUCAO.mercadoLivre],
      [INTEGRACAO_TIPO.shopee, CANAL_AUDITORIA_DEVOLUCAO.shopee],
    ] as const)(
      'switch on + origin from conta tipo %s ⇒ the %s stub, in the SAME transaction as the entrada',
      async (tipo, canal) => {
        const { docs, txWrites, created } = await criar({
          operacao: OPERACAO_AUDITADA,
          contas: { i1: contaDoTipo(tipo) },
        });
        expect(txWrites).toHaveLength(1);
        const path = stubPath('o1', created.entradaId);
        expect(txWrites[0]!.map((op) => op.path)).toContain(path);
        expect(docs.get(path)).toEqual(
          incidenteAuditoriaDevolucaoInicial({
            canal,
            entradaId: created.entradaId,
            integracaoId: 'i1',
            agoraUs: NOW,
          }),
        );
        // Due right away, so the sweep runs it even if the tab closes.
        expect(docs.get(path)?.auditoriaDevolucao).toMatchObject({
          status: STATUS_AUDITORIA_DEVOLUCAO.pendente,
          proximaConferenciaEm: NOW,
        });
        expect(created.auditoria).toEqual({
          situacao: 'agendada',
          canal,
          integracaoId: 'i1',
          pedidoOrigemId: 'o1',
          entradaId: created.entradaId,
          devolucoesDaVenda: 1,
        });
        expect(created.operacao.auditarMarketplace).toBe(true);
      },
    );

    it.each([
      ['a live one', { estado: 'pago' }, 2],
      ['a CANCELLED one, which returned nothing', { estado: 'cancelado' }, 1],
      ['one that is not of this sale', { saidasRelacionadas: ['outra'] }, 1],
    ])('counts this devolução plus the ones the sale had: %s', async (_nome, over, total) => {
      const { created } = await criar({
        operacao: OPERACAO_AUDITADA,
        contas: { i1: contaDoTipo(INTEGRACAO_TIPO.mercadoLivre) },
        entradasAnteriores: {
          'dev-antiga': { ehSaida: false, saidasRelacionadas: ['o1'], itens: {}, ...over },
        },
      });
      expect(created.auditoria).toMatchObject({ devolucoesDaVenda: total });
    });

    it('switch off ⇒ no stub and nothing to call, even for a Mercado Livre origin', async () => {
      const { docs, created } = await criar({
        operacao: OPERACAO_DEVOLUCAO,
        contas: { i1: contaDoTipo(INTEGRACAO_TIPO.mercadoLivre) },
      });
      expect(docs.has(stubPath('o1', created.entradaId))).toBe(false);
      expect(created.auditoria).toBeNull();
      expect(created.operacao.auditarMarketplace).toBe(false);
    });

    it('only a literal `true` turns it on — a truthy legacy value does not', async () => {
      const { docs, created } = await criar({
        operacao: { ...OPERACAO_DEVOLUCAO, auditarDevolucaoMarketplace: 'true' },
        contas: { i1: contaDoTipo(INTEGRACAO_TIPO.mercadoLivre) },
      });
      expect(docs.has(stubPath('o1', created.entradaId))).toBe(false);
      expect(created.auditoria).toBeNull();
    });

    it('Amazon origin with the switch on ⇒ no stub, flagged for the "ainda não disponível" notice', async () => {
      const { docs, created } = await criar({
        operacao: OPERACAO_AUDITADA,
        contas: { i1: contaDoTipo(INTEGRACAO_TIPO.amazon) },
      });
      expect([...docs.keys()].some((k) => k.includes('/incidentes/'))).toBe(false);
      expect(created.auditoria).toEqual({ situacao: 'amazonIndisponivel' });
    });

    it('an origin with no conta (a manual sale) ⇒ no stub', async () => {
      const { docs, created } = await criar({
        operacao: OPERACAO_AUDITADA,
        contas: { i1: contaDoTipo(INTEGRACAO_TIPO.mercadoLivre) },
        origemConta: null,
      });
      expect([...docs.keys()].some((k) => k.includes('/incidentes/'))).toBe(false);
      expect(created.auditoria).toBeNull();
    });

    it("audits the ORIGIN's conta, not the integração the operator picked for the entrada", async () => {
      const { docs, created } = await criar({
        operacao: OPERACAO_AUDITADA,
        // The entrada was filed under a non-marketplace conta; the sale came through Shopee.
        contas: {
          iLoja: contaDoTipo(INTEGRACAO_TIPO.balcao),
          iShopee: contaDoTipo(INTEGRACAO_TIPO.shopee),
        },
        origemConta: 'iShopee',
        entradaConta: 'iLoja',
      });
      expect(created.auditoria).toMatchObject({
        situacao: 'agendada',
        canal: CANAL_AUDITORIA_DEVOLUCAO.shopee,
        integracaoId: 'iShopee',
      });
      expect(docs.get(stubPath('o1', created.entradaId))?.auditoriaDevolucao).toMatchObject({
        integracaoId: 'iShopee',
      });
    });
  });

  describe('criarSaidaComDevolucao (troca)', () => {
    async function trocar(operacoes: {
      opMl: Record<string, unknown>;
      opAmz: Record<string, unknown>;
    }) {
      const itensDev = {
        o1: { p1: [item('p1', 1, 50)] },
        o2: { p2: [item('p2', 1, 30)] },
        NONE: { p3: [item('p3', 1, 20)] },
      };
      const fake = createFakeDevolucaoPort({
        docs: {
          'counters/pedido': { value: 10 },
          'pedidos/o1': saidaValues({
            numero: 'VEN-000001',
            itens: itensDev.o1,
            integracaoPedidoOuterRef: 'documents/integracao/iMl',
          }),
          'pedidos/o2': saidaValues({
            numero: 'VEN-000002',
            itens: itensDev.o2,
            integracaoPedidoOuterRef: 'documents/integracao/iAmz',
          }),
          'integracao/iMl': {
            ...contaDoTipo(INTEGRACAO_TIPO.mercadoLivre),
            operacaoDevolucaoOuterRef: 'documents/operacao/opMl',
          },
          'integracao/iAmz': {
            ...contaDoTipo(INTEGRACAO_TIPO.amazon),
            operacaoDevolucaoOuterRef: 'documents/operacao/opAmz',
          },
          'operacao/opMl': operacoes.opMl,
          'operacao/opAmz': operacoes.opAmz,
        },
        operacaoEntradaPadrao: { id: 'opMl', data: operacoes.opMl },
      });
      // The replacement itself came through the ML conta: its avulso entrada is
      // still unlinked, so it must NOT be audited.
      const values = saidaValues({
        itensDevolvidos: itensDev,
        integracaoPedidoOuterRef: 'documents/integracao/iMl',
      });
      const prepared = await prepareDevolucaoSave(fake.port, { values });
      if (prepared === null) throw new Error('prepared must not be null');
      const result = await criarSaidaComDevolucao(fake.port, {
        values,
        prepared,
        saidaOperacaoNome: 'Venda',
      });
      return { ...fake, result, prepared };
    }

    it('stubs ONLY the linked entrada of an audited channel; Amazon flagged, avulso untouched', async () => {
      const { docs, txWrites, result, prepared } = await trocar({
        opMl: OPERACAO_AUDITADA,
        opAmz: { ...OPERACAO_AUDITADA, nome: 'Retorno' },
      });
      expect(txWrites).toHaveLength(1);
      const porOrigem = new Map(
        prepared.entradas.map((e, i) => [e.originId, result.devolucoes[i]!] as const),
      );
      const ml = porOrigem.get('o1')!;
      const amz = porOrigem.get('o2')!;
      const avulsa = porOrigem.get(null)!;

      expect(ml.auditoria).toEqual({
        situacao: 'agendada',
        canal: CANAL_AUDITORIA_DEVOLUCAO.mercadoLivre,
        integracaoId: 'iMl',
        pedidoOrigemId: 'o1',
        entradaId: ml.id,
        devolucoesDaVenda: 1,
      });
      expect(docs.get(stubPath('o1', ml.id))).toEqual(
        incidenteAuditoriaDevolucaoInicial({
          canal: CANAL_AUDITORIA_DEVOLUCAO.mercadoLivre,
          entradaId: ml.id,
          integracaoId: 'iMl',
          agoraUs: NOW,
        }),
      );
      expect(amz.auditoria).toEqual({ situacao: 'amazonIndisponivel' });
      expect(avulsa.auditoria).toBeNull();
      // Exactly one incidente in the whole transaction: the ML stub.
      const incidentes = txWrites[0]!.filter((op) => op.path.includes('/incidentes/'));
      expect(incidentes.map((op) => op.path)).toEqual([stubPath('o1', ml.id)]);
    });

    it('decides per entrada from ITS operação: switch off on the ML one ⇒ no stub there', async () => {
      const { docs, txWrites, result } = await trocar({
        opMl: OPERACAO_DEVOLUCAO,
        opAmz: { ...OPERACAO_AUDITADA, nome: 'Retorno' },
      });
      expect(txWrites[0]!.some((op) => op.path.includes('/incidentes/'))).toBe(false);
      expect([...docs.keys()].some((k) => k.includes('/incidentes/'))).toBe(false);
      expect(result.devolucoes.map((d) => d.auditoria)).toContainEqual({
        situacao: 'amazonIndisponivel',
      });
      expect(result.devolucoes.filter((d) => d.auditoria?.situacao === 'agendada')).toEqual([]);
    });
  });
});
