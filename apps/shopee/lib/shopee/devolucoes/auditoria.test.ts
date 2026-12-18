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
  MOTIVO_AUDITORIA_INDISPONIVEL,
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
  JANELA_METRICA_RECENTE_DIAS,
  METRICAS_AUDITADAS,
  RESPONSABILIDADE_FRETE_DEVOLUCAO,
  ajusteEhDaDevolucao,
  montarResultadoAuditoriaShopee,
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
  ok({ pedidos, completa });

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
        descricao: null,
        valorCentavos: 2025,
        fonte: 'escrow',
      },
    ]);
    expect(r.tarifas.motivo).toBeNull();
    expect(r.motivoIndisponivel).toBeNull();
    expect(r.referencias).toEqual({ claimIds: [], returnSns: [RETURN_SN], orderIds: [ORDER_SN] });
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

  it.each(
    Object.values(STATUS_DEVOLUCAO_SHOPEE).filter((st) => !STATUS_DEVOLUCAO_TERMINAIS.has(st)),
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
    for (const status of ['REFUNDED', 'Closed', ' CLOSED']) {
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
    'IGUAL: devolução %s (terminal) com escrow limpo → nenhuma',
    (status) => {
      const r = montarResultadoAuditoriaShopee(
        entrada({ devolucoes: [{ returnSn: RETURN_SN, detalhe: ok(devolucao({ status })) }] }),
      );
      expect(r.tarifas.veredito).toBe(VEREDITO_TARIFAS_DEVOLUCAO.nenhuma);
    },
  );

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

describe('paginarMetrica', () => {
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

  it('para no teto de páginas e marca `completa: false`', async () => {
    const cheia = Array.from({ length: 100 }, (_, i) => `ORD${String(i)}`);
    const getMetricSourceDetail = vi.fn(async () => paginaDeMetrica(43, cheia, 1_000_000));
    const lida = await paginarMetrica({ getMetricSourceDetail } as never, 43);
    expect(getMetricSourceDetail).toHaveBeenCalledTimes(MAX_PAGINAS_POR_METRICA);
    expect(lida.completa).toBe(false);
  });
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
      .mockResolvedValueOnce({ pedidos: [], completa: true });
    await expect(cache.ler('conta-1', 43, carregar)).rejects.toBeInstanceOf(ShopeeConfigError);
    await expect(cache.ler('conta-1', 43, carregar)).resolves.toEqual({
      ok: true,
      valor: { pedidos: [], completa: true },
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
    entradaId: 'entrada-teste',
    origem: { numero: ORDER_SN },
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
