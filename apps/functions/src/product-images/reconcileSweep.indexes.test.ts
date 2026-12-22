import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

/**
 * `reconcileProductImages` finds the stragglers with ONE equality,
 * `arquivos where resizeState == 'pending'`, and that equality was only ever
 * cheap on paper. Firestore Enterprise creates no index, not even a single-field
 * one, so with no `arquivos(resizeState)` entry the query did not fail: it
 * table-scanned the whole `arquivos` collection (every original, its three
 * derivatives and all chat media) on every 48h tick. Its `limit(100)` bounds the
 * RESULTS, not the scan, so in the normal case (a backlog under 100) every run
 * read the entire collection. Nothing in CI could notice — the emulator serves
 * the equality natively. So the pairing is pinned here, offline, in both
 * directions: the sweep still filters on the field, and the index exists.
 */

interface IndexEntry {
  collectionGroup: string;
  queryScope: string;
  fields: Array<{ fieldPath: string; order?: string; arrayConfig?: string }>;
}

function lerIndices(): IndexEntry[] {
  const manifest = JSON.parse(
    readFileSync(new URL('../../../../firestore.indexes.json', import.meta.url), 'utf8'),
  ) as { indexes: IndexEntry[] };
  return manifest.indexes;
}

/** `reconcilePendingOriginals`' body, as shipped. */
function corpoDoSweep(): string {
  const fonte = readFileSync(new URL('./reconcileSweep.ts', import.meta.url), 'utf8');
  const corpo = fonte.match(/export async function reconcilePendingOriginals\([\s\S]*?\n}\n/)?.[0];
  if (corpo == null) throw new Error('reconcilePendingOriginals not found in reconcileSweep.ts');
  return corpo;
}

describe('reconcileProductImages — the pending query and its index', () => {
  it('still selects the stragglers by resizeState equality, with no orderBy', () => {
    // If this goes red because the query changed shape (an orderBy, a second
    // filter, a different field), the index below no longer covers it: declare
    // the new shape's index and re-measure with scripts/check-sweep-indexes.mjs.
    // If the field is gone entirely, delete the index together with this file.
    const corpo = corpoDoSweep();
    expect(corpo).toContain(".where('resizeState', '==', 'pending')");
    expect(corpo).not.toContain('.orderBy(');
  });

  it('declares arquivos(resizeState ASC) — Enterprise has no implicit single-field index', () => {
    const entradas = lerIndices().filter(
      (i) =>
        i.collectionGroup === 'arquivos' &&
        i.queryScope === 'COLLECTION' &&
        i.fields[0]?.fieldPath === 'resizeState',
    );
    expect(
      entradas.map((i) => i.fields),
      'firestore.indexes.json must declare arquivos (COLLECTION) with resizeState ASC as its ONLY ' +
        'field — without it every 48h sweep reads the whole arquivos collection',
    ).toEqual([[{ fieldPath: 'resizeState', order: 'ASCENDING' }]]);
  });

  it('near-miss: the uploadState index does not stand in for it', () => {
    // arquivos(uploadState, criadoEm) is the closest existing entry; a query on
    // resizeState cannot seek it. Pin that the two stay distinct so a future
    // "dedupe the arquivos indexes" pass does not fold this one away.
    const campos = lerIndices()
      .filter((i) => i.collectionGroup === 'arquivos' && i.queryScope === 'COLLECTION')
      .map((i) => i.fields[0]?.fieldPath);
    expect(campos).toContain('uploadState');
    expect(campos).toContain('resizeState');
  });
});
