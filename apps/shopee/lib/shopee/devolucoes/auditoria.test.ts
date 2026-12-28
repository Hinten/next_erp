/**
 * The Shopee return-audit verdict (`auditoria.ts`) and its reader
 * (`leitorAuditoria.ts`). ⚠️ MOCK fixtures only: every order_sn, return_sn and
 * amount here is invented — none is a real store's.
 */
import { describe, expect, it, vi } from 'vitest';

import {
  SHOPEE_ERROR_KIND,
  SHOPEE_METRICA_CONTA,
  ShopeeApiError,
  ShopeeConfigError,
  ShopeeHttpError,
  ShopeeNetworkError,
  ShopeeReauthRequiredError,
  ShopeeSchemaError,
  shopeeEscrowDetailPayloadSchema,
  shopeeMetricSourceDetailPayloadSchema,
  shopeeOrderDetailPayloadSchema,
  shopeeReturnDetailBodySchema,
  type PedidoDeMetrica,
  type ShopeeEscrowDetail,
  type ShopeeReturnDetail,
} from '@delfrance/integrations-shopee';
import type { AlvoAuditoria } from '@delfrance/data/admin/auditoria-devolucao';
import {
  CANAL_AUDITORIA_DEVOLUCAO,
  ESCOPO_AUDITORIA_DEVOLUCAO,
  MOTIVO_AUDITORIA_INDISPONIVEL,
  PAGADOR_FRETE_DEVOLUCAO,
  SITUACAO_PREVIA_REPUTACAO,
  SITUACAO_PREVIA_TARIFAS,
  VEREDITO_REPUTACAO_DEVOLUCAO,
  VEREDITO_TARIFAS_DEVOLUCAO,
} from '@delfrance/schemas';

import { ShopeeContaNotConfiguredError } from '../core/shopee';
import { ShopeeSemCredencialError } from '../core/tokenStore';
import { SHOPEE_ORDER_STATUS } from '../pedidos/orderStatusMaps';
import { FakeDb, asDb } from '../testing/fakeDb';
import { STATUS_DEVOLUCAO_SHOPEE, STATUS_DEVOLUCAO_TERMINAIS } from './devolucaoMapping';
import {
  CODIGO_REPUTACAO_SHOPEE,
  CODIGO_TARIFA_SHOPEE,
  FALHA_LEITURA_AUDITORIA,
  FONTE_TARIFA_SHOPEE,
  JANELA_ASSENTAMENTO_DEVOLUCAO_DIAS,
  JANELA_METRICA_RECENTE_DIAS,
  METRICAS_AUDITADAS,
  RESPONSABILIDADE_FRETE_DEVOLUCAO,
  STATUS_DEVOLUCAO_DINHEIRO_FINAL,
  TAXAS_DA_VENDA_SHOPEE,
  ajusteEhDaDevolucao,
  montarResultadoAuditoriaShopee,
  responsabilidadeDefinida,
  type EntradaAuditoriaShopee,
  type FalhaLeituraAuditoria,
  type Leitura,
  type MetricaLida,
} from './auditoria';
import {
  MAX_PAGINAS_POR_METRICA,
  classificarFalhaAuditoria,
  criarCacheMetricasShopee,
  criarLeitorAuditoriaShopee,
  paginarMetrica,
  type ClienteAuditoriaShopee,
} from './leitorAuditoria';

const ORDER_SN = '261101TESTE0001';
const RETURN_SN = '2611010000000001';
const OUTRO_ORDER_SN = '261101TESTE0999';

/** 2026-12-01T00:00:00Z, µs. */
const AGORA_US = 1_796_083_200_000_000;
const DIA_US = 86_400_000_000;
/** A return created five days before "now", Shopee SECONDS. */
const CRIADA_RECENTE_S = (AGORA_US - 5 * DIA_US) / 1_000_000;
/** A return created two months before "now". */
const CRIADA_ANTIGA_S = (AGORA_US - 60 * DIA_US) / 1_000_000;
/** An ACCEPTED return last updated 20 days before "now" — past its settling window. */
const ASSENTADA_S = (AGORA_US - 20 * DIA_US) / 1_000_000;

const ok = <T>(valor: T): Leitura<T> => ({ ok: true, valor });
const falhou = <T>(falha: FalhaLeituraAuditoria): Leitura<T> => ({ ok: false, falha });

function escrow(income: Record<string, unknown> | null, extra: Record<string, unknown> = {}) {
  return shopeeEscrowDetailPayloadSchema.parse({
    order_sn: ORDER_SN,
    order_income: income,
    ...extra,
  });
}

function devolucao(extra: Record<string, unknown> = {}): ShopeeReturnDetail {
  return shopeeReturnDetailBodySchema.parse({
    return_sn: RETURN_SN,
    order_sn: ORDER_SN,
    // A SETTLED return by default — an open one keeps the fee half `pendente`.
    status: STATUS_DEVOLUCAO_SHOPEE.closed,
    update_time: CRIADA_RECENTE_S,
    create_time: CRIADA_RECENTE_S,
    shipping_fee_responsibility: RESPONSABILIDADE_FRETE_DEVOLUCAO.vendedor,
    ...extra,
  });
}

const metrica = (pedidos: PedidoDeMetrica[] = [], completa = true): Leitura<MetricaLida> =>
  ok({ pedidos, completa, linhasIlegiveis: 0, totalConhecido: true });

function metricasVazias(): EntradaAuditoriaShopee['metricas'] {
  return METRICAS_AUDITADAS.map((metricId) => ({ metricId, leitura: metrica() }));
}

/** A settled order whose return cost the seller nothing — every read fine. */
function entrada(over: Partial<EntradaAuditoriaShopee> = {}): EntradaAuditoriaShopee {
  return {
    orderSn: ORDER_SN,
    agoraUs: AGORA_US,
    escrow: ok(escrow({ reverse_shipping_fee: 0 })),
    statusPedido: ok(SHOPEE_ORDER_STATUS.completed),
    atualizacaoPedidoUs: null,
    devolucoes: [{ returnSn: RETURN_SN, detalhe: ok(devolucao()) }],
    metricas: metricasVazias(),
    ...over,
  };
}

const comEscrow = (income: Record<string, unknown> | null): Partial<EntradaAuditoriaShopee> => ({
  escrow: ok<ShopeeEscrowDetail>(escrow(income)),
});

/* ========================================================================== */
/*                                   tarifas                                  */
/* ========================================================================== */

