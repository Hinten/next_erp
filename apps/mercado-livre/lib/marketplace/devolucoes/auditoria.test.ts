/**
 * The Mercado Livre devolução verdict builder — one mock fixture per verdict.
 *
 * ⚠️ MOCK ONLY: every id, amount and label below is invented from ML's published
 * reference (no MLB capture exists yet for these endpoints — plan step 0). No
 * real store data.
 */
import { describe, expect, it } from 'vitest';
import {
  ML_AFFECTS_REPUTATION,
  ML_BILLING_DETAIL_TYPE,
  ML_RETURN_STATUS_MONEY,
  mlBillingOrderDetailSchema,
  mlClaimAffectsReputationSchema,
  mlClaimReturnCostSchema,
  mlClaimReturnSchema,
  mlClaimSchema,
  type MlBillingChargeInfo,
  type MlBillingOrderDetail,
} from '@delfrance/integrations-mercado-livre';
import {
  MOTIVO_AUDITORIA_INDISPONIVEL,
  VEREDITO_REPUTACAO_DEVOLUCAO,
  VEREDITO_TARIFAS_DEVOLUCAO,
} from '@delfrance/schemas';
import { parseIsoToMicros } from '@delfrance/core/datetime';

import {
  CLASSE_LINHA_FATURAMENTO,
  type ClaimAuditada,
  type EntradaAuditoriaMl,
  type LeituraMl,
  classificarLinhaFaturamento,
  construirResultadoAuditoriaMl,
} from './auditoria';

const ORDER = '2000000000000101';
const OUTRO_ORDER = '2000000000000999';
const CLAIM_ABERTA = 'opened';
const CLAIM_FECHADA = 'closed';

function ok<T>(valor: T): LeituraMl<T> {
  return { ok: true, valor };
}
function falha(motivo: string): { ok: false; motivo: string } {
  return { ok: false, motivo };
}

function claimAuditada(
  over: {
    id?: number;
    status?: string;
    reputacao?: LeituraMl<Record<string, unknown>>;
    devolucao?: LeituraMl<Record<string, unknown> | null>;
    custo?: LeituraMl<Record<string, unknown> | null>;
  } = {},
): ClaimAuditada {
  const rep = over.reputacao ?? ok({ affects_reputation: ML_AFFECTS_REPUTATION.notAffected });
  const dev = over.devolucao ?? ok({ id: 777001, status_money: ML_RETURN_STATUS_MONEY.refunded });
  const custo = over.custo ?? ok(null);
  return {
    claim: mlClaimSchema.parse({
      id: over.id ?? 9000001,
      resource_id: Number(ORDER),
      resource: 'order',
      status: over.status ?? CLAIM_FECHADA,
      date_created: '2026-12-01T10:00:00.000-03:00',
    }),
    reputacao: rep.ok ? ok(mlClaimAffectsReputationSchema.parse(rep.valor)) : rep,
    devolucao: dev.ok ? ok(dev.valor === null ? null : mlClaimReturnSchema.parse(dev.valor)) : dev,
    custoDevolucao: custo.ok
      ? ok(custo.valor === null ? null : mlClaimReturnCostSchema.parse(custo.valor))
      : custo,
  };
}

function linha(info: Partial<MlBillingChargeInfo>): Record<string, unknown> {
  return { charge_info: { detail_type: ML_BILLING_DETAIL_TYPE.charge, ...info } };
}

const TARIFA_DE_VENDA = linha({
  detail_id: 1,
  transaction_detail: 'Tarifa de venda',
  detail_sub_type: 'CV',
  detail_amount: 18.9,
});
const CUSTO_DEVOLUCAO = linha({
  detail_id: 2,
  transaction_detail: 'Custo de envio da devolução',
  detail_sub_type: 'CXD',
  detail_amount: 23.45,
});
const ESTORNO_TARIFA = linha({
  detail_id: 3,
  detail_type: ML_BILLING_DETAIL_TYPE.bonus,
  transaction_detail: 'Bonificação de tarifa de venda',
  detail_sub_type: 'BV',
  detail_amount: -18.9,
});

function faturamento(...linhas: Record<string, unknown>[]): LeituraMl<MlBillingOrderDetail[]> {
  return ok([mlBillingOrderDetailSchema.parse({ order_id: ORDER, details: linhas })]);
}

