/**
 * A property sweep of the non-convergence memory's rewrite (master plan step 13, PR 13-f3): random
 * sequences of runs, each one's memory the previous one's result, each run with a random store
 * read (finished, unfinished at a random cursor, never started), random candidates and kept rows,
 * held, deferred and filtered rows, then random batches until the list drains. After every start
 * and every batch:
 *
 *  - one row per id, sorted by numeric id;
 *  - every `mantidos` row is in the result, unchanged;
 *  - every row is a row as read or a row of one of this run's enqueues;
 *  - the memory's stored bytes plus the candidate list's never grow (the shared measure,
 *    `bytesArmazenadosLi`);
 *
 * and once the list drained, the memory is EXACTLY the schema's set (an independent oracle here):
 * the enqueued rows (`n` counted from the row as read), the held rows, `mantidos`, and — for an
 * unfinished read — the rows past the cursor.
 *
 * Deterministic: a 32-bit seeded generator (mulberry32). Invented ids and keys only.
 */
import {
  type CandidatoPrecoLi,
  type EnviadoPrecoLi,
  type ReconcileContaPrecoLi,
  baldeSnapshotEstoqueLi,
} from '@delfrance/schemas';
import { describe, expect, it } from 'vitest';

import { compararIdLi } from '../planoEstoqueLi';
import { bytesArmazenadosLi } from './bytesFirestoreLi';
import {
  memoriaAposLotePrecoLi,
  memoriaNoInicioDaFilaPrecoLi,
  naoConvergePrecoLi,
} from './memoriaPrecoReconcile';

/** mulberry32: a deterministic generator in [0, 1). */
function gerador(semente: number): () => number {
  let s = semente >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 2 ** 32;
  };
}

const inteiro = (r: () => number, min: number, max: number) =>
  min + Math.floor(r() * (max - min + 1));

function escolher<T>(r: () => number, opcoes: readonly T[]): T {
  return opcoes[Math.floor(r() * opcoes.length)] as T;
}

const CHAVES = ['1111:0:2222:0', '1111:0:2223:0', '3333:2222:3333:0', '44:0:55:0'] as const;

/** What the sweep met, so it cannot pass vacuously. */
const visto = { retidos: 0, passados: 0, incrementados: 0, mantidos: 0 };

const bytesDe = (linhas: readonly object[]): number =>
  linhas.reduce((soma, l) => soma + bytesArmazenadosLi(l), 0);

/** The oracle's "past the cursor", written here independently: bucket, then numeric id. */
function passado(i: string, c: ReconcileContaPrecoLi | null): boolean {
  if (c === null) return true;
  const b = Number(baldeSnapshotEstoqueLi(i));
  if (b > c.balde) return true;
  if (b < c.balde) return false;
  return c.apos === null || BigInt(i) > BigInt(c.apos);
}

const ordenar = (linhas: EnviadoPrecoLi[]): EnviadoPrecoLi[] =>
  linhas.sort((a, b) => compararIdLi(a.i, b.i));