describe('tarifas — o escrow do pedido de origem', () => {
  it('frete reverso LÍQUIDO da proteção do vendedor → cobradas, em centavos inteiros', () => {
    const r = montarResultadoAuditoriaShopee(
      entrada(
        comEscrow({ reverse_shipping_fee: -30.5, rsf_seller_protection_fee_claim_amount: 10.25 }),
      ),
    );
    expect(r.tarifas.veredito).toBe(VEREDITO_TARIFAS_DEVOLUCAO.cobradas);
    expect(r.tarifas.itens).toEqual([
      {
        codigo: CODIGO_TARIFA_SHOPEE.freteReverso,
        // A Portuguese label now (it was `null`): the operator reads these rows.
        descricao: 'Frete reverso da devolução (líquido da cobertura da proteção do vendedor)',
        valorCentavos: 2025,
        fonte: FONTE_TARIFA_SHOPEE.escrow,
      },
    ]);
    expect(r.tarifas.motivo).toBeNull();
    expect(r.motivoIndisponivel).toBeNull();
    expect(r.referencias).toEqual({ claimIds: [], returnSns: [RETURN_SN], orderIds: [ORDER_SN] });
    // Shopee answers per order: never "only the returned items".
    expect(r.escopo).toBe(ESCOPO_AUDITORIA_DEVOLUCAO.venda);
  });

  it('`Seller` NÃO decide sozinho: a proteção cobriu o frete inteiro → nenhuma', () => {
    // Responsibility is decided BEFORE Easy Return coverage — the escrow is the evidence.
    const r = montarResultadoAuditoriaShopee(
      entrada(comEscrow({ reverse_shipping_fee: 18, rsf_seller_protection_fee_claim_amount: 18 })),
    );
    expect(r.tarifas.veredito).toBe(VEREDITO_TARIFAS_DEVOLUCAO.nenhuma);
    expect(r.tarifas.itens).toEqual([]);
  });

  it('o frete de retorno ao vendedor entra como item próprio', () => {
    const r = montarResultadoAuditoriaShopee(
      entrada(comEscrow({ reverse_shipping_fee: 0, final_return_to_seller_shipping_fee: -12.9 })),
    );
    expect(r.tarifas.veredito).toBe(VEREDITO_TARIFAS_DEVOLUCAO.cobradas);
    expect(r.tarifas.itens.map((i) => [i.codigo, i.valorCentavos])).toEqual([
      [CODIGO_TARIFA_SHOPEE.freteRetornoAoVendedor, 1290],
    ]);
  });

  it('QUASE-FALHA: um ajuste de devolução conta, um ajuste NÃO relacionado não', () => {
    const r = montarResultadoAuditoriaShopee(
      entrada(
        comEscrow({
          reverse_shipping_fee: 0,
          order_adjustment: [
            { amount: -4.5, adjustment_reason: 'Return Handling Fee deduction' },
            { amount: -3, adjustment_reason: 'Shipping Fee Adjustment' },
          ],
        }),
      ),
    );
    expect(r.tarifas.veredito).toBe(VEREDITO_TARIFAS_DEVOLUCAO.cobradas);
    // `descricao` keeps Shopee's raw label; the unrelated row is not here.
    expect(r.tarifas.itens).toEqual([
      {
        codigo: CODIGO_TARIFA_SHOPEE.ajuste,
        descricao: 'Return Handling Fee deduction',
        valorCentavos: 450,
        fonte: 'escrow',
      },
    ]);
  });

  it('QUASE-FALHA: SÓ um ajuste não relacionado → nenhuma (não `cobradas`)', () => {
    const r = montarResultadoAuditoriaShopee(
      entrada(
        comEscrow({
          reverse_shipping_fee: 0,
          order_adjustment: [{ amount: -3, adjustment_reason: 'Shipping Fee Adjustment' }],
        }),
      ),
    );
    expect(r.tarifas.veredito).toBe(VEREDITO_TARIFAS_DEVOLUCAO.nenhuma);
    expect(r.tarifas.itens).toEqual([]);
  });

  it('um ajuste de devolução POSITIVO é estorno, não cobrança', () => {
    const r = montarResultadoAuditoriaShopee(
      entrada(
        comEscrow({
          reverse_shipping_fee: 0,
          order_adjustment: [{ amount: 7.2, adjustment_reason: 'Return Refund deduction' }],
        }),
      ),
    );
    expect(r.tarifas.veredito).toBe(VEREDITO_TARIFAS_DEVOLUCAO.nenhuma);
    expect(r.tarifas.estornadas.map((i) => i.valorCentavos)).toEqual([720]);
  });

  /** A settled full return whose refund came ONLY as an adjustment. */
  const reembolsoPorAjuste = (motivo = 'Return Refund deduction', over = {}) =>
    montarResultadoAuditoriaShopee(
      entradaReal(
        incomeLiquidadoReal({
          escrow_amount: 38.25,
          order_adjustment: [{ amount: -40, adjustment_reason: motivo }],
          total_adjustment_amount: -40,
          seller_return_refund: 0,
          ...over,
        }),
        devolucaoReal(),
      ),
    ).tarifas;

  it('o reembolso lançado como AJUSTE não é cobrança: o veredito lista só as taxas mantidas', () => {
    const t = reembolsoPorAjuste('  return  REFUND deduction ');
    expect(t.veredito).toBe(VEREDITO_TARIFAS_DEVOLUCAO.cobradas);
    // 1.30 + 0.45, exactly the negative escrow: no residual either.
    expect(t.itens.map((i) => [i.fonte, i.valorCentavos])).toEqual([
      [FONTE_TARIFA_SHOPEE.vendaNaoEstornada, 130],
      [FONTE_TARIFA_SHOPEE.vendaNaoEstornada, 45],
    ]);
    expect(t.estornadas).toEqual([]);
  });

  it('QUASE-FALHA: "Return Handling Fee deduction" segue cobrança', () => {
    const t = reembolsoPorAjuste('Return Handling Fee deduction', { seller_return_refund: -40 });
    expect(t.itens.map((i) => [i.codigo, i.valorCentavos])).toContainEqual([
      CODIGO_TARIFA_SHOPEE.ajuste,
      4000,
    ]);
  });

  const ajustes = (...valores: number[]) => ({
    order_adjustment: valores.map((amount) => ({
      amount,
      adjustment_reason: 'Return Refund deduction',
    })),
    total_adjustment_amount: valores.reduce((a, b) => a + b, 0),
  });

  it.each([[[-50, 10]], [[-40, 40, -40]]])(
    'reembolso CORRIGIDO %j: vale o saldo, sem cobrança nem estorno inventados',
    (valores) => {
      const t = reembolsoPorAjuste(undefined, ajustes(...valores));
      expect(t.itens.map((i) => i.valorCentavos)).toEqual([130, 45]);
      expect(t.estornadas).toEqual([]);
    },
  );

  it.each([
    ['ajuste', { ...ajustes(-40, 40), seller_return_refund: 0 }, []],
    ['campo próprio', { ...ajustes(40), seller_return_refund: -40 }, [4000]],
  ])('reembolso DESFEITO (%s): a venda vale, as taxas são dela', (_nome, income, estornadas) => {
    const t = montarResultadoAuditoriaShopee(
      entradaReal(
        { ...incomeEmAndamentoReal(), ...income },
        devolucaoReal({ status: STATUS_DEVOLUCAO_SHOPEE.closed }),
      ),
    ).tarifas;
    expect(t.veredito).toBe(VEREDITO_TARIFAS_DEVOLUCAO.nenhuma);
    expect(t.itens).toEqual([]);
    expect(t.estornadas.map((i) => i.valorCentavos)).toEqual(estornadas);
  });

  it.each([
    ['ajuste', { ...ajustes(-5), escrow_amount_after_adjustment: 22.25 }],
    ['campo próprio', { seller_return_refund: -5, escrow_amount_after_adjustment: 22.25 }],
  ])('reembolso REDUZIDO (%s): as taxas seguem da venda, e não afirma `nenhuma`', (_n, income) => {
    const t = montarResultadoAuditoriaShopee(
      entradaReal(
        { ...incomeEmAndamentoReal(), ...income },
        devolucaoReal({ is_refund_amount_adjusted: true, refund_amount: 5 }),
      ),
    ).tarifas;
    expect(t.itens).toEqual([]);
    expect(t.veredito).toBe(VEREDITO_TARIFAS_DEVOLUCAO.desconhecido);
  });

  it('uma devolução CANCELADA de valor reduzido não esconde as taxas da que está viva', () => {
    const cancelada = devolucaoReal({
      status: STATUS_DEVOLUCAO_SHOPEE.cancelled,
      is_refund_amount_adjusted: true,
    });
    const t = montarResultadoAuditoriaShopee({
      ...entradaReal(incomeLiquidadoReal()),
      devolucoes: [
        { returnSn: '2611010000000003', detalhe: ok(cancelada) },
        { returnSn: RETURN_SN, detalhe: ok(devolucaoReal()) },
      ],
    }).tarifas;
    expect(t.itens.map((i) => [i.fonte, i.valorCentavos])).toEqual([
      [FONTE_TARIFA_SHOPEE.vendaNaoEstornada, 130],
      [FONTE_TARIFA_SHOPEE.vendaNaoEstornada, 45],
    ]);
  });

  it.each([
    ['maior que a venda', ajustes(-43), [130, 45, 300]],
    ['QUASE-FALHA: igual à venda', ajustes(-40), [130, 45]],
  ])('sem after_adjustment, um reembolso por ajuste %s', (_nome, income, valores) => {
    const t = reembolsoPorAjuste(undefined, { ...income, escrow_amount_after_adjustment: null });
    expect(t.itens.map((i) => i.valorCentavos)).toEqual(valores);
  });

  it('o reembolso por ajuste não explica um repasse mais negativo que as taxas', () => {
    const t = reembolsoPorAjuste(undefined, { escrow_amount_after_adjustment: -4.75 });
    expect(t.itens.map((i) => [i.codigo, i.valorCentavos])).toContainEqual([
      CODIGO_TARIFA_SHOPEE.escrowNegativoNaoExplicado,
      300,
    ]);
  });

  it('escrow não final (pedido ainda não COMPLETED/CANCELLED) → pendente, com o que já achou', () => {
    const r = montarResultadoAuditoriaShopee(
      entrada({
        ...comEscrow({ reverse_shipping_fee: -9 }),
        statusPedido: ok(SHOPEE_ORDER_STATUS.toReturn),
      }),
    );
    expect(r.tarifas.veredito).toBe(VEREDITO_TARIFAS_DEVOLUCAO.pendente);
    expect(r.tarifas.itens.map((i) => i.valorCentavos)).toEqual([900]);
    expect(r.tarifas.motivo).toBeNull();
  });

  it('o pedido sumiu do get_order_detail → pendente, nunca nenhuma', () => {
    const r = montarResultadoAuditoriaShopee(entrada({ statusPedido: ok(null) }));
    expect(r.tarifas.veredito).toBe(VEREDITO_TARIFAS_DEVOLUCAO.pendente);
  });

  it('responsabilidade `Pending` → pendente mesmo com o pedido COMPLETED', () => {
    const r = montarResultadoAuditoriaShopee(
      entrada({
        devolucoes: [
          {
            returnSn: RETURN_SN,
            detalhe: ok(
              devolucao({ shipping_fee_responsibility: RESPONSABILIDADE_FRETE_DEVOLUCAO.pendente }),
            ),
          },
        ],
      }),
    );
    expect(r.tarifas.veredito).toBe(VEREDITO_TARIFAS_DEVOLUCAO.pendente);
  });

  it('um token de responsabilidade DESCONHECIDO também segura em pendente (falha fechada)', () => {
    const r = montarResultadoAuditoriaShopee(
      entrada({
        devolucoes: [
          { returnSn: RETURN_SN, detalhe: ok(devolucao({ shipping_fee_responsibility: 'Buyer' })) },
        ],
      }),
    );
    expect(r.tarifas.veredito).toBe(VEREDITO_TARIFAS_DEVOLUCAO.pendente);
  });

  // ⚠️ This used to iterate the IMPORTER's open set (everything but
  // CLOSED/CANCELLED), which put ACCEPTED here — a doc assumption the real BR
  // captures refuted: a settled return stays ACCEPTED. The audit's own set is
  // STATUS_DEVOLUCAO_DINHEIRO_FINAL.
  it.each(
    Object.values(STATUS_DEVOLUCAO_SHOPEE).filter((st) => !STATUS_DEVOLUCAO_DINHEIRO_FINAL.has(st)),
  )(
    'QUASE-FALHA: devolução ABERTA (%s) com o pedido COMPLETED e escrow limpo → pendente, nunca nenhuma',
    (status) => {
      // Escrow released first, return charges post after it as adjustments.
      const r = montarResultadoAuditoriaShopee(
        entrada({ devolucoes: [{ returnSn: RETURN_SN, detalhe: ok(devolucao({ status })) }] }),
      );
      expect(r.tarifas.veredito).toBe(VEREDITO_TARIFAS_DEVOLUCAO.pendente);
    },
  );

  it('QUASE-FALHA: devolução aberta com frete já cobrado → pendente (não `cobradas`, que encerraria)', () => {
    const r = montarResultadoAuditoriaShopee(
      entrada({
        ...comEscrow({ reverse_shipping_fee: -9 }),
        devolucoes: [
          {
            returnSn: RETURN_SN,
            detalhe: ok(devolucao({ status: STATUS_DEVOLUCAO_SHOPEE.processing })),
          },
        ],
      }),
    );
    expect(r.tarifas.veredito).toBe(VEREDITO_TARIFAS_DEVOLUCAO.pendente);
    expect(r.tarifas.itens.map((i) => i.valorCentavos)).toEqual([900]);
  });

  it('um status de devolução DESCONHECIDO (ou grafia diferente) é aberto → pendente (falha fechada)', () => {
    for (const status of ['REFUNDED', 'Closed', ' CLOSED', 'Accepted']) {
      const r = montarResultadoAuditoriaShopee(
        entrada({ devolucoes: [{ returnSn: RETURN_SN, detalhe: ok(devolucao({ status })) }] }),
      );
      expect(r.tarifas.veredito).toBe(VEREDITO_TARIFAS_DEVOLUCAO.pendente);
    }
  });

  it('uma devolução encerrada e OUTRA aberta → pendente', () => {
    const r = montarResultadoAuditoriaShopee(
      entrada({
        devolucoes: [
          { returnSn: RETURN_SN, detalhe: ok(devolucao()) },
          {
            returnSn: '2611010000000002',
            detalhe: ok(
              devolucao({ return_sn: '2611010000000002', status: STATUS_DEVOLUCAO_SHOPEE.judging }),
            ),
          },
        ],
      }),
    );
    expect(r.tarifas.veredito).toBe(VEREDITO_TARIFAS_DEVOLUCAO.pendente);
  });

  it.each([STATUS_DEVOLUCAO_SHOPEE.closed, STATUS_DEVOLUCAO_SHOPEE.cancelled])(
    'IGUAL: devolução %s (dinheiro final) com escrow limpo e reembolso 0 → nenhuma',
    (status) => {
      const r = montarResultadoAuditoriaShopee(
        entrada({ devolucoes: [{ returnSn: RETURN_SN, detalhe: ok(devolucao({ status })) }] }),
      );
      expect(r.tarifas.veredito).toBe(VEREDITO_TARIFAS_DEVOLUCAO.nenhuma);
    },
  );

  // ⚠️ This used to share the it.each above with the base fixture, which
  // carries no `seller_return_refund` and no partial flag — i.e. it pinned
  // `nenhuma` on MISSING evidence (review of the real-capture fixes). An
  // ACCEPTED return now concludes `nenhuma` only when the refund is in the
  // escrow, the flag says full, and the settling window has passed.
  it('IGUAL: devolução ACCEPTED assentada, reembolso no escrow, total, escrow limpo → nenhuma', () => {
    const r = montarResultadoAuditoriaShopee(
      entrada({
        ...comEscrow({ reverse_shipping_fee: 0, seller_return_refund: -40, escrow_amount: 0 }),
        devolucoes: [
          {
            returnSn: RETURN_SN,
            detalhe: ok(
              devolucao({
                status: STATUS_DEVOLUCAO_SHOPEE.accepted,
                update_time: ASSENTADA_S,
                refund_amount: 40,
                is_partial_quantity_return: false,
              }),
            ),
          },
        ],
      }),
    );
    expect(r.tarifas.veredito).toBe(VEREDITO_TARIFAS_DEVOLUCAO.nenhuma);
  });

  it('NENHUM return_sn conhecido → pendente, nunca nenhuma (nem `cobradas`)', () => {
    expect(montarResultadoAuditoriaShopee(entrada({ devolucoes: [] })).tarifas.veredito).toBe(
      VEREDITO_TARIFAS_DEVOLUCAO.pendente,
    );
    const comFrete = montarResultadoAuditoriaShopee(
      entrada({ ...comEscrow({ reverse_shipping_fee: -9 }), devolucoes: [] }),
    );
    expect(comFrete.tarifas.veredito).toBe(VEREDITO_TARIFAS_DEVOLUCAO.pendente);
    expect(comFrete.tarifas.itens.map((i) => i.valorCentavos)).toEqual([900]);
  });

  it('a Shopee NÃO mandou o campo de frete reverso → desconhecido sem motivo, nunca nenhuma', () => {
    const r = montarResultadoAuditoriaShopee(entrada(comEscrow({})));
    expect(r.tarifas.veredito).toBe(VEREDITO_TARIFAS_DEVOLUCAO.desconhecido);
    expect(r.tarifas.motivo).toBeNull();
  });

  it('lista de ajustes ilegível com total ≠ 0 → desconhecido (um ajuste não classificável)', () => {
    const r = montarResultadoAuditoriaShopee(
      entrada(
        comEscrow({ reverse_shipping_fee: 0, order_adjustment: 'x', total_adjustment_amount: -2 }),
      ),
    );
    expect(r.tarifas.veredito).toBe(VEREDITO_TARIFAS_DEVOLUCAO.desconhecido);
  });

  it('um ajuste sem motivo legível → desconhecido', () => {
    const r = montarResultadoAuditoriaShopee(
      entrada(
        comEscrow({
          reverse_shipping_fee: 0,
          order_adjustment: [{ amount: -1, adjustment_reason: null }],
        }),
      ),
    );
    expect(r.tarifas.veredito).toBe(VEREDITO_TARIFAS_DEVOLUCAO.desconhecido);
  });

  it('um corpo sem `order_income` → desconhecido + erro-do-canal (re-conferido)', () => {
    const r = montarResultadoAuditoriaShopee(entrada(comEscrow(null)));
    expect(r.tarifas.veredito).toBe(VEREDITO_TARIFAS_DEVOLUCAO.desconhecido);
    expect(r.tarifas.motivo).toBe(MOTIVO_AUDITORIA_INDISPONIVEL.erroDoCanal);
  });

  it.each([
    [FALHA_LEITURA_AUDITORIA.permissao, MOTIVO_AUDITORIA_INDISPONIVEL.semPermissaoFaturamento],
    [FALHA_LEITURA_AUDITORIA.canal, MOTIVO_AUDITORIA_INDISPONIVEL.erroDoCanal],
  ])('escrow falhou por %s → desconhecido + %s, NUNCA nenhuma', (falha, motivo) => {
    const r = montarResultadoAuditoriaShopee(entrada({ escrow: falhou(falha) }));
    expect(r.tarifas.veredito).toBe(VEREDITO_TARIFAS_DEVOLUCAO.desconhecido);
    expect(r.tarifas.motivo).toBe(motivo);
  });

  it.each([
    [
      'o status do pedido',
      (f: FalhaLeituraAuditoria) => ({ statusPedido: falhou<string | null>(f) }),
    ],
    [
      'o detalhe da devolução',
      (f: FalhaLeituraAuditoria) => ({
        devolucoes: [{ returnSn: RETURN_SN, detalhe: falhou<ShopeeReturnDetail>(f) }],
      }),
    ],
  ])('%s falhou → desconhecido com motivo, mesmo com o escrow limpo', (_nome, sobre) => {
    const r = montarResultadoAuditoriaShopee(entrada(sobre(FALHA_LEITURA_AUDITORIA.canal)));
    expect(r.tarifas.veredito).toBe(VEREDITO_TARIFAS_DEVOLUCAO.desconhecido);
    expect(r.tarifas.motivo).toBe(MOTIVO_AUDITORIA_INDISPONIVEL.erroDoCanal);
  });
});

