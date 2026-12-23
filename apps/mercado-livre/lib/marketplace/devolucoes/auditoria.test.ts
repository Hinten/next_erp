/**
 * The Mercado Livre devolução verdict builder — one mock fixture per verdict.
 *
 * ⚠️ MOCK ONLY: every id, amount and order number below is invented. The SHAPES,
 * field names, sub-type codes (`CVVML`, `BVVML`, `CDSDB` …) and labels mirror what
 * real MLB responses showed in the December 2026 read-only captures — no real
 * store data.
 */
import { describe, expect, it } from 'vitest';
import {
  ML_AFFECTS_REPUTATION,
  ML_BILLING_DETAIL_TYPE,
  ML_RETURN_STATUS_MONEY,
  ML_RETURN_SUBTYPE,
  mlBillingOrderDetailSchema,
  mlClaimAffectsReputationSchema,
  mlClaimReturnCostSchema,
  mlClaimReturnSchema,
  mlClaimSchema,
  type MlBillingChargeInfo,
  type MlBillingOrderDetail,
} from '@delfrance/integrations-mercado-livre';
import {
  ESCOPO_AUDITORIA_DEVOLUCAO,
  MOTIVO_AUDITORIA_INDISPONIVEL,
  VEREDITO_REPUTACAO_DEVOLUCAO,
  VEREDITO_TARIFAS_DEVOLUCAO,
} from '@delfrance/schemas';
import { parseIsoToMicros } from '@delfrance/core/datetime';

