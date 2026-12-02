import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

/**
 * This tool pages the whole `CMUN` collection by document key TWICE — the dump
 * (whole rows) and the import's read-only pre-flight over the target
 * (`select('cepInicial')`) — and on Firestore Enterprise that needs a DECLARED
 * key index: Enterprise creates none, not even on `__name__` (#1874, #1895).
 * Without the entry nothing fails — each walk just re-reads the collection on
 * every page. The dump reads the legacy Standard project today, but after the
 * cutover production is Enterprise, and any re-export, staging seed or import
 * pre-flight walks an Enterprise project. Pinned here, offline, both ways.
 */

interface IndexEntry {
  collectionGroup: string;
  queryScope: string;
  fields: Array<{ fieldPath: string; order?: string; arrayConfig?: string }>;
}

function fonte(arquivo: string): string {
  return readFileSync(new URL(`./${arquivo}`, import.meta.url), 'utf8');
}

describe('CMUN key walks ↔ their key index', () => {
  it('the shared walker pages by document key, with no filter of its own', () => {
    // If this goes red because the walk stopped paging by key, the index below
    // has lost its readers: delete it from firestore.indexes.json with this file.
    const pages = fonte('pages.ts');
    expect(pages).toContain('.orderBy(FieldPath.documentId())');
    expect(pages).not.toMatch(/\.where\(/);
  });

  it.each([
    ['dump.ts', /pagesByDocId\(db\.collection\('CMUN'\)\)/],
    ['import.ts', /pagesByDocId\(db\.collection\('CMUN'\)\.select\('cepInicial'\)\)/],
  ])('%s walks the root CMUN collection through it', (arquivo, chamada) => {
    const texto = fonte(arquivo);
    expect(texto).toMatch(chamada);
    // No second, unpinned walk shape beside it.
    expect(texto).not.toMatch(/\.orderBy\(|\.where\(|collectionGroup\(/);
  });

  it('declares CMUN(__name__ ASC) — Enterprise has no implicit key index', () => {
    const { indexes } = JSON.parse(
      readFileSync(new URL('../../../firestore.indexes.json', import.meta.url), 'utf8'),
    ) as { indexes: IndexEntry[] };
    const chave = indexes.filter(
      (i) =>
        i.collectionGroup === 'CMUN' &&
        i.queryScope === 'COLLECTION' &&
        i.fields[0]?.fieldPath === '__name__',
    );
    expect(
      chave.map((i) => i.fields),
      'firestore.indexes.json must declare CMUN (COLLECTION) with __name__ ASC as its ONLY field',
    ).toEqual([[{ fieldPath: '__name__', order: 'ASCENDING' }]]);
  });
});