describe('ajusteEhDaDevolucao — o escopo da dobra', () => {
  it.each([
    'Return Handling Fee deduction',
    '  return  handling fee DEDUCTION ',
    'Return Refund deduction',
    'Returned parcel fee',
  ])('IGUAL: %j é da devolução', (motivo) => {
    expect(ajusteEhDaDevolucao(motivo)).toBe(true);
  });

  it.each([
    'Shipping Fee Adjustment',
    'Seller Campaign Fee deduction',
    'Returnable packaging credit',
    '',
    '   ',
  ])('DISTINTO: %j não é', (motivo) => {
    expect(ajusteEhDaDevolucao(motivo)).toBe(false);
  });
});

/* ========================================================================== */
/*          tarifas — a FORMA real do fio BR (valores inventados)             */
/* ========================================================================== */

/**
 * A SETTLED full return, shaped like the real BR `order_income` (2026-12
 * captures) — every amount INVENTED. What the shape shows: the sale fees
 * Shopee gave back read 0, the return fields read 0, there is NO
 * `order_adjustment` key, `seller_return_refund` is minus the price, and the
 * escrow is NEGATIVE by exactly the two fees Shopee kept.
 */
function incomeLiquidadoReal(over: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    escrow_amount: -1.75,
    escrow_amount_after_adjustment: -1.75,
    buyer_total_amount: 38.4,
    original_price: 0,
    order_original_price: 40,
    commission_fee: 0,
    service_fee: 0,
    seller_transaction_fee: 0,
    credit_card_transaction_fee: 0,
    buyer_transaction_fee: 0,
    net_commission_fee: 0,
    net_service_fee: 0,
    net_commission_fee_info_list: [{ fee_amount: 0, rule_display_name: '', rule_id: 1 }],
    ads_escrow_top_up_fee_or_technical_support_fee: 1.3,
    shipping_seller_protection_fee_amount: 0.45,
    delivery_seller_protection_fee_premium_amount: 0,
    lff_seller_protection_fee_amount: 0,
    fsf_seller_protection_fee_claim_amount: 0,
    seller_order_processing_fee: 0,
    campaign_fee: 0,
    order_ams_commission_fee: 0,
    fbs_fee: 0,
    sspl_fee: 0,
    overseas_return_service_fee: 0,
    reverse_shipping_fee: 0,
    rsf_seller_protection_fee_claim_amount: 0,
    final_return_to_seller_shipping_fee: 0,
    return_handling_fee: 0,
    total_adjustment_amount: 0,
    seller_return_refund: -40,
    drc_adjustable_refund: 38.4,
    seller_product_rebate: { amount: 0, commission_fee_offset: 0, service_fee_offset: 0 },
    ...over,
  };
}

/** The in-progress twin: the sale fees are all still there, the escrow positive. */
function incomeEmAndamentoReal(): Record<string, unknown> {
  return incomeLiquidadoReal({
    escrow_amount: 27.25,
    escrow_amount_after_adjustment: 27.25,
    commission_fee: 6.1,
    service_fee: 5.2,
    net_commission_fee: 1.1,
    net_service_fee: 2.6,
    ads_escrow_top_up_fee_or_technical_support_fee: 1,
    seller_return_refund: 0,
    drc_adjustable_refund: 0,
  });
}

const COMPRADOR_SENTINELA = 'comprador-sentinela-inventado';

/** The escrow ENVELOPE's top level carries buyer data — the audit must never echo it. */
function escrowReal(income: Record<string, unknown>) {
  return escrow(income, {
    return_order_sn_list: [RETURN_SN],
    buyer_user_name: COMPRADOR_SENTINELA,
    buyer_payment_info: { buyer_payment_method: 'METODO-SENTINELA', buyer_total_amount: 98.76 },
  });
}

/** A return detail shaped like the real BR one (tokens verbatim, values invented). */
function devolucaoReal(extra: Record<string, unknown> = {}): ShopeeReturnDetail {
  return devolucao({
    status: STATUS_DEVOLUCAO_SHOPEE.accepted,
    // Settled weeks ago, like the real captures — past the settling window.
    update_time: ASSENTADA_S,
    create_time: ASSENTADA_S,
    shipping_fee_responsibility: 'SHOPEE',
    shipping_fee_responsibility_reason: 'SHIPPING_FEE_RESPONSIBILITY_REASON_1',
    is_partial_quantity_return: false,
    is_refund_amount_adjusted: false,
    return_refund_type: 'RRAOC',
    reason: 'ITEM_NOT_FIT',
    refund_amount: 38.4,
    amount_before_discount: 40,
    seller_compensation: {
      seller_compensation_status: '',
      seller_compensation_due_date: null,
      compensation_amount: 0,
      compensation_amount_list: [],
    },
    ...extra,
  });
}

function entradaReal(
  income: Record<string, unknown>,
  detalhe: ShopeeReturnDetail = devolucaoReal(),
  statusPedido: string = SHOPEE_ORDER_STATUS.completed,
): EntradaAuditoriaShopee {
  return entrada({
    escrow: ok<ShopeeEscrowDetail>(escrowReal(income)),
    statusPedido: ok(statusPedido),
    devolucoes: [{ returnSn: RETURN_SN, detalhe: ok(detalhe) }],
  });
}

