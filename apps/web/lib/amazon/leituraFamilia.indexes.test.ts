import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  deriveRequiredIndex,
  formatIndexJson,
  indexSatisfies,
} from '@delfrance/config-eslint/rules/lib/required-index.js';

import { CAMPOS_INDICE_FILHOS_FAMILIA_AMAZON } from './familia';

/**
 * The reads of the Amazon family page (`leituraFamilia.ts`) must each be served by a declared
 * index. On Firestore Enterprise a read with no index does not fail: it scans and bills the data
 * scanned, so a missing index shows up on the invoice, not in a test, unless this one fails.
 *
 *  - The children read, `produtos where paiId == <root> orderBy nome limit LIMITE + 2`, is built from
 *    `CAMPOS_INDICE_FILHOS_FAMILIA_AMAZON` (the reader's spy test pins that), so this pins the
 *    tuple against `produtos (paiId ASC, nome ASC)`. It states its order, so it is not one of the
 *    unordered lookups `lib/data/listenLookups.indexes.test.ts` pins to a `__name__` index.
 *  - Each partition read, `produtos/<id>/prodAmazon` with no filter, rides the subcollection's
 *    key index at COLLECTION scope. Without it, the same read is served by the group's key index
 *    and scans every produto's links.
 */

const indexes = (
  JSON.parse(readFileSync(resolve('../../firestore.indexes.json'), 'utf8')) as {
    indexes: unknown[];
  }
).indexes;

const servida = (required: ReturnType<typeof deriveRequiredIndex>) =>
  indexes.some((idx) => indexSatisfies(idx, required));

describe('the Amazon family page — index coverage (Firestore Enterprise)', () => {
  it('the children read (equality on the parent, order by name) is served by a declared index', () => {
    const [campoPai, campoOrdem] = CAMPOS_INDICE_FILHOS_FAMILIA_AMAZON;
    const required = deriveRequiredIndex('produtos', {
      where: [{ field: campoPai }],
      orderBy: [{ field: campoOrdem, direction: 'asc' }],
    });
    expect(required.fields).toEqual([
      { fieldPath: 'paiId', order: 'ASCENDING' },
      { fieldPath: 'nome', order: 'ASCENDING' },
    ]);
    expect(servida(required), `missing index:\n${formatIndexJson(required)}`).toBe(true);
  });

  it("NEAR-MISS: the produto editor's unordered index on the parent does not serve the ordered read", () => {
    const [campoPai, campoOrdem] = CAMPOS_INDICE_FILHOS_FAMILIA_AMAZON;
    const soIgualdade = indexes.filter((idx) => {
      const i = idx as { collectionGroup?: string; fields?: unknown[] };
      return (
        i.collectionGroup === 'produtos' &&
        JSON.stringify(i.fields) ===
          JSON.stringify([
            { fieldPath: campoPai, order: 'ASCENDING' },
            { fieldPath: '__name__', order: 'ASCENDING' },
          ])
      );
    });
    // ÂNCORA: the index is declared, and it does answer the unordered lookup.
    expect(soIgualdade).toHaveLength(1);
    expect(
      indexSatisfies(
        soIgualdade[0],
        deriveRequiredIndex('produtos', { where: [{ field: campoPai }], orderBy: [] }),
      ),
    ).toBe(true);
    expect(
      indexSatisfies(
        soIgualdade[0],
        deriveRequiredIndex('produtos', {
          where: [{ field: campoPai }],
          orderBy: [{ field: campoOrdem, direction: 'asc' }],
        }),
      ),
    ).toBe(false);
  });

  it('NEAR-MISS: the same parent ordered by another field, or by name descending, is reported unserved', () => {
    const [campoPai] = CAMPOS_INDICE_FILHOS_FAMILIA_AMAZON;
    expect(
      servida(
        deriveRequiredIndex('produtos', {
          where: [{ field: campoPai }],
          orderBy: [{ field: 'ordem', direction: 'asc' }],
        }),
      ),
    ).toBe(false);
    expect(
      servida(
        deriveRequiredIndex('produtos', {
          where: [{ field: campoPai }],
          orderBy: [{ field: 'nome', direction: 'desc' }],
        }),
      ),
    ).toBe(false);
  });

  it("a partition read has the subcollection's key index at COLLECTION scope", () => {
    expect(chavesDeProdAmazon(indexes, 'COLLECTION')).toHaveLength(1);
  });

  it('NEAR-MISS: an index list holding only the group-scope key index ⇒ none at COLLECTION scope', () => {
    const soGrupo = chavesDeProdAmazon(indexes, 'COLLECTION_GROUP');
    expect(soGrupo).toHaveLength(1);
    expect(chavesDeProdAmazon(soGrupo, 'COLLECTION')).toEqual([]);
  });
});

/** The `prodAmazon (__name__ ASC)` entries of `lista` at `escopo` (COLLECTION when omitted). */
function chavesDeProdAmazon(lista: readonly unknown[], escopo: string): unknown[] {
  return lista.filter((idx) => {
    const i = idx as { collectionGroup?: string; queryScope?: string; fields?: unknown[] };
    return (
      i.collectionGroup === 'prodAmazon' &&
      (i.queryScope ?? 'COLLECTION') === escopo &&
      JSON.stringify(i.fields) === JSON.stringify([{ fieldPath: '__name__', order: 'ASCENDING' }])
    );
  });
}
