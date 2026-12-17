import { describe, expect, it } from 'vitest';
import { ESTADO_NFE, pedidoMeta, pedidoSchema, type NfeDesvinculada } from '@delfrance/schemas';
import {
  DESVINCULO_COPIA_STRIP_KEYS,
  FRETE_IDENTIDADE_KEYS,
  buildPedidoDesvinculoSeed,
  registrarNfeDesvinculada,
} from './desvincular';
import { DUPLICAR_PEDIDO_STRIP_KEYS } from './duplicar';

const NOW_US = 1_765_000_000_000_000;

const original = {
  ehSaida: true,
  estado: 'pago',
  numero: 'VEN-000010',
  hasUserInteraction: true,
  itens: {
    p1: [
      {
        produtoUid: 'p1',
        quantidade: 3,
        precoDeVenda: 25,
        ensureUniqueId: 'sha-of-the-ml-order-line',
        timestamp: 777,
        dfeReferenciado: { chaveAcesso: '35260514200166000187550010000000071000000018', nItem: 2 },
      },
    ],
  },
  itensIds: ['p1'],
  clientePedidoOuterRef: 'documents/clientes/c1',
  operacaoPedidoOuterRef: 'documents/operacao/op1',
  integracaoPedidoOuterRef: 'documents/integracao/i1',
  vendedorPedidoOuterRef: 'documents/usuarios/seller',
  enderecoFiscalOuterRef: 'documents/endereco/e1',
  listaDePrecosOuterRef: 'documents/listaDePrecos/l1',
  valorCobrado: 120,
  descontoTotal: 5,
  infCpl: 'texto complementar',
  observacoesInternas: 'nota interna',
  entradasRelacionadas: ['x'],
  saidasRelacionadas: ['y'],
  chNFeReferenciadas: ['CH1'],
  chNFePagamentoAntecipado: ['CH2'],
  itensDevolvidos: { o0: {} },
  estoqueAplicado: { depositoId: 'd1', ehSaida: true },
  dataIndisponivelEstoque: 333,
  dataRemocaoEstoque: 444,
  lastMarketplaceUpdate: 222,
  disputaAbertaEm: 1,
  devolucaoAbertaEm: 2,
  bloqueiosLiberados: ['despacho'],
  nfesDesvinculadas: [{ chave: 'OUTRA' }],
  marketplace: { tipo: 'mercadoLivre', status: 'paid' },
  capturaComprador: { estado: 'capturado' },
  bloquearEmissaoNFe: false,
  foiImpresso: true,
  dtImpressao: 111,
  error: 'boom',
  dataFinalExpedicao: 999,
  ultimaModificacao: 555,
  timestamp: 666,
  freteInicial: {
    estado: 'postado',
    modalidade: '1',
    valorCobrado: 20,
    custoCalculado: 18,
    prazoDespacho: 123,
    integracaoFreteOuterRef: 'documents/int_frete/me1',
    externalId: 'ship-1',
    printLabelId: 'label-1',
    codRastreio: 'BR123',
    externalOptionId: 'opt',
    externalOptionData: { x: 1 },
    externalOptionIntegracao: 'melhorEnvios',
    externalOptionSelectionDate: 10,
  },
};

const seed = () =>
  buildPedidoDesvinculoSeed(structuredClone(original), {
    numero: 'VEN-000042',
    originalId: 'PED-1',
    agoraUs: NOW_US,
  });

