import { existsSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  deriveRequiredIndex,
  formatIndexJson,
  indexSatisfies,
} from '@delfrance/config-eslint/rules/lib/required-index.js';
import { pedidoMeta } from './collection/pedido';
import { buscaNumeroPedido } from './buscaNumero';

// Pairs the /pedidos number search with the index that keeps it a seek.
//
// The "Inteligente" mode answers either `eq` or a `between` prefix range on
// `numero` (never a substring scan — see `buscaNumeroPedido`). On the list it
// is ANDed with `pedidoMeta.defaultQuery.where` (`ehSaida`), and TableView
// forces a `between` field to lead the sort, `desc` unless the operator flips
// the header. So the query is `<defaultQuery equalities> + numero range,
// orderBy numero desc`, and without its composite Enterprise does not fail: it
// scans the whole slice, which is exactly the 163k-document search this mode
// replaced. `eq` rides the same index (an equality on its sort field).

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
  indexes?: unknown[];
};
const indexes = Array.isArray(parsed.indexes) ? parsed.indexes : [];

describe('/pedidos number search index', () => {
  for (const fields of [
    ['freteInicial.codRastreio'],
    ['freteInicial.externalId', 'freteInicial.externalOptionIntegracao'],
  ]) {
    it.each(['timestamp', 'numero'])('serves ' + fields.join(' + ') + ' sorted by %s', (field) => {
      const required = deriveRequiredIndex('pedidos', {
        where: [
          ...(pedidoMeta.defaultQuery?.where ?? []),
          ...fields.map((field) => ({ field, value: 'test' })),
        ],
        orderBy: [{ field, direction: 'desc' }],
      });
      expect(
        indexes.some((index) => indexSatisfies(index, required)),
        formatIndexJson(required),
      ).toBe(true);
    });
  }
  it('is served by a declared index for every answer the search gives', () => {
    // `defaultQuery.where` is equality-only by type, so `numero` can lead.
    const where = pedidoMeta.defaultQuery?.where ?? [];
    expect(where.map((w) => w.field)).toContain('ehSaida');
    for (const input of ['VEN-0004', '2000123', 'VEN-000042']) {
      expect(['eq', 'between']).toContain(buscaNumeroPedido(input).op);
    }
    const required = deriveRequiredIndex('pedidos', {
      where,
      orderBy: [{ field: 'numero', direction: 'desc' }],
    });
    const ok = indexes.some((c) => indexSatisfies(c, required));
    expect(ok, `missing index — add to firestore.indexes.json:\n${formatIndexJson(required)}`).toBe(
      true,
    );
  });
});

it.each([
  ['pedidos', 'freteInicial.codRastreio'],
  ['pedidos', 'numero'],
  ['clientes', 'cpf_cnpj'],
  ['clientes', 'email'],
  ['incidentes', 'resolucao.frete.codRastreio'],
  ['incidentes', 'resolucao.frete.codigoDevolucao'],
])(
  'supports customer lookup by %s.%s without an ehSaida constraint',
  (collectionGroup, fieldPath) => {
    expect(indexes).toContainEqual(
      expect.objectContaining({
        collectionGroup,
        queryScope: collectionGroup === 'incidentes' ? 'COLLECTION_GROUP' : 'COLLECTION',
        fields: [expect.objectContaining({ fieldPath })],
      }),
    );
  },
);

it('indexes individual package codes independently of the display summary', () => {
  expect(indexes).toContainEqual({
    collectionGroup: 'pedidos',
    queryScope: 'COLLECTION',
    fields: [{ fieldPath: 'freteInicial.rastreiosPacotes', arrayConfig: 'CONTAINS' }],
  });
});