import {
  CLASSE_LINHA_FATURAMENTO,
  FONTE_AUDITORIA_ML,
  NOTA_COBERTURA_ML_APLICADA,
  type ClaimAuditada,
  type EntradaAuditoriaMl,
  type LeituraMl,
  classificarLinhaFaturamento,
  construirResultadoAuditoriaMl,
  indexarFaturamento,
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

/** One `orders[]` entry of a v2 return — quantities as the decimal STRINGS MLB sends. */
function pedidoDevolvido(orderId: string, total = '1.0', devolvida = total) {
  return {
    order_id: Number(orderId),
    item_id: 'MLB0000000001',
    context_type: 'order',
    total_quantity: total,
    return_quantity: devolvida,
    variation_id: 1,
  };
}

/** When the mock return's own lifecycle closed — real v2 returns carry `date_closed`. */
const RETURN_FECHADA_EM = '2026-12-08T10:00:00.000-03:00';

/** A settled, refunded, TOTAL return of `orders` — the shape of a real v2 return body. */
function devolucaoReembolsada(
  over: Record<string, unknown> = {},
  orders: Record<string, unknown>[] = [pedidoDevolvido(ORDER)],
): Record<string, unknown> {
  return {
    id: 777001,
    status: 'delivered',
    status_money: ML_RETURN_STATUS_MONEY.refunded,
    subtype: ML_RETURN_SUBTYPE.returnTotal,
    resource_type: 'order',
    shipments: [{ shipment_id: 5550001, status: 'delivered', type: 'return' }],
    orders,
    date_closed: RETURN_FECHADA_EM,
    ...over,
  };
}

function claimAuditada(
  over: {
    id?: number;
    status?: string;
    reputacao?: LeituraMl<Record<string, unknown>>;
    devolucao?: LeituraMl<Record<string, unknown> | null>;
    custo?: LeituraMl<Record<string, unknown> | null>;
    resolution?: Record<string, unknown> | null;
  } = {},
): ClaimAuditada {
  const rep = over.reputacao ?? ok({ affects_reputation: ML_AFFECTS_REPUTATION.notAffected });
  const dev = over.devolucao ?? ok(devolucaoReembolsada());
  const custo = over.custo ?? ok(null);
  return {
    claim: mlClaimSchema.parse({
      id: over.id ?? 9000001,
      resource_id: Number(ORDER),
      resource: 'order',
      status: over.status ?? CLAIM_FECHADA,
      date_created: '2026-12-01T10:00:00.000-03:00',
      resolution: over.resolution ?? null,
    }),
    reputacao: rep.ok ? ok(mlClaimAffectsReputationSchema.parse(rep.valor)) : rep,
    devolucao: dev.ok ? ok(dev.valor === null ? null : mlClaimReturnSchema.parse(dev.valor)) : dev,
    custoDevolucao: custo.ok
      ? ok(custo.valor === null ? null : mlClaimReturnCostSchema.parse(custo.valor))
      : custo,
  };
}

function linha(info: Partial<MlBillingChargeInfo>): Record<string, unknown> {
  return {
    charge_info: { detail_type: ML_BILLING_DETAIL_TYPE.charge, charge_bonified_id: null, ...info },
    // The untyped context blocks a real line carries — passthrough.
    discount_info: { charge_amount_without_discount: 0, discount_amount: 0 },
    marketplace_info: { marketplace: 'CORE' },
    currency_info: { currency_id: 'BRL' },
  };
}

/** A CHARGE line as MLB sends it: a sub-type code, its label, a POSITIVE amount. */
function cobranca(id: number, sub: string, rotulo: string, valor: number) {
  return linha({
    detail_id: id,
    detail_sub_type: sub,
    transaction_detail: rotulo,
    detail_amount: valor,
  });
}
/** A BONUS line: positive amount too; `charge_bonified_id` names the CHARGE it cancels. */
function bonus(id: number, sub: string, rotulo: string, valor: number, cancela: number | null) {
  return linha({
    detail_id: id,
    detail_type: ML_BILLING_DETAIL_TYPE.bonus,
    detail_sub_type: sub,
    transaction_detail: rotulo,
    detail_amount: valor,
    charge_bonified_id: cancela,
  });
}

const CVVML = cobranca(101, 'CVVML', 'Custo por vender no Mercado Livre', 18.9);
const BVVML = bonus(201, 'BVVML', 'Cancelamento do Custo por vender no Mercado Livre', 18.9, 101);
const CVVPRC = cobranca(102, 'CVVPRC', 'Custo por cobrar no Mercado Pago', 2.1);
const BVVPRC = bonus(202, 'BVVPRC', 'Cancelamento do Custo por cobrar no Mercado Pago', 2.1, 102);
const CVVFN = cobranca(103, 'CVVFN', 'Taxa de parcelamento', 4.4);
const BVVFN = bonus(203, 'BVVFN', 'Cancelamento da taxa de parcelamento', 4.4, 103);
const CXDE = cobranca(104, 'CXDE', 'Tarifa de envio extra ou intermunicipal', 12.3);
const BXDE = bonus(
  204,
  'BXDE',
  'Cancelamento da tarifa de envio extra ou intermunicipal',
  12.3,
  104,
);
const CDSDB = cobranca(105, 'CDSDB', 'Tarifa de devolução', 9.75);

function faturamento(...linhas: Record<string, unknown>[]): LeituraMl<MlBillingOrderDetail[]> {
  return ok([mlBillingOrderDetailSchema.parse({ order_id: ORDER, details: linhas })]);
}

function entrada(over: Partial<EntradaAuditoriaMl> = {}): EntradaAuditoriaMl {
  return {
    orderIds: [ORDER],
    pedidosConfirmados: true,
    escopo: ESCOPO_AUDITORIA_DEVOLUCAO.venda,
    claims: [claimAuditada()],
    claimsCompletas: ok(true as const),
    // The sale fee charged, then given back by its BONUS — nothing kept.
    faturamento: faturamento(CVVML, BVVML),
    ...over,
  };
}

const codigos = (valores: readonly { codigo: string }[]) => valores.map((v) => v.codigo);
const fontes = (valores: readonly { codigo: string; fonte: string }[]) =>
  Object.fromEntries(valores.map((v) => [v.codigo, v.fonte]));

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
  it("cobradas — a return charge is an item, in centavos, with ML's raw code and label", () => {
    const r = construirResultadoAuditoriaMl(
      entrada({ faturamento: faturamento(CVVML, BVVML, CDSDB) }),
    );
    expect(r.tarifas.veredito).toBe(VEREDITO_TARIFAS_DEVOLUCAO.cobradas);
    expect(r.tarifas.itens).toEqual([
      {
        codigo: 'CDSDB',
        descricao: 'Tarifa de devolução',
        valorCentavos: 975,
        fonte: FONTE_AUDITORIA_ML.billing,
      },
    ]);
    expect(r.tarifas.estornadas).toEqual([
      {
        codigo: 'BVVML',
        descricao: 'Cancelamento do Custo por vender no Mercado Livre',
        valorCentavos: 1890,
        fonte: FONTE_AUDITORIA_ML.billing,
      },
    ]);
  });

  it('nenhuma — billing posted, every claim closed, every sale fee given back, no return charge', () => {
    const r = construirResultadoAuditoriaMl(entrada());
    expect(r.tarifas.veredito).toBe(VEREDITO_TARIFAS_DEVOLUCAO.nenhuma);
    expect(r.tarifas.itens).toEqual([]);
  });

  describe('BONUS ↔ CHARGE by charge_bonified_id (the real MLB shape)', () => {
    it('every sale fee cancelled by its BONUS ⇒ no item, every BONUS listed once with its label', () => {
      const r = construirResultadoAuditoriaMl(
        entrada({
          faturamento: faturamento(CVVPRC, CVVFN, CVVML, CXDE, BVVML, BVVFN, BVVPRC, BXDE),
        }),
      );
      expect(r.tarifas.veredito).toBe(VEREDITO_TARIFAS_DEVOLUCAO.nenhuma);
      expect(r.tarifas.itens).toEqual([]);
      expect(codigos(r.tarifas.estornadas)).toEqual(['BVVML', 'BVVFN', 'BVVPRC', 'BXDE']);
      expect(r.tarifas.estornadas.map((e) => e.valorCentavos)).toEqual([1890, 440, 210, 1230]);
      expect(r.tarifas.estornadas[3]?.descricao).toBe(
        'Cancelamento da tarifa de envio extra ou intermunicipal',
      );
    });

    it('NEAR MISS: a BONUS that names ANOTHER detail_id does not cancel this CHARGE', () => {
      const bonusDeOutra = bonus(
        201,
        'BVVML',
        'Cancelamento do Custo por vender no Mercado Livre',
        18.9,
        999,
      );
      const r = construirResultadoAuditoriaMl(
        entrada({ faturamento: faturamento(CVVML, bonusDeOutra) }),
      );
      expect(r.tarifas.veredito).toBe(VEREDITO_TARIFAS_DEVOLUCAO.cobradas);
      expect(r.tarifas.itens).toEqual([
        {
          codigo: 'CVVML',
          descricao: 'Custo por vender no Mercado Livre',
          valorCentavos: 1890,
          fonte: FONTE_AUDITORIA_ML.vendaNaoEstornada,
        },
      ]);
      // The orphan BONUS is still money given back — listed once, never netted.
      expect(codigos(r.tarifas.estornadas)).toEqual(['BVVML']);
    });

    it('a BONUS with no matching CHARGE in the list is listed once and counts nothing else', () => {
      const r = construirResultadoAuditoriaMl(entrada({ faturamento: faturamento(BVVML) }));
      expect(r.tarifas.veredito).toBe(VEREDITO_TARIFAS_DEVOLUCAO.nenhuma);
      expect(r.tarifas.itens).toEqual([]);
      expect(r.tarifas.estornadas).toHaveLength(1);
    });

    it('a cancelled sale fee CHARGED AGAIN later is real money kept (the re-charge has no BONUS)', () => {
      const recobrado = cobranca(301, 'CVVML', 'Custo por vender no Mercado Livre', 18.9);
      const recobradoPrc = cobranca(302, 'CVVPRC', 'Custo por cobrar no Mercado Pago', 2.1);
      const r = construirResultadoAuditoriaMl(
        entrada({
          faturamento: faturamento(
            CVVPRC,
            CVVML,
            CXDE,
            CDSDB,
            BVVML,
            BVVPRC,
            recobradoPrc,
            recobrado,
          ),
        }),
      );
      expect(r.tarifas.veredito).toBe(VEREDITO_TARIFAS_DEVOLUCAO.cobradas);
      expect(codigos(r.tarifas.itens)).toEqual(['CXDE', 'CDSDB', 'CVVPRC', 'CVVML']);
      expect(fontes(r.tarifas.itens)).toEqual({
        CDSDB: FONTE_AUDITORIA_ML.billing,
        CXDE: FONTE_AUDITORIA_ML.vendaNaoEstornada,
        CVVPRC: FONTE_AUDITORIA_ML.vendaNaoEstornada,
        CVVML: FONTE_AUDITORIA_ML.vendaNaoEstornada,
      });
      expect(r.tarifas.itens.reduce((s, i) => s + i.valorCentavos, 0)).toBe(
        1230 + 975 + 210 + 1890,
      );
      expect(codigos(r.tarifas.estornadas)).toEqual(['BVVML', 'BVVPRC']);
    });

    it('a CDSDB cancelled by a BONUS is given back: no item, its BONUS is a return reversal', () => {
      const estornoDevolucao = bonus(205, 'BDSDB', 'Cancelamento da tarifa', 9.75, 105);
      const r = construirResultadoAuditoriaMl(
        entrada({ faturamento: faturamento(CVVML, BVVML, CDSDB, estornoDevolucao) }),
      );
      expect(r.tarifas.veredito).toBe(VEREDITO_TARIFAS_DEVOLUCAO.nenhuma);
      expect(r.tarifas.itens).toEqual([]);
      expect(codigos(r.tarifas.estornadas)).toEqual(['BVVML', 'BDSDB']);
    });
  });

  describe('un-refunded sale fees (venda-nao-estornada) — only on a total, settled return', () => {
    it('PARTIAL return (return_quantity < total_quantity): only the return charge counts', () => {
      const r = construirResultadoAuditoriaMl(
        entrada({
          claims: [
            claimAuditada({
              devolucao: ok(
                devolucaoReembolsada({ subtype: null }, [pedidoDevolvido(ORDER, '2.0', '1.0')]),
              ),
            }),
          ],
          faturamento: faturamento(CVVML, CXDE, CDSDB),
        }),
      );
      expect(r.tarifas.veredito).toBe(VEREDITO_TARIFAS_DEVOLUCAO.cobradas);
      expect(codigos(r.tarifas.itens)).toEqual(['CDSDB']);
    });

    it('NEAR MISS: the same quantities EQUAL (sent as "2.0" strings) is total — the kept fees count', () => {
      const r = construirResultadoAuditoriaMl(
        entrada({
          claims: [
            claimAuditada({
              devolucao: ok(
                devolucaoReembolsada({ subtype: null }, [pedidoDevolvido(ORDER, '2.0', '2.0')]),
              ),
            }),
          ],
          faturamento: faturamento(CVVML, CXDE, CDSDB),
        }),
      );
      expect(codigos(r.tarifas.itens)).toEqual(['CVVML', 'CXDE', 'CDSDB']);
    });

    it('a return PARTIAL on one order of a pack withholds the kept fees of THAT order only', () => {
      const r = construirResultadoAuditoriaMl(
        entrada({
          orderIds: [ORDER, OUTRO_ORDER],
          claims: [
            claimAuditada({
              devolucao: ok(
                devolucaoReembolsada({ subtype: null }, [
                  pedidoDevolvido(ORDER),
                  pedidoDevolvido(OUTRO_ORDER, '3.0', '1.0'),
                ]),
              ),
            }),
          ],
          faturamento: ok([
            mlBillingOrderDetailSchema.parse({ order_id: ORDER, details: [CVVML, CDSDB] }),
            mlBillingOrderDetailSchema.parse({ order_id: OUTRO_ORDER, details: [CXDE] }),
          ]),
        }),
      );
      expect(r.tarifas.veredito).toBe(VEREDITO_TARIFAS_DEVOLUCAO.cobradas);
      expect(codigos(r.tarifas.itens)).toEqual(['CVVML', 'CDSDB']);
    });

    it.each([
      ['the order says part of it came back', [pedidoDevolvido(ORDER, '3.0', '1.0')]],
      ['only the subtype says so', []],
      ['the quantities are unreadable', [{ ...pedidoDevolvido(ORDER), return_quantity: null }]],
    ])('a partial return keeps no sale fee when %s', (_nome, orders) => {
      const r = construirResultadoAuditoriaMl(
        entrada({
          claims: [
            claimAuditada({
              devolucao: ok(
                devolucaoReembolsada({ subtype: ML_RETURN_SUBTYPE.returnPartial }, orders),
              ),
            }),
          ],
          faturamento: faturamento(CVVML),
        }),
      );
      expect(r.tarifas.veredito).toBe(VEREDITO_TARIFAS_DEVOLUCAO.nenhuma);
      expect(r.tarifas.itens).toEqual([]);
    });

    it('NEAR MISS: a return partial for the PACK, but total for the audited order, keeps its fee', () => {
      const r = construirResultadoAuditoriaMl(
        entrada({
          escopo: ESCOPO_AUDITORIA_DEVOLUCAO.pedidos,
          claims: [
            claimAuditada({
              devolucao: ok(
                devolucaoReembolsada({ subtype: ML_RETURN_SUBTYPE.returnPartial }, [
                  pedidoDevolvido(ORDER),
                  pedidoDevolvido(OUTRO_ORDER, '3.0', '1.0'),
                ]),
              ),
            }),
          ],
          faturamento: faturamento(CVVML),
        }),
      );
      expect(r.tarifas.veredito).toBe(VEREDITO_TARIFAS_DEVOLUCAO.cobradas);
      expect(codigos(r.tarifas.itens)).toEqual(['CVVML']);
      expect(r.escopo).toBe(ESCOPO_AUDITORIA_DEVOLUCAO.pedidos);
    });

    it('a refunded return that names none of the audited orders leaves the fee waiting', () => {
      const r = construirResultadoAuditoriaMl(
        entrada({
          claims: [
            claimAuditada({
              devolucao: ok(devolucaoReembolsada({}, [pedidoDevolvido(OUTRO_ORDER)])),
            }),
          ],
          faturamento: faturamento(CVVML),
        }),
      );
      expect(r.tarifas.veredito).toBe(VEREDITO_TARIFAS_DEVOLUCAO.pendente);
    });

    it('a pack sibling no return covers keeps its fees out of the audit', () => {
      const r = construirResultadoAuditoriaMl(
        entrada({
          orderIds: [ORDER, OUTRO_ORDER],
          faturamento: ok([
            mlBillingOrderDetailSchema.parse({ order_id: ORDER, details: [CVVML, BVVML] }),
            mlBillingOrderDetailSchema.parse({
              order_id: OUTRO_ORDER,
              details: [cobranca(401, 'CVVML', 'Custo por vender no Mercado Livre', 7)],
            }),
          ]),
        }),
      );
      expect(r.tarifas.veredito).toBe(VEREDITO_TARIFAS_DEVOLUCAO.nenhuma);
      expect(r.tarifas.itens).toEqual([]);
    });

    it('NEAR MISS: once the return covers that sibling too, its kept fee is an item', () => {
      const r = construirResultadoAuditoriaMl(
        entrada({
          orderIds: [ORDER, OUTRO_ORDER],
          claims: [
            claimAuditada({
              devolucao: ok(
                devolucaoReembolsada({}, [pedidoDevolvido(ORDER), pedidoDevolvido(OUTRO_ORDER)]),
              ),
            }),
          ],
          faturamento: ok([
            mlBillingOrderDetailSchema.parse({ order_id: ORDER, details: [CVVML, BVVML] }),
            mlBillingOrderDetailSchema.parse({
              order_id: OUTRO_ORDER,
              details: [cobranca(401, 'CVVML', 'Custo por vender no Mercado Livre', 7)],
            }),
          ]),
        }),
      );
      expect(r.tarifas.veredito).toBe(VEREDITO_TARIFAS_DEVOLUCAO.cobradas);
      expect(r.tarifas.itens).toEqual([
        {
          codigo: 'CVVML',
          descricao: 'Custo por vender no Mercado Livre',
          valorCentavos: 700,
          fonte: FONTE_AUDITORIA_ML.vendaNaoEstornada,
        },
      ]);
    });

    it('money NOT refunded to the buyer (status_money available): the sale stands, fees are not the return’s', () => {
      const r = construirResultadoAuditoriaMl(
        entrada({
          claims: [
            claimAuditada({
              devolucao: ok(
                devolucaoReembolsada({ status_money: ML_RETURN_STATUS_MONEY.available }),
              ),
            }),
          ],
          faturamento: faturamento(CVVML),
        }),
      );
      expect(r.tarifas.veredito).toBe(VEREDITO_TARIFAS_DEVOLUCAO.nenhuma);
    });

    it('an un-cancelled sale fee on a return still moving is pendente — even beside a return charge', () => {
      const r = construirResultadoAuditoriaMl(
        entrada({
          claims: [claimAuditada({ status: CLAIM_ABERTA })],
          faturamento: faturamento(CVVML, CDSDB),
        }),
      );
      expect(r.tarifas.veredito).toBe(VEREDITO_TARIFAS_DEVOLUCAO.pendente);
      // What is known so far is kept; the sale fee is not (yet) an item.
      expect(codigos(r.tarifas.itens)).toEqual(['CDSDB']);
    });

    it('an OPEN claim with a return charge already billed stays pendente — cobradas is final', () => {
      const r = construirResultadoAuditoriaMl(
        entrada({
          claims: [claimAuditada({ status: CLAIM_ABERTA })],
          faturamento: faturamento(CVVML, BVVML, CDSDB),
        }),
      );
      // A later return charge (e.g. the shipping once a hold settles) must
      // still be recorded, so the shared fold must not conclude yet.
      expect(r.tarifas.veredito).toBe(VEREDITO_TARIFAS_DEVOLUCAO.pendente);
      expect(codigos(r.tarifas.itens)).toEqual(['CDSDB']);
    });

    it('NEAR MISS: the same return charge on a closed, settled return is cobradas', () => {
      const r = construirResultadoAuditoriaMl(
        entrada({ faturamento: faturamento(CVVML, BVVML, CDSDB) }),
      );
      expect(r.tarifas.veredito).toBe(VEREDITO_TARIFAS_DEVOLUCAO.cobradas);
      expect(codigos(r.tarifas.itens)).toEqual(['CDSDB']);
    });

    it('a return charge on a return read but NOT closed (no date_closed) stays pendente', () => {
      const r = construirResultadoAuditoriaMl(
        entrada({
          claims: [claimAuditada({ devolucao: ok(devolucaoReembolsada({ date_closed: null })) })],
          faturamento: faturamento(CVVML, BVVML, CDSDB),
        }),
      );
      expect(r.tarifas.veredito).toBe(VEREDITO_TARIFAS_DEVOLUCAO.pendente);
    });

    it('a return charge with the return money still RETAINED stays pendente', () => {
      const r = construirResultadoAuditoriaMl(
        entrada({
          claims: [
            claimAuditada({
              devolucao: ok(
                devolucaoReembolsada({ status_money: ML_RETURN_STATUS_MONEY.retained }),
              ),
            }),
          ],
          faturamento: faturamento(CVVML, BVVML, CDSDB),
        }),
      );
      expect(r.tarifas.veredito).toBe(VEREDITO_TARIFAS_DEVOLUCAO.pendente);
    });

    it('a return read that FAILED (rate limit) leaves an un-cancelled fee pendente', () => {
      const r = construirResultadoAuditoriaMl(
        entrada({
          claims: [claimAuditada({ devolucao: falha(MOTIVO_AUDITORIA_INDISPONIVEL.erroDoCanal) })],
          faturamento: faturamento(CVVML, CDSDB),
        }),
      );
      expect(r.tarifas.veredito).toBe(VEREDITO_TARIFAS_DEVOLUCAO.pendente);
    });

    it('a refunded return whose orders cannot be read is pendente, never a guess', () => {
      const r = construirResultadoAuditoriaMl(
        entrada({
          claims: [claimAuditada({ devolucao: ok(devolucaoReembolsada({ orders: 'drift' })) })],
          faturamento: faturamento(CVVML),
        }),
      );
      expect(r.tarifas.veredito).toBe(VEREDITO_TARIFAS_DEVOLUCAO.pendente);
      expect(r.tarifas.itens).toEqual([]);
    });

    it('NEAR MISS: the same unreadable coverage with every fee given back is nenhuma', () => {
      const r = construirResultadoAuditoriaMl(
        entrada({
          claims: [claimAuditada({ devolucao: ok(devolucaoReembolsada({ orders: 'drift' })) })],
        }),
      );
      expect(r.tarifas.veredito).toBe(VEREDITO_TARIFAS_DEVOLUCAO.nenhuma);
    });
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
            mlBillingOrderDetailSchema.parse({ order_id: OUTRO_ORDER, details: [CVVML, BVVML] }),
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
              devolucao: ok(
                devolucaoReembolsada({ status_money: ML_RETURN_STATUS_MONEY.retained }),
              ),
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
            CVVML,
            BVVML,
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

describe('tarifas — kept sale fees never conclude before the return itself has', () => {
  /** The real closing shape of a claims-search `resolution` (mock values). */
  const RESOLUCAO = {
    reason: 'item_returned',
    benefited: ['complainant'],
    closed_by: 'mediator',
    date_created: '2026-12-05T10:00:00.000-03:00',
  };
  const CUSTO_COTADO = ok({ amount: 23.4, currency_id: 'BRL' });
  const RETENCAO = linha({ detail_sub_type: 'shipping_return', detail_amount: 23.4 });

  it('a kept sale fee beside a return cost ML QUOTES but has not billed is pendente', () => {
    const r = construirResultadoAuditoriaMl(
      entrada({
        claims: [claimAuditada({ custo: CUSTO_COTADO })],
        faturamento: faturamento(CVVML, BVVML, CXDE),
      }),
    );
    expect(r.tarifas.veredito).toBe(VEREDITO_TARIFAS_DEVOLUCAO.pendente);
    // What is known so far is kept.
    expect(fontes(r.tarifas.itens)).toEqual({ CXDE: FONTE_AUDITORIA_ML.vendaNaoEstornada });
  });

  it('NEAR MISS: the same quoted cost once the CDSDB is billed is cobradas', () => {
    const r = construirResultadoAuditoriaMl(
      entrada({
        claims: [claimAuditada({ custo: CUSTO_COTADO })],
        faturamento: faturamento(CVVML, BVVML, CXDE, CDSDB),
      }),
    );
    expect(r.tarifas.veredito).toBe(VEREDITO_TARIFAS_DEVOLUCAO.cobradas);
    expect(codigos(r.tarifas.itens)).toEqual(['CXDE', 'CDSDB']);
  });

  it('a kept sale fee beside a FAILED return-cost read is pendente', () => {
    const r = construirResultadoAuditoriaMl(
      entrada({
        claims: [claimAuditada({ custo: falha(MOTIVO_AUDITORIA_INDISPONIVEL.erroDoCanal) })],
        faturamento: faturamento(CVVML, BVVML, CXDE),
      }),
    );
    expect(r.tarifas.veredito).toBe(VEREDITO_TARIFAS_DEVOLUCAO.pendente);
  });

  it('a kept sale fee beside a Mercado Pago return HOLD is pendente', () => {
    const r = construirResultadoAuditoriaMl(
      entrada({ faturamento: faturamento(CVVML, BVVML, CXDE, RETENCAO) }),
    );
    expect(r.tarifas.veredito).toBe(VEREDITO_TARIFAS_DEVOLUCAO.pendente);
    expect(codigos(r.tarifas.itens)).toEqual(['CXDE']);
  });

  it('a Mercado Pago return HOLD keeps the half pendente even once the CDSDB is billed', () => {
    // The hold is return money still undecided: it can settle into a charge,
    // and `cobradas` is final.
    const r = construirResultadoAuditoriaMl(
      entrada({ faturamento: faturamento(CVVML, BVVML, CXDE, RETENCAO, CDSDB) }),
    );
    expect(r.tarifas.veredito).toBe(VEREDITO_TARIFAS_DEVOLUCAO.pendente);
    expect(codigos(r.tarifas.itens)).toEqual(['CXDE', 'CDSDB']);
  });

  it('NEAR MISS: the same CDSDB with no hold left is cobradas', () => {
    const r = construirResultadoAuditoriaMl(
      entrada({ faturamento: faturamento(CVVML, BVVML, CXDE, CDSDB) }),
    );
    expect(r.tarifas.veredito).toBe(VEREDITO_TARIFAS_DEVOLUCAO.cobradas);
  });

  it('NEAR MISS: a kept sale fee with no cost quoted, no hold, everything closed is cobradas', () => {
    const r = construirResultadoAuditoriaMl(
      entrada({ faturamento: faturamento(CVVML, BVVML, CXDE) }),
    );
    expect(r.tarifas.veredito).toBe(VEREDITO_TARIFAS_DEVOLUCAO.cobradas);
  });

  it('a refunded TOTAL return whose own lifecycle is still open (no date_closed) keeps the kept fees pendente', () => {
    // ML re-charged refunded sale fees on the day the return CLOSED, days after
    // the refund: a final verdict before that would never record them.
    const aberta = devolucaoReembolsada({ status: 'shipped', date_closed: null });
    const r = construirResultadoAuditoriaMl(
      entrada({
        claims: [claimAuditada({ devolucao: ok(aberta) })],
        faturamento: faturamento(CVVML, BVVML, CXDE, CDSDB),
      }),
    );
    expect(r.tarifas.veredito).toBe(VEREDITO_TARIFAS_DEVOLUCAO.pendente);
    expect(codigos(r.tarifas.itens)).toEqual(['CDSDB']);
  });

  it('NEAR MISS: the same return delivered with date_closed set is cobradas, the kept fee an item', () => {
    const r = construirResultadoAuditoriaMl(
      entrada({ faturamento: faturamento(CVVML, BVVML, CXDE, CDSDB) }),
    );
    expect(r.tarifas.veredito).toBe(VEREDITO_TARIFAS_DEVOLUCAO.cobradas);
    expect(codigos(r.tarifas.itens)).toEqual(['CXDE', 'CDSDB']);
  });

  it('a drifted date_closed degrades to null (not closed), never a failed return read', () => {
    expect(
      mlClaimReturnSchema.parse(devolucaoReembolsada({ date_closed: 12345 })).date_closed,
    ).toBe(null);
    expect(
      mlClaimReturnSchema.parse(devolucaoReembolsada({ date_closed: undefined })).date_closed,
    ).toBe(null);
    expect(mlClaimReturnSchema.parse(devolucaoReembolsada()).date_closed).toBe(RETURN_FECHADA_EM);
  });

  it('a BONUS SMALLER than its CHARGE leaves the remainder kept, under the CHARGE’s code', () => {
    const parcial = bonus(
      201,
      'BVVML',
      'Cancelamento do Custo por vender no Mercado Livre',
      10,
      101,
    );
    const r = construirResultadoAuditoriaMl(entrada({ faturamento: faturamento(CVVML, parcial) }));
    expect(r.tarifas.veredito).toBe(VEREDITO_TARIFAS_DEVOLUCAO.cobradas);
    expect(r.tarifas.itens).toEqual([
      {
        codigo: 'CVVML',
        descricao: 'Custo por vender no Mercado Livre',
        valorCentavos: 890,
        fonte: FONTE_AUDITORIA_ML.vendaNaoEstornada,
      },
    ]);
    // The BONUS is listed with its own amount, once.
    expect(r.tarifas.estornadas.map((e) => e.valorCentavos)).toEqual([1000]);
  });

  it('NEAR MISS: two BONUS lines that together give back the whole CHARGE leave nothing kept', () => {
    const b1 = bonus(201, 'BVVML', 'Cancelamento do Custo por vender no Mercado Livre', 10, 101);
    const b2 = bonus(206, 'BVVML', 'Cancelamento do Custo por vender no Mercado Livre', 8.9, 101);
    const r = construirResultadoAuditoriaMl(entrada({ faturamento: faturamento(CVVML, b1, b2) }));
    expect(r.tarifas.veredito).toBe(VEREDITO_TARIFAS_DEVOLUCAO.nenhuma);
    expect(r.tarifas.itens).toEqual([]);
    expect(codigos(r.tarifas.estornadas)).toEqual(['BVVML', 'BVVML']);
  });

  it('a return charge bonified only in part is still the return’s, for its remainder', () => {
    const parcial = bonus(205, 'BDSDB', 'Cancelamento da tarifa', 4.75, 105);
    const contexto = indexarFaturamento(
      [CDSDB, parcial].map((l) => l.charge_info as MlBillingChargeInfo),
    );
    expect(classificarLinhaFaturamento(CDSDB.charge_info as MlBillingChargeInfo, contexto)).toBe(
      CLASSE_LINHA_FATURAMENTO.cobrancaDevolucao,
    );
    const r = construirResultadoAuditoriaMl(
      entrada({ faturamento: faturamento(CVVML, BVVML, CDSDB, parcial) }),
    );
    expect(r.tarifas.itens.map((i) => [i.codigo, i.valorCentavos, i.fonte])).toEqual([
      ['CDSDB', 500, FONTE_AUDITORIA_ML.billing],
    ]);
  });

  it('a claim closed WITH ML coverage applied flags the kept sale fees, not the return charge', () => {
    const r = construirResultadoAuditoriaMl(
      entrada({
        claims: [claimAuditada({ resolution: { ...RESOLUCAO, applied_coverage: true } })],
        faturamento: faturamento(CVVML, BVVML, CXDE, CDSDB),
      }),
    );
    expect(r.tarifas.veredito).toBe(VEREDITO_TARIFAS_DEVOLUCAO.cobradas);
    const porCodigo = Object.fromEntries(r.tarifas.itens.map((i) => [i.codigo, i.descricao]));
    expect(porCodigo.CXDE).toBe(
      `Tarifa de envio extra ou intermunicipal — ${NOTA_COBERTURA_ML_APLICADA}`,
    );
    expect(porCodigo.CDSDB).toBe('Tarifa de devolução');
    // Same money either way.
    expect(r.tarifas.itens.map((i) => i.valorCentavos)).toEqual([1230, 975]);
  });

  it('NEAR MISS: applied_coverage false or absent leaves the kept fee’s label as ML sent it', () => {
    for (const resolution of [{ ...RESOLUCAO, applied_coverage: false }, RESOLUCAO, null]) {
      const r = construirResultadoAuditoriaMl(
        entrada({
          claims: [claimAuditada({ resolution })],
          faturamento: faturamento(CVVML, BVVML, CXDE),
        }),
      );
      expect(r.tarifas.itens.map((i) => i.descricao)).toEqual([
        'Tarifa de envio extra ou intermunicipal',
      ]);
    }
  });
});

describe('classificarLinhaFaturamento — near misses', () => {
  const info = (over: Partial<MlBillingChargeInfo>): MlBillingChargeInfo => ({
    detail_id: null,
    charge_bonified_id: null,
    transaction_detail: null,
    detail_amount: null,
    detail_type: ML_BILLING_DETAIL_TYPE.charge,
    detail_sub_type: null,
    creation_date_time: null,
    status: null,
    ...over,
  });

  it('a return charge and the sale’s own shipping surcharge classify differently', () => {
    const devolucao = info({ transaction_detail: 'Tarifa de devolução', detail_sub_type: 'CDSDB' });
    const envioDaVenda = info({
      transaction_detail: 'Tarifa de envio extra ou intermunicipal',
      detail_sub_type: 'CXDE',
    });
    expect(classificarLinhaFaturamento(devolucao)).toBe(CLASSE_LINHA_FATURAMENTO.cobrancaDevolucao);
    expect(classificarLinhaFaturamento(envioDaVenda)).toBe(
      CLASSE_LINHA_FATURAMENTO.tarifaVendaNaoEstornada,
    );
  });

  it('CDSDB is a return charge by its CODE, even with a label we would not match', () => {
    expect(
      classificarLinhaFaturamento(info({ detail_sub_type: 'CDSDB', transaction_detail: 'Tarifa' })),
    ).toBe(CLASSE_LINHA_FATURAMENTO.cobrancaDevolucao);
    // ÂNCORA: a code one letter off is not.
    expect(
      classificarLinhaFaturamento(info({ detail_sub_type: 'CDSDX', transaction_detail: 'Tarifa' })),
    ).toBe(CLASSE_LINHA_FATURAMENTO.tarifaVendaNaoEstornada);
  });

  it('a sale-fee CHARGE alone is kept (un-cancelled); the same fee as a BONUS is a reversal', () => {
    // Before the captures this CHARGE read as `naoRelacionada` — the sale fee was
    // assumed irrelevant. It is money the seller keeps paying unless a BONUS cancels it.
    const cobrancaVenda = info({
      detail_id: 11,
      detail_sub_type: 'CVVML',
      transaction_detail: 'Custo por vender no Mercado Livre',
    });
    const estorno = info({
      detail_id: 12,
      detail_type: ML_BILLING_DETAIL_TYPE.bonus,
      detail_sub_type: 'BVVML',
      transaction_detail: 'Cancelamento do Custo por vender no Mercado Livre',
      charge_bonified_id: 11,
    });
    expect(classificarLinhaFaturamento(cobrancaVenda)).toBe(
      CLASSE_LINHA_FATURAMENTO.tarifaVendaNaoEstornada,
    );
    expect(classificarLinhaFaturamento(estorno)).toBe(CLASSE_LINHA_FATURAMENTO.estornoTarifaVenda);
    // With the BONUS in view, the CHARGE it names is given back.
    const contexto = indexarFaturamento([cobrancaVenda, estorno]);
    expect(classificarLinhaFaturamento(cobrancaVenda, contexto)).toBe(
      CLASSE_LINHA_FATURAMENTO.cobrancaEstornada,
    );
  });

  it('a BONUS cancelling a return charge is a return reversal, whatever its own label', () => {
    const tarifa = info({
      detail_id: 21,
      detail_sub_type: 'CDSDB',
      transaction_detail: 'Tarifa de devolução',
    });
    const estorno = info({
      detail_id: 22,
      detail_type: ML_BILLING_DETAIL_TYPE.bonus,
      detail_sub_type: 'BX',
      transaction_detail: 'Cancelamento da tarifa',
      charge_bonified_id: 21,
    });
    expect(classificarLinhaFaturamento(estorno, indexarFaturamento([tarifa, estorno]))).toBe(
      CLASSE_LINHA_FATURAMENTO.estornoDevolucao,
    );
    // ÂNCORA: without the cancelled charge in view it is a plain sale-fee reversal.
    expect(classificarLinhaFaturamento(estorno)).toBe(CLASSE_LINHA_FATURAMENTO.estornoTarifaVenda);
  });

  it('a credited return charge (return-related label) is a return reversal, not a charge', () => {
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
          CVVML,
          BVVML,
          linha({ detail_sub_type: 'reserve_for_bpp_shipping_return', detail_amount: 30 }),
        ),
      }),
    );
    expect(r.tarifas.veredito).toBe(VEREDITO_TARIFAS_DEVOLUCAO.pendente);
    expect(r.tarifas.itens).toEqual([]);
  });
});

