import { describe, expect, it } from 'vitest';

import { inicioDaCompetencia, janelaDaCompetencia, janelaRbt12 } from './competencia';
import { REGRA_RBT12, regraDaRbt12, resolverInicioAtividade } from './inicioAtividade';

/** The general rule's window for a competência, as the runner reads it today. */
function geral(competencia: string) {
  const j = janelaRbt12(competencia)!;
  return { regra: REGRA_RBT12.geral, janela: { inicioMs: j.inicioMs, fimMs: j.fimMs } };
}

// A company opened on 2025-03-10: March 2025 is its 1st month of activity, so
// its first thirteen months all fall under the rule in force until 2026.
const INICIO = '2025-03-10';

describe('regraDaRbt12 — a competência up to 2026-12', () => {
  it('no start date → the general rule (the pre-#1562 behaviour)', () => {
    expect(regraDaRbt12({ competencia: '2025-03', inicioAtividade: null })).toEqual(
      geral('2025-03'),
    );
  });

  it('1st month: proportional, and the base is the competência ITSELF', () => {
    expect(regraDaRbt12({ competencia: '2025-03', inicioAtividade: INICIO })).toEqual({
      regra: REGRA_RBT12.proporcional,
      mesDeAtividade: 1,
      mesesDaBase: 1,
      janela: janelaDaCompetencia('2025-03'),
    });
  });

  it('2nd month: proportional over the ONE prior month, from the start month', () => {
    expect(regraDaRbt12({ competencia: '2025-04', inicioAtividade: INICIO })).toEqual({
      regra: REGRA_RBT12.proporcional,
      mesDeAtividade: 2,
      mesesDaBase: 1,
      janela: { inicioMs: inicioDaCompetencia('2025-03'), fimMs: inicioDaCompetencia('2025-04') },
    });
  });

  it('12th month: still proportional, over the eleven months since the start', () => {
    expect(regraDaRbt12({ competencia: '2026-02', inicioAtividade: INICIO })).toEqual({
      regra: REGRA_RBT12.proporcional,
      mesDeAtividade: 12,
      mesesDaBase: 11,
      janela: { inicioMs: inicioDaCompetencia('2025-03'), fimMs: inicioDaCompetencia('2026-02') },
    });
  });

  it('13th month: the general rule — the boundary from the other side', () => {
    expect(regraDaRbt12({ competencia: '2026-03', inicioAtividade: INICIO })).toEqual(
      geral('2026-03'),
    );
  });

  it('the proportional base never reaches back before the start month', () => {
    // Month 5: the general window would start 2024-07; the base starts 2025-03,
    // so revenue the start date says cannot exist does not inflate the mean.
    const d = regraDaRbt12({ competencia: '2025-07', inicioAtividade: INICIO })!;
    expect(d.regra).toBe(REGRA_RBT12.proporcional);
    expect(d.janela.inicioMs).toBe(inicioDaCompetencia('2025-03'));
    expect(d.janela.inicioMs).toBeGreaterThan(janelaRbt12('2025-07')!.inicioMs);
  });

  it('any day of the opening month is month 1 — the 31st as much as the 1st', () => {
    for (const dia of ['2025-03-01', '2025-03-31']) {
      const d = regraDaRbt12({ competencia: '2025-03', inicioAtividade: dia });
      expect(d).toMatchObject({ regra: REGRA_RBT12.proporcional, mesDeAtividade: 1 });
    }
  });

  it('a start on the 1st does not slide into the previous month', () => {
    // The trap a ms-at-UTC-midnight field would fall into: 2025-03-01T00:00Z
    // is 2025-02-28 21:00 in São Paulo. The civil date keeps it in March.
    expect(regraDaRbt12({ competencia: '2025-02', inicioAtividade: '2025-03-01' })).toEqual(
      geral('2025-02'),
    );
  });

  it('crosses a year boundary by month count, not by calendar year', () => {
    const d = regraDaRbt12({ competencia: '2026-01', inicioAtividade: '2025-11-20' });
    expect(d).toMatchObject({ regra: REGRA_RBT12.proporcional, mesDeAtividade: 3 });
  });

  it('a competência BEFORE the start falls back to the general rule', () => {
    expect(regraDaRbt12({ competencia: '2025-02', inicioAtividade: INICIO })).toEqual(
      geral('2025-02'),
    );
  });

  it('an old company is never proportional', () => {
    expect(regraDaRbt12({ competencia: '2025-09', inicioAtividade: '2015-03-10' })).toEqual(
      geral('2025-09'),
    );
  });

  it('a malformed competência answers null, like janelaRbt12', () => {
    expect(regraDaRbt12({ competencia: '2025-13', inicioAtividade: INICIO })).toBeNull();
  });

  it('a start date that is not YYYY-MM-… decides nothing', () => {
    expect(regraDaRbt12({ competencia: '2025-03', inicioAtividade: 'ontem' })).toEqual(
      geral('2025-03'),
    );
  });
});

