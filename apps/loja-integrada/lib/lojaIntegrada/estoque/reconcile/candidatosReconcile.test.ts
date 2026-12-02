/**
 * `candidatosReconcile.ts` (master plan step 12, PR 12-g): the run's candidate list — one per
 * (conta, store id), held to a byte budget counted by Firestore's own storage formula
 * (`bytesFirestoreLi.ts`; every candidate a MAP, so its own 32 bytes included), and never
 * dropping an over-advertising row for an under-advertising one. Pure. Every expected size is
 * computed BY HAND; invented ids.
 */
import { describe, expect, it } from 'vitest';
import {
  type CandidatoReconcileEstoqueLi,
  FASE_RECONCILE_ESTOQUE_LI,
  FASE_RECONCILE_PRECO_LI,
  reconcileEstoqueLojaIntegradaSchema,
} from '@delfrance/schemas';

import { DELTA_SEM_LIMITE_LI } from '../planoEstoqueLi';
import { bytesArmazenadosLi, bytesDoDocumentoLi, bytesDosCamposLi } from './bytesFirestoreLi';
import {
  ListaCandidatosReconcileLi,
  MAX_BYTES_CANDIDATOS_RECONCILE_LI,
  bytesDoCandidatoLi,
} from './candidatosReconcile';

const cand = (i: string, d: number, c = 0, p = `p${i}`): CandidatoReconcileEstoqueLi => ({
  c,
  i,
  p,
  d,
});

/** Firestore's 1 MiB document limit. */
const MIB = 1_048_576;

describe('the size of one candidate', () => {
  it('Firestore’s formula: four one-letter names, two integers, two strings (+1 each), and the MAP’s own 32', () => {
    // 4 × (1 + 1) + 8 + 8 + (3 + 1) + (4 + 1) + 32 = 65
    expect(bytesDoCandidatoLi(cand('123', 5, 0, 'abcd'))).toBe(65);
    // UTF-8 bytes, not code units: 'ç' is two. 58 + 1 + 2.
    expect(bytesDoCandidatoLi(cand('1', 0, 0, 'ç'))).toBe(61);
    // The shortest ids the schema takes (one digit, one character): 58 + 1 + 1.
    expect(bytesDoCandidatoLi(cand('1', 0, 0, 'a'))).toBe(60);
  });

  it('⚠️ NEAR-MISS: the four fields alone are 32 short — what the measure once counted', () => {
    const c = cand('123', 5, 0, 'abcd');
    expect(bytesDosCamposLi(c)).toBe(33);
    expect(bytesDoCandidatoLi(c)).toBe(bytesDosCamposLi(c) + 32);
  });

  it('the stored list is the sum of its candidates: an array adds nothing of its own', () => {
    expect(bytesArmazenadosLi([cand('1', 0, 0, 'a'), cand('123', 5, 0, 'abcd')])).toBe(60 + 65);
    const lista = new ListaCandidatosReconcileLi([cand('1', 0, 0, 'a'), cand('123', 5, 0, 'abcd')]);
    expect(lista.tamanhoBytes).toBe(125);
    expect(lista.tamanhoBytes).toBe(bytesArmazenadosLi(lista.lista()));
  });
});

describe('one candidate per (conta, store id)', () => {
  it('a second sighting REPLACES the first (the newer reading), never a second send', () => {
    const lista = new ListaCandidatosReconcileLi([]);
    expect(lista.adicionar(cand('7', 3))).toBe('adicionado');
    expect(lista.adicionar(cand('7', -1))).toBe('substituido');
    expect(lista.lista()).toEqual([cand('7', -1)]);
    expect(lista.tamanhoBytes).toBe(bytesDoCandidatoLi(cand('7', -1)));
    expect(lista.sujo).toBe(true);
  });

  it('⚠️ NEAR-MISS: the same store id of ANOTHER conta is another candidate', () => {
    const lista = new ListaCandidatosReconcileLi([]);
    lista.adicionar(cand('7', 3, 0));
    expect(lista.adicionar(cand('7', 3, 1))).toBe('adicionado');
    expect(lista.lista()).toHaveLength(2);
  });

  it('the stored list is read as is, and is not dirty until something changes', () => {
    const lista = new ListaCandidatosReconcileLi([cand('1', 1), cand('2', 2)]);
    expect(lista.sujo).toBe(false);
    expect(lista.lista()).toEqual([cand('1', 1), cand('2', 2)]);
    expect(lista.tamanhoBytes).toBe(bytesDoCandidatoLi(cand('1', 1)) * 2);
  });
});

