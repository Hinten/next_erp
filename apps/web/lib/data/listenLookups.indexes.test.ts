import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

/**
 * Pins every Listen lookup that filters by `==` / `array-contains` WITHOUT an
 * `orderBy` to an index that ENDS in `__name__`.
 *
 * Why the trailing `__name__`: the web SDK sends `getDocs`,
 * `getDocsFromServer` and `onSnapshot` as Listen targets, and Listen orders
 * every query by `__name__` implicitly. On Firestore Enterprise the planner
 * then often walks the `__key__` index — a FULL SCAN — instead of the READY
 * index on the filtered field, which cannot also return rows in `__name__`
 * order. Measured on production on 2026-12-16 (pipeline explain with the
 * implied `sort(__name__)`):
 *
 * - `produtos paiId == X`, opened by every produto editor: 39,332 docs read,
 *   46.9k read units, 5.5 s — and the editor showed nothing for 5.8–6.9 s,
 *   because the produto's own snapshot waits behind it on the watch stream.
 * - `produtos sku == X` (search, balanço, checkout, Gerar SKU): the same scan.
 * - CG `variacaoMercadoLivre produtoMercadoLivreOuterRef == X`: 27,181 docs,
 *   30k read units.
 *
 * With `(field, __name__)` declared the planner seeks it instead
 * (`componentesKitKeys`: 12 read units; `pedidos numero`: 2).
 *
 * ⚠️ That only holds for `==` and `array-contains`. An `in` or an `OR` still
 * full-scans with such an index (`pedidos numero in [...]` read 60,830 docs):
 * run those as a one-shot pipeline, which carries no implicit order.
 *
 * Nothing else fails when a lookup loses its index — the query still answers,
 * only slower, and the bill shows an anonymous `Listen` line — so each lookup
 * is listed with a NEEDLE that must stay in its source file. Rewriting the
 * lookup fails this test until its index is re-checked here.
 */

type IndexField = { fieldPath: string; order?: string; arrayConfig?: string };
type IndexEntry = { collectionGroup: string; queryScope?: string; fields: IndexField[] };

const indexes = (
  JSON.parse(readFileSync(resolve('../../firestore.indexes.json'), 'utf8')) as {
    indexes: IndexEntry[];
  }
).indexes;

const NAME: IndexField = { fieldPath: '__name__', order: 'ASCENDING' };
const eq = (fieldPath: string): IndexField => ({ fieldPath, order: 'ASCENDING' });
const contains = (fieldPath: string): IndexField => ({ fieldPath, arrayConfig: 'CONTAINS' });

interface RequiredIndex {
  collectionGroup: string;
  queryScope: 'COLLECTION' | 'COLLECTION_GROUP';
  fields: IndexField[];
}

/** Exact match: same group, scope and field list, `__name__` included. */
function isDeclared(required: RequiredIndex, declared: IndexEntry[] = indexes): boolean {
  return declared.some(
    (idx) =>
      idx.collectionGroup === required.collectionGroup &&
      (idx.queryScope ?? 'COLLECTION') === required.queryScope &&
      idx.fields.length === required.fields.length &&
      idx.fields.every(
        (f, i) =>
          f.fieldPath === required.fields[i]!.fieldPath &&
          (f.order ?? null) === (required.fields[i]!.order ?? null) &&
          (f.arrayConfig ?? null) === (required.fields[i]!.arrayConfig ?? null),
      ),
  );
}

const produtos = (field: IndexField): RequiredIndex => ({
  collectionGroup: 'produtos',
  queryScope: 'COLLECTION',
  fields: [field, NAME],
});
const grupo = (collectionGroup: string, field: string): RequiredIndex => ({
  collectionGroup,
  queryScope: 'COLLECTION_GROUP',
  fields: [eq(field), NAME],
});