function entrada(over: Partial<EntradaAuditoriaMl> = {}): EntradaAuditoriaMl {
  return {
    orderIds: [ORDER],
    claims: [claimAuditada()],
    claimsCompletas: ok(true as const),
    faturamento: faturamento(TARIFA_DE_VENDA),
    ...over,
  };
}

describe('reputação', () => {
  it('afetada — ML answers `affected` (even on an open claim, and beside a not-affected one)', () => {
    const r = construirResultadoAuditoriaMl(
      entrada({
        claims: [
          claimAuditada({ id: 1 }),
          claimAuditada({
            id: 2,
            status: CLAIM_ABERTA,
            reputacao: ok({ affects_reputation: ML_AFFECTS_REPUTATION.affected }),
          }),
        ],
      }),
    );
    expect(r.reputacao.veredito).toBe(VEREDITO_REPUTACAO_DEVOLUCAO.afetada);
    expect(r.reputacao.detalhes.map((d) => d.codigo)).toEqual([
      'claim-1.affects_reputation',
      'claim-2.affects_reputation',
    ]);
    expect(r.reputacao.detalhes[1]?.valorBruto).toContain('affects_reputation=affected');
  });

  it('naoAfetada — every claim CLOSED and ML says not_affected / not_applies', () => {
    const r = construirResultadoAuditoriaMl(
      entrada({
        claims: [
          claimAuditada({ id: 1 }),
          claimAuditada({
            id: 2,
            reputacao: ok({ affects_reputation: ML_AFFECTS_REPUTATION.notApplies }),
          }),
        ],
      }),
    );
    expect(r.reputacao.veredito).toBe(VEREDITO_REPUTACAO_DEVOLUCAO.naoAfetada);
    expect(r.reputacao.motivo).toBeNull();
  });

  it('emRisco — an open claim with has_incentive + due_date, prazoUs copied in µs', () => {
    const due = '2026-12-20T10:00:00.000-03:00';
    const r = construirResultadoAuditoriaMl(
      entrada({
        claims: [
          claimAuditada({
            status: CLAIM_ABERTA,
            reputacao: ok({
              affects_reputation: ML_AFFECTS_REPUTATION.notAffected,
              has_incentive: true,
              due_date: due,
            }),
          }),
        ],
      }),
    );
    expect(r.reputacao.veredito).toBe(VEREDITO_REPUTACAO_DEVOLUCAO.emRisco);
    expect(r.reputacao.prazoUs).toBe(parseIsoToMicros(due));
  });

  it('pendente — an open claim without the incentive pair (MLB today)', () => {
    const r = construirResultadoAuditoriaMl(
      entrada({ claims: [claimAuditada({ status: CLAIM_ABERTA })] }),
    );
    expect(r.reputacao.veredito).toBe(VEREDITO_REPUTACAO_DEVOLUCAO.pendente);
    expect(r.reputacao.prazoUs).toBeNull();
  });

  it('pendente — no claim at all is NOT "not affected"', () => {
    const r = construirResultadoAuditoriaMl(entrada({ claims: [] }));
    expect(r.reputacao.veredito).toBe(VEREDITO_REPUTACAO_DEVOLUCAO.pendente);
    expect(r.reputacao.detalhes[0]?.codigo).toBe('sem-reclamacao');
  });

  it('desconhecido — a 403 on affects-reputation is sem-permissao-metricas, never naoAfetada', () => {
    const r = construirResultadoAuditoriaMl(
      entrada({
        claims: [
          claimAuditada({
            reputacao: falha(MOTIVO_AUDITORIA_INDISPONIVEL.semPermissaoMetricas),
          }),
        ],
      }),
    );
    expect(r.reputacao.veredito).toBe(VEREDITO_REPUTACAO_DEVOLUCAO.desconhecido);
    expect(r.reputacao.motivo).toBe(MOTIVO_AUDITORIA_INDISPONIVEL.semPermissaoMetricas);
  });

  it('desconhecido — an incomplete claim set cannot vouch for "not affected"', () => {
    const r = construirResultadoAuditoriaMl(
      entrada({ claimsCompletas: falha(MOTIVO_AUDITORIA_INDISPONIVEL.erroDoCanal) }),
    );
    expect(r.reputacao.veredito).toBe(VEREDITO_REPUTACAO_DEVOLUCAO.desconhecido);
    expect(r.reputacao.motivo).toBe(MOTIVO_AUDITORIA_INDISPONIVEL.erroDoCanal);
  });

  it('desconhecido — a closed claim with an answer we do not recognise', () => {
    const r = construirResultadoAuditoriaMl(
      entrada({ claims: [claimAuditada({ reputacao: ok({ affects_reputation: 'maybe' }) })] }),
    );
    expect(r.reputacao.veredito).toBe(VEREDITO_REPUTACAO_DEVOLUCAO.desconhecido);
  });
});

