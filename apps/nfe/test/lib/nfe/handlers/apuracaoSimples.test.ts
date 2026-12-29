/**
 * The apuração's decisions, tested where they can be wrong.
 *
 * The aggregate itself is a Pipelines query, which the emulator cannot run —
 * so it is injected, and what is exercised here is the folding, the state
 * machine and the promotion rule.
 */
import type { Firestore } from 'firebase-admin/firestore';
import { describe, expect, it } from 'vitest';

import { REGRA_RBT12, inicioDaCompetencia, janelaRbt12 } from '@delfrance/schemas';

import {
  apurarRaiz,
  chaveDaJanela,
  decidirRaiz,
  dobrarGrupos,
  estadoDaApuracao,
  notasForaDoAgregado,
  notasNaoContabilizadas,
  runApuracaoSimples,
  type GrupoReceita,
  type ReceitaDaJanela,
} from '../../../../lib/nfe/handlers/runApuracaoSimples';
import { interpretarLinhasDoAgregado } from '../../../../lib/nfe/handlers/fetchReceitaSimples';

function grupo(over: Partial<GrupoReceita> = {}): GrupoReceita {
  return { filialId: 'f1', tpNF: 1, finNFe: 1, receita: 1000, notas: 1, ...over };
}

describe('dobrarGrupos — the sign comes from the shared rule', () => {
  it('sums a plain sale', () => {
    expect(dobrarGrupos([grupo({ receita: 1000, notas: 3 })])).toEqual({
      receita: 1000,
      notasContadas: 3,
      notasNeutras: 0,
    });
  });

  it('SUBTRACTS a customer return (entrada + devolução)', () => {
    const r = dobrarGrupos([
      grupo({ receita: 1000, notas: 2 }),
      grupo({ tpNF: 0, finNFe: 4, receita: 300, notas: 1 }),
    ]);
    expect(r.receita).toBe(700);
    expect(r.notasContadas).toBe(3);
  });

  it('does NOT subtract a purchase return (saída + devolução)', () => {
    // Same finNFe=4, opposite meaning — the near-miss.
    const r = dobrarGrupos([
      grupo({ receita: 1000, notas: 2 }),
      grupo({ tpNF: 1, finNFe: 4, receita: 300, notas: 1 }),
    ]);
    expect(r.receita).toBe(1000);
    expect(r.notasNeutras).toBe(1);
  });

  it('counts neutral notes separately instead of dropping them silently', () => {
    // An ajuste contributes nothing, but the accountant must be able to see
    // how many were excluded rather than meet the gap in the PGDAS-D.
    const r = dobrarGrupos([grupo({ finNFe: 3, receita: 5000, notas: 4 })]);
    expect(r.receita).toBe(0);
    expect(r.notasNeutras).toBe(4);
    expect(r.notasContadas).toBe(0);
  });

  it('a nota de crédito / débito (finNFe 5/6) is neutral in both directions', () => {
    // NT 2025.002 adjustments move IBS/CBS, not a sale price: the sale that
    // earned the revenue already counted through its own nota.
    const r = dobrarGrupos([
      grupo({ tpNF: 1, finNFe: 5, receita: 700, notas: 2 }),
      grupo({ tpNF: 1, finNFe: 6, receita: 300, notas: 1 }),
      grupo({ tpNF: 0, finNFe: 5, receita: 50, notas: 1 }),
      grupo({ tpNF: 0, finNFe: 6, receita: 20, notas: 1 }),
    ]);
    expect(r.receita).toBe(0);
    expect(r.notasNeutras).toBe(5);
    expect(r.notasContadas).toBe(0);
  });

  it('an empty window is zero, not NaN', () => {
    expect(dobrarGrupos([])).toEqual({ receita: 0, notasContadas: 0, notasNeutras: 0 });
  });

  it('returns can exceed sales — a negative RBT12 is representable', () => {
    const r = dobrarGrupos([grupo({ tpNF: 0, finNFe: 4, receita: 500, notas: 1 })]);
    expect(r.receita).toBe(-500);
  });
});

