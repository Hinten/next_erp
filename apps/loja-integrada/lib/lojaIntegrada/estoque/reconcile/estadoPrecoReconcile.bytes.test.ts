/**
 * `estadoPrecoReconcile.ts`'s byte measure (master plan step 13, PR 13-f1; the formula itself is
 * `bytesFirestoreLi.ts`, the reconcile's one measure, pinned on its own by
 * `bytesFirestoreLi.test.ts`) against Firestore's storage formula
 * (https://firebase.google.com/docs/firestore/storage-size), every expected size computed BY HAND
 * from it: a document is its name (each path segment UTF-8 + 1, plus 16), its
 * fields (each name UTF-8 + 1, and its value) and 32 more; a MAP value is sized the same way with
 * no name — its fields plus its OWN 32, at every depth — and an array is the sum of its values,
 * nothing of its own. Then the price documents measured by hand, and the one-document bound
 * re-derived at its real 900 000: a bucket the measure without the maps' 32 let through, past
 * Firestore's 1 MiB, and the bound's at-cap / one-over near-miss. Invented ids and prices.
 */
import { describe, expect, it } from 'vitest';
import { type DocumentReference, Firestore, GeoPoint, Timestamp } from 'firebase-admin/firestore';
import { sincPrecoLojaIntegradaCollection } from '@delfrance/data/admin/collections';
import { type EntradaSnapshotPrecoLi, FLAG_ENTRADA_PRECO_LI } from '@delfrance/schemas';

import { FakeDb, asDb } from '../../testing/fakeDb';
import { RUN_A } from '../../testing/reconcileEstoqueLi';
import { bytesArmazenadosLi, bytesDosCamposLi } from './bytesFirestoreLi';
import {
  DOCUMENTO_RAIZ_PRECO_LI,
  type DocumentoPendentePrecoLi,
  type EstadoContaPrecoLi,
  MAX_BYTES_DOCUMENTO_PRECO_RECONCILE_LI,
  bytesDaEscritaPrecoLi,
  carregarEstadosPrecoLi,
  conterBytesDoLotePrecoLi,
  conterDocumentosPrecoLi,
} from './estadoPrecoReconcile';
import type { EscritaSincLi } from './execucaoReconcile';

/** A whole-document write of `dados` at `caminho` (only the path of the ref is read). */
function escrita(caminho: string, dados: Readonly<Record<string, unknown>>): EscritaSincLi {
  return {
    tipo: 'gravar',
    ref: { path: caminho } as unknown as DocumentReference,
    dados,
    versao: null,
  };
}

const RAIZ_C1 = 'sincPrecoLojaIntegrada/C1';

const v = (p: string, n: number): EntradaSnapshotPrecoLi => ({
  p,
  f: FLAG_ENTRADA_PRECO_LI.valido,
  n,
});

/** C1's price root of THIS run (no sample, no counter), plus `extra` top-level fields. */
function semearRaiz(db: FakeDb, extra: Readonly<Record<string, unknown>> = {}): void {
  db.seed(RAIZ_C1, {
    execucaoPreco: {
      execucaoId: RUN_A,
      tabelas: { normal: 'tab-n', promocional: null },
      amostras: {},
      contadores: {},
      candidatos: [],
      mantidos: [],
    },
    ...extra,
  });
}

async function c1(db: FakeDb, baldes: 'todos' | 'nenhum' = 'todos'): Promise<EstadoContaPrecoLi> {
  const e = (
    await carregarEstadosPrecoLi(asDb(db), RUN_A, [{ idx: 0, contaId: 'C1' }], { baldes })
  ).get('C1');
  if (e === undefined) throw new Error('C1 não carregada');
  return e;
}

/** Runs the one-document bound at `maximo`, recording what it hands over. */
function conter(e: EstadoContaPrecoLi, maximo: number): DocumentoPendentePrecoLi[] {
  const vistos: DocumentoPendentePrecoLi[] = [];
  conterDocumentosPrecoLi([e], maximo, (_, doc) => vistos.push(doc));
  return vistos;
}

