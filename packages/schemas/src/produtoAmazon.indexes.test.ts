import { existsSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { CAMPOS_INDICE_VARREDURA_VINCULOS_AMAZON } from './estoqueAmazon';
import { CAMPOS_INDICE_VINCULO_AMAZON } from './produto/collection/amazonLink';

/**
 * The Amazon order import (Amazon step 5) resolves an order line to its ERP
 * produto through the link docs, by FIELDS: a collection-group query
 * `prodAmazon where contaAmazonOuterRef in [<the conta's ref forms>] and
 * sku == <the line's seller SKU>`.
 *
 * On this Enterprise database a query with no matching index does not fail: it
 * full-scans every link doc of every produto and bills the data scanned. So the
 * index is pinned here against the ONE spelling of the query's fields,
 * `CAMPOS_INDICE_VINCULO_AMAZON` (imported from the schema module: this package
 * cannot import `@delfrance/data`, which depends on it). The query's own pin,
 * next to the query, lands with the query.
 *
 * ⚠️ No trailing `__name__`: Enterprise omits the implicit one, and an index
 * copied with it from Standard-edition docs is a different index.
 *
 * Since step 12 (PR 12-f) the group holds a SECOND entry, the stock reconcile
 * walk's `(contaAmazonOuterRef, __name__)`, pinned by
 * `estoqueAmazon.indexes.test.ts`; so this file selects the order import's
 * entry by its fields, and pins the group to exactly those entries.
 *
 * A THIRD entry, the key-only `(__name__)` at group scope, is MIGRATION-ONLY:
 * the `prodAmazon` scripts of `tools/migrations/key-walks.json` walk every link
 * doc by key on it (`keyWalks.indexes.test.ts` pairs the two), and #1896
 * deletes it after the cutover — drop it here in that change.
 * A FOURTH, its COLLECTION-scope key-only twin, is PERMANENT: the produto's
 * Amazon tab (`apps/web`) reads one produto's whole partition, and the twin
 * bounds that read to the produto. With no key index at all the read's cost is
 * unmeasured (`tools/migrations/medir-leituras-por-pai.README.md`), so the twin
 * is a `PERMANENTES` row of `keyWalks.indexes.test.ts` and #1896 keeps it.
 */

function findRepoRoot(startDir: string): string {
  let dir = startDir;
  while (dir !== dirname(dir)) {
    if (existsSync(resolve(dir, 'pnpm-workspace.yaml'))) return dir;
    dir = dirname(dir);
  }
  throw new Error('could not find pnpm-workspace.yaml above ' + startDir);
}

const repoRoot = findRepoRoot(dirname(fileURLToPath(import.meta.url)));
const parsed = JSON.parse(readFileSync(resolve(repoRoot, 'firestore.indexes.json'), 'utf8')) as {
  indexes?: Array<{
    collectionGroup?: string;
    queryScope?: string;
    fields?: Array<{ fieldPath?: string; order?: string }>;
  }>;
};

const doProdAmazon = (parsed.indexes ?? []).filter((i) => i.collectionGroup === 'prodAmazon');
const camposDe = (i: (typeof doProdAmazon)[number]) =>
  JSON.stringify(i.fields?.map((f) => f.fieldPath) ?? []);
const daImportacao = doProdAmazon.filter(
  (i) => camposDe(i) === JSON.stringify([...CAMPOS_INDICE_VINCULO_AMAZON]),
);

describe('the Amazon link-doc index (Amazon step 5)', () => {
  it('declares exactly one prodAmazon index on the order import’s fields, and it is COLLECTION_GROUP scope', () => {
    expect(daImportacao).toHaveLength(1);
    expect(daImportacao[0]?.queryScope).toBe('COLLECTION_GROUP');
  });

  it('★ its fields are CAMPOS_INDICE_VINCULO_AMAZON, in that order, both ASCENDING, no __name__', () => {
    expect(daImportacao[0]?.fields).toEqual(
      CAMPOS_INDICE_VINCULO_AMAZON.map((fieldPath) => ({ fieldPath, order: 'ASCENDING' })),
    );
    expect(daImportacao[0]?.fields?.map((f) => f.fieldPath)).toEqual([
      'contaAmazonOuterRef',
      'sku',
    ]);
  });

  it('the prodAmazon group holds exactly five entries: the order import’s, the stock reconcile walk’s, the /produtos ASIN search’s, the migration key walk’s, and the permanent COLLECTION key index of per-produto reads', () => {
    const escopoECampos = (i: (typeof doProdAmazon)[number]) => `${i.queryScope} ${camposDe(i)}`;
    expect(doProdAmazon.map(escopoECampos).sort()).toEqual(
      [
        `COLLECTION_GROUP ${JSON.stringify([...CAMPOS_INDICE_VINCULO_AMAZON])}`,
        // apps/web `consultarVinculos`: `asin ==` as a one-shot pipeline
        // (pinned to its call site by `lookupByValue.indexes.test.ts`), and
        // the ERP MCP `buscar_produtos` (apps/functions `catalogSearch.ts`
        // `byLink`), the same equality as an Admin transaction read.
        `COLLECTION_GROUP ${JSON.stringify(['asin'])}`,
        `COLLECTION_GROUP ${JSON.stringify([...CAMPOS_INDICE_VARREDURA_VINCULOS_AMAZON, '__name__'])}`,
        `COLLECTION_GROUP ${JSON.stringify(['__name__'])}`,
        `COLLECTION ${JSON.stringify(['__name__'])}`,
      ].sort(),
    );
  });
});