describe('tarifas — devolução LIQUIDADA com a forma real do fio BR', () => {
  it('ACCEPTED + SHOPEE + escrow negativo → cobradas: as DUAS taxas que a Shopee reteve, (b)', () => {
    const r = montarResultadoAuditoriaShopee(entradaReal(incomeLiquidadoReal()));
    expect(r.tarifas.veredito).toBe(VEREDITO_TARIFAS_DEVOLUCAO.cobradas);
    expect(r.tarifas.itens).toEqual([
      {
        codigo: 'ads_escrow_top_up_fee_or_technical_support_fee',
        descricao: 'Taxa de suporte técnico / recarga de anúncios',
        valorCentavos: 130,
        fonte: FONTE_TARIFA_SHOPEE.vendaNaoEstornada,
      },
      {
        codigo: 'shipping_seller_protection_fee_amount',
        descricao: 'Taxa de proteção do frete',
        valorCentavos: 45,
        fonte: FONTE_TARIFA_SHOPEE.vendaNaoEstornada,
      },
    ]);
    // Σ itens explains the negative escrow exactly — no residual item.
    expect(r.tarifas.itens.reduce((a, i) => a + i.valorCentavos, 0)).toBe(175);
    expect(r.tarifas.estornadas).toEqual([]);
    expect(r.tarifas.motivo).toBeNull();
  });

  it('QUASE-FALHA: a MESMA forma, devolução em andamento (TO_RETURN/PROCESSING) → pendente SEM (b)', () => {
    const r = montarResultadoAuditoriaShopee(
      entradaReal(
        incomeEmAndamentoReal(),
        devolucaoReal({ status: STATUS_DEVOLUCAO_SHOPEE.processing }),
        SHOPEE_ORDER_STATUS.toReturn,
      ),
    );
    expect(r.tarifas.veredito).toBe(VEREDITO_TARIFAS_DEVOLUCAO.pendente);
    // The sale fees are still there, but they are not the return's yet.
    expect(r.tarifas.itens).toEqual([]);
  });

  // ⚠️ This used to expect `nenhuma` with NO item over a NEGATIVE escrow: the
  // cross-check ran only on a full return, so a partial one hid the debt
  // (review of the real-capture fixes). (b) stays omitted on a partial return;
  // the negative escrow surfaces as the unexplained residual, never as (b).
  it('dinheiro final mas devolução PARCIAL com escrow NEGATIVO → (b) omitido, o saldo vira residual', () => {
    const r = montarResultadoAuditoriaShopee(
      entradaReal(incomeLiquidadoReal(), devolucaoReal({ is_partial_quantity_return: true })),
    );
    expect(r.tarifas.veredito).toBe(VEREDITO_TARIFAS_DEVOLUCAO.cobradas);
    expect(r.tarifas.itens.map((i) => [i.codigo, i.valorCentavos, i.fonte])).toEqual([
      [CODIGO_TARIFA_SHOPEE.escrowNegativoNaoExplicado, 175, FONTE_TARIFA_SHOPEE.escrow],
    ]);
  });

  it('QUASE-FALHA: devolução PARCIAL com escrow NÃO negativo → (b) omitido, nada → nenhuma', () => {
    const r = montarResultadoAuditoriaShopee(
      entradaReal(
        incomeLiquidadoReal({ escrow_amount: 12.5, escrow_amount_after_adjustment: 12.5 }),
        devolucaoReal({ is_partial_quantity_return: true }),
      ),
    );
    expect(r.tarifas.veredito).toBe(VEREDITO_TARIFAS_DEVOLUCAO.nenhuma);
    expect(r.tarifas.itens).toEqual([]);
  });

  it('parcial com uma cobrança da DEVOLUÇÃO → cobradas só com (a)', () => {
    const r = montarResultadoAuditoriaShopee(
      entradaReal(
        incomeLiquidadoReal({ return_handling_fee: 2.5 }),
        devolucaoReal({ is_partial_quantity_return: true }),
      ),
    );
    expect(r.tarifas.veredito).toBe(VEREDITO_TARIFAS_DEVOLUCAO.cobradas);
    expect(r.tarifas.itens.map((i) => [i.codigo, i.valorCentavos, i.fonte])).toEqual([
      [CODIGO_TARIFA_SHOPEE.manuseioDevolucao, 250, FONTE_TARIFA_SHOPEE.escrow],
    ]);
  });

  it('flag de parcial AUSENTE num reembolso → desconhecido, nunca nenhuma (e (b) não é chutado)', () => {
    const r = montarResultadoAuditoriaShopee(
      entradaReal(
        incomeLiquidadoReal({ escrow_amount: 0, escrow_amount_after_adjustment: 0 }),
        devolucaoReal({ is_partial_quantity_return: null }),
      ),
    );
    expect(r.tarifas.veredito).toBe(VEREDITO_TARIFAS_DEVOLUCAO.desconhecido);
    expect(r.tarifas.itens).toEqual([]);
  });

  it('flag de parcial AUSENTE com escrow NEGATIVO → o saldo vira residual (nunca escondido), sem (b)', () => {
    const r = montarResultadoAuditoriaShopee(
      entradaReal(incomeLiquidadoReal(), devolucaoReal({ is_partial_quantity_return: null })),
    );
    expect(r.tarifas.veredito).toBe(VEREDITO_TARIFAS_DEVOLUCAO.cobradas);
    expect(r.tarifas.itens.map((i) => [i.codigo, i.valorCentavos])).toEqual([
      [CODIGO_TARIFA_SHOPEE.escrowNegativoNaoExplicado, 175],
    ]);
  });

  it.each([
    ['ausente', { seller_return_refund: null }],
    ['zero (o reembolso ainda não chegou ao escrow)', { seller_return_refund: 0 }],
  ])(
    'ACCEPTED com refund_amount > 0 e seller_return_refund %s → pendente, nunca nenhuma',
    (_rotulo, over) => {
      const r = montarResultadoAuditoriaShopee(entradaReal(incomeLiquidadoReal(over)));
      expect(r.tarifas.veredito).toBe(VEREDITO_TARIFAS_DEVOLUCAO.pendente);
      // (b) waits with the rest of the half.
      expect(r.tarifas.itens).toEqual([]);
    },
  );

  it('ACCEPTED sem refund_amount (ausente) e sem reembolso no escrow → pendente (nada prova que não haverá)', () => {
    const r = montarResultadoAuditoriaShopee(
      entradaReal(
        incomeLiquidadoReal({
          seller_return_refund: 0,
          escrow_amount: 0,
          escrow_amount_after_adjustment: 0,
        }),
        devolucaoReal({ refund_amount: null }),
      ),
    );
    expect(r.tarifas.veredito).toBe(VEREDITO_TARIFAS_DEVOLUCAO.pendente);
  });

  it('QUASE-FALHA: ACCEPTED com refund_amount 0 e nada no escrow → conclui (nenhum reembolso prometido)', () => {
    const r = montarResultadoAuditoriaShopee(
      entradaReal(
        incomeLiquidadoReal({
          seller_return_refund: 0,
          escrow_amount: 0,
          escrow_amount_after_adjustment: 0,
        }),
        devolucaoReal({ refund_amount: 0 }),
      ),
    );
    expect(r.tarifas.veredito).toBe(VEREDITO_TARIFAS_DEVOLUCAO.nenhuma);
  });

  it('QUASE-FALHA: CANCELADA com refund_amount > 0 e reembolso 0 no escrow → nenhuma (não espera reembolso)', () => {
    const r = montarResultadoAuditoriaShopee(
      entradaReal(
        incomeLiquidadoReal({
          seller_return_refund: 0,
          escrow_amount: 0,
          escrow_amount_after_adjustment: 0,
        }),
        devolucaoReal({ status: STATUS_DEVOLUCAO_SHOPEE.cancelled, refund_amount: 38.4 }),
      ),
    );
    expect(r.tarifas.veredito).toBe(VEREDITO_TARIFAS_DEVOLUCAO.nenhuma);
  });

  it('ACCEPTED ainda DENTRO da janela de assentamento → pendente, mesmo liquidada', () => {
    const recente = (AGORA_US - (JANELA_ASSENTAMENTO_DEVOLUCAO_DIAS - 1) * DIA_US) / 1_000_000;
    const r = montarResultadoAuditoriaShopee(
      entradaReal(incomeLiquidadoReal(), devolucaoReal({ update_time: recente })),
    );
    expect(r.tarifas.veredito).toBe(VEREDITO_TARIFAS_DEVOLUCAO.pendente);
    expect(r.tarifas.itens).toEqual([]);
  });

  it('QUASE-FALHA: ACCEPTED um dia ALÉM da janela de assentamento → conclui (cobradas)', () => {
    const passada = (AGORA_US - (JANELA_ASSENTAMENTO_DEVOLUCAO_DIAS + 1) * DIA_US) / 1_000_000;
    const r = montarResultadoAuditoriaShopee(
      entradaReal(incomeLiquidadoReal(), devolucaoReal({ update_time: passada })),
    );
    expect(r.tarifas.veredito).toBe(VEREDITO_TARIFAS_DEVOLUCAO.cobradas);
  });

  it('ACCEPTED sem relógio utilizável (update_time e create_time zerados) → pendente (falha fechada)', () => {
    const r = montarResultadoAuditoriaShopee(
      entradaReal(incomeLiquidadoReal(), devolucaoReal({ update_time: 0, create_time: 0 })),
    );
    expect(r.tarifas.veredito).toBe(VEREDITO_TARIFAS_DEVOLUCAO.pendente);
  });

  it('QUASE-FALHA: CLOSED recente NÃO espera a janela (só ACCEPTED espera) → conclui', () => {
    const r = montarResultadoAuditoriaShopee(
      entradaReal(
        incomeLiquidadoReal(),
        devolucaoReal({ status: STATUS_DEVOLUCAO_SHOPEE.closed, update_time: CRIADA_RECENTE_S }),
      ),
    );
    expect(r.tarifas.veredito).toBe(VEREDITO_TARIFAS_DEVOLUCAO.cobradas);
  });

  it('sem escrow_amount_after_adjustment: compara com escrow_amount SEM os ajustes (alheio não abate)', () => {
    // escrow_amount excludes every adjustment: −1.75 is explained by the two
    // kept fees alone; an unrelated −1.25 charge must not be subtracted again.
    const r = montarResultadoAuditoriaShopee(
      entradaReal(
        incomeLiquidadoReal({
          escrow_amount: -3,
          escrow_amount_after_adjustment: null,
          total_adjustment_amount: -1.25,
          order_adjustment: [{ amount: -1.25, adjustment_reason: 'Shipping Fee Adjustment' }],
        }),
      ),
    );
    // −3.00 owed, 1.75 itemised ⇒ 1.25 unexplained — the unrelated adjustment
    // is NOT in escrow_amount, so it explains none of it.
    expect(r.tarifas.itens.at(-1)).toMatchObject({
      codigo: CODIGO_TARIFA_SHOPEE.escrowNegativoNaoExplicado,
      valorCentavos: 125,
    });
  });

  it('QUASE-FALHA: sem after_adjustment, um ajuste DA devolução também fica fora da conta', () => {
    // The return's own −2.00 adjustment is listed as (a), but escrow_amount
    // EXCLUDES it, so it cannot explain any of escrow_amount's −3.75. Counting
    // it there (the old fallback) would read 1.75 + 2.00 = 3.75 "explained" and
    // hide the real 2.00 gap.
    const r = montarResultadoAuditoriaShopee(
      entradaReal(
        incomeLiquidadoReal({
          escrow_amount: -3.75,
          escrow_amount_after_adjustment: null,
          total_adjustment_amount: -2,
          order_adjustment: [{ amount: -2, adjustment_reason: 'Return Handling Fee deduction' }],
        }),
      ),
    );
    // −3.75 owed, only 1.75 non-adjustment itemised ⇒ 2.00 residual: the
    // adjustment row cannot explain an amount that excludes it.
    expect(r.tarifas.itens.map((i) => [i.codigo, i.valorCentavos])).toEqual([
      [CODIGO_TARIFA_SHOPEE.ajuste, 200],
      ['ads_escrow_top_up_fee_or_technical_support_fee', 130],
      ['shipping_seller_protection_fee_amount', 45],
      [CODIGO_TARIFA_SHOPEE.escrowNegativoNaoExplicado, 200],
    ]);
  });

  it('QUASE-FALHA: devolução CANCELADA (reembolso nenhum no escrow) — as taxas da venda NÃO são (b)', () => {
    // The sale stands: its fees are the sale's, not money the return cost.
    const r = montarResultadoAuditoriaShopee(
      entradaReal(
        incomeEmAndamentoReal(),
        devolucaoReal({ status: STATUS_DEVOLUCAO_SHOPEE.cancelled }),
      ),
    );
    expect(r.tarifas.veredito).toBe(VEREDITO_TARIFAS_DEVOLUCAO.nenhuma);
    expect(r.tarifas.itens).toEqual([]);
  });

  it('BRUTO, nunca net_*: a comissão retida entra UMA vez, pelo campo bruto', () => {
    const r = montarResultadoAuditoriaShopee(
      entradaReal(
        incomeLiquidadoReal({
          escrow_amount: -5.75,
          escrow_amount_after_adjustment: -5.75,
          commission_fee: 4,
          net_commission_fee: 1,
          credit_card_transaction_fee: 0.9,
          buyer_transaction_fee: 0.9,
        }),
      ),
    );
    expect(r.tarifas.itens.map((i) => [i.codigo, i.valorCentavos])).toEqual([
      ['commission_fee', 400],
      ['ads_escrow_top_up_fee_or_technical_support_fee', 130],
      ['shipping_seller_protection_fee_amount', 45],
    ]);
  });

  it('toda taxa da venda listada vira seu próprio item, com `codigo` = o campo', () => {
    const todas = Object.fromEntries(TAXAS_DA_VENDA_SHOPEE.map((t) => [t.codigo, 0.01]));
    const r = montarResultadoAuditoriaShopee(
      entradaReal(
        incomeLiquidadoReal({
          ...todas,
          escrow_amount: -0.12,
          escrow_amount_after_adjustment: -0.12,
        }),
      ),
    );
    expect(r.tarifas.itens.map((i) => i.codigo)).toEqual(
      TAXAS_DA_VENDA_SHOPEE.map((t) => t.codigo),
    );
    expect(new Set(r.tarifas.itens.map((i) => i.fonte))).toEqual(
      new Set([FONTE_TARIFA_SHOPEE.vendaNaoEstornada]),
    );
  });

  it('escrow negativo que os itens NÃO explicam → item residual, nunca dinheiro escondido', () => {
    const r = montarResultadoAuditoriaShopee(
      entradaReal(incomeLiquidadoReal({ escrow_amount: -3, escrow_amount_after_adjustment: -3 })),
    );
    expect(r.tarifas.veredito).toBe(VEREDITO_TARIFAS_DEVOLUCAO.cobradas);
    expect(r.tarifas.itens.at(-1)).toEqual({
      codigo: CODIGO_TARIFA_SHOPEE.escrowNegativoNaoExplicado,
      descricao: 'Saldo negativo do repasse que as tarifas listadas não explicam',
      valorCentavos: 125,
      fonte: FONTE_TARIFA_SHOPEE.escrow,
    });
  });

  it('QUASE-FALHA: o mesmo saldo explicado por um ajuste ALHEIO à devolução → sem residual', () => {
    const r = montarResultadoAuditoriaShopee(
      entradaReal(
        incomeLiquidadoReal({
          escrow_amount: -1.75,
          escrow_amount_after_adjustment: -3,
          total_adjustment_amount: -1.25,
          order_adjustment: [{ amount: -1.25, adjustment_reason: 'Shipping Fee Adjustment' }],
        }),
      ),
    );
    expect(r.tarifas.itens.map((i) => i.codigo)).not.toContain(
      CODIGO_TARIFA_SHOPEE.escrowNegativoNaoExplicado,
    );
    expect(r.tarifas.itens.reduce((a, i) => a + i.valorCentavos, 0)).toBe(175);
  });

  it('return_handling_fee (campo de topo) é (a): entra já na pendência, com rótulo em português', () => {
    const r = montarResultadoAuditoriaShopee(
      entradaReal(
        { ...incomeEmAndamentoReal(), return_handling_fee: 3.2 },
        devolucaoReal({ status: STATUS_DEVOLUCAO_SHOPEE.processing }),
        SHOPEE_ORDER_STATUS.toReturn,
      ),
    );
    expect(r.tarifas.veredito).toBe(VEREDITO_TARIFAS_DEVOLUCAO.pendente);
    expect(r.tarifas.itens).toEqual([
      {
        codigo: CODIGO_TARIFA_SHOPEE.manuseioDevolucao,
        descricao: 'Taxa de manuseio da devolução',
        valorCentavos: 320,
        fonte: FONTE_TARIFA_SHOPEE.escrow,
      },
    ]);
  });

  it('o resultado NUNCA carrega buyer_user_name nem buyer_payment_info', () => {
    const r = montarResultadoAuditoriaShopee(entradaReal(incomeLiquidadoReal()));
    const serializado = JSON.stringify(r);
    expect(serializado).not.toContain(COMPRADOR_SENTINELA);
    expect(serializado).not.toContain('METODO-SENTINELA');
    expect(serializado).not.toContain('9876');
  });
});

describe('o conjunto da auditoria NÃO é o do importador', () => {
  it('ACCEPTED encerra o DINHEIRO (auditoria) e continua ABERTO para o importador', () => {
    expect(STATUS_DEVOLUCAO_DINHEIRO_FINAL.has(STATUS_DEVOLUCAO_SHOPEE.accepted)).toBe(true);
    expect(STATUS_DEVOLUCAO_TERMINAIS.has(STATUS_DEVOLUCAO_SHOPEE.accepted)).toBe(false);
    expect([...STATUS_DEVOLUCAO_DINHEIRO_FINAL].sort()).toEqual([
      'ACCEPTED',
      'CANCELLED',
      'CLOSED',
    ]);
  });
});