// ── The promotion rule — the safety property of the whole feature ─────────
describe('estadoDaApuracao', () => {
  it('promotes when the window was read in full and recalculation is authorised', () => {
    expect(
      estadoDaApuracao({ notasIlegiveis: 0, recalculoAutomatico: true, aliquotaOk: true }),
    ).toBe('vigente');
  });

  it('withholds when recalculation is not authorised', () => {
    expect(
      estadoDaApuracao({ notasIlegiveis: 0, recalculoAutomatico: false, aliquotaOk: true }),
    ).toBe('aguardandoAutorizacao');
  });

  it('⚠️ an unreadable note BLOCKS promotion even when authorised', () => {
    // The load-bearing case. Firestore's `sum()` skips a document missing the
    // field in silence, so an unreadable note would quietly shrink RBT12, pull
    // the company into a lower faixa and under-declare the tax — with the job
    // still reporting success. A half-read window is not a small RBT12; it is
    // one nobody knows.
    expect(
      estadoDaApuracao({ notasIlegiveis: 1, recalculoAutomatico: true, aliquotaOk: true }),
    ).toBe('incompleta');
  });

  it('ilegíveis outrank authorisation in BOTH directions', () => {
    expect(
      estadoDaApuracao({ notasIlegiveis: 7, recalculoAutomatico: false, aliquotaOk: true }),
    ).toBe('incompleta');
  });

  it('⚠️ a WHOLLY unreadable window reads as incompleta, never foraDoRegime', () => {
    // The first state a real project lands in: until the backfill runs every
    // note is unreadable, so `rbt12` is 0, `aliquotaEfetiva` says `semReceita`
    // and `aliquotaOk` is false. Reporting that as `foraDoRegime` sends the
    // operator to check the company's REVENUE — and hides the note count, the
    // one number that explains it.
    expect(
      estadoDaApuracao({ notasIlegiveis: 4200, recalculoAutomatico: true, aliquotaOk: false }),
    ).toBe('incompleta');
  });

  it('an RBT12 outside the regime never promotes, whatever the flags', () => {
    expect(
      estadoDaApuracao({ notasIlegiveis: 0, recalculoAutomatico: true, aliquotaOk: false }),
    ).toBe('foraDoRegime');
  });
});