describe('regraDaRbt12 — from 2027-01 (CGSN 140 art. 22 §§2 and 4, CGSN 190)', () => {
  const em = (competencia: string, inicioAtividade = '2027-03-10') =>
    regraDaRbt12({ competencia, inicioAtividade })!;

  it('months 1 and 2: the 1st band, reading the general window (which must be empty)', () => {
    for (const [competencia, mesDeAtividade] of [
      ['2027-03', 1],
      ['2027-04', 2],
    ] as const) {
      expect(em(competencia)).toEqual({
        regra: REGRA_RBT12.primeiraFaixa,
        mesDeAtividade,
        janela: geral(competencia).janela,
      });
    }
  });

  it('month 3: the mean of ONE month, the 1st — the 2nd is still left out', () => {
    expect(em('2027-05')).toEqual({
      regra: REGRA_RBT12.proporcional,
      mesDeAtividade: 3,
      mesesDaBase: 1,
      janela: { inicioMs: inicioDaCompetencia('2027-03'), fimMs: inicioDaCompetencia('2027-04') },
    });
  });

  it('month 13 is still proportional, over eleven months', () => {
    expect(em('2028-03')).toEqual({
      regra: REGRA_RBT12.proporcional,
      mesDeAtividade: 13,
      mesesDaBase: 11,
      janela: { inicioMs: inicioDaCompetencia('2027-03'), fimMs: inicioDaCompetencia('2028-02') },
    });
  });

  it('month 14: the general rule, whose window starts exactly at the start month', () => {
    expect(em('2028-04')).toEqual(geral('2028-04'));
    expect(em('2028-04').janela.inicioMs).toBe(inicioDaCompetencia('2027-03'));
  });

  it('the rule follows the competência, for a company opened before 2027', () => {
    // Opened in Dec/2026: that month is under the old rule, January under the new.
    expect(em('2026-12', '2026-12-05')).toMatchObject({
      regra: REGRA_RBT12.proporcional,
      mesDeAtividade: 1,
    });
    expect(em('2027-01', '2026-12-05')).toMatchObject({
      regra: REGRA_RBT12.primeiraFaixa,
      mesDeAtividade: 2,
    });
  });

  it('a competência before the start, and an old company, keep the general rule', () => {
    expect(em('2027-02')).toEqual(geral('2027-02'));
    expect(em('2027-03', '2015-03-10')).toEqual(geral('2027-03'));
  });
});

describe('resolverInicioAtividade — one date per company', () => {
  it('nobody informed it → no date', () => {
    expect(resolverInicioAtividade([null, null])).toEqual({ inicio: null, divergente: false });
    expect(resolverInicioAtividade([])).toEqual({ inicio: null, divergente: false });
  });

  it('a filial without the date does not switch the rule off for its siblings', () => {
    expect(resolverInicioAtividade([null, '2026-03-10', null])).toEqual({
      inicio: '2026-03-10',
      divergente: false,
    });
  });

  it('siblings that agree give that date', () => {
    expect(resolverInicioAtividade(['2026-03-10', '2026-03-10'])).toEqual({
      inicio: '2026-03-10',
      divergente: false,
    });
  });

  it('two different dates are a contradiction → general rule, and said out loud', () => {
    expect(resolverInicioAtividade(['2015-03-10', '2026-03-10'])).toEqual({
      inicio: null,
      divergente: true,
    });
  });

  it('near-miss: two days of the SAME month are still different dates', () => {
    // Both would give the same start month — but the register contradicts
    // itself, and that is what needs fixing, not papering over.
    expect(resolverInicioAtividade(['2015-03-10', '2015-03-01'])).toEqual({
      inicio: null,
      divergente: true,
    });
  });
});