describe('temDevolucao — does ML show a return for the sale at all?', () => {
  const semClaim = { claims: [] };
  const tem = (over: Partial<EntradaAuditoriaMl>) =>
    construirResultadoAuditoriaMl(entrada(over)).temDevolucao;

  it('any claim, or a return charge with no claim left, is a yes', () => {
    expect(tem({})).toBe(true);
    expect(tem({ ...semClaim, faturamento: faturamento(CVVML, CDSDB) })).toBe(true);
    const retencao = linha({ detail_sub_type: 'shipping_return', detail_amount: 23.4 });
    expect(tem({ ...semClaim, faturamento: faturamento(CVVML, BVVML, retencao) })).toBe(true);
  });

  it('a complete search that found nothing is the only "no"', () => {
    expect(tem(semClaim)).toBe(false);
  });

  it('NEAR MISS: an incomplete search, or no order to search, cannot tell', () => {
    const incompleta = falha(MOTIVO_AUDITORIA_INDISPONIVEL.erroDoCanal);
    expect(tem({ ...semClaim, claimsCompletas: incompleta })).toBeNull();
    expect(tem({ ...semClaim, orderIds: [] })).toBeNull();
    expect(tem({ ...semClaim, pedidosConfirmados: false })).toBeNull();
    // A claim found by a guessed id is still a claim.
    expect(tem({ pedidosConfirmados: false })).toBe(true);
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