/** One random run over `memoria` (as read); returns the memory once its list drained. */
function umaExecucao(r: () => number, memoria: readonly EnviadoPrecoLi[]): EnviadoPrecoLi[] {
  const lida = new Map(memoria.map((l) => [l.i, l]));
  // The ids the conta's snapshot names this run: the memory's and some new ones.
  const universo = new Set<string>(memoria.map((l) => l.i));
  for (let k = inteiro(r, 0, 12); k > 0; k -= 1) universo.add(String(inteiro(r, 1000, 1200)));
  const ids = [...universo].sort(compararIdLi);

  // The store read: finished, unfinished at a cursor, or never started.
  const estado = escolher(r, ['concluida', 'cursor', 'nunca'] as const);
  let cursor: ReconcileContaPrecoLi | null = null;
  if (estado === 'concluida') {
    cursor = {
      execucaoId: 'estoque-reconcile-20270115',
      balde: 32,
      apos: null,
      lote: 100,
      iniciadoEmMs: 1,
    };
  } else if (estado === 'cursor') {
    const balde = inteiro(r, 0, 31);
    const doBalde = ids.filter((i) => Number(baldeSnapshotEstoqueLi(i)) === balde);
    const apos = doBalde.length === 0 || r() < 0.3 ? null : escolher(r, doBalde);
    cursor = { execucaoId: 'estoque-reconcile-20270115', balde, apos, lote: 100, iniciadoEmMs: 1 };
  }
  const leituraCompleta = estado === 'concluida';
  const assentados = ids.filter((i) => !passado(i, cursor));

  // Each settled id: a candidate, a kept row (only with a row), or evaluated and dropped.
  const candidatos: CandidatoPrecoLi[] = [];
  const mantidos: EnviadoPrecoLi[] = [];
  for (const i of assentados) {
    const x = r();
    const row = lida.get(i);
    if (x < 0.6) {
      // Mostly the row's own key: a store that did not move, so the counts climb to a hold.
      const h = row !== undefined && r() < 0.7 ? row.h : escolher(r, CHAVES);
      candidatos.push({ i, p: `p${i}`, d: inteiro(r, -500, 500), h });
    } else if (x < 0.8 && row !== undefined) {
      mantidos.push(row);
    }
  }
  // The queue phase's start: held, then deferred or filtered at random, the rest pending.
  const retidos: string[] = [];
  const pendentes: CandidatoPrecoLi[] = [];
  for (const c of candidatos) {
    if (naoConvergePrecoLi(lida.get(c.i), c.h)) retidos.push(c.i);
    else if (r() < 0.85) pendentes.push(c);
  }
  visto.retidos += retidos.length;
  visto.mantidos += mantidos.length;
  const antesBytes = bytesDe(memoria) + bytesDe(candidatos);
  let atual = memoriaNoInicioDaFilaPrecoLi({
    memoria: lida,
    mantidos,
    retidos,
    pendentes: pendentes.map((c) => c.i),
    cursor: estado === 'nunca' ? null : cursor,
    leituraCompleta,
  });
  const invariantes = (lista: readonly CandidatoPrecoLi[], enfileirados: Set<string>) => {
    const vistos = atual.map((l) => l.i);
    expect(new Set(vistos).size).toBe(vistos.length);
    expect([...vistos].sort(compararIdLi)).toEqual(vistos);
    for (const m of mantidos) expect(atual).toContainEqual(m);
    for (const l of atual) {
      const comoLida = lida.get(l.i);
      const igualLida = comoLida !== undefined && comoLida.h === l.h && comoLida.n === l.n;
      expect(igualLida || enfileirados.has(l.i)).toBe(true);
    }
    return bytesDe(atual) + bytesDe(lista);
  };
  let bytes = invariantes(pendentes, new Set());
  expect(bytes).toBeLessThanOrEqual(antesBytes);

  // Batches until the list drains: each row enqueued, or leaving without an enqueue.
  let lista = [...pendentes];
  const enfileirados = new Map<string, CandidatoPrecoLi>();
  while (lista.length > 0) {
    const tamanho = inteiro(r, 1, Math.max(1, lista.length));
    const lote = lista.slice(0, tamanho);
    const foram = lote.filter(() => r() < 0.9);
    const sairam = lote.filter((c) => !foram.includes(c)).map((c) => c.i);
    for (const c of foram) enfileirados.set(c.i, c);
    atual = memoriaAposLotePrecoLi(new Map(atual.map((l) => [l.i, l])), {
      enfileirados: foram.map((c) => ({ i: c.i, h: c.h })),
      sairam,
    });
    lista = lista.slice(tamanho);
    const depois = invariantes(lista, new Set(enfileirados.keys()));
    expect(depois).toBeLessThanOrEqual(bytes);
    bytes = depois;
  }

  // The schema's set, by an oracle written here.
  const esperado = new Map<string, EnviadoPrecoLi>();
  for (const m of mantidos) esperado.set(m.i, m);
  for (const i of retidos) {
    const row = lida.get(i);
    if (row !== undefined) esperado.set(i, row);
  }
  for (const c of enfileirados.values()) {
    const antiga = lida.get(c.i);
    if (antiga?.h === c.h) visto.incrementados += 1;
    esperado.set(c.i, { i: c.i, h: c.h, n: antiga?.h === c.h ? antiga.n + 1 : 1 });
  }
  if (!leituraCompleta) {
    for (const l of memoria) {
      if (passado(l.i, estado === 'nunca' ? null : cursor) && !esperado.has(l.i)) {
        visto.passados += 1;
        esperado.set(l.i, l);
      }
    }
  }
  expect(atual).toEqual(ordenar([...esperado.values()]));
  return atual;
}

describe('the memory rewrite — a property sweep over random run sequences', () => {
  it(
    '2 000 draws, three to six runs each: the invariants after every start and batch, and the schema’s set once drained',
    { timeout: 30_000 },
    () => {
      // Heavy for a CI runner (5–10× slower than a laptop): 2 000 draws of several runs each.
      for (let semente = 1; semente <= 2_000; semente += 1) {
        const r = gerador(semente);
        let memoria: EnviadoPrecoLi[] = [];
        for (let run = inteiro(r, 3, 6); run > 0; run -= 1) memoria = umaExecucao(r, memoria);
      }
      // Anti-vacuity: every rule was met many times.
      for (const [regra, n] of Object.entries(visto))
        expect([regra, n > 100]).toEqual([regra, true]);
    },
  );
});