// ── Reading the aggregate back ────────────────────────────────────────────
describe('interpretarLinhasDoAgregado', () => {
  it('builds a group per (filial, tpNF, finNFe) from the server-side sum', () => {
    const r = interpretarLinhasDoAgregado([
      { filialId: 'f1', tpNF: 1, finNFe: 1, receita: 950, nNotas: 3, nIlegiveis: 0 },
    ]);
    expect(r.grupos).toEqual([{ filialId: 'f1', tpNF: 1, finNFe: 1, receita: 950, notas: 3 }]);
    expect(r.notasIlegiveis).toBe(0);
  });

  it('⚠️ counts unreadable notes from a row it DISCARDS as a group', () => {
    // A note without `totais` has no tpNF/finNFe either, so it lands in a
    // null-key group that is revenue for nobody. Counting nIlegiveis only from
    // valid rows would lose exactly the notes the counter exists to surface.
    const r = interpretarLinhasDoAgregado([
      { filialId: 'f1', tpNF: 1, finNFe: 1, receita: 100, nNotas: 1, nIlegiveis: 0 },
      { filialId: 'f1', tpNF: null, finNFe: null, nNotas: 0, nIlegiveis: 5 },
    ]);
    expect(r.grupos).toHaveLength(1);
    expect(r.notasIlegiveis).toBe(5);
  });

  it('⚠️ a row with no filialId is NOT invented into a group — and NOT dropped either', () => {
    // The #1546 review finding. `filialId` is `.nullable().optional()` for
    // read-tolerance of the legacy corpus, so an approved note carrying revenue
    // and no filial is a shape the first real apuração will meet. It used to be
    // dropped by the `where` and counted nowhere: RBT12 quietly short, faixa
    // lower, tax under-declared, `notasIlegiveis === 0`, rate PROMOTED.
    const r = interpretarLinhasDoAgregado([
      { tpNF: 1, finNFe: 1, receita: 100, nNotas: 4, nIlegiveis: 0 },
    ]);
    expect(r.grupos).toHaveLength(0);
    expect(r.notasIndeterminadas).toBe(4);
  });

  it('⚠️ NEAR-MISS: an unattributed NEUTRAL note does not block — it is revenue for nobody', () => {
    // The other direction. A saída+ajuste is not revenue even when its filial
    // IS configured, so counting it would be a false positive that never
    // clears: one legacy adjustment note would freeze every rate for ever.
    const r = interpretarLinhasDoAgregado([
      { tpNF: 1, finNFe: 3, receita: 100, nNotas: 4, nIlegiveis: 0 },
    ]);
    expect(r.grupos).toHaveLength(0);
    expect(r.notasIndeterminadas).toBe(0);
  });

  it('⚠️ a nota de crédito / débito folds into a group, never into indeterminadas', () => {
    // Before NT 2025.002 support, 5/6 were codes the reader did not know, so
    // one approved nota de débito would block the apuração for a whole year.
    const r = interpretarLinhasDoAgregado([
      { filialId: 'f1', tpNF: 1, finNFe: 6, receita: 80, nNotas: 2, nIlegiveis: 0 },
      { filialId: 'f1', tpNF: 1, finNFe: 5, receita: 40, nNotas: 1, nIlegiveis: 0 },
      // Unattributed, and still not blocking: it is revenue for nobody.
      { tpNF: 1, finNFe: 6, receita: 10, nNotas: 3, nIlegiveis: 0 },
    ]);
    expect(r.grupos.map((g) => g.finNFe)).toEqual([6, 5]);
    expect(r.notasIndeterminadas).toBe(0);
  });

  it('NEAR-MISS: the first code past the NT range is still indeterminate', () => {
    const r = interpretarLinhasDoAgregado([
      { filialId: 'f1', tpNF: 1, finNFe: 7, receita: 100, nNotas: 3, nIlegiveis: 0 },
    ]);
    expect(r.grupos).toHaveLength(0);
    expect(r.notasIndeterminadas).toBe(3);
  });

  it('a group whose sum came back absent is zero, not NaN', () => {
    const r = interpretarLinhasDoAgregado([{ filialId: 'f1', tpNF: 1, finNFe: 1, nNotas: 1 }]);
    expect(r.grupos[0]?.receita).toBe(0);
    expect(Number.isNaN(r.grupos[0]?.receita)).toBe(false);
  });

  it('carries a NEGATIVE group sum through — returns exceeding sales are real', () => {
    const r = interpretarLinhasDoAgregado([
      { filialId: 'f1', tpNF: 0, finNFe: 4, receita: -250, nNotas: 2, nIlegiveis: 0 },
    ]);
    expect(r.grupos[0]?.receita).toBe(-250);
  });

  it('rejects an out-of-range tpNF instead of coercing it into a group', () => {
    const r = interpretarLinhasDoAgregado([
      { filialId: 'f1', tpNF: 7, finNFe: 1, receita: 100, nNotas: 3, nIlegiveis: 2 },
    ]);
    expect(r.grupos).toHaveLength(0);
    // …but its unreadable count still surfaces, and its notes are counted as
    // undeterminable: a code the schema does not know could be revenue.
    expect(r.notasIlegiveis).toBe(2);
    expect(r.notasIndeterminadas).toBe(3);
  });
});