describe('responsabilidadeDefinida — o escopo da dobra (só caixa)', () => {
  it.each(['SHOPEE', 'Shopee', 'shopee', 'SELLER', 'Seller'])('IGUAL: %j é definida', (r) => {
    expect(responsabilidadeDefinida(r)).toBe(true);
  });

  it.each(['PENDING', 'Pending', ' SHOPEE', 'SHOPEE ', 'SHOPEE_X', 'Buyer', ''])(
    'DISTINTO: %j fica pendente',
    (r) => {
      expect(responsabilidadeDefinida(r)).toBe(false);
    },
  );

  it('o `SHOPEE` maiúsculo do fio BR não segura mais a auditoria em pendente', () => {
    const r = montarResultadoAuditoriaShopee(
      entrada({
        devolucoes: [
          {
            returnSn: RETURN_SN,
            detalhe: ok(devolucao({ shipping_fee_responsibility: 'SHOPEE' })),
          },
        ],
      }),
    );
    expect(r.tarifas.veredito).toBe(VEREDITO_TARIFAS_DEVOLUCAO.nenhuma);
  });
});

/* ========================================================================== */
/*                                  reputação                                 */
/* ========================================================================== */

const linha = (orderSn: string, lista: PedidoDeMetrica['lista'], tipo: number | null = null) => ({
  orderSn,
  lista,
  tipo,
});

function comMetrica(metricId: number, leitura: Leitura<MetricaLida>) {
  return metricasVazias().map((m) => (m.metricId === metricId ? { metricId, leitura } : m));
}

describe('reputação — a presença do pedido nas métricas', () => {
  it('listado na taxa de devolução (43) → afetada, com o detalhe da métrica', () => {
    const r = montarResultadoAuditoriaShopee(
      entrada({
        metricas: comMetrica(
          SHOPEE_METRICA_CONTA.devolucaoReembolso,
          metrica([
            linha(OUTRO_ORDER_SN, 'devolucaoReembolso'),
            linha(ORDER_SN, 'devolucaoReembolso'),
          ]),
        ),
      }),
    );
    expect(r.reputacao.veredito).toBe(VEREDITO_REPUTACAO_DEVOLUCAO.afetada);
    expect(r.reputacao.detalhes).toEqual([{ codigo: 'metrica-43', valorBruto: null }]);
    expect(r.reputacao.motivo).toBeNull();
  });

  it('NFR: SÓ o tipo 3 é devolução — QUASE-FALHA: o tipo 1 não afeta', () => {
    const tipo1 = montarResultadoAuditoriaShopee(
      entrada({
        metricas: comMetrica(
          SHOPEE_METRICA_CONTA.naoCumprimento,
          metrica([linha(ORDER_SN, 'naoCumprimento', 1)]),
        ),
      }),
    );
    expect(tipo1.reputacao.veredito).not.toBe(VEREDITO_REPUTACAO_DEVOLUCAO.afetada);

    const tipo3 = montarResultadoAuditoriaShopee(
      entrada({
        metricas: comMetrica(
          SHOPEE_METRICA_CONTA.naoCumprimentoNdd,
          metrica([linha(ORDER_SN, 'naoCumprimento', 3)]),
        ),
      }),
    );
    expect(tipo3.reputacao.veredito).toBe(VEREDITO_REPUTACAO_DEVOLUCAO.afetada);
    expect(tipo3.reputacao.detalhes).toEqual([{ codigo: 'metrica-88', valorBruto: '3' }]);
  });

  it('NFR com tipo ILEGÍVEL conta como listado — uma falha de leitura não rebaixa', () => {
    const r = montarResultadoAuditoriaShopee(
      entrada({
        metricas: comMetrica(
          SHOPEE_METRICA_CONTA.naoCumprimento,
          metrica([linha(ORDER_SN, 'naoCumprimento', null)]),
        ),
      }),
    );
    expect(r.reputacao.veredito).toBe(VEREDITO_REPUTACAO_DEVOLUCAO.afetada);
  });

  it('cancelamento (91) também afeta', () => {
    const r = montarResultadoAuditoriaShopee(
      entrada({
        metricas: comMetrica(
          SHOPEE_METRICA_CONTA.cancelamentoNdd,
          metrica([linha(ORDER_SN, 'cancelamento', 2)]),
        ),
      }),
    );
    expect(r.reputacao.veredito).toBe(VEREDITO_REPUTACAO_DEVOLUCAO.afetada);
  });

  it('listado numa métrica E outra falhou → afetada (a evidência positiva vence)', () => {
    const metricas = comMetrica(
      SHOPEE_METRICA_CONTA.devolucaoReembolso,
      metrica([linha(ORDER_SN, 'devolucaoReembolso')]),
    ).map((m) =>
      m.metricId === SHOPEE_METRICA_CONTA.cancelamento
        ? { metricId: m.metricId, leitura: falhou<MetricaLida>(FALHA_LEITURA_AUDITORIA.permissao) }
        : m,
    );
    const r = montarResultadoAuditoriaShopee(entrada({ metricas }));
    expect(r.reputacao.veredito).toBe(VEREDITO_REPUTACAO_DEVOLUCAO.afetada);
  });

  it('sem permissão em account_health → desconhecido + sem-permissao-metricas, NUNCA naoAfetada', () => {
    const r = montarResultadoAuditoriaShopee(
      entrada({
        metricas: METRICAS_AUDITADAS.map((metricId) => ({
          metricId,
          leitura: falhou<MetricaLida>(FALHA_LEITURA_AUDITORIA.permissao),
        })),
      }),
    );
    expect(r.reputacao.veredito).toBe(VEREDITO_REPUTACAO_DEVOLUCAO.desconhecido);
    expect(r.reputacao.motivo).toBe(MOTIVO_AUDITORIA_INDISPONIVEL.semPermissaoMetricas);
  });

  it('a permissão vence um transiente noutra métrica (o retry não a conserta)', () => {
    const metricas = metricasVazias().map((m, i) => ({
      metricId: m.metricId,
      leitura:
        i === 0
          ? falhou<MetricaLida>(FALHA_LEITURA_AUDITORIA.permissao)
          : falhou<MetricaLida>(FALHA_LEITURA_AUDITORIA.canal),
    }));
    const r = montarResultadoAuditoriaShopee(entrada({ metricas }));
    expect(r.reputacao.motivo).toBe(MOTIVO_AUDITORIA_INDISPONIVEL.semPermissaoMetricas);
  });

  it('erro transiente numa métrica e não listado nas outras → desconhecido + erro-do-canal', () => {
    const r = montarResultadoAuditoriaShopee(
      entrada({
        metricas: comMetrica(
          SHOPEE_METRICA_CONTA.devolucaoReembolsoNdd,
          falhou<MetricaLida>(FALHA_LEITURA_AUDITORIA.canal),
        ),
      }),
    );
    expect(r.reputacao.veredito).toBe(VEREDITO_REPUTACAO_DEVOLUCAO.desconhecido);
    expect(r.reputacao.motivo).toBe(MOTIVO_AUDITORIA_INDISPONIVEL.erroDoCanal);
  });

  it('NÃO listado e devolução recente → pendente (a métrica ainda pode contar)', () => {
    const r = montarResultadoAuditoriaShopee(entrada());
    expect(r.reputacao.veredito).toBe(VEREDITO_REPUTACAO_DEVOLUCAO.pendente);
    expect(r.reputacao.detalhes).toEqual([
      { codigo: CODIGO_REPUTACAO_SHOPEE.naoListado, valorBruto: null },
    ]);
    expect(r.reputacao.motivo).toBeNull();
  });

  it('NÃO listado e devolução antiga → desconhecido sem motivo, NUNCA naoAfetada', () => {
    const r = montarResultadoAuditoriaShopee(
      entrada({
        devolucoes: [
          {
            returnSn: RETURN_SN,
            detalhe: ok(devolucao({ create_time: CRIADA_ANTIGA_S, update_time: CRIADA_ANTIGA_S })),
          },
        ],
      }),
    );
    expect(r.reputacao.veredito).toBe(VEREDITO_REPUTACAO_DEVOLUCAO.desconhecido);
    expect(r.reputacao.motivo).toBeNull();
  });

  it('o limite da janela recente é INCLUSIVO, um dia além já não é', () => {
    const noLimite = (AGORA_US - JANELA_METRICA_RECENTE_DIAS * DIA_US) / 1_000_000;
    const comCriacao = (s: number) =>
      entrada({
        devolucoes: [
          { returnSn: RETURN_SN, detalhe: ok(devolucao({ create_time: s, update_time: s })) },
        ],
      });
    expect(montarResultadoAuditoriaShopee(comCriacao(noLimite)).reputacao.veredito).toBe(
      VEREDITO_REPUTACAO_DEVOLUCAO.pendente,
    );
    expect(montarResultadoAuditoriaShopee(comCriacao(noLimite - 86_400)).reputacao.veredito).toBe(
      VEREDITO_REPUTACAO_DEVOLUCAO.desconhecido,
    );
  });

  it('sem relógio de devolução nenhum → pendente (nunca concluído)', () => {
    const r = montarResultadoAuditoriaShopee(entrada({ devolucoes: [] }));
    expect(r.reputacao.veredito).toBe(VEREDITO_REPUTACAO_DEVOLUCAO.pendente);
  });

  it('métrica truncada pelo nosso teto e não listado → desconhecido com `metrica-truncada`', () => {
    const r = montarResultadoAuditoriaShopee(
      entrada({
        metricas: comMetrica(SHOPEE_METRICA_CONTA.devolucaoReembolso, metrica([], false)),
      }),
    );
    expect(r.reputacao.veredito).toBe(VEREDITO_REPUTACAO_DEVOLUCAO.desconhecido);
    expect(r.reputacao.detalhes).toEqual([
      { codigo: CODIGO_REPUTACAO_SHOPEE.metricaTruncada, valorBruto: null },
    ]);
  });
});

