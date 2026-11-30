/**
 * `bytesFirestoreLi.ts` against Firestore's storage formula
 * (https://firebase.google.com/docs/firestore/storage-size), every expected size computed BY HAND
 * from it: a document is its name (each path segment UTF-8 + 1, plus 16), its fields (each name
 * UTF-8 + 1, and its value) and 32 more; a MAP value is sized the same way with no name — its
 * fields plus its OWN 32, at every depth — and an array is the sum of its values, nothing of its
 * own. Invented values.
 */
import { describe, expect, it } from 'vitest';
import { Firestore, GeoPoint, Timestamp } from 'firebase-admin/firestore';

import { bytesArmazenadosLi, bytesDoDocumentoLi, bytesDosCamposLi } from './bytesFirestoreLi';
import { refRunReconcileLi } from './execucaoReconcile';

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
    expect(bytesDoDocumentoLi('users/jeff/tasks/my_task_id', dados)).toBe(147);
  });

  it('the scalars: null and a boolean 1, a number 8, a string its UTF-8 bytes + 1', () => {
    expect(bytesArmazenadosLi(null)).toBe(1);
    expect(bytesArmazenadosLi(true)).toBe(1);
    expect(bytesArmazenadosLi(0)).toBe(8);
    expect(bytesArmazenadosLi(-1.5)).toBe(8);
    expect(bytesArmazenadosLi('')).toBe(1);
    // UTF-8 bytes, not code units: 'ç' is two.
    expect(bytesArmazenadosLi('ç')).toBe(3);
    // Never stored.
    expect(bytesArmazenadosLi(undefined)).toBe(0);
  });

  it('an EMPTY map is 32 and an empty array 0; an empty document is its name and 32, ONCE', () => {
    expect(bytesArmazenadosLi({})).toBe(32);
    expect(bytesArmazenadosLi([])).toBe(0);
    expect(bytesDosCamposLi({})).toBe(0);
    // 'a' 2 + 'b' 2 + 16 = 20, and the document's 32.
    expect(bytesDoDocumentoLi('a/b', {})).toBe(52);
  });

  it('ONE nested map: its fields and its OWN 32 — the document’s 32 counted once', () => {
    // `c` 2 + 1 → 8; `q` 2 + null 1; and the map's 32.
    expect(bytesArmazenadosLi({ c: 1, q: null })).toBe(10 + 3 + 32);
    // ⚠️ NEAR-MISS: the same fields as a document's carry no 32 of their own.
    expect(bytesDosCamposLi({ c: 1, q: null })).toBe(10 + 3);
    // 20 (name) + `a` 2 + 45 + 32.
    expect(bytesDoDocumentoLi('a/b', { a: { c: 1, q: null } })).toBe(99);
  });

  it('a map INSIDE a map: each level its own 32', () => {
    // The inner map: `p` 2 + 'p7' 3, `f` 2 + 'v' 2, + 32 = 41. The middle one: `7` 2 + 41, + 32.
    expect(bytesArmazenadosLi({ '7': { p: 'p7', f: 'v' } })).toBe(2 + 41 + 32);
    // 20 (name) + `e` 2 + 75 + 32.
    expect(bytesDoDocumentoLi('a/b', { e: { '7': { p: 'p7', f: 'v' } } })).toBe(129);
  });

  it('a map INSIDE an array: the map its 32, the array nothing', () => {
    // `i` 2 + '5' 2, `n` 2 + 8, + 32 = 46.
    expect(bytesArmazenadosLi([{ i: '5', n: 1 }])).toBe(46);
    expect(bytesArmazenadosLi([1, {}, 'a'])).toBe(8 + 32 + 2);
    // 20 (name) + `l` 2 + 46 + 46 + 32.
    expect(
      bytesDoDocumentoLi('a/b', {
        l: [
          { i: '5', n: 1 },
          { i: '6', n: 2 },
        ],
      }),
    ).toBe(146);
  });

  it('the other stored types: a timestamp 8, a geo point 16, bytes their length, a reference its document name — never walked as a map', () => {
    expect(bytesArmazenadosLi(Timestamp.fromMillis(1))).toBe(8);
    expect(bytesArmazenadosLi(new GeoPoint(1, 2))).toBe(16);
    expect(bytesArmazenadosLi(Buffer.from('abc'))).toBe(3);
    expect(bytesArmazenadosLi(new Uint8Array(5))).toBe(5);
    expect(bytesArmazenadosLi(BigInt(1))).toBe(8);
    // A reference is its document name: 'reconcileEstoqueLojaIntegrada' 30 + 'atual' 6 + 16 = 52.
    // A real reference (its client is circular, so walked as a map it never ends); no request is
    // made.
    const ref = refRunReconcileLi(new Firestore({ projectId: 'demo-erp', databaseId: 'default' }));
    expect(ref.path).toBe('reconcileEstoqueLojaIntegrada/atual');
    expect(bytesArmazenadosLi(ref)).toBe(52);
    // Inside a map, each is a value like any other: `t` 2 + 8, + 32.
    expect(bytesArmazenadosLi({ t: Timestamp.fromMillis(1) })).toBe(42);
  });
});
