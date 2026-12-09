/**
 * `memoriaPrecoReconcile.ts` (master plan step 13, PR 13-f3): the non-convergence memory's rules,
 * each with the pair that must come out equal and the near-miss that must stay distinct. Pure:
 * rows in, rows out. Invented ids (from 1000) and keys only.
 */
import { describe, expect, it } from 'vitest';
import {
  type EnviadoPrecoLi,
  type ReconcileContaPrecoLi,
  baldeSnapshotEstoqueLi,
} from '@delfrance/schemas';

import {
  ENVIOS_ATE_NAO_CONVERGIR_PRECO_LI,
  aposOCursorPrecoLi,
  linhaEnfileiradaPrecoLi,
  memoriaAposLotePrecoLi,
  memoriaNoInicioDaFilaPrecoLi,
  mesmaMemoriaPrecoLi,
  naoConvergePrecoLi,
} from './memoriaPrecoReconcile';

const H1 = '1111:0:2222:0';
const H2 = '1111:0:2223:0';
const H3 = '3333:2222:3333:0';

const linha = (i: number | string, h = H1, n = 1): EnviadoPrecoLi => ({ i: String(i), h, n });
const mapa = (linhas: readonly EnviadoPrecoLi[]): Map<string, EnviadoPrecoLi> =>
  new Map(linhas.map((l) => [l.i, l]));

const cursor = (balde: number, apos: string | null): ReconcileContaPrecoLi => ({
  execucaoId: 'estoque-reconcile-20270115',
  balde,
  apos,
  lote: 100,
  iniciadoEmMs: 1,
});

const balde = (i: string): number => Number(baldeSnapshotEstoqueLi(i));

const inicio = (o: Partial<Parameters<typeof memoriaNoInicioDaFilaPrecoLi>[0]>) =>
  memoriaNoInicioDaFilaPrecoLi({
    memoria: new Map(),
    mantidos: [],
    retidos: [],
    pendentes: [],
    cursor: null,
    leituraCompleta: true,
    ...o,
  });

describe('naoConvergePrecoLi', () => {
  it('the threshold is two consecutive runs', () => {
    expect(ENVIOS_ATE_NAO_CONVERGIR_PRECO_LI).toBe(2);
  });

  it('EQUAL ⇒ held: the same key with n 2 or 3', () => {
    expect(naoConvergePrecoLi(linha(1001, H1, 2), H1)).toBe(true);
    expect(naoConvergePrecoLi(linha(1001, H1, 3), H1)).toBe(true);
  });

  it('⚠️ NEAR-MISS ⇒ not held: n 1; a key one digit off; no row', () => {
    expect(naoConvergePrecoLi(linha(1001, H1, 1), H1)).toBe(false);
    expect(naoConvergePrecoLi(linha(1001, H1, 2), H2)).toBe(false);
    expect(naoConvergePrecoLi(undefined, H1)).toBe(false);
  });
});

describe('linhaEnfileiradaPrecoLi', () => {
  it('the same key ⇒ n + 1', () => {
    expect(linhaEnfileiradaPrecoLi(linha(1001, H1, 1), { i: '1001', h: H1 })).toEqual(
      linha(1001, H1, 2),
    );
    expect(linhaEnfileiradaPrecoLi(linha(1001, H1, 2), { i: '1001', h: H1 })).toEqual(
      linha(1001, H1, 3),
    );
  });

  it('⚠️ NEAR-MISS: another key ⇒ 1; no row ⇒ 1', () => {
    expect(linhaEnfileiradaPrecoLi(linha(1001, H1, 2), { i: '1001', h: H2 })).toEqual(
      linha(1001, H2, 1),
    );
    expect(linhaEnfileiradaPrecoLi(undefined, { i: '1001', h: H1 })).toEqual(linha(1001, H1, 1));
  });
});

describe('aposOCursorPrecoLi', () => {
  it('no cursor ⇒ every id is past it', () => {
    expect(aposOCursorPrecoLi('1001', null)).toBe(true);
  });

  it('the read done (bucket 32) ⇒ none', () => {
    expect(aposOCursorPrecoLi('1001', cursor(32, null))).toBe(false);
  });

  it('a later bucket ⇒ past; an earlier one ⇒ not', () => {
    // 1001 → bucket 09, 1002 → 10.
    expect([balde('1001'), balde('1002')]).toEqual([9, 10]);
    expect(aposOCursorPrecoLi('1002', cursor(9, '1001'))).toBe(true);
    expect(aposOCursorPrecoLi('1001', cursor(10, null))).toBe(false);
  });

  it('the cursor’s bucket: nothing settled yet ⇒ past; after `apos` by NUMERIC value', () => {
    expect(aposOCursorPrecoLi('1001', cursor(9, null))).toBe(true);
    expect(aposOCursorPrecoLi('1001', cursor(9, '1001'))).toBe(false);
    // 9993 and 10025 share bucket 09; numerically 10025 is after 9993.
    expect([balde('9993'), balde('10025')]).toEqual([9, 9]);
    expect(aposOCursorPrecoLi('10025', cursor(9, '9993'))).toBe(true);
    // ⚠️ NEAR-MISS: by lexical order '10025' < '9993', and '9993' > '10025'.
    expect(aposOCursorPrecoLi('9993', cursor(9, '10025'))).toBe(false);
  });

  it('a non-canonical id ⇒ RangeError (a bug)', () => {
    expect(() => aposOCursorPrecoLi('01', cursor(1, null))).toThrow(RangeError);
  });
});