describe('Firestore’s storage formula, by hand', () => {
  it('a FLAT document — the formula page’s own example: 44 (name) + 71 (fields) + 32 = 147', () => {
    const dados = {
      type: 'Personal',
      done: false,
      priority: 1,
      description: 'Learn Cloud Firestore',
    };
    // 'users' 6 + 'jeff' 5 + 'tasks' 6 + 'my_task_id' 11 + 16 = 44.
    // `type` 5 + 'Personal' 9; `done` 5 + false 1; `priority` 9 + 1 → 8; `description` 12 + 22.
    expect(bytesDosCamposLi(dados)).toBe(14 + 6 + 17 + 34);
    expect(bytesDaEscritaPrecoLi(escrita('users/jeff/tasks/my_task_id', dados))).toBe(147);
  });

  it('an EMPTY map is 32 and an empty array 0; an empty document is its name and 32, ONCE', () => {
    expect(bytesArmazenadosLi({})).toBe(32);
    expect(bytesArmazenadosLi([])).toBe(0);
    expect(bytesDosCamposLi({})).toBe(0);
    // 'a' 2 + 'b' 2 + 16 = 20, and the document's 32.
    expect(bytesDaEscritaPrecoLi(escrita('a/b', {}))).toBe(52);
    // A delete carries no fields.
    expect(
      bytesDaEscritaPrecoLi({
        tipo: 'apagar',
        ref: { path: 'a/b' } as unknown as DocumentReference,
      }),
    ).toBe(52);
  });

  it('ONE nested map: its fields and its OWN 32 — the document’s 32 counted once', () => {
    // `c` 2 + 1 → 8; `q` 2 + null 1; and the map's 32.
    expect(bytesArmazenadosLi({ c: 1, q: null })).toBe(10 + 3 + 32);
    // 20 (name) + `a` 2 + 45 + 32.
    expect(bytesDaEscritaPrecoLi(escrita('a/b', { a: { c: 1, q: null } }))).toBe(99);
  });

  it('a map INSIDE a map: each level its own 32', () => {
    // The inner map: `p` 2 + 'p7' 3, `f` 2 + 'v' 2, + 32 = 41. The middle one: `7` 2 + 41, + 32.
    expect(bytesArmazenadosLi({ '7': { p: 'p7', f: 'v' } })).toBe(2 + 41 + 32);
    // 20 (name) + `e` 2 + 75 + 32.
    expect(bytesDaEscritaPrecoLi(escrita('a/b', { e: { '7': { p: 'p7', f: 'v' } } }))).toBe(129);
  });

  it('a map INSIDE an array: the map its 32, the array nothing', () => {
    // `i` 2 + '5' 2, `n` 2 + 8, + 32 = 46.
    expect(bytesArmazenadosLi([{ i: '5', n: 1 }])).toBe(46);
    expect(bytesArmazenadosLi([1, {}, 'a'])).toBe(8 + 32 + 2);
    // 20 (name) + `l` 2 + 46 + 46 + 32.
    expect(
      bytesDaEscritaPrecoLi(
        escrita('a/b', {
          l: [
            { i: '5', n: 1 },
            { i: '6', n: 2 },
          ],
        }),
      ),
    ).toBe(146);
  });

  it('the other stored types: a timestamp 8, a geo point 16, bytes their length, a reference its document name — never walked as a map', () => {
    expect(bytesArmazenadosLi(Timestamp.fromMillis(1))).toBe(8);
    expect(bytesArmazenadosLi(new GeoPoint(1, 2))).toBe(16);
    expect(bytesArmazenadosLi(Buffer.from('abc'))).toBe(3);
    expect(bytesArmazenadosLi(new Uint8Array(5))).toBe(5);
    expect(bytesArmazenadosLi(BigInt(1))).toBe(8);
    // A reference is its document name: 'sincPrecoLojaIntegrada' 23 + 'C1' 3 + 16 = 42. A real
    // reference (its client is circular, so walked as a map it never ends); no request is made.
    const ref = sincPrecoLojaIntegradaCollection.docRef(
      new Firestore({ projectId: 'demo-erp', databaseId: 'default' }),
      {},
      'C1',
    );
    expect(ref.path).toBe(RAIZ_C1);
    expect(bytesArmazenadosLi(ref)).toBe(42);
    // Inside a map, each is a value like any other: `t` 2 + 8, + 32.
    expect(bytesArmazenadosLi({ t: Timestamp.fromMillis(1) })).toBe(42);
  });
});