describe('the byte budget drops the most UNDER-advertising row first', () => {
  const um = bytesDoCandidatoLi(cand('1', 0));

  it('a full list drops its LAST member in the queue’s order — the lowest d', () => {
    const lista = new ListaCandidatosReconcileLi([], um * 2);
    lista.adicionar(cand('1', -5));
    lista.adicionar(cand('2', 4));
    expect(lista.adicionar(cand('3', 1))).toBe('adicionado');
    expect(
      lista
        .lista()
        .map((c) => c.i)
        .sort(),
    ).toEqual(['2', '3']);
    expect(lista.descartados).toBe(1);
    expect(lista.tamanhoBytes).toBeLessThanOrEqual(um * 2);
  });

  it('⚠️ an over-advertising row is never displaced by an under-advertising one: the newcomer is dropped', () => {
    const lista = new ListaCandidatosReconcileLi(
      [cand('1', DELTA_SEM_LIMITE_LI), cand('2', 3)],
      um * 2,
    );
    expect(lista.adicionar(cand('3', -2))).toBe('descartado');
    expect(lista.lista()).toEqual([cand('1', DELTA_SEM_LIMITE_LI), cand('2', 3)]);
    expect(lista.descartados).toBe(1);
    // Nothing changed: the stored list need not be written again.
    expect(lista.sujo).toBe(false);
  });

  it('⚠️ NEAR-MISS: a tie in d is broken by the queue’s own order (conta, then store id)', () => {
    const lista = new ListaCandidatosReconcileLi([cand('5', 0)], um);
    // '4' sorts before '5' at the same d: '5' is the last member and goes.
    expect(lista.adicionar(cand('4', 0))).toBe('adicionado');
    expect(lista.lista()).toEqual([cand('4', 0)]);
    // '6' sorts after '4': the newcomer is the last member.
    expect(lista.adicionar(cand('6', 0))).toBe('descartado');
  });

  it('a replacement that no longer fits leaves the list changed (the old reading is gone)', () => {
    const lista = new ListaCandidatosReconcileLi([cand('1', 9), cand('2', 8)], um * 2);
    expect(lista.adicionar(cand('2', -9, 0, 'p2-mais-longo'))).toBe('descartado');
    expect(lista.lista()).toEqual([cand('1', 9)]);
    expect(lista.sujo).toBe(true);
  });
});

describe('the budget, exact at its edge', () => {
  // The shortest candidates: 60 bytes each, 28 of them fields (`bytesDosCamposLi`).
  const a = cand('1', 5, 0, 'a');
  const b = cand('2', 3, 0, 'a');

  it('a list EXACTLY at the budget keeps every member', () => {
    const lista = new ListaCandidatosReconcileLi([], 120);
    expect(lista.adicionar(a)).toBe('adicionado');
    expect(lista.adicionar(b)).toBe('adicionado');
    expect(lista.tamanhoBytes).toBe(120);
    expect(lista.descartados).toBe(0);
  });

  it('⚠️ NEAR-MISS: one byte under it drops the last member — which the fields alone (2 × 28 = 56) let through', () => {
    const lista = new ListaCandidatosReconcileLi([], 119);
    expect(lista.adicionar(a)).toBe('adicionado');
    // `b` has the lower d: the last member in the queue's order, and the newcomer.
    expect(lista.adicionar(b)).toBe('descartado');
    expect(lista.lista()).toEqual([a]);
    expect(lista.tamanhoBytes).toBe(60);
    expect(lista.descartados).toBe(1);
    expect(bytesDosCamposLi(a) + bytesDosCamposLi(b)).toBe(56);
  });
});

/**
 * The `n` shortest candidates the schema takes — a one-digit store id and a one-character produto,
 * 60 bytes each — over as many contas as their (conta, store id) keys need, nine per conta.
 */
function curtos(n: number): CandidatoReconcileEstoqueLi[] {
  return Array.from({ length: n }, (_, k) => cand(String(1 + (k % 9)), 1, Math.floor(k / 9), 'a'));
}

/**
 * `n` candidates of a four-digit store id and a two-character produto — 58 + 4 + 2 = 64 bytes
 * each — over contas 0 and 1.
 */
function de64(n: number): CandidatoReconcileEstoqueLi[] {
  return Array.from({ length: n }, (_, k) =>
    cand(String(1000 + (k % 9000)), 1, Math.floor(k / 9000), 'pa'),
  );
}