describe('memoriaNoInicioDaFilaPrecoLi — the 13-a contract, literally', () => {
  it('every mantidos row is kept UNCHANGED', () => {
    const m = linha(1003, H3, 3);
    expect(inicio({ memoria: mapa([linha(1003, H1, 1)]), mantidos: [m] })).toEqual([m]);
  });

  it('a held id’s row is kept unchanged — ⚠️ NEAR-MISS: its n is NOT incremented', () => {
    const r = inicio({ memoria: mapa([linha(1001, H1, 2)]), retidos: ['1001'] });
    expect(r).toEqual([linha(1001, H1, 2)]);
  });

  it('a pending candidate’s row is kept as read (its batch counts n from it)', () => {
    expect(inicio({ memoria: mapa([linha(1001, H1, 1)]), pendentes: ['1001'] })).toEqual([
      linha(1001, H1, 1),
    ]);
    // A pending candidate with no row has none yet.
    expect(inicio({ memoria: new Map(), pendentes: ['1001'] })).toEqual([]);
  });

  it('an unfinished read keeps the rows past its cursor — ⚠️ NEAR-MISS: the same rows dropped once the read FINISHED', () => {
    const memoria = mapa([linha(1001), linha(1002), linha(1010)]);
    // Bucket 09 settled up to 1001: 1002 (bucket 10) and 1010 (bucket 18) are past it.
    const meio = cursor(9, '1001');
    expect(inicio({ memoria, cursor: meio, leituraCompleta: false })).toEqual([
      linha(1002),
      linha(1010),
    ]);
    expect(inicio({ memoria, cursor: meio, leituraCompleta: true })).toEqual([]);
  });

  it('the cursor compares NUMERICALLY: 10025 is past 9993 in their shared bucket', () => {
    const memoria = mapa([linha(9993), linha(10025)]);
    expect(inicio({ memoria, cursor: cursor(9, '9993'), leituraCompleta: false })).toEqual([
      linha(10025),
    ]);
  });

  it('no cursor of this run and an unfinished read ⇒ the memory is kept WHOLE', () => {
    const memoria = mapa([linha(1001), linha(1002, H2, 2)]);
    expect(inicio({ memoria, cursor: null, leituraCompleta: false })).toEqual([
      linha(1001),
      linha(1002, H2, 2),
    ]);
  });

  it('a reflected id, a deferred id and a byte-cap-dropped candidate: their rows are DROPPED (the literal rule)', () => {
    // 1001 reflected, 1002 deferred in transit, 1003 dropped by the cap: none is mantidos, held or
    // pending, and the read finished.
    const memoria = mapa([linha(1001), linha(1002, H2, 1), linha(1003, H3, 1)]);
    expect(inicio({ memoria })).toEqual([]);
  });

  it('one row per id, sorted by NUMERIC id', () => {
    const memoria = mapa([linha(10025), linha(9993), linha(1001, H2, 2)]);
    const r = inicio({
      memoria,
      mantidos: [linha(10025, H3, 1)],
      retidos: ['1001'],
      pendentes: ['9993', '10025'],
      cursor: null,
      leituraCompleta: false,
    });
    expect(r.map((l) => l.i)).toEqual(['1001', '9993', '10025']);
    // The mantidos row wins for 10025 (unchanged), never the copy as read.
    expect(r.find((l) => l.i === '10025')).toEqual(linha(10025, H3, 1));
  });
});

describe('memoriaAposLotePrecoLi', () => {
  it('an enqueued id takes n + 1 on the same key, 1 on another or with no row; a row that left without an enqueue is dropped; every other row unchanged', () => {
    const memoria = mapa([linha(1001, H1, 1), linha(1002, H1, 1), linha(1003), linha(1004)]);
    const r = memoriaAposLotePrecoLi(memoria, {
      enfileirados: [
        { i: '1001', h: H1 },
        { i: '1002', h: H2 },
        { i: '1005', h: H1 },
      ],
      sairam: ['1003'],
    });
    expect(r).toEqual([linha(1001, H1, 2), linha(1002, H2, 1), linha(1004), linha(1005, H1, 1)]);
  });
});

describe('mesmaMemoriaPrecoLi (exact, no fold)', () => {
  it('EQUAL: the same rows in the same order', () => {
    expect(mesmaMemoriaPrecoLi([linha(1001), linha(1002)], [linha(1001), linha(1002)])).toBe(true);
    expect(mesmaMemoriaPrecoLi([], [])).toBe(true);
  });

  it('⚠️ NEAR-MISS: n 1 against 2; two rows swapped; another key; a row more', () => {
    expect(mesmaMemoriaPrecoLi([linha(1001, H1, 1)], [linha(1001, H1, 2)])).toBe(false);
    expect(mesmaMemoriaPrecoLi([linha(1001), linha(1002)], [linha(1002), linha(1001)])).toBe(false);
    expect(mesmaMemoriaPrecoLi([linha(1001, H1)], [linha(1001, H2)])).toBe(false);
    expect(mesmaMemoriaPrecoLi([linha(1001)], [linha(1001), linha(1002)])).toBe(false);
  });
});
