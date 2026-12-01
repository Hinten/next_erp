/**
 * `bytesFirestore.ts` against Firestore's storage formula
 * (https://firebase.google.com/docs/firestore/storage-size), every expected size computed BY HAND
 * from it: a document is its name (each path segment UTF-8 + 1, plus 16), its fields (each name
 * UTF-8 + 1, and its value) and 32 more; a MAP value is sized the same way with no name — its
 * fields plus its OWN 32, at every depth — and an array is the sum of its values, nothing of its
 * own. Invented values.
 */
import { describe, expect, it } from 'vitest';

// Through the BARREL on purpose: proof that `src/index.ts` exports the module.
import {
  type MedidaDoSdkFirestore,
  bytesArmazenadosFirestore,
  bytesDoCampoFirestore,
  bytesDoDocumentoFirestore,
  bytesDoNomeFirestore,
  bytesDosCamposFirestore,
} from '../index';

describe('Firestore’s storage formula, by hand', () => {
  it('a FLAT document — the formula page’s own example: 44 (name) + 71 (fields) + 32 = 147', () => {
    const dados = {
      type: 'Personal',
      done: false,
      priority: 1,
      description: 'Learn Cloud Firestore',
    };
    // 'users' 6 + 'jeff' 5 + 'tasks' 6 + 'my_task_id' 11 + 16 = 44.
    expect(bytesDoNomeFirestore('users/jeff/tasks/my_task_id')).toBe(44);
    // `type` 5 + 'Personal' 9; `done` 5 + false 1; `priority` 9 + 1 → 8; `description` 12 + 22.
    expect(bytesDosCamposFirestore(dados)).toBe(14 + 6 + 17 + 34);
    expect(bytesDoDocumentoFirestore('users/jeff/tasks/my_task_id', dados)).toBe(147);
  });

  it('the scalars: null and a boolean 1, a number 8, a string its UTF-8 bytes + 1, bytes their length', () => {
    expect(bytesArmazenadosFirestore(null)).toBe(1);
    expect(bytesArmazenadosFirestore(false)).toBe(1);
    expect(bytesArmazenadosFirestore(0)).toBe(8);
    expect(bytesArmazenadosFirestore(-1.5)).toBe(8);
    expect(bytesArmazenadosFirestore(BigInt(7))).toBe(8);
    expect(bytesArmazenadosFirestore('')).toBe(1);
    // UTF-8 bytes, not code units: 'ç' is two, so 3 — and 'ab' is 3 too.
    expect(bytesArmazenadosFirestore('ç')).toBe(3);
    expect(bytesArmazenadosFirestore('ab')).toBe(3);
    expect(bytesArmazenadosFirestore(new Uint8Array(5))).toBe(5);
    // Never stored.
    expect(bytesArmazenadosFirestore(undefined)).toBe(0);
  });

  it('an EMPTY map is 32 and an empty array 0; an empty document is its name and 32, ONCE', () => {
    expect(bytesArmazenadosFirestore({})).toBe(32);
    expect(bytesArmazenadosFirestore([])).toBe(0);
    expect(bytesDosCamposFirestore({})).toBe(0);
    // 'a' 2 + 'b' 2 + 16 = 20, and the document's 32.
    expect(bytesDoDocumentoFirestore('a/b', {})).toBe(52);
  });

  it('ONE nested map: its fields and its OWN 32 — the document’s 32 counted once', () => {
    // `c` 2 + 1 → 8; `q` 2 + null 1; and the map's 32.
    expect(bytesArmazenadosFirestore({ c: 1, q: null })).toBe(10 + 3 + 32);
    // ⚠️ NEAR-MISS: the same fields as a document's carry no 32 of their own — the figure the
    // import's two old test helpers gave EVERY map.
    expect(bytesDosCamposFirestore({ c: 1, q: null })).toBe(10 + 3);
    // As a field: `a` 2 + 45.
    expect(bytesDoCampoFirestore('a', { c: 1, q: null })).toBe(47);
    // 20 (name) + `a` 2 + 45 + 32.
    expect(bytesDoDocumentoFirestore('a/b', { a: { c: 1, q: null } })).toBe(99);
  });

  it('a map INSIDE a map: each level its own 32', () => {
    // The inner map: `p` 2 + 'p7' 3, `f` 2 + 'v' 2, + 32 = 41. The middle one: `7` 2 + 41, + 32.
    expect(bytesArmazenadosFirestore({ '7': { p: 'p7', f: 'v' } })).toBe(2 + 41 + 32);
    // 20 (name) + `e` 2 + 75 + 32.
    expect(bytesDoDocumentoFirestore('a/b', { e: { '7': { p: 'p7', f: 'v' } } })).toBe(129);
  });

  it('a map INSIDE an array: the map its 32, the array nothing', () => {
    // `i` 2 + '5' 2, `n` 2 + 8, + 32 = 46.
    expect(bytesArmazenadosFirestore([{ i: '5', n: 1 }])).toBe(46);
    expect(bytesArmazenadosFirestore([1, {}, 'a'])).toBe(8 + 32 + 2);
    // ⚠️ NEAR-MISS: a list of N small maps is N × 32 more than its fields — here 2 × 32.
    const lista = [
      { i: '5', n: 1 },
      { i: '6', n: 2 },
    ];
    expect(bytesArmazenadosFirestore(lista)).toBe(92);
    expect(lista.reduce((s, m) => s + bytesDosCamposFirestore(m), 0)).toBe(92 - 2 * 32);
    // 20 (name) + `l` 2 + 46 + 46 + 32.
    expect(bytesDoDocumentoFirestore('a/b', { l: lista })).toBe(146);
  });
});

describe('a value an SDK stores that is NOT a map — sized by the caller’s measure, at every depth', () => {
  /** An invented SDK value type: 16 bytes, like a geo point. */
  class PontoInventado {
    constructor(
      readonly lat: number,
      readonly lng: number,
    ) {}
  }
  const medir: MedidaDoSdkFirestore = (v) => (v instanceof PontoInventado ? 16 : undefined);

  it('measured by the hook, at the top and inside a map inside an array', () => {
    expect(bytesArmazenadosFirestore(new PontoInventado(1, 2), medir)).toBe(16);
    // The map: `p` 2 + 16, + 32 = 50; the array adds nothing.
    expect(bytesArmazenadosFirestore([{ p: new PontoInventado(1, 2) }], medir)).toBe(50);
    // 20 (name) + `l` 2 + 50 + 32.
    expect(bytesDoDocumentoFirestore('a/b', { l: [{ p: new PontoInventado(1, 2) }] }, medir)).toBe(
      104,
    );
  });

  it('⚠️ NEAR-MISS: without the hook the same value is walked as a MAP — its fields + 32', () => {
    // `lat` 4 + 8, `lng` 4 + 8, + 32 = 56, not 16.
    expect(bytesArmazenadosFirestore(new PontoInventado(1, 2))).toBe(56);
    // A hook that does not recognise a value leaves it to the formula.
    expect(bytesArmazenadosFirestore({ c: 1, q: null }, medir)).toBe(45);
  });
});