describe('the real budget, by hand', () => {
  it('600 000 bytes hold exactly 10 000 of the shortest candidates; the next one, the last in the queue’s order, is dropped', () => {
    const lista = new ListaCandidatosReconcileLi([]);
    const resultados = new Set(curtos(10_000).map((c) => lista.adicionar(c)));
    expect(resultados).toEqual(new Set(['adicionado']));
    expect(lista.tamanhoBytes).toBe(10_000 * 60);
    expect(lista.tamanhoBytes).toBe(MAX_BYTES_CANDIDATOS_RECONCILE_LI);
    expect(lista.descartados).toBe(0);
    // A new (conta, store id) of the same size, at a lower d.
    expect(lista.adicionar(cand('2', 0, 1111, 'a'))).toBe('descartado');
    expect(lista.lista()).toHaveLength(10_000);
    expect(lista.descartados).toBe(1);
  });

  it('⚠️ the measure without the maps’ 32 let 21 428 of them through — 1 285 680 bytes stored, past 1 MiB', () => {
    const curto = cand('1', 1, 0, 'a');
    const semOs32 = Math.floor(MAX_BYTES_CANDIDATOS_RECONCILE_LI / bytesDosCamposLi(curto));
    expect(semOs32).toBe(21_428);
    expect(bytesArmazenadosLi(curtos(semOs32))).toBe(21_428 * 60);
    expect(21_428 * 60).toBe(1_285_680);
    expect(1_285_680).toBeGreaterThan(MIB);
  });
});

describe('the run document with a FULL list stays under 1 MiB', () => {
  it('beside a rest far past any run — 64 contas at the widest id, 64 counters each at the widest name, the widest walk cursor — 911 055 bytes, by hand', () => {
    const conta = (n: number): string => `c${String(n).padStart(2, '0')}`.padEnd(128, 'x');
    const contas = Array.from({ length: 64 }, (_, n) => conta(n));
    const contadores: Record<string, number> = {};
    for (let n = 0; n < 64; n++) {
      for (let k = 0; k < 64; k++) {
        contadores[`c${String(n).padStart(2, '0')}K${String(k).padStart(2, '0')}`.padEnd(64, 'x')] =
          1;
      }
    }
    const execucaoId = 'e'.repeat(100);
    const cursor = `produtos/${'p'.repeat(1500)}/produtolojaintegrada/${'l'.repeat(1500)}`;
    const candidatos = de64(9_375);
    expect(bytesArmazenadosLi(candidatos)).toBe(MAX_BYTES_CANDIDATOS_RECONCILE_LI);
    const run = reconcileEstoqueLojaIntegradaSchema.parse({
      execucaoId,
      iniciadoEmMs: 1,
      emExecucaoAteMs: 2,
      seq: 3,
      fase: FASE_RECONCILE_ESTOQUE_LI.fila,
      contas,
      idxConta: 64,
      walk: { ultimoDocPath: cursor, concluida: true },
      candidatos,
      proximoSlotMs: 4,
      contadores,
      fasePreco: FASE_RECONCILE_PRECO_LI.filaPreco,
      precoSolicitado: { execucaoId, contaId: conta(0), permitirBaixar: false },
    });
    // Each field: its name (UTF-8 + 1) and its value; a map value its fields and its own 32.
    const porCampo = {
      // 'reconcileEstoqueLojaIntegrada' 30 + 'atual' 6 + 16, and the document's own 32: ONCE.
      documento: 52 + 32,
      execucaoId: 11 + 101,
      iniciadoEmMs: 13 + 8,
      emExecucaoAteMs: 16 + 8,
      seq: 4 + 8,
      fase: 5 + 5,
      contas: 7 + 64 * 129,
      idxConta: 9 + 8,
      // `ultimoDocPath` 14 + the path (9 + 1500 + 22 + 1500 = 3031) + 1, `concluida` 10 + 1, + 32.
      walk: 5 + (14 + 3_032 + 10 + 1 + 32),
      candidatos: 11 + 9_375 * 64,
      proximoSlotMs: 14 + 8,
      // 4 096 counters, each a 64-character name + 1 and an integer.
      contadores: 11 + (64 * 64 * (65 + 8) + 32),
      fasePreco: 10 + 11,
      // `execucaoId` 11 + 101, `contaId` 8 + 129, `permitirBaixar` 15 + 1, + 32.
      precoSolicitado: 16 + (112 + 137 + 16 + 32),
    };
    const total = Object.values(porCampo).reduce((s, n) => s + n, 0);
    expect(total).toBe(911_055);
    expect(bytesDoDocumentoLi('reconcileEstoqueLojaIntegrada/atual', run)).toBe(total);
    expect(total).toBeLessThan(MIB);
    // What the budget leaves everything else (the document's own bytes counted once), and what
    // this rest takes of it.
    expect(MIB - MAX_BYTES_CANDIDATOS_RECONCILE_LI).toBe(448_576);
    expect(total - MAX_BYTES_CANDIDATOS_RECONCILE_LI).toBe(311_055);
  });
});