describe('the price documents, by hand', () => {
  /**
   * C1 with ids `1001`, `1033` and `1065` (bucket `'09'`), each `{ p, f, n }` and its target
   * `a: { c, q }`: in the bucket, a map (`e`) of maps (the entries) of maps (the targets).
   */
  async function baldeDeTres(): Promise<EstadoContaPrecoLi> {
    const db = new FakeDb();
    semearRaiz(db);
    const e = await c1(db);
    for (const id of ['1001', '1033', '1065']) {
      e.aplicar(id, v(`p${id}`, 1111));
      e.definirAlvo(id, { c: 1111, q: null });
    }
    return e;
  }

  it('a BUCKET: 519 bytes — and the one-document bound’s at-cap and one-over on it', async () => {
    // Name: 'sincPrecoLojaIntegrada' 23, 'C1' 3, 'snapshot' 9, '09' 3, + 16 = 54.
    // `execucaoId` 11 + RUN_A 27 = 38; `anteriores` 11 + {} 32 = 43.
    // One entry: its id 5; `p` 2 + 'p1001' 6; `f` 2 + 'v' 2; `n` 2 + 8;
    // `a` 2 + (`c` 10 + `q` 3 + 32); and the entry's own 32 = 106.
    // `e` 2 + (3 × 106 + 32) = 352. Then the document's 32.
    const e = await baldeDeTres();
    expect(54 + 38 + 352 + 43 + 32).toBe(519);
    expect(e.maiorDocumentoPendente()).toEqual({ documento: '09', bytes: 519 });

    expect(conter(e, 519)).toEqual([]);
    expect(e.escritasDosBaldes()).toHaveLength(32);
    expect(conter(e, 518)).toEqual([{ documento: '09', bytes: 519 }]);
    expect(e.escritasDosBaldes()).toEqual([]);
  });

  it('the commit share: the root (344) and 32 empty buckets (201 each) = 6 776 — exactly it fits, one byte under drops the buckets', async () => {
    // An empty bucket: 54 (name) + 38 (`execucaoId`) + `e` 2 + 32 + 43 (`anteriores`) + 32 = 201.
    // The root (`estadoPrecoReconcile.test.ts`, by hand): 344.
    const db = new FakeDb();
    semearRaiz(db);
    const e = await c1(db);
    e.contar('validos');
    expect(e.bytesPendentes()).toBe(344 + 32 * 201);
    expect(e.bytesPendentes()).toBe(6_776);

    const fora: number[] = [];
    const descartar = (x: EstadoContaPrecoLi, bytes: number): void => {
      fora.push(bytes);
      x.descartarBaldesPendentes();
    };
    conterBytesDoLotePrecoLi([e], 6_776, descartar);
    expect(fora).toEqual([]);
    conterBytesDoLotePrecoLi([e], 6_775, descartar);
    expect(fora).toEqual([6_776]);
    expect(e.bytesPendentes()).toBe(344);
  });

  /**
   * C1's root carrying a sample and a stored `enviadosPreco` of ONE row its `update` keeps: a map
   * inside an array, inside a field the write never names.
   */
  async function raizComMemoria(): Promise<EstadoContaPrecoLi> {
    const db = new FakeDb();
    semearRaiz(db, { enviadosPreco: [{ i: '5000', h: '1:1111:999:1', n: 1 }] });
    const e = await c1(db, 'nenhum');
    e.contar('validos');
    e.amostrar('retido', ['p-x']);
    return e;
  }

  it('the ROOT as stored: 433 — the write 355 and the kept field 78; cut, 422: written at exactly 422, dropped at 421', async () => {
    // The write: the root of 344 (`amostras` {} = 32), its sample making `amostras`
    // { `retido` 7 + ['p-x' 4], + 32 } = 43, so 11 more: 355.
    // The kept `enviadosPreco`: 14 + [ { `i` 2 + '5000' 5, `h` 2 + '1:1111:999:1' 13, `n` 2 + 8, + 32 } ] = 78.
    const inteira = await raizComMemoria();
    expect(inteira.bytesDaRaizPendente()).toBe(355 + 78);
    expect(inteira.maiorDocumentoPendente()).toEqual({
      documento: DOCUMENTO_RAIZ_PRECO_LI,
      bytes: 433,
    });
    expect(conter(inteira, 433)).toEqual([]);
    expect(inteira.bytesDaRaizPendente()).toBe(433);

    // One under: the root is cut (the sample emptied) to 344 + 78 = 422, which fits EXACTLY.
    const umAbaixo = await raizComMemoria();
    expect(conter(umAbaixo, 432)).toEqual([{ documento: DOCUMENTO_RAIZ_PRECO_LI, bytes: 433 }]);
    expect(umAbaixo.bytesDaRaizPendente()).toBe(422);
    const noCorte = await raizComMemoria();
    conter(noCorte, 422);
    expect(noCorte.bytesDaRaizPendente()).toBe(422);
    expect(noCorte.escritasDaRaiz()).toHaveLength(1);

    // One under the cut: the root is not written at all.
    const abaixoDoCorte = await raizComMemoria();
    conter(abaixoDoCorte, 421);
    expect(abaixoDoCorte.escritas()).toEqual([]);
  });
});

