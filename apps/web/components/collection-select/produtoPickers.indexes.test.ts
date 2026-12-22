import { readdirSync, readFileSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  type RequiredIndex,
  deriveRequiredIndex,
  formatIndexJson,
  indexSatisfies,
} from '@delfrance/config-eslint/rules/lib/required-index.js';

/**
 * Every `CollectionSelect` over `produtos` must be served by a declared index.
 *
 * The picker executes its pipeline on MOUNT whenever nothing is selected —
 * `where <filters> sort <labelField> asc limit 15` — and again per debounced
 * keystroke. `produtos` is one of the largest collections, and Firestore
 * Enterprise answers a sort it has no index for with a silent full scan billed
 * by data scanned, so before the 2026-12 read-cost audit (`produtos.nome` had
 * only its TEXT search index) every kit-component, macro and assistant picker
 * that opened empty walked the whole catalogue to show 15 names.
 *
 * The same index serves empty and typed name prefix queries. Only the final
 * fallback after all indexed stages miss uses regexContains.
 * The call sites are found in the source, so a NEW produtos picker is checked
 * too. Filters must be literal `eq` filters and the sort must be the default
 * (no `orderBy` prop) — anything else fails here until this test learns it.
 */

const WEB_ROOT = resolve('.');
const indexes = (
  JSON.parse(readFileSync(resolve('../../firestore.indexes.json'), 'utf8')) as {
    indexes: unknown[];
  }
).indexes;

function* sourceFiles(dir: string): Generator<string> {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === 'node_modules' || entry.name.startsWith('.')) continue;
    const full = join(dir, entry.name);
    if (entry.isDirectory()) yield* sourceFiles(full);
    else if (entry.name.endsWith('.tsx') && !entry.name.includes('.test.')) yield full;
  }
}

interface PickerSite {
  where: string;
  required: RequiredIndex | string;
}

function produtoPickerSites(): PickerSite[] {
  const sites: PickerSite[] = [];
  for (const root of ['app', 'components']) {
    for (const file of sourceFiles(join(WEB_ROOT, root))) {
      const src = readFileSync(file, 'utf8');
      for (const m of src.matchAll(/<CollectionSelect\b([\s\S]*?)\n\s*\/>/g)) {
        const block = m[1]!;
        if (!/collection=\{produtoCollection\}/.test(block)) continue;
        const line = src.slice(0, m.index).split('\n').length;
        const where = `${relative(WEB_ROOT, file).replace(/\\/g, '/')}:${line}`;
        if (!block.includes('searchOptions={pesquisarProdutos}')) {
          sites.push({ where, required: 'Missing staged product lookup' });
          continue;
        }
        const label = /labelField="(\w+)"/.exec(block)?.[1];
        if (!label) {
          sites.push({ where, required: 'labelField is not a string literal' });
          continue;
        }
        if (/\borderBy=/.test(block)) {
          sites.push({ where, required: 'custom orderBy — teach this test its sort' });
          continue;
        }
        const eqFields: string[] = [];
        if (/\bfilters=/.test(block)) {
          for (const f of block.matchAll(/field:\s*'([\w.]+)',\s*op:\s*'eq'/g))
            eqFields.push(f[1]!);
          if (eqFields.length === 0) {
            sites.push({ where, required: 'filters are not literal eq filters' });
            continue;
          }
        }
        sites.push({
          where,
          required: deriveRequiredIndex('produtos', {
            where: eqFields.map((field) => ({ field })),
            orderBy: [{ field: label, direction: 'asc' }],
          }),
        });
      }
    }
  }
  return sites;
}

const SITES = produtoPickerSites();

describe('produtos pickers — index coverage (Firestore Enterprise)', () => {
  it('finds the known produtos pickers (guards the source scan itself)', () => {
    // KitManager, MacrosTab, AssistenteOperacoes, AssistentePesquisa. A scan
    // that silently matched nothing would make the next test vacuous.
    expect(SITES.length).toBeGreaterThanOrEqual(4);
    expect(SITES.some((s) => s.where.includes('KitManager.tsx'))).toBe(true);
  });

  it.each(SITES.map((s) => [s.where, s.required] as const))(
    '%s is served by a declared index',
    (_where, required) => {
      if (typeof required === 'string') expect.fail(required);
      expect(
        indexes.some((idx) => indexSatisfies(idx, required)),
        `missing index — add to firestore.indexes.json:\n${formatIndexJson(required)}`,
      ).toBe(true);
    },
  );
});

describe('smart product lookup indexes', () => {
  it.each([
    ['produtos', 'COLLECTION', 'gtin'],
    ['produtos', 'COLLECTION', 'sku'],
    ['produtos', 'COLLECTION', 'paiId,sku'],
    ['produtos', 'COLLECTION', 'paiId,sku,ultimaModificacao'],
    ['produtoMercadoLivre', 'COLLECTION_GROUP', 'userProductId'],
    ['variacaoMercadoLivre', 'COLLECTION_GROUP', 'userProductId'],
  ])('%s %s %s', (collectionGroup, queryScope, paths) => {
    expect(indexes).toContainEqual(
      expect.objectContaining({
        collectionGroup,
        queryScope,
        fields: paths.split(',').map((fieldPath) => ({
          fieldPath,
          order: fieldPath === 'ultimaModificacao' ? 'DESCENDING' : 'ASCENDING',
        })),
      }),
    );
  });
});