// ── The control total ─────────────────────────────────────────────────────
describe('notasForaDoAgregado — what the aggregate could not even see', () => {
  it('reports the shortfall between the control count and what was seen', () => {
    expect(notasForaDoAgregado({ total: 100, vistas: 93 })).toBe(7);
  });

  it('is zero when the aggregate saw everything', () => {
    expect(notasForaDoAgregado({ total: 100, vistas: 100 })).toBe(0);
  });

  it('⚠️ never goes NEGATIVE — a credit of illegible notes would erase a real block', () => {
    // The two aggregates are separate executions; an emission landing between
    // them can leave the aggregate one note ahead of the control. Folding a
    // negative in would cancel a genuine block coming from another source.
    expect(notasForaDoAgregado({ total: 100, vistas: 104 })).toBe(0);
  });
});

// ── Attribution: the notes no RBT12 will receive ──────────────────────────
describe('notasNaoContabilizadas — the three doors revenue used to leave by', () => {
  function janela(over: Partial<ReceitaDaJanela> = {}): ReceitaDaJanela {
    return { grupos: [], notasIlegiveis: 0, notasIndeterminadas: 0, ...over };
  }

  it('is zero when every group belongs to a configured filial and the control agrees', () => {
    const n = notasNaoContabilizadas({
      janela: janela({ grupos: [grupo({ filialId: 'f1', notas: 6 })] }),
      totalNaJanela: 6,
      configuradas: new Set(['f1']),
    });
    expect(n).toBe(0);
  });

  it('⚠️ DOOR 1 — a group whose filial is not configured blocks, it does not vanish', () => {
    // RBT12 is the LEGAL ENTITY's revenue, matriz plus filiais, one DAS. A
    // sibling establishment with no Simples config still emits notes, and its
    // revenue belongs in that sum. It used to be dropped by the `where` and
    // counted nowhere.
    const n = notasNaoContabilizadas({
      janela: janela({
        grupos: [grupo({ filialId: 'f1', notas: 6 }), grupo({ filialId: 'f9', notas: 4 })],
      }),
      totalNaJanela: 10,
      configuradas: new Set(['f1']),
    });
    expect(n).toBe(4);
  });

  it('⚠️ DOOR 2 — notes the aggregate could not attribute at all block', () => {
    const n = notasNaoContabilizadas({
      janela: janela({ grupos: [grupo({ notas: 6 })], notasIndeterminadas: 3 }),
      totalNaJanela: 9,
      configuradas: new Set(['f1']),
    });
    expect(n).toBe(3);
  });

  it('⚠️ DOOR 3 — notes the aggregate never even saw block', () => {
    // The sparse-index case: if a document missing `totais.receitaBruta` is not
    // in the six-field index, the `where` never reaches it and `countIf` counts
    // zero. The control total is read from a two-field index every document is
    // in, so the shortfall surfaces here instead of nowhere.
    const n = notasNaoContabilizadas({
      janela: janela({ grupos: [grupo({ notas: 6 })] }),
      totalNaJanela: 11,
      configuradas: new Set(['f1']),
    });
    expect(n).toBe(5);
  });

  it('⚠️ NEAR-MISS: a NEUTRAL note of an unconfigured filial does NOT block', () => {
    // A saída+ajuste is revenue for nobody, configured or not. Counting it
    // would freeze every rate for ever over a note that can never be resolved,
    // because there is nothing to resolve.
    const n = notasNaoContabilizadas({
      janela: janela({ grupos: [grupo({ filialId: 'f9', finNFe: 3, notas: 4 })] }),
      totalNaJanela: 4,
      configuradas: new Set(['f1']),
    });
    expect(n).toBe(0);
  });

  it('an ilegível note is not double-counted as missing from the control', () => {
    // `notasIlegiveis` already blocks on its own; the control must not add it a
    // second time, or the log would name a number nobody can reconcile.
    const n = notasNaoContabilizadas({
      janela: janela({ grupos: [grupo({ notas: 6 })], notasIlegiveis: 2 }),
      totalNaJanela: 8,
      configuradas: new Set(['f1']),
    });
    expect(n).toBe(0);
  });

  it('the three doors add up rather than masking one another', () => {
    const n = notasNaoContabilizadas({
      janela: janela({
        grupos: [grupo({ filialId: 'f1', notas: 6 }), grupo({ filialId: 'f9', notas: 4 })],
        notasIndeterminadas: 3,
      }),
      totalNaJanela: 20, // 6 + 4 + 3 seen, so 7 never reached the aggregate
      configuradas: new Set(['f1']),
    });
    expect(n).toBe(4 + 3 + 7);
  });
});