describe('tarifas', () => {
  it("cobradas — a return charge is an item, in centavos, with ML's raw label", () => {
    const r = construirResultadoAuditoriaMl(
      entrada({ faturamento: faturamento(TARIFA_DE_VENDA, CUSTO_DEVOLUCAO) }),
    );
    expect(r.tarifas.veredito).toBe(VEREDITO_TARIFAS_DEVOLUCAO.cobradas);
    expect(r.tarifas.itens).toEqual([
      {
        codigo: 'CXD',
        descricao: 'Custo de envio da devolução',
        valorCentavos: 2345,
        fonte: 'billing',
      },
    ]);
    expect(r.tarifas.estornadas).toEqual([]);
  });

  it('nenhuma — billing posted, every claim closed, money released, no return charge', () => {
    const r = construirResultadoAuditoriaMl(entrada());
    expect(r.tarifas.veredito).toBe(VEREDITO_TARIFAS_DEVOLUCAO.nenhuma);
    expect(r.tarifas.itens).toEqual([]);
  });

  it('estornadas — a credited sale fee is listed, and alone is not a charge', () => {
    const r = construirResultadoAuditoriaMl(
      entrada({ faturamento: faturamento(TARIFA_DE_VENDA, ESTORNO_TARIFA) }),
    );
    expect(r.tarifas.veredito).toBe(VEREDITO_TARIFAS_DEVOLUCAO.nenhuma);
    expect(r.tarifas.estornadas).toEqual([
      {
        codigo: 'BV',
        descricao: 'Bonificação de tarifa de venda',
        valorCentavos: 1890,
        fonte: 'billing',
      },
    ]);
  });

  it('estornadas beside cobradas — both lists carry their lines', () => {
    const r = construirResultadoAuditoriaMl(
      entrada({ faturamento: faturamento(TARIFA_DE_VENDA, CUSTO_DEVOLUCAO, ESTORNO_TARIFA) }),
    );
    expect(r.tarifas.veredito).toBe(VEREDITO_TARIFAS_DEVOLUCAO.cobradas);
    expect(r.tarifas.itens).toHaveLength(1);
    expect(r.tarifas.estornadas).toHaveLength(1);
  });

  it('desconhecido — billing 403 is sem-permissao-faturamento, NEVER nenhuma', () => {
    const r = construirResultadoAuditoriaMl(
      entrada({ faturamento: falha(MOTIVO_AUDITORIA_INDISPONIVEL.semPermissaoFaturamento) }),
    );
    expect(r.tarifas.veredito).toBe(VEREDITO_TARIFAS_DEVOLUCAO.desconhecido);
    expect(r.tarifas.motivo).toBe(MOTIVO_AUDITORIA_INDISPONIVEL.semPermissaoFaturamento);
    expect(r.tarifas.itens).toEqual([]);
    // The other half is still answered.
    expect(r.reputacao.veredito).toBe(VEREDITO_REPUTACAO_DEVOLUCAO.naoAfetada);
  });

  describe('pendente — something may still bill', () => {
    it('no billing line yet for the orders', () => {
      const r = construirResultadoAuditoriaMl(entrada({ faturamento: faturamento() }));
      expect(r.tarifas.veredito).toBe(VEREDITO_TARIFAS_DEVOLUCAO.pendente);
    });

    it('a line for ANOTHER order does not count as "billing posted"', () => {
      const r = construirResultadoAuditoriaMl(
        entrada({
          faturamento: ok([
            mlBillingOrderDetailSchema.parse({ order_id: OUTRO_ORDER, details: [TARIFA_DE_VENDA] }),
          ]),
        }),
      );
      expect(r.tarifas.veredito).toBe(VEREDITO_TARIFAS_DEVOLUCAO.pendente);
    });

    it('an open claim', () => {
      const r = construirResultadoAuditoriaMl(
        entrada({ claims: [claimAuditada({ status: CLAIM_ABERTA })] }),
      );
      expect(r.tarifas.veredito).toBe(VEREDITO_TARIFAS_DEVOLUCAO.pendente);
    });

    it('status_money retained', () => {
      const r = construirResultadoAuditoriaMl(
        entrada({
          claims: [
            claimAuditada({
              devolucao: ok({ id: 1, status_money: ML_RETURN_STATUS_MONEY.retained }),
            }),
          ],
        }),
      );
      expect(r.tarifas.veredito).toBe(VEREDITO_TARIFAS_DEVOLUCAO.pendente);
    });

    it('a return cost ML quotes but the billing has not shown', () => {
      const r = construirResultadoAuditoriaMl(
        entrada({ claims: [claimAuditada({ custo: ok({ amount: 21.9, currency_id: 'BRL' }) })] }),
      );
      expect(r.tarifas.veredito).toBe(VEREDITO_TARIFAS_DEVOLUCAO.pendente);
    });

    it('a return-cost read that FAILED is not "no cost quoted"', () => {
      for (const motivo of [
        MOTIVO_AUDITORIA_INDISPONIVEL.erroDoCanal,
        MOTIVO_AUDITORIA_INDISPONIVEL.semPermissaoMetricas,
      ]) {
        const r = construirResultadoAuditoriaMl(
          entrada({ claims: [claimAuditada({ devolucao: ok(null), custo: falha(motivo) })] }),
        );
        expect(r.tarifas.veredito).toBe(VEREDITO_TARIFAS_DEVOLUCAO.pendente);
      }
    });

    it('a Mercado Pago return HOLD with no return charge', () => {
      const r = construirResultadoAuditoriaMl(
        entrada({
          claims: [claimAuditada({ devolucao: ok(null), custo: ok(null) })],
          faturamento: faturamento(
            TARIFA_DE_VENDA,
            linha({ detail_sub_type: 'shipping_return', detail_amount: 30 }),
          ),
        }),
      );
      expect(r.tarifas.veredito).toBe(VEREDITO_TARIFAS_DEVOLUCAO.pendente);
      expect(r.tarifas.itens).toEqual([]);
    });

    it('a return read that failed', () => {
      const r = construirResultadoAuditoriaMl(
        entrada({
          claims: [claimAuditada({ devolucao: falha(MOTIVO_AUDITORIA_INDISPONIVEL.erroDoCanal) })],
        }),
      );
      expect(r.tarifas.veredito).toBe(VEREDITO_TARIFAS_DEVOLUCAO.pendente);
    });

    it('no claim found', () => {
      const r = construirResultadoAuditoriaMl(entrada({ claims: [] }));
      expect(r.tarifas.veredito).toBe(VEREDITO_TARIFAS_DEVOLUCAO.pendente);
    });
  });

  it('ÂNCORA: a return-cost 404 (null) and a claim with no return (null) still allow nenhuma', () => {
    const r = construirResultadoAuditoriaMl(
      entrada({ claims: [claimAuditada({ devolucao: ok(null), custo: ok(null) })] }),
    );
    expect(r.tarifas.veredito).toBe(VEREDITO_TARIFAS_DEVOLUCAO.nenhuma);
  });
});