describe('temDevolucao — a Shopee mostra devolução para o pedido?', () => {
  const tem = (over: Partial<EntradaAuditoriaShopee>) =>
    montarResultadoAuditoriaShopee(
      entrada({ devolucoes: [], ...comLista({ reverse_shipping_fee: 0 }), ...over }),
    ).temDevolucao;
  const status = (valor: string | null) => ({ statusPedido: ok(valor) });
  /** An escrow that ANSWERS the question: it lists no return. */
  function comLista(income: Record<string, unknown> | null): Partial<EntradaAuditoriaShopee> {
    return { escrow: ok<ShopeeEscrowDetail>(escrow(income, { return_order_sn_list: [] })) };
  }

  it('um return_sn, ou TO_RETURN antes de haver um, é sim', () => {
    expect(montarResultadoAuditoriaShopee(entrada()).temDevolucao).toBe(true);
    expect(tem(status(SHOPEE_ORDER_STATUS.toReturn))).toBe(true);
  });

  const { cancelamento, cancelamentoNdd, devolucaoReembolso, devolucaoReembolsoNdd } =
    SHOPEE_METRICA_CONTA;
  const { naoCumprimento, naoCumprimentoNdd } = SHOPEE_METRICA_CONTA;

  it.each<[string, number, PedidoDeMetrica]>([
    ['43', devolucaoReembolso, linha(ORDER_SN, 'devolucaoReembolso')],
    ['92', devolucaoReembolsoNdd, linha(ORDER_SN, 'devolucaoReembolso')],
    ['3, tipo 3', naoCumprimento, linha(ORDER_SN, 'naoCumprimento', 3)],
    ['88, tipo 3', naoCumprimentoNdd, linha(ORDER_SN, 'naoCumprimento', 3)],
  ])('a métrica %s lista o pedido por DEVOLUÇÃO → sim, mesmo sem return_sn', (_n, id, l) => {
    expect(tem({ metricas: comMetrica(id, metrica([l])) })).toBe(true);
    // Another order's row is nobody's evidence.
    const alheia = { ...l, orderSn: OUTRO_ORDER_SN };
    expect(tem({ metricas: comMetrica(id, metrica([alheia])) })).toBe(false);
  });

  it.each<[string, number, PedidoDeMetrica]>([
    ['42 (cancelamento)', cancelamento, linha(ORDER_SN, 'cancelamento', 2)],
    ['91 (cancelamento)', cancelamentoNdd, linha(ORDER_SN, 'cancelamento', 2)],
    ['3 de tipo ilegível', naoCumprimento, linha(ORDER_SN, 'naoCumprimento')],
  ])('QUASE-FALHA: a métrica %s afeta a reputação, mas não prova devolução', (_n, id, l) => {
    for (const situacao of [SHOPEE_ORDER_STATUS.cancelled, SHOPEE_ORDER_STATUS.completed]) {
      const r = montarResultadoAuditoriaShopee(
        entrada({
          devolucoes: [],
          ...comLista({ reverse_shipping_fee: 0 }),
          ...status(situacao),
          metricas: comMetrica(id, metrica([l])),
        }),
      );
      expect(r.reputacao.veredito).toBe(VEREDITO_REPUTACAO_DEVOLUCAO.afetada);
      expect(r.temDevolucao).toBeNull();
    }
  });

  const metricaCom = (over: Partial<MetricaLida>): Leitura<MetricaLida> =>
    ok({ pedidos: [], completa: true, linhasIlegiveis: 0, totalConhecido: true, ...over });

  it.each<[string, Leitura<MetricaLida>]>([
    ['que falhou', falhou(FALHA_LEITURA_AUDITORIA.canal)],
    ['sem permissão', falhou(FALHA_LEITURA_AUDITORIA.permissao)],
    ['truncada', metricaCom({ completa: false })],
    ['com linha ilegível', metricaCom({ linhasIlegiveis: 1 })],
    ['sem total conhecido', metricaCom({ totalConhecido: false })],
  ])('métrica de DEVOLUÇÃO %s → null; QUASE-FALHA: a de cancelamento não impede o não', (_n, l) => {
    const deDevolucao = [
      devolucaoReembolso,
      devolucaoReembolsoNdd,
      naoCumprimento,
      naoCumprimentoNdd,
    ];
    for (const id of deDevolucao) expect(tem({ metricas: comMetrica(id, l) })).toBeNull();
    for (const id of [cancelamento, cancelamentoNdd]) {
      expect(tem({ metricas: comMetrica(id, l) })).toBe(false);
    }
  });

  it('uma métrica que ninguém leu não é um "não"; a prova em outra métrica segue valendo', () => {
    const semA43 = metricasVazias().filter((m) => m.metricId !== devolucaoReembolso);
    expect(tem({ metricas: semA43 })).toBeNull();
    const provaNa92 = semA43.map((m) =>
      m.metricId === devolucaoReembolsoNdd
        ? { ...m, leitura: metrica([linha(ORDER_SN, 'devolucaoReembolso')]) }
        : m,
    );
    expect(tem({ metricas: provaNa92 })).toBe(true);
  });

  it('num pedido CANCELADO, o frete de volta prova o retorno; o escrow negativo sem causa, não', () => {
    const cancelado = status(SHOPEE_ORDER_STATUS.cancelled);
    const volta = { final_return_to_seller_shipping_fee: 15, escrow_amount: -15 };
    expect(tem({ ...cancelado, ...comLista(volta) })).toBe(true);
    expect(tem({ ...cancelado, ...comLista({ escrow_amount: -15 }) })).toBeNull();
  });

  it('o reembolso do comprador debitado no escrow é sim, com a lista vazia ou ausente', () => {
    const debitado = { reverse_shipping_fee: 0, seller_return_refund: -40 };
    expect(tem(comLista(debitado))).toBe(true);
    expect(tem(comEscrow(debitado))).toBe(true);
  });

  it('tudo lido e nada encontrado é o ÚNICO não', () => {
    expect(tem({})).toBe(false);
    // A zero-filled refund is no refund.
    expect(tem(comLista({ seller_return_refund: 0 }))).toBe(false);
  });

  it.each<[string, Partial<EntradaAuditoriaShopee>]>([
    ['escrow sem `return_order_sn_list`', comEscrow({ reverse_shipping_fee: 0 })],
    ['escrow sem `order_income`', comLista(null)],
    ['escrow negativo que nada explica', comLista({ escrow_amount: -5 })],
    [
      'devolução listada com um número que o leitor descartou',
      { escrow: ok<ShopeeEscrowDetail>(escrow({}, { return_order_sn_list: [' '] })) },
    ],
    [
      'ajuste que ninguém consegue classificar',
      comLista({ order_adjustment: null, total_adjustment_amount: -7 }),
    ],
    ['escrow que falhou', { escrow: falhou(FALHA_LEITURA_AUDITORIA.canal) }],
    ['status que falhou', { statusPedido: falhou(FALHA_LEITURA_AUDITORIA.canal) }],
    ['pedido que sumiu do get_order_detail', status(null)],
    [
      'pedido CANCELADO (a entrega falha não abre return_sn)',
      status(SHOPEE_ORDER_STATUS.cancelled),
    ],
  ])('QUASE-FALHA: %s → não dá para saber, nunca "não"', (_nome, over) => {
    expect(tem(over)).toBeNull();
  });
});

describe('entrega FALHA — o pedido volta ao vendedor SEM devolução (sem return_sn)', () => {
  const freteDeVolta = {
    reverse_shipping_fee: 0,
    final_return_to_seller_shipping_fee: 15,
    escrow_amount: -15,
  };

  it('pedido CANCELLED sem devolução, frete de volta no escrow final → cobradas', () => {
    const r = montarResultadoAuditoriaShopee(
      entrada({
        ...comEscrow(freteDeVolta),
        statusPedido: ok(SHOPEE_ORDER_STATUS.cancelled),
        devolucoes: [],
      }),
    );
    expect(r.tarifas.veredito).toBe(VEREDITO_TARIFAS_DEVOLUCAO.cobradas);
    expect(r.tarifas.itens).toEqual([
      expect.objectContaining({
        codigo: CODIGO_TARIFA_SHOPEE.freteRetornoAoVendedor,
        valorCentavos: 1500,
      }),
    ]);
  });

  it('pedido CANCELLED sem devolução e sem custo de volta → nenhuma (não espera para sempre)', () => {
    const r = montarResultadoAuditoriaShopee(
      entrada({
        ...comEscrow({ reverse_shipping_fee: 0, final_return_to_seller_shipping_fee: 0 }),
        statusPedido: ok(SHOPEE_ORDER_STATUS.cancelled),
        devolucoes: [],
      }),
    );
    expect(r.tarifas.veredito).toBe(VEREDITO_TARIFAS_DEVOLUCAO.nenhuma);
  });

  it('QUASE-FALHA: pedido COMPLETED sem devolução lida → pendente (uma devolução ainda pode abrir)', () => {
    const r = montarResultadoAuditoriaShopee(
      entrada({
        ...comEscrow(freteDeVolta),
        statusPedido: ok(SHOPEE_ORDER_STATUS.completed),
        devolucoes: [],
      }),
    );
    expect(r.tarifas.veredito).toBe(VEREDITO_TARIFAS_DEVOLUCAO.pendente);
  });

  it('reputação sem devolução: o relógio é o update_time do PEDIDO — antigo → desconhecido', () => {
    const r = montarResultadoAuditoriaShopee(
      entrada({
        statusPedido: ok(SHOPEE_ORDER_STATUS.cancelled),
        atualizacaoPedidoUs: AGORA_US - 31 * DIA_US,
        devolucoes: [],
      }),
    );
    expect(r.reputacao.veredito).toBe(VEREDITO_REPUTACAO_DEVOLUCAO.desconhecido);
  });

  it('QUASE-FALHA: pedido atualizado há pouco → pendente; sem relógio nenhum → pendente', () => {
    for (const atualizacaoPedidoUs of [AGORA_US - 29 * DIA_US, null]) {
      const r = montarResultadoAuditoriaShopee(
        entrada({
          statusPedido: ok(SHOPEE_ORDER_STATUS.cancelled),
          atualizacaoPedidoUs,
          devolucoes: [],
        }),
      );
      expect(r.reputacao.veredito).toBe(VEREDITO_REPUTACAO_DEVOLUCAO.pendente);
    }
  });

  it('com devolução lida, o relógio do pedido é IGNORADO (manda o create_time da devolução)', () => {
    const r = montarResultadoAuditoriaShopee(
      entrada({ atualizacaoPedidoUs: AGORA_US - 400 * DIA_US }),
    );
    const semRelogio = montarResultadoAuditoriaShopee(entrada());
    expect(r.reputacao.veredito).toBe(semRelogio.reputacao.veredito);
  });
});

describe('a auditoria inteira', () => {
  it('uma conta desconectada em QUALQUER leitura → indisponível conta-desconectada', () => {
    const r = montarResultadoAuditoriaShopee(
      entrada({ escrow: falhou(FALHA_LEITURA_AUDITORIA.desconectada) }),
    );
    expect(r.motivoIndisponivel).toBe(MOTIVO_AUDITORIA_INDISPONIVEL.contaDesconectada);
    expect(r.tarifas.veredito).toBe(VEREDITO_TARIFAS_DEVOLUCAO.desconhecido);
    expect(r.reputacao.veredito).toBe(VEREDITO_REPUTACAO_DEVOLUCAO.desconhecido);
  });
});

/* ========================================================================== */
/*                             classificarFalhaAuditoria                      */
/* ========================================================================== */

const apiError = (
  code: string,
  kind: ShopeeApiError['kind'],
  providerMessage: string | null = null,
) =>
  new ShopeeApiError(`Shopee respondeu ${code}`, {
    code,
    kind,
    httpStatus: 403,
    path: '/api/v2/account_health/get_metric_source_detail',
    providerMessage,
  });

describe('classificarFalhaAuditoria', () => {
  it.each([
    ['error_permission', null],
    ['error_api_permission', null],
    ['error_auth', 'No permission to current api'],
  ])('%s é PERMISSÃO', (code, msg) => {
    expect(classificarFalhaAuditoria(apiError(code, SHOPEE_ERROR_KIND.other, msg))).toBe(
      FALHA_LEITURA_AUDITORIA.permissao,
    );
  });

  it('QUASE-FALHA: error_auth com OUTRA frase é canal (defeito de assinatura), não permissão', () => {
    expect(
      classificarFalhaAuditoria(apiError('error_auth', SHOPEE_ERROR_KIND.other, 'Wrong sign.')),
    ).toBe(FALHA_LEITURA_AUDITORIA.canal);
  });

  it('HTTP 401/403 sem envelope é permissão; 404 e 5xx são canal', () => {
    const http = (httpStatus: number) => new ShopeeHttpError('x', { httpStatus, path: '/p' });
    expect(classificarFalhaAuditoria(http(403))).toBe(FALHA_LEITURA_AUDITORIA.permissao);
    expect(classificarFalhaAuditoria(http(401))).toBe(FALHA_LEITURA_AUDITORIA.permissao);
    expect(classificarFalhaAuditoria(http(404))).toBe(FALHA_LEITURA_AUDITORIA.canal);
    expect(classificarFalhaAuditoria(http(502))).toBe(FALHA_LEITURA_AUDITORIA.canal);
  });

  it('rede, schema, rate limit e transiente são canal', () => {
    expect(classificarFalhaAuditoria(new ShopeeNetworkError('caiu'))).toBe(
      FALHA_LEITURA_AUDITORIA.canal,
    );
    expect(
      classificarFalhaAuditoria(new ShopeeSchemaError('x', { httpStatus: 200, path: '/p' })),
    ).toBe(FALHA_LEITURA_AUDITORIA.canal);
    expect(classificarFalhaAuditoria(apiError('error_server', SHOPEE_ERROR_KIND.transient))).toBe(
      FALHA_LEITURA_AUDITORIA.canal,
    );
  });

  it('grant morto, sem credencial e conta inexistente são DESCONECTADA', () => {
    expect(
      classificarFalhaAuditoria(
        new ShopeeReauthRequiredError('x', {
          code: 'invalid_access_token',
          kind: SHOPEE_ERROR_KIND.reauth,
          httpStatus: 403,
          path: '/p',
        }),
      ),
    ).toBe(FALHA_LEITURA_AUDITORIA.desconectada);
    expect(classificarFalhaAuditoria(new ShopeeSemCredencialError('sem'))).toBe(
      FALHA_LEITURA_AUDITORIA.desconectada,
    );
    expect(classificarFalhaAuditoria(new ShopeeContaNotConfiguredError('sem conta'))).toBe(
      FALHA_LEITURA_AUDITORIA.desconectada,
    );
  });

  it('ShopeeConfigError (NOSSO) e erros alheios NÃO são absorvidos', () => {
    expect(classificarFalhaAuditoria(new ShopeeConfigError('env ausente'))).toBeNull();
    expect(classificarFalhaAuditoria(new TypeError('bug'))).toBeNull();
  });
});