describe('buildPedidoDesvinculoSeed', () => {
  it('sets the copy identity: new número, cancelado, emission blocked, link back', () => {
    const copia = seed();
    expect(copia.numero).toBe('VEN-000042');
    expect(copia.estado).toBe('cancelado');
    expect(copia.bloquearEmissaoNFe).toBe(true);
    expect(copia.nfeDesvinculadaDe).toBe('documents/pedidos/PED-1');
    expect(copia.timestamp).toBe(NOW_US);
    expect(copia.ultimaModificacao).toBe(NOW_US);
  });

  it('keeps the business content the moved note describes (and a devolução reads)', () => {
    const copia = seed();
    for (const key of [
      'ehSaida',
      'clientePedidoOuterRef',
      'operacaoPedidoOuterRef',
      'integracaoPedidoOuterRef',
      'vendedorPedidoOuterRef',
      'enderecoFiscalOuterRef',
      'listaDePrecosOuterRef',
      'valorCobrado',
      'descontoTotal',
      'infCpl',
      'observacoesInternas',
      'itensIds',
    ] as const) {
      expect(copia[key], key).toEqual(original[key]);
    }
    const linha = (copia.itens as Record<string, Array<Record<string, unknown>>>).p1![0]!;
    expect(linha.quantidade).toBe(3);
    expect(linha.precoDeVenda).toBe(25);
    expect(linha.timestamp).toBe(777);
    expect(linha.dfeReferenciado).toEqual(original.itens.p1[0]!.dfeReferenciado);
    // Near-miss: the marketplace line identity is the ONE key a line loses.
    expect(linha).not.toHaveProperty('ensureUniqueId');
  });

  it('strips every server-owned field and every other origin-only key', () => {
    const copia = seed();
    for (const key of [
      'estoqueAplicado',
      'dataIndisponivelEstoque',
      'dataRemocaoEstoque',
      'lastMarketplaceUpdate',
      'disputaAbertaEm',
      'devolucaoAbertaEm',
      'bloqueiosLiberados',
      'nfesDesvinculadas',
      'marketplace',
      'capturaComprador',
      'entradasRelacionadas',
      'saidasRelacionadas',
      'chNFeReferenciadas',
      'chNFePagamentoAntecipado',
      'itensDevolvidos',
      'foiImpresso',
      'dtImpressao',
      'error',
      'dataFinalExpedicao',
    ]) {
      expect(copia, key).not.toHaveProperty(key);
    }
  });

  it('the strip list is anchored on pedidoMeta.serverOwnedFields, not a hand copy', () => {
    for (const field of pedidoMeta.serverOwnedFields ?? []) {
      expect(DESVINCULO_COPIA_STRIP_KEYS).toContain(field);
    }
  });

  it('drops the freight IDENTITY but keeps its money, dates and integração', () => {
    const frete = seed().freteInicial as Record<string, unknown>;
    for (const key of FRETE_IDENTIDADE_KEYS) expect(frete, key).not.toHaveProperty(key);
    expect(frete.estado).toBe('cancelado');
    expect(frete.valorCobrado).toBe(20);
    expect(frete.custoCalculado).toBe(18);
    expect(frete.prazoDespacho).toBe(123);
    expect(frete.modalidade).toBe('1');
    expect(frete.integracaoFreteOuterRef).toBe('documents/int_frete/me1');
  });

  it('parses as a pedido whose freight Mercado Livre does not own', () => {
    const parsed = pedidoSchema.parse(seed());
    expect(parsed.freteInicial?.externalOptionIntegracao ?? null).toBeNull();
    expect(parsed.nfesDesvinculadas).toBeNull();
    expect(parsed.estoqueAplicado).toBeNull();
  });

  it('keeps a null freteInicial null (no freight block is invented)', () => {
    const copia = buildPedidoDesvinculoSeed(
      { ...structuredClone(original), freteInicial: null },
      { numero: 'VEN-000042', originalId: 'PED-1', agoraUs: NOW_US },
    );
    expect(copia.freteInicial).toBeNull();
  });

  it('does not mutate the original it was given', () => {
    const entrada = structuredClone(original);
    buildPedidoDesvinculoSeed(entrada, { numero: 'X', originalId: 'PED-1', agoraUs: NOW_US });
    expect(entrada).toEqual(original);
  });
});

describe('registrarNfeDesvinculada', () => {
  const entrada = (chave: string): NfeDesvinculada => ({
    pedidoOuterRef: `documents/pedidos/desvinc-${chave}`,
    nfeId: 's1',
    chave,
    numeracao: 7,
    serie: 1,
    estadoNfe: ESTADO_NFE.cancelada,
    em: NOW_US,
    usuarioOuterRef: 'documents/usuarios/u1',
  });

  it('starts a list from null and appends in order', () => {
    const um = registrarNfeDesvinculada(null, entrada('A'));
    expect(um.map((e) => e.chave)).toEqual(['A']);
    expect(registrarNfeDesvinculada(um, entrada('B')).map((e) => e.chave)).toEqual(['A', 'B']);
  });

  it('records a chave once: a retried move does not duplicate it', () => {
    const um = registrarNfeDesvinculada(null, entrada('A'));
    expect(registrarNfeDesvinculada(um, entrada('A'))).toHaveLength(1);
  });
});

describe('duplicar strips the Desvincular NF-e links too', () => {
  it.each(['nfeDesvinculadaDe', 'nfesDesvinculadas'])('%s', (key) => {
    expect(DUPLICAR_PEDIDO_STRIP_KEYS).toContain(key);
  });
});