const LOOKUPS: Array<{ file: string; needle: string | RegExp; index: RequiredIndex }> = [
  // produtos paiId == X — family listeners and the save/delete/duplicate helpers.
  {
    file: 'app/(app)/produtos/[id]/editar/page.tsx',
    needle: "whereEqual('paiId', params.id)",
    index: produtos(eq('paiId')),
  },
  {
    file: 'app/(app)/produtos/[id]/editar/page.tsx',
    needle: "whereEqual('paiId', paiId), limit(2)",
    index: produtos(eq('paiId')),
  },
  {
    file: 'app/(app)/produtos/_components/VariationManager.tsx',
    needle: "whereEqual('paiId', produtoId)",
    index: produtos(eq('paiId')),
  },
  {
    file: 'app/(app)/produtos/_components/KitVariacoesManager.tsx',
    needle: "whereEqual('paiId', produtoId)",
    index: produtos(eq('paiId')),
  },
  {
    file: 'app/(app)/produtos/_components/EstoqueManager.tsx',
    needle: "whereEqual('paiId', produtoId)",
    index: produtos(eq('paiId')),
  },
  {
    file: 'app/(app)/produtos/_components/shopee/ModelosAnuncioShopee.tsx',
    needle: "whereEqual('paiId', produtoId)",
    index: produtos(eq('paiId')),
  },
  {
    file: 'lib/shopee/useReceitaKitShopee.ts',
    needle: "whereEqual('paiId', produtoId)",
    index: produtos(eq('paiId')),
  },
  {
    file: 'lib/produtos/clientPort.ts',
    needle: "whereEqual('paiId', parentId)",
    index: produtos(eq('paiId')),
  },
  {
    file: 'lib/produtos/duplicar.ts',
    needle: "whereEqual('paiId', produtoId)",
    index: produtos(eq('paiId')),
  },
  // produtos sku / gtin == X — the smart search's `codigo` stage and every scan.
  {
    file: 'lib/produtos/buscaProduto.ts',
    needle: "gtinFiscal(codigo) ? ['gtin', 'sku'] : ['sku']",
    index: produtos(eq('sku')),
  },
  {
    file: 'lib/produtos/buscaProduto.ts',
    needle: "gtinFiscal(codigo) ? ['gtin', 'sku'] : ['sku']",
    index: produtos(eq('gtin')),
  },
  {
    file: 'app/(app)/balanco/_components/resolveSkuBalanco.ts',
    needle: "whereEqual('sku', candidato)",
    index: produtos(eq('sku')),
  },
  {
    file: 'app/(app)/despacho/checkout/_components/resolveScan.ts',
    needle: "whereEqual('sku', candidate)",
    index: produtos(eq('sku')),
  },
  {
    file: 'lib/produtos/skuUnico.ts',
    needle: "whereEqual('sku', candidato)",
    index: produtos(eq('sku')),
  },
  {
    file: 'components/amazon/VinculoProdutoAmazon.tsx',
    needle: "whereOp('sku', '==', sku)",
    index: produtos(eq('sku')),
  },
  // produtos componentesKitKeys array-contains X — kit references.
  {
    file: 'app/(app)/produtos/[id]/editar/page.tsx',
    needle: "whereArrayContains('componentesKitKeys', params.id)",
    index: produtos(contains('componentesKitKeys')),
  },
  {
    file: 'lib/produtos/clientPort.ts',
    needle: "whereArrayContains('componentesKitKeys', produtoId)",
    index: produtos(contains('componentesKitKeys')),
  },
  {
    file: 'lib/produtos/references.ts',
    needle: "whereArrayContains('componentesKitKeys', produtoId)",
    index: produtos(contains('componentesKitKeys')),
  },
  // Mercado Livre link groups — the search's `links` / `anuncio` stages.
  {
    file: 'lib/produtos/buscaProduto.ts',
    needle: "buscar('sku', 'sku', codigo)",
    index: grupo('produtoMercadoLivre', 'sku'),
  },
  {
    file: 'lib/produtos/buscaProduto.ts',
    needle: "buscar('sku', 'sku', codigo)",
    index: grupo('variacaoMercadoLivre', 'sku'),
  },
  {
    file: 'lib/produtos/buscaProduto.ts',
    needle: "buscar('userProductId', 'userProductId', id)",
    index: grupo('produtoMercadoLivre', 'userProductId'),
  },
  {
    file: 'lib/produtos/buscaProduto.ts',
    needle: "buscar('userProductId', 'userProductId', id)",
    index: grupo('variacaoMercadoLivre', 'userProductId'),
  },
  {
    file: 'lib/produtos/buscaProduto.ts',
    needle: "buscarVariacao(whereEqual('id', item.variationId))",
    index: grupo('variacaoMercadoLivre', 'id'),
  },
  // The members of one User Products anúncio.
  {
    file: 'app/(app)/produtos/_components/mercado-livre/useMembrosDoAnuncio.ts',
    needle: /whereEqual\(\s*'produtoMercadoLivreOuterRef',/,
    index: grupo('variacaoMercadoLivre', 'produtoMercadoLivreOuterRef'),
  },
  {
    file: 'lib/mercado-livre/listingDraft.ts',
    needle: /whereEqual\(\s*'produtoMercadoLivreOuterRef',/,
    index: grupo('variacaoMercadoLivre', 'produtoMercadoLivreOuterRef'),
  },
  // pedidos entradasRelacionadas array-contains X — devolução / troca save.
  {
    file: 'lib/pedidos/clientPort.ts',
    needle: "whereArrayContains('entradasRelacionadas', entradaId)",
    index: {
      collectionGroup: 'pedidos',
      queryScope: 'COLLECTION',
      fields: [contains('entradasRelacionadas'), NAME],
    },
  },
  // The return codes on a sale's incidentes — every search in the pedidos bar.
  {
    file: 'app/(app)/pedidos/_components/referenciaDevolucaoBusca.ts',
    needle: "pais(db, 'incidentes', 'codigosDevolucao', codigo, 'array-contains')",
    index: {
      collectionGroup: 'incidentes',
      queryScope: 'COLLECTION_GROUP',
      fields: [contains('codigosDevolucao'), NAME],
    },
  },
  {
    file: 'app/(app)/pedidos/_components/referenciaDevolucaoBusca.ts',
    needle: "['resolucao.frete.codigoDevolucao', 'resolucao.frete.codRastreio'].map(",
    index: grupo('incidentes', 'resolucao.frete.codigoDevolucao'),
  },
  {
    file: 'app/(app)/pedidos/_components/referenciaDevolucaoBusca.ts',
    needle: "['resolucao.frete.codigoDevolucao', 'resolucao.frete.codRastreio'].map(",
    index: grupo('incidentes', 'resolucao.frete.codRastreio'),
  },
];

const describeIndex = (i: RequiredIndex) =>
  `${i.queryScope === 'COLLECTION_GROUP' ? 'CG ' : ''}${i.collectionGroup} (${i.fields
    .map((f) => f.fieldPath)
    .join(', ')})`;

describe('Listen lookups without orderBy — `__name__`-terminated indexes (Firestore Enterprise)', () => {
  it.each(LOOKUPS.map((l) => [l.file, describeIndex(l.index), l] as const))(
    '%s → %s',
    (_file, _index, lookup) => {
      const src = readFileSync(resolve(lookup.file), 'utf8');
      const found =
        typeof lookup.needle === 'string' ? src.includes(lookup.needle) : lookup.needle.test(src);
      expect(
        found,
        `the lookup changed — re-check its index here, then update the needle: ${String(lookup.needle)}`,
      ).toBe(true);
      expect(
        isDeclared(lookup.index),
        `missing index — add to firestore.indexes.json:\n${JSON.stringify(lookup.index, null, 2)}`,
      ).toBe(true);
    },
  );

  it('does not accept the plain single-field index, which Listen skips', () => {
    // The near miss this file exists for: `produtos (sku)` was declared and
    // READY, and the planner still full-scanned past it.
    const onlyPlain: IndexEntry[] = [
      { collectionGroup: 'produtos', queryScope: 'COLLECTION', fields: [eq('sku')] },
    ];
    expect(isDeclared(produtos(eq('sku')), onlyPlain)).toBe(false);
    // …nor a `__name__` in the wrong direction, nor the same fields in another scope.
    const wrongDirection: IndexEntry[] = [
      {
        collectionGroup: 'produtos',
        queryScope: 'COLLECTION',
        fields: [eq('sku'), { ...NAME, order: 'DESCENDING' }],
      },
    ];
    expect(isDeclared(produtos(eq('sku')), wrongDirection)).toBe(false);
    const otherScope: IndexEntry[] = [
      { collectionGroup: 'produtos', queryScope: 'COLLECTION_GROUP', fields: [eq('sku'), NAME] },
    ];
    expect(isDeclared(produtos(eq('sku')), otherScope)).toBe(false);
    // The exact entry is accepted, so the three refusals above are not vacuous.
    const exact: IndexEntry[] = [
      { collectionGroup: 'produtos', queryScope: 'COLLECTION', fields: [eq('sku'), NAME] },
    ];
    expect(isDeclared(produtos(eq('sku')), exact)).toBe(true);
  });
});