// ── #1562: empresa em início de atividade ────────────────────────────────
//
// A company opened on 2025-03-10. Its 12th month of activity is 2026-02 and
// its 13th is 2026-03 — the boundary the rule in force until 2026 must hold
// from both sides. The 2027 rule has its own cases at the end.
const INICIO = '2025-03-10';

describe("decidirRaiz — the rule is the company's, the date is the filial's", () => {
  it('12th month → proportional, reading [start month, competência)', () => {
    const d = decidirRaiz({ competencia: '2026-02', inicios: [INICIO, INICIO] })!;
    expect(d.decisao).toEqual({
      regra: REGRA_RBT12.proporcional,
      mesDeAtividade: 12,
      mesesDaBase: 11,
      janela: { inicioMs: inicioDaCompetencia('2025-03'), fimMs: inicioDaCompetencia('2026-02') },
    });
    expect(d).toMatchObject({ inicioAtividade: INICIO, divergente: false });
  });

  it('13th month → the general rule and its 12-month window', () => {
    const d = decidirRaiz({ competencia: '2026-03', inicios: [INICIO] })!;
    const j = janelaRbt12('2026-03')!;
    expect(d.decisao).toEqual({
      regra: REGRA_RBT12.geral,
      janela: { inicioMs: j.inicioMs, fimMs: j.fimMs },
    });
    // The date is still recorded: it is WHY the general rule applies.
    expect(d.inicioAtividade).toBe(INICIO);
  });

  it('a sibling without the date does not switch the rule off', () => {
    const d = decidirRaiz({ competencia: '2025-04', inicios: [null, INICIO] })!;
    expect(d.decisao.regra).toBe(REGRA_RBT12.proporcional);
  });

  it('siblings that disagree → general rule, flagged divergente, no date recorded', () => {
    const d = decidirRaiz({ competencia: '2025-04', inicios: ['2015-01-02', INICIO] })!;
    expect(d.decisao.regra).toBe(REGRA_RBT12.geral);
    expect(d).toMatchObject({ inicioAtividade: null, divergente: true });
  });

  it('no date anywhere → the general rule, exactly as before #1562', () => {
    const d = decidirRaiz({ competencia: '2025-04', inicios: [null] })!;
    expect(d).toMatchObject({ inicioAtividade: null, divergente: false });
    expect(d.decisao.regra).toBe(REGRA_RBT12.geral);
  });

  it('a malformed competência answers null', () => {
    expect(decidirRaiz({ competencia: '2025-13', inicios: [INICIO] })).toBeNull();
  });
});