describe('classificarLinhaFaturamento — near misses', () => {
  const info = (over: Partial<MlBillingChargeInfo>): MlBillingChargeInfo => ({
    detail_id: null,
    transaction_detail: null,
    detail_amount: null,
    detail_type: ML_BILLING_DETAIL_TYPE.charge,
    detail_sub_type: null,
    creation_date_time: null,
    status: null,
    ...over,
  });

  it('a return charge and an unrelated charge on the SAME order classify differently', () => {
    const devolucao = info({ transaction_detail: 'Tarifa por devolução', detail_sub_type: 'TD' });
    const envioDaVenda = info({ transaction_detail: 'Tarifa de envio', detail_sub_type: 'TE' });
    expect(classificarLinhaFaturamento(devolucao)).toBe(CLASSE_LINHA_FATURAMENTO.cobrancaDevolucao);
    expect(classificarLinhaFaturamento(envioDaVenda)).toBe(CLASSE_LINHA_FATURAMENTO.naoRelacionada);
  });

  it('a sale-fee CHARGE is unrelated; the same fee as a BONUS is a reversal', () => {
    const cobranca = info({ transaction_detail: 'Tarifa de venda' });
    const estorno = info({
      transaction_detail: 'Tarifa de venda',
      detail_type: ML_BILLING_DETAIL_TYPE.bonus,
    });
    expect(classificarLinhaFaturamento(cobranca)).toBe(CLASSE_LINHA_FATURAMENTO.naoRelacionada);
    expect(classificarLinhaFaturamento(estorno)).toBe(CLASSE_LINHA_FATURAMENTO.estornoTarifaVenda);
  });

  it('a credited return charge is a return reversal, not a charge', () => {
    expect(
      classificarLinhaFaturamento(
        info({
          transaction_detail: 'Custo de envio da devolução',
          detail_type: ML_BILLING_DETAIL_TYPE.bonus,
        }),
      ),
    ).toBe(CLASSE_LINHA_FATURAMENTO.estornoDevolucao);
  });

  it('Mercado Pago return HOLDS are never fees, even typed CHARGE and labelled as a return', () => {
    for (const codigo of ['shipping_return', 'reserve_for_bpp_shipping_return']) {
      expect(classificarLinhaFaturamento(info({ detail_sub_type: codigo }))).toBe(
        CLASSE_LINHA_FATURAMENTO.retencaoMercadoPago,
      );
    }
    // ÂNCORA: a near-identical token that is NOT a hold is still read as a return charge.
    expect(classificarLinhaFaturamento(info({ detail_sub_type: 'shipping_return_fee' }))).toBe(
      CLASSE_LINHA_FATURAMENTO.cobrancaDevolucao,
    );
  });

  it('an UNKNOWN type is kept only when clearly return-related', () => {
    expect(
      classificarLinhaFaturamento(
        info({ detail_type: 'ADJUSTMENT', transaction_detail: 'Ajuste por devolução' }),
      ),
    ).toBe(CLASSE_LINHA_FATURAMENTO.cobrancaDevolucao);
    expect(
      classificarLinhaFaturamento(
        info({ detail_type: 'ADJUSTMENT', transaction_detail: 'Ajuste de publicidade' }),
      ),
    ).toBe(CLASSE_LINHA_FATURAMENTO.naoRelacionada);
    expect(classificarLinhaFaturamento(info({ detail_type: null }))).toBe(
      CLASSE_LINHA_FATURAMENTO.naoRelacionada,
    );
  });

  it('accents and case do not change the class', () => {
    expect(classificarLinhaFaturamento(info({ transaction_detail: 'DEVOLUCAO' }))).toBe(
      CLASSE_LINHA_FATURAMENTO.cobrancaDevolucao,
    );
  });

  it('the hold line is not counted end to end — never an item, and it keeps the verdict pendente', () => {
    const r = construirResultadoAuditoriaMl(
      entrada({
        faturamento: faturamento(
          TARIFA_DE_VENDA,
          linha({ detail_sub_type: 'reserve_for_bpp_shipping_return', detail_amount: 30 }),
        ),
      }),
    );
    expect(r.tarifas.veredito).toBe(VEREDITO_TARIFAS_DEVOLUCAO.pendente);
    expect(r.tarifas.itens).toEqual([]);
  });
});

describe('referências and caps', () => {
  it('lists the claim, return and order ids', () => {
    const r = construirResultadoAuditoriaMl(entrada());
    expect(r.referencias).toEqual({
      claimIds: ['9000001'],
      returnSns: ['777001'],
      orderIds: [ORDER],
    });
    expect(r.motivoIndisponivel).toBeNull();
  });

  it('never exceeds the stored schema caps (a longer list would make the block unreadable)', () => {
    const muitos = Array.from({ length: 60 }, (_, i) =>
      linha({ detail_id: i, transaction_detail: 'Custo de devolução', detail_amount: 1 }),
    );
    const r = construirResultadoAuditoriaMl(
      entrada({
        orderIds: Array.from({ length: 30 }, (_, i) => String(i + 1)),
        faturamento: ok([mlBillingOrderDetailSchema.parse({ order_id: null, details: muitos })]),
      }),
    );
    expect(r.tarifas.itens).toHaveLength(50);
    expect(r.referencias.orderIds).toHaveLength(20);
  });
});