describe('ONE document’s real bound, 900 000, re-derived by hand', () => {
  /**
   * C1 with `n` entries in bucket `'09'`: store ids `100009 + 32k` (six digits), produto
   * `p<id>` (seven characters; with `encurtar`, the first one six), each `{ p, f, n }` and its
   * target `{ c, q: null }`. By hand, an entry is its id 7; `p` 2 + 8; `f` 2 + 2; `n` 2 + 8;
   * `a` 2 + (10 + 3 + 32); and its own 32 = 110. The bucket is the empty one's 201 plus 110 an
   * entry.
   */
  async function baldeCom(n: number, encurtar = false): Promise<EstadoContaPrecoLi> {
    const db = new FakeDb();
    semearRaiz(db);
    const e = await c1(db);
    for (let k = 0; k < n; k += 1) {
      const id = String(100_009 + 32 * k);
      const produto = encurtar && k === 0 ? `p${id}`.slice(0, 6) : `p${id}`;
      e.aplicar(id, v(produto, 1111));
      e.definirAlvo(id, { c: 1111, q: null });
    }
    return e;
  }

  it(
    '⚠️ REGRESSION: 19 000 entries in ONE bucket — 874 137 bytes without the maps’ 32 (under the bound), 2 090 201 as stored (past Firestore’s 1 MiB): refused',
    { timeout: 60_000 },
    async () => {
      const n = 19_000;
      const e = await baldeCom(n);
      const armazenado = 201 + 110 * n;
      // Without the 32 of `e`, of `anteriores`, of every entry and of every target: what a
      // measure blind to a map's own 32 counts for the same bucket.
      const semOs32DosMapas = 201 - 2 * 32 + (110 - 2 * 32) * n;
      expect(semOs32DosMapas).toBe(874_137);
      expect(semOs32DosMapas).toBeLessThanOrEqual(MAX_BYTES_DOCUMENTO_PRECO_RECONCILE_LI);
      expect(armazenado).toBe(2_090_201);
      expect(armazenado).toBeGreaterThan(1_048_576);

      expect(conter(e, MAX_BYTES_DOCUMENTO_PRECO_RECONCILE_LI)).toEqual([
        { documento: '09', bytes: armazenado },
      ]);
      expect(e.escritasDosBaldes()).toEqual([]);
    },
  );

  it(
    'NEAR-MISS at the bound: 8 180 entries are 900 001 bytes — refused; one produto id a character shorter, 900 000 — written',
    { timeout: 60_000 },
    async () => {
      const n = 8_180;
      expect(201 + 110 * n).toBe(900_001);

      const umAcima = await baldeCom(n);
      expect(conter(umAcima, MAX_BYTES_DOCUMENTO_PRECO_RECONCILE_LI)).toEqual([
        { documento: '09', bytes: 900_001 },
      ]);
      expect(umAcima.escritasDosBaldes()).toEqual([]);

      const noLimite = await baldeCom(n, true);
      expect(noLimite.maiorDocumentoPendente()).toEqual({ documento: '09', bytes: 900_000 });
      expect(conter(noLimite, MAX_BYTES_DOCUMENTO_PRECO_RECONCILE_LI)).toEqual([]);
      expect(noLimite.escritasDosBaldes()).toHaveLength(32);
    },
  );
});