describe('apurarRaiz — which RBT12 the stored record gets', () => {
  const vendas = [
    grupo({ receita: 110_000, notas: 11 }),
    grupo({ tpNF: 0, finNFe: 4, receita: 0 }),
  ];

  it('12th month: the base of eleven months, averaged and annualised', () => {
    const { decisao } = decidirRaiz({ competencia: '2026-02', inicios: [INICIO] })!;
    expect(apurarRaiz({ decisao, grupos: vendas })).toEqual({
      rbt12: 120_000,
      notasContadas: 12,
      notasNeutras: 0,
      proporcional: true,
    });
  });

  it('13th month: the plain sum — the same groups give a DIFFERENT number', () => {
    const { decisao } = decidirRaiz({ competencia: '2026-03', inicios: [INICIO] })!;
    expect(apurarRaiz({ decisao, grupos: vendas })).toEqual({
      rbt12: 110_000,
      notasContadas: 12,
      notasNeutras: 0,
      proporcional: false,
    });
  });

  it('1st month: the month itself × 12', () => {
    const { decisao } = decidirRaiz({ competencia: '2025-03', inicios: [INICIO] })!;
    const r = apurarRaiz({ decisao, grupos: [grupo({ receita: 15_000, notas: 4 })] });
    expect(r).toMatchObject({ rbt12: 180_000, proporcional: true });
  });

  it('the proportional base is the NET revenue — a return still subtracts', () => {
    const { decisao } = decidirRaiz({ competencia: '2025-05', inicios: [INICIO] })!;
    const r = apurarRaiz({
      decisao,
      grupos: [
        grupo({ receita: 20_000, notas: 3 }),
        grupo({ tpNF: 0, finNFe: 4, receita: 2_000, notas: 1 }),
      ],
    });
    // Month 3 → two prior months, net R$ 18k → mean 9k → × 12.
    expect(r.rbt12).toBe(108_000);
  });
});

describe('from 2027 (CGSN 190): months 1–2 are the 1st band, 3–13 the mean', () => {
  const rbt12 = (competencia: string, receita: number) => {
    const { decisao } = decidirRaiz({ competencia, inicios: ['2027-03-10'] })!;
    const grupos = receita === 0 ? [] : [grupo({ receita, notas: 1 })];
    return { regra: decisao.regra, ...apurarRaiz({ decisao, grupos }) };
  };

  it('month 1: no revenue is read as revenue — RBT12 0, and not "proporcional"', () => {
    expect(rbt12('2027-03', 0)).toMatchObject({
      regra: REGRA_RBT12.primeiraFaixa,
      rbt12: 0,
      proporcional: false,
    });
  });

  it('month 13 divides by eleven', () => {
    expect(rbt12('2028-03', 110_000)).toMatchObject({ rbt12: 120_000, proporcional: true });
  });
});

describe('runApuracaoSimples — the month a scheduled run computes', () => {
  it('is the current one from 2027, whose rate the notas already state', async () => {
    const colecao = { withConverter: () => colecao, get: async () => ({ docs: [] }) };
    const rodar = async (dia: string, competencia?: string) =>
      (
        await runApuracaoSimples({
          fs: { collection: () => colecao } as unknown as Firestore,
          nowMs: Date.parse(dia),
          fetchReceita: () => Promise.reject(new Error('no filial, nothing to read')),
          fetchTotalJanela: () => Promise.reject(new Error('no filial, nothing to read')),
          competencia,
        })
      ).competencia;
    expect(await rodar('2027-03-02T06:00:00Z')).toBe('2027-03');
    expect(await rodar('2026-12-02T06:00:00Z')).toBe('2026-11');
    expect(await rodar('2027-03-02T06:00:00Z', '2026-12')).toBe('2026-12');
  });
});

describe('chaveDaJanela — one read per distinct window', () => {
  it('two roots on the same window share a key', () => {
    const a = decidirRaiz({ competencia: '2026-09', inicios: [null] })!;
    const b = decidirRaiz({ competencia: '2026-09', inicios: ['2015-03-10'] })!;
    expect(chaveDaJanela(a.decisao.janela)).toBe(chaveDaJanela(b.decisao.janela));
  });

  it('a first-year company reads a window of its own', () => {
    const velha = decidirRaiz({ competencia: '2026-01', inicios: [null] })!;
    const nova = decidirRaiz({ competencia: '2026-01', inicios: [INICIO] })!;
    expect(chaveDaJanela(nova.decisao.janela)).not.toBe(chaveDaJanela(velha.decisao.janela));
  });
});
