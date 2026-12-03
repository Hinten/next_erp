import { describe, expect, it } from 'vitest';

import { inicioDaCompetencia, janelaDaCompetencia, janelaRbt12 } from './competencia';
import { REGRA_RBT12, regraDaRbt12, resolverInicioAtividade } from './inicioAtividade';

/** The general rule's window for a competência, as the runner reads it today. */
function geral(competencia: string) {
  const j = janelaRbt12(competencia)!;
  return { regra: REGRA_RBT12.geral, janela: { inicioMs: j.inicioMs, fimMs: j.fimMs } };
}

// A company opened on 2026-03-10: March 2026 is its 1st month of activity.
const INICIO = '2026-03-10';

describe('regraDaRbt12 — when CGSN 140 art. 24 applies', () => {
  it('no start date → the general rule (the pre-#1562 behaviour)', () => {
    expect(regraDaRbt12({ competencia: '2026-03', inicioAtividade: null })).toEqual(
      geral('2026-03'),
    );
  });

  it('1st month: proportional, and the base is the competência ITSELF', () => {
    expect(regraDaRbt12({ competencia: '2026-03', inicioAtividade: INICIO })).toEqual({
      regra: REGRA_RBT12.proporcional,
      mesDeAtividade: 1,
      janela: janelaDaCompetencia('2026-03'),
    });
  });

  it('2nd month: proportional over the ONE prior month, from the start month', () => {
    expect(regraDaRbt12({ competencia: '2026-04', inicioAtividade: INICIO })).toEqual({
      regra: REGRA_RBT12.proporcional,
      mesDeAtividade: 2,
      janela: { inicioMs: inicioDaCompetencia('2026-03'), fimMs: inicioDaCompetencia('2026-04') },
    });
  });

  it('12th month: still proportional, over the eleven months since the start', () => {
    expect(regraDaRbt12({ competencia: '2027-02', inicioAtividade: INICIO })).toEqual({
      regra: REGRA_RBT12.proporcional,
      mesDeAtividade: 12,
      janela: { inicioMs: inicioDaCompetencia('2026-03'), fimMs: inicioDaCompetencia('2027-02') },
    });
  });

  it('13th month: the general rule — the boundary from the other side', () => {
    expect(regraDaRbt12({ competencia: '2027-03', inicioAtividade: INICIO })).toEqual(
      geral('2027-03'),
    );
  });

  it('the proportional base never reaches back before the start month', () => {
    // Month 5: the general window would start 2025-05; the base starts 2026-03,
    // so revenue the start date says cannot exist does not inflate the mean.
    const d = regraDaRbt12({ competencia: '2026-07', inicioAtividade: INICIO })!;
    expect(d.regra).toBe(REGRA_RBT12.proporcional);
    expect(d.janela.inicioMs).toBe(inicioDaCompetencia('2026-03'));
    expect(d.janela.inicioMs).toBeGreaterThan(janelaRbt12('2026-07')!.inicioMs);
  });

  it('any day of the opening month is month 1 — the 31st as much as the 1st', () => {
    for (const dia of ['2026-03-01', '2026-03-31']) {
      const d = regraDaRbt12({ competencia: '2026-03', inicioAtividade: dia });
      expect(d).toMatchObject({ regra: REGRA_RBT12.proporcional, mesDeAtividade: 1 });
    }
  });

  it('a start on the 1st does not slide into the previous month', () => {
    // The trap a ms-at-UTC-midnight field would fall into: 2026-03-01T00:00Z
    // is 2026-02-28 21:00 in São Paulo. The civil date keeps it in March.
    expect(regraDaRbt12({ competencia: '2026-02', inicioAtividade: '2026-03-01' })).toEqual(
      geral('2026-02'),
    );
  });

  it('crosses a year boundary by month count, not by calendar year', () => {
    const d = regraDaRbt12({ competencia: '2027-01', inicioAtividade: '2026-11-20' });
    expect(d).toMatchObject({ regra: REGRA_RBT12.proporcional, mesDeAtividade: 3 });
  });

  it('a competência BEFORE the start falls back to the general rule', () => {
    expect(regraDaRbt12({ competencia: '2026-02', inicioAtividade: INICIO })).toEqual(
      geral('2026-02'),
    );
  });

  it('an old company is never proportional', () => {
    expect(regraDaRbt12({ competencia: '2026-09', inicioAtividade: '2015-03-10' })).toEqual(
      geral('2026-09'),
    );
  });

  it('a malformed competência answers null, like janelaRbt12', () => {
    expect(regraDaRbt12({ competencia: '2026-13', inicioAtividade: INICIO })).toBeNull();
  });

  it('a start date that is not YYYY-MM-… decides nothing', () => {
    expect(regraDaRbt12({ competencia: '2026-03', inicioAtividade: 'ontem' })).toEqual(
      geral('2026-03'),
    );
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