/* ========================================================================== */
/*                         paginarMetrica + cache por execução                */
/* ========================================================================== */

function paginaDeMetrica(metricId: number, ordens: string[], total: number | null) {
  return shopeeMetricSourceDetailPayloadSchema.parse({
    metric_id: metricId,
    total_count: total,
    return_refund_order_list: ordens.map((order_sn) => ({ order_sn })),
  });
}

describe('previa — o que a Shopee já mostra enquanto está pendente', () => {
  const previaDe = (
    income: Record<string, unknown>,
    detalhe: Record<string, unknown> = {},
    over: Partial<EntradaAuditoriaShopee> = {},
  ) => {
    const r = montarResultadoAuditoriaShopee({
      // An order still being returned: never final, so always `pendente`.
      ...entradaReal(income, devolucaoReal(detalhe), SHOPEE_ORDER_STATUS.toReturn),
      ...over,
    });
    expect(r.tarifas.veredito).toBe(VEREDITO_TARIFAS_DEVOLUCAO.pendente);
    return r.tarifas;
  };

  it('cobrando: a cobrança já lançada, com o total', () => {
    const t = previaDe({ ...incomeEmAndamentoReal(), reverse_shipping_fee: -9 });
    expect(t.previa).toMatchObject({
      situacao: SITUACAO_PREVIA_TARIFAS.cobrando,
      cobradoCentavos: 900,
      lidaEmUs: AGORA_US,
    });
  });

  it('retendo: reembolso debitado e taxas mantidas — em `retidoCentavos`, NUNCA em `itens`', () => {
    const t = previaDe(incomeLiquidadoReal());
    expect(t.previa).toEqual({
      situacao: SITUACAO_PREVIA_TARIFAS.retendo,
      lidaEmUs: AGORA_US,
      cobradoCentavos: 0,
      retidoCentavos: 175,
      statusDevolucao: STATUS_DEVOLUCAO_SHOPEE.accepted,
      pagadorFrete: PAGADOR_FRETE_DEVOLUCAO.marketplace,
      reembolsoDebitado: true,
      repasseCentavos: -175,
    });
    expect(t.itens).toEqual([]);
  });

  it('retendo: repasse negativo que nada explica, mesmo sem reembolso debitado', () => {
    const t = previaDe({
      ...incomeEmAndamentoReal(),
      escrow_amount: -3,
      escrow_amount_after_adjustment: -3,
    });
    expect(t.previa).toMatchObject({
      situacao: SITUACAO_PREVIA_TARIFAS.retendo,
      retidoCentavos: 300,
      reembolsoDebitado: false,
    });
  });

  it('semCobranca: frete da Shopee, repasse positivo, reembolso ainda não debitado', () => {
    // The sale fees are all still there: they are the sale's, not the return's.
    const t = previaDe(incomeEmAndamentoReal());
    expect(t.previa).toMatchObject({
      situacao: SITUACAO_PREVIA_TARIFAS.semCobranca,
      retidoCentavos: 0,
      repasseCentavos: 2725,
    });
  });

  it('aguardandoCobranca: o frete é do vendedor e nada foi lançado — nunca "nenhuma"', () => {
    const t = previaDe(incomeEmAndamentoReal(), { shipping_fee_responsibility: 'SELLER' });
    expect(t.previa).toMatchObject({
      situacao: SITUACAO_PREVIA_TARIFAS.aguardandoCobranca,
      pagadorFrete: PAGADOR_FRETE_DEVOLUCAO.vendedor,
    });
  });

  it.each<[string, Record<string, unknown>, Record<string, unknown>]>([
    ['responsabilidade PENDING', {}, { shipping_fee_responsibility: 'PENDING' }],
    ['responsabilidade desconhecida', {}, { shipping_fee_responsibility: 'Buyer' }],
    ['responsabilidade ausente', {}, { shipping_fee_responsibility: null }],
    ['ajuste ilegível', { total_adjustment_amount: -2 }, {}],
    ['campo de frete reverso ausente', { reverse_shipping_fee: null }, {}],
    ['repasse ausente', { escrow_amount: null, escrow_amount_after_adjustment: null }, {}],
    ['reembolso ausente', { seller_return_refund: null }, {}],
    [
      'reembolso PARCIAL debitado com taxas da venda',
      { seller_return_refund: -10 },
      { is_partial_quantity_return: true },
    ],
    [
      'frete do vendedor já lançado e coberto pela proteção',
      { reverse_shipping_fee: 9, rsf_seller_protection_fee_claim_amount: 9 },
      { shipping_fee_responsibility: 'SELLER' },
    ],
  ])('QUASE-FALHA: %s → desconhecido, nunca "nenhuma cobrança"', (_nome, income, detalhe) => {
    const t = previaDe({ ...incomeEmAndamentoReal(), ...income }, detalhe);
    expect(t.previa?.situacao).toBe(SITUACAO_PREVIA_TARIFAS.desconhecido);
  });

  it.each<[string, Record<string, unknown>]>([
    [
      'linha de ajuste sem valor',
      {
        order_adjustment: [{ adjustment_reason: 'Return Handling Fee deduction', amount: null }],
      },
    ],
    [
      'total de ajustes que a lista não explica',
      { order_adjustment: [], total_adjustment_amount: -9 },
    ],
  ])('QUASE-FALHA: %s → desconhecido', (_nome, income) => {
    const t = previaDe({ ...incomeEmAndamentoReal(), ...income });
    expect(t.previa?.situacao).toBe(SITUACAO_PREVIA_TARIFAS.desconhecido);
  });

  it('IGUAL: um total que bate com as linhas (ou zerado) segue legível', () => {
    const order_adjustment = [{ adjustment_reason: 'Shipping Fee Adjustment', amount: -3 }];
    for (const total_adjustment_amount of [-3, 0]) {
      const t = previaDe({ ...incomeEmAndamentoReal(), order_adjustment, total_adjustment_amount });
      expect(t.previa?.situacao).toBe(SITUACAO_PREVIA_TARIFAS.semCobranca);
    }
  });

  it('o reembolso lançado como AJUSTE é reembolso, não cobrança — e revela as taxas retidas', () => {
    const t = previaDe({
      ...incomeEmAndamentoReal(),
      escrow_amount: 27.25,
      escrow_amount_after_adjustment: -12.75,
      order_adjustment: [{ adjustment_reason: 'Return Refund deduction', amount: -40 }],
      total_adjustment_amount: -40,
    });
    // 6.10 + 5.20 + 1.00 + 0.45, the sale fees still there.
    expect(t.previa).toMatchObject({
      situacao: SITUACAO_PREVIA_TARIFAS.retendo,
      cobradoCentavos: 0,
      retidoCentavos: 1275,
      reembolsoDebitado: true,
    });
    // The card lists `itens` as "Cobranças" right under this preview.
    expect(t.itens).toEqual([]);
  });

  it('QUASE-FALHA: um reembolso REDUZIDO não transforma as taxas da venda em retenção', () => {
    const t = previaDe(
      { ...incomeEmAndamentoReal(), seller_return_refund: -5 },
      { is_refund_amount_adjusted: true },
    );
    expect(t.previa).toMatchObject({
      situacao: SITUACAO_PREVIA_TARIFAS.desconhecido,
      retidoCentavos: 0,
    });
  });

  it('uma devolução CANCELADA não fala pela que está viva', () => {
    const cancelada = {
      returnSn: '2611010000000003',
      detalhe: ok(
        devolucaoReal({
          status: STATUS_DEVOLUCAO_SHOPEE.cancelled,
          shipping_fee_responsibility: 'SELLER',
        }),
      ),
    };
    const comViva = previaDe(
      incomeEmAndamentoReal(),
      {},
      { devolucoes: [cancelada, { returnSn: RETURN_SN, detalhe: ok(devolucaoReal()) }] },
    );
    expect(comViva.previa).toMatchObject({
      situacao: SITUACAO_PREVIA_TARIFAS.semCobranca,
      pagadorFrete: PAGADOR_FRETE_DEVOLUCAO.marketplace,
      statusDevolucao: STATUS_DEVOLUCAO_SHOPEE.accepted,
    });
    const soCancelada = previaDe(incomeEmAndamentoReal(), {}, { devolucoes: [cancelada] });
    expect(soCancelada.previa).toMatchObject({
      statusDevolucao: STATUS_DEVOLUCAO_SHOPEE.cancelled,
      pagadorFrete: null,
    });
    expect(soCancelada.previa?.situacao).not.toBe(SITUACAO_PREVIA_TARIFAS.aguardandoCobranca);
  });

  it('duas devoluções vivas com UM reembolso no escrow → não diz "já debitado"', () => {
    const t = previaDe(
      { ...incomeEmAndamentoReal(), seller_return_refund: -10 },
      {},
      {
        devolucoes: [
          { returnSn: RETURN_SN, detalhe: ok(devolucaoReal()) },
          { returnSn: '2611010000000002', detalhe: ok(devolucaoReal()) },
        ],
      },
    );
    expect(t.previa).toMatchObject({ reembolsoDebitado: null, retidoCentavos: 0 });
  });

  it('sem devolução lida → desconhecido; devoluções que divergem → fato omitido', () => {
    const nenhuma = previaDe(incomeEmAndamentoReal(), {}, { devolucoes: [] });
    expect(nenhuma.previa).toMatchObject({
      situacao: SITUACAO_PREVIA_TARIFAS.desconhecido,
      statusDevolucao: null,
      pagadorFrete: null,
    });
    const duas = previaDe(
      incomeEmAndamentoReal(),
      {},
      {
        devolucoes: [
          { returnSn: RETURN_SN, detalhe: ok(devolucaoReal()) },
          {
            returnSn: '2611010000000002',
            detalhe: ok(
              devolucaoReal({
                status: STATUS_DEVOLUCAO_SHOPEE.judging,
                shipping_fee_responsibility: 'SELLER',
              }),
            ),
          },
        ],
      },
    );
    expect(duas.previa).toMatchObject({
      situacao: SITUACAO_PREVIA_TARIFAS.aguardandoCobranca,
      statusDevolucao: null,
      pagadorFrete: null,
    });
  });

  it('um veredito final não carrega previa', () => {
    const r = montarResultadoAuditoriaShopee(entradaReal(incomeLiquidadoReal()));
    expect(r.tarifas.veredito).toBe(VEREDITO_TARIFAS_DEVOLUCAO.cobradas);
    expect(r.tarifas.previa).toBeUndefined();
  });

  const reputacaoCom = (primeira: Partial<MetricaLida>) => {
    const [m0, ...resto] = metricasVazias();
    return montarResultadoAuditoriaShopee(
      entrada({
        metricas: [
          {
            metricId: m0!.metricId,
            leitura: ok({
              pedidos: [],
              completa: true,
              linhasIlegiveis: 0,
              totalConhecido: true,
              ...primeira,
            }),
          },
          ...resto,
        ],
      }),
    ).reputacao;
  };

  it('reputação: as seis métricas lidas por inteiro → naoListada, e o veredito segue pendente', () => {
    const r = reputacaoCom({});
    expect(r.veredito).toBe(VEREDITO_REPUTACAO_DEVOLUCAO.pendente);
    expect(r.previa).toEqual({
      situacao: SITUACAO_PREVIA_REPUTACAO.naoListada,
      lidaEmUs: AGORA_US,
    });
  });

  it.each<[string, Partial<MetricaLida>]>([
    ['uma linha ilegível', { linhasIlegiveis: 1 }],
    ['total desconhecido', { totalConhecido: false }],
  ])('QUASE-FALHA: %s → desconhecido', (_nome, primeira) => {
    expect(reputacaoCom(primeira).previa?.situacao).toBe(SITUACAO_PREVIA_REPUTACAO.desconhecido);
  });

  it('QUASE-FALHA: métrica faltando, ou o pedido listado por OUTRO motivo (NFR 1) → desconhecido', () => {
    const faltando = montarResultadoAuditoriaShopee(
      entrada({ metricas: metricasVazias().slice(1) }),
    );
    expect(faltando.reputacao.previa?.situacao).toBe(SITUACAO_PREVIA_REPUTACAO.desconhecido);
    const outroMotivo = montarResultadoAuditoriaShopee(
      entrada({
        metricas: METRICAS_AUDITADAS.map((metricId) => ({
          metricId,
          leitura:
            metricId === SHOPEE_METRICA_CONTA.naoCumprimento
              ? metrica([{ orderSn: ORDER_SN, lista: 'naoCumprimento', tipo: 1 }])
              : metrica(),
        })),
      }),
    );
    expect(outroMotivo.reputacao.veredito).toBe(VEREDITO_REPUTACAO_DEVOLUCAO.pendente);
    expect(outroMotivo.reputacao.previa?.situacao).toBe(SITUACAO_PREVIA_REPUTACAO.desconhecido);
  });
});

describe('paginarMetrica', () => {
  it('conta linhas ilegíveis e registra um `total_count` ausente', async () => {
    const lida = await paginarMetrica(
      {
        getMetricSourceDetail: vi.fn(async () =>
          shopeeMetricSourceDetailPayloadSchema.parse({
            metric_id: 43,
            return_refund_order_list: [{ order_sn: OUTRO_ORDER_SN }, 'ilegivel'],
          }),
        ),
      } as never,
      43,
    );
    expect(lida).toMatchObject({ linhasIlegiveis: 1, totalConhecido: false, completa: true });
  });

  it('pagina a partir de 1 até `total_count`', async () => {
    const cheia = Array.from({ length: 100 }, (_, i) => `ORD${String(i).padStart(4, '0')}`);
    const getMetricSourceDetail = vi.fn(async (p: { pageNo: number }) =>
      p.pageNo === 1 ? paginaDeMetrica(43, cheia, 101) : paginaDeMetrica(43, [ORDER_SN], 101),
    );
    const lida = await paginarMetrica({ getMetricSourceDetail } as never, 43);
    expect(getMetricSourceDetail.mock.calls.map(([p]) => p.pageNo)).toEqual([1, 2]);
    expect(lida.completa).toBe(true);
    expect(lida.pedidos).toHaveLength(101);
  });

  it('a página vazia REAL do fio BR (`metrics_id`, `total_count: 0`, sem lista) → completa, UMA chamada', async () => {
    const getMetricSourceDetail = vi.fn(async () =>
      shopeeMetricSourceDetailPayloadSchema.parse({ metrics_id: 43, total_count: 0 }),
    );
    const lida = await paginarMetrica({ getMetricSourceDetail } as never, 43);
    expect(getMetricSourceDetail).toHaveBeenCalledTimes(1);
    expect(lida).toEqual({
      pedidos: [],
      completa: true,
      linhasIlegiveis: 0,
      totalConhecido: true,
    });
  });

  it('QUASE-FALHA: `total_count` > 0 sem lista legível → NÃO completa (nunca "não listado")', async () => {
    const getMetricSourceDetail = vi.fn(async () =>
      shopeeMetricSourceDetailPayloadSchema.parse({ metrics_id: 43, total_count: 2 }),
    );
    const lida = await paginarMetrica({ getMetricSourceDetail } as never, 43);
    expect(getMetricSourceDetail).toHaveBeenCalledTimes(1);
    expect(lida).toEqual({
      pedidos: [],
      completa: false,
      linhasIlegiveis: 0,
      totalConhecido: true,
    });
  });

  it('para no teto de páginas e marca `completa: false`', async () => {
    const cheia = Array.from({ length: 100 }, (_, i) => `ORD${String(i)}`);
    const getMetricSourceDetail = vi.fn(async () => paginaDeMetrica(43, cheia, 1_000_000));
    const lida = await paginarMetrica({ getMetricSourceDetail } as never, 43);
    expect(getMetricSourceDetail).toHaveBeenCalledTimes(MAX_PAGINAS_POR_METRICA);
    expect(lida.completa).toBe(false);
  });
});

it('paginarMetrica: um total MENOR que as linhas lidas não é um total conhecido', async () => {
  const cheia = Array.from({ length: 100 }, (_, i) => `ORD${String(i)}`);
  const getMetricSourceDetail = vi.fn(async () => paginaDeMetrica(43, cheia, 0));
  const lida = await paginarMetrica({ getMetricSourceDetail } as never, 43);
  expect(lida.totalConhecido).toBe(false);
});

describe('criarCacheMetricasShopee', () => {
  it('lê cada (conta, métrica) UMA vez por execução — falhas incluídas', async () => {
    const cache = criarCacheMetricasShopee();
    const carregar = vi.fn(async (): Promise<MetricaLida> => {
      throw apiError('error_permission', SHOPEE_ERROR_KIND.other);
    });
    const a = await cache.ler('conta-1', 43, carregar);
    const b = await cache.ler('conta-1', 43, carregar);
    expect(a).toEqual({ ok: false, falha: FALHA_LEITURA_AUDITORIA.permissao });
    expect(b).toBe(a);
    expect(carregar).toHaveBeenCalledTimes(1);
    // Another conta, or another metric, is another read.
    await cache.ler('conta-2', 43, carregar);
    await cache.ler('conta-1', 92, carregar);
    expect(carregar).toHaveBeenCalledTimes(3);
  });

  it('um erro NÃO classificado é relançado e não fica no cache', async () => {
    const cache = criarCacheMetricasShopee();
    const carregar = vi
      .fn<() => Promise<MetricaLida>>()
      .mockRejectedValueOnce(new ShopeeConfigError('env ausente'))
      .mockResolvedValueOnce({
        pedidos: [],
        completa: true,
        linhasIlegiveis: 0,
        totalConhecido: true,
      });
    await expect(cache.ler('conta-1', 43, carregar)).rejects.toBeInstanceOf(ShopeeConfigError);
    await expect(cache.ler('conta-1', 43, carregar)).resolves.toEqual({
      ok: true,
      valor: { pedidos: [], completa: true, linhasIlegiveis: 0, totalConhecido: true },
    });
  });
});

/* ========================================================================== */
/*                                  o leitor                                  */
/* ========================================================================== */

const PEDIDO_ID = 'pedido-origem-teste';
const INTEGRACAO_ID = 'conta-shopee-teste';

function alvo(over: Partial<AlvoAuditoria> = {}): AlvoAuditoria {
  return {
    canal: CANAL_AUDITORIA_DEVOLUCAO.shopee,
    integracaoId: INTEGRACAO_ID,
    pedidoOrigemId: PEDIDO_ID,
    origem: { numero: ORDER_SN },
    entrada: {},
    numeroPedido: ORDER_SN,
    ...over,
  };
}

function clienteFalso(over: Partial<ClienteAuditoriaShopee> = {}): ClienteAuditoriaShopee {
  return {
    getEscrowDetail: vi.fn(async () =>
      escrow({ reverse_shipping_fee: -20 }, { return_order_sn_list: ['2611010000000002'] }),
    ),
    getOrderDetail: vi.fn(async () =>
      shopeeOrderDetailPayloadSchema.parse({
        order_list: [{ order_sn: ORDER_SN, order_status: SHOPEE_ORDER_STATUS.completed }],
      }),
    ),
    getReturnDetail: vi.fn(async ({ returnSn }: { returnSn: string }) => ({
      request_id: 'req',
      error: '',
      message: '',
      response: devolucao({ return_sn: returnSn }),
    })) as never,
    getMetricSourceDetail: vi.fn(async ({ metricId }: { metricId: number }) =>
      paginaDeMetrica(metricId, metricId === 92 ? [ORDER_SN] : [], null),
    ),
    ...over,
  };
}

function dbComIncidentes(): FakeDb {
  const db = new FakeDb();
  db.seed(`pedidos/${PEDIDO_ID}`, { numero: ORDER_SN });
  db.seed(`pedidos/${PEDIDO_ID}/incidentes/shopee-devolucao-${RETURN_SN}`, { tipo: 'x' });
  db.seed(`pedidos/${PEDIDO_ID}/incidentes/outro-incidente`, { tipo: 'y' });
  return db;
}

describe('criarLeitorAuditoriaShopee', () => {
  it('lê escrow, status, as devoluções (incidentes ∪ escrow) e as seis métricas', async () => {
    const cliente = clienteFalso();
    const ler = criarLeitorAuditoriaShopee({
      db: asDb(dbComIncidentes()),
      agoraUs: AGORA_US,
      cacheMetricas: criarCacheMetricasShopee(),
      carregarCliente: async () => cliente,
    });
    const r = await ler(alvo());

    expect(cliente.getEscrowDetail).toHaveBeenCalledWith({ orderSn: ORDER_SN });
    expect(cliente.getOrderDetail).toHaveBeenCalledWith({ orderSnList: [ORDER_SN] });
    expect(r.referencias.returnSns).toEqual([RETURN_SN, '2611010000000002']);
    expect(cliente.getReturnDetail).toHaveBeenCalledTimes(2);
    expect(cliente.getMetricSourceDetail).toHaveBeenCalledTimes(METRICAS_AUDITADAS.length);
    expect(r.tarifas.veredito).toBe(VEREDITO_TARIFAS_DEVOLUCAO.cobradas);
    expect(r.tarifas.itens.map((i) => i.valorCentavos)).toEqual([2000]);
    expect(r.reputacao.veredito).toBe(VEREDITO_REPUTACAO_DEVOLUCAO.afetada);
  });

  it('o cache por execução serve a SEGUNDA auditoria da mesma conta sem reler as métricas', async () => {
    const cliente = clienteFalso();
    const ler = criarLeitorAuditoriaShopee({
      db: asDb(dbComIncidentes()),
      agoraUs: AGORA_US,
      cacheMetricas: criarCacheMetricasShopee(),
      carregarCliente: async () => cliente,
    });
    await ler(alvo());
    await ler(alvo());
    expect(cliente.getMetricSourceDetail).toHaveBeenCalledTimes(METRICAS_AUDITADAS.length);
    expect(cliente.getEscrowDetail).toHaveBeenCalledTimes(2);
  });

  it('sem permissão em account_health → reputação desconhecido + sem-permissao-metricas', async () => {
    const cliente = clienteFalso({
      getMetricSourceDetail: vi.fn(async () => {
        throw apiError('error_permission', SHOPEE_ERROR_KIND.other);
      }),
    });
    const r = await criarLeitorAuditoriaShopee({
      db: asDb(dbComIncidentes()),
      agoraUs: AGORA_US,
      cacheMetricas: criarCacheMetricasShopee(),
      carregarCliente: async () => cliente,
    })(alvo());
    expect(r.reputacao.veredito).toBe(VEREDITO_REPUTACAO_DEVOLUCAO.desconhecido);
    expect(r.reputacao.motivo).toBe(MOTIVO_AUDITORIA_INDISPONIVEL.semPermissaoMetricas);
    // The fee half is unaffected by a metrics refusal.
    expect(r.tarifas.veredito).toBe(VEREDITO_TARIFAS_DEVOLUCAO.cobradas);
  });

  it('conta que não carrega → indisponível conta-desconectada, sem chamada à Shopee', async () => {
    const r = await criarLeitorAuditoriaShopee({
      db: asDb(dbComIncidentes()),
      agoraUs: AGORA_US,
      cacheMetricas: criarCacheMetricasShopee(),
      carregarCliente: async () => {
        throw new ShopeeContaNotConfiguredError('sem conta');
      },
    })(alvo());
    expect(r.motivoIndisponivel).toBe(MOTIVO_AUDITORIA_INDISPONIVEL.contaDesconectada);
  });

  it('origem sem número → pedido-nao-importado', async () => {
    const carregarCliente = vi.fn(async () => clienteFalso());
    const r = await criarLeitorAuditoriaShopee({
      db: asDb(dbComIncidentes()),
      agoraUs: AGORA_US,
      cacheMetricas: criarCacheMetricasShopee(),
      carregarCliente,
    })(alvo({ numeroPedido: null }));
    expect(r.motivoIndisponivel).toBe(MOTIVO_AUDITORIA_INDISPONIVEL.pedidoNaoImportado);
    expect(carregarCliente).not.toHaveBeenCalled();
  });

  it('ShopeeConfigError é RELANÇADO — nunca vira erro-do-canal', async () => {
    const cliente = clienteFalso({
      getEscrowDetail: vi.fn(async () => {
        throw new ShopeeConfigError('env ausente');
      }),
    });
    await expect(
      criarLeitorAuditoriaShopee({
        db: asDb(dbComIncidentes()),
        agoraUs: AGORA_US,
        cacheMetricas: criarCacheMetricasShopee(),
        carregarCliente: async () => cliente,
      })(alvo()),
    ).rejects.toBeInstanceOf(ShopeeConfigError);
  });
});
