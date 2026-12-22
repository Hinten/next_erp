import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

/**
 * Pins every `lookupByValue` call site to the single-field index its pipeline
 * rides.
 *
 * A pipeline is no exception to Firestore Enterprise's rule: an unindexed one
 * does not fail, it silently walks the whole collection and bills the data
 * scanned. These lookups exist precisely BECAUSE their Listen form walked the
 * whole collection (`lookupByValue.ts`), so losing the index would quietly
 * undo the fix while every test stays green. The scope matters too: a root
 * collection reads a `COLLECTION` index, a collection group only a
 * `COLLECTION_GROUP` one.
 *
 * Each row carries a NEEDLE that must stay in its source file, so a rewritten
 * lookup fails here until its index is re-checked.
 */

type IndexField = { fieldPath: string; order?: string; arrayConfig?: string };
type IndexEntry = { collectionGroup: string; queryScope?: string; fields: IndexField[] };

const indexes = (
  JSON.parse(readFileSync(resolve('../../firestore.indexes.json'), 'utf8')) as {
    indexes: IndexEntry[];
  }
).indexes;

interface RequiredIndex {
  collectionGroup: string;
  queryScope: 'COLLECTION' | 'COLLECTION_GROUP';
  field: string;
  /** `array-contains-any` reads a CONTAINS index; `==` / `in` an ordered one. */
  array?: true;
}

/** A single-field index on exactly this field, scope and kind. */
function isDeclared(required: RequiredIndex, declared: IndexEntry[] = indexes): boolean {
  return declared.some(
    (idx) =>
      idx.collectionGroup === required.collectionGroup &&
      (idx.queryScope ?? 'COLLECTION') === required.queryScope &&
      idx.fields.length === 1 &&
      idx.fields[0]!.fieldPath === required.field &&
      (required.array
        ? idx.fields[0]!.arrayConfig === 'CONTAINS'
        : idx.fields[0]!.order !== undefined),
  );
}

const clientes = (field: string, array?: true): RequiredIndex => ({
  collectionGroup: 'clientes',
  queryScope: 'COLLECTION',
  field,
  ...(array ? { array } : {}),
});

const LOOKUPS: Array<{ file: string; needle: string; index: RequiredIndex }> = [
  // The duplicate check, on every debounced keystroke of the quick-create form.
  {
    file: 'lib/clientes/dedup.ts',
    needle: "{ field: 'cpf_cnpj', op: '==', value: cpfCnpj }",
    index: clientes('cpf_cnpj'),
  },
  {
    file: 'lib/clientes/dedup.ts',
    needle: "{ field: 'idEstrangeiro', op: '==', value: idEstrangeiro }",
    index: clientes('idEstrangeiro'),
  },
  {
    file: 'lib/clientes/dedup.ts',
    needle: "{ field: 'telefone', op: 'in', value: telefoneShapes }",
    index: clientes('telefone'),
  },
  {
    file: 'lib/clientes/dedup.ts',
    needle: "{ field: 'email', op: 'in', value: emailShapes }",
    index: clientes('email'),
  },
  // The exact match that gates the public CNPJ/CPF enrichment (`useDocumentoLookup`).
  {
    file: 'lib/clientes/dedup.ts',
    needle: "{ field: 'cpf_cnpj', op: '==', value: cpf_cnpj }",
    index: clientes('cpf_cnpj'),
  },
  // The cliente pickers' typed search: one lookup per field, never an OR.
  // Its pipeline steps are pinned in `components/pickers/pesquisaCliente.test.ts`.
  {
    file: 'components/pickers/pesquisaCliente.ts',
    needle: "where: { field: 'cpf_cnpj', op: 'in', value: formasDocumento(documento) }",
    index: clientes('cpf_cnpj'),
  },
  {
    file: 'components/pickers/pesquisaCliente.ts',
    needle: "where: { field: 'telefone', op: 'in', value: formas }",
    index: clientes('telefone'),
  },
  {
    file: 'components/pickers/pesquisaCliente.ts',
    needle: "where: { field: 'telefonesAdicionais', op: 'array-contains-any', value: formas }",
    index: clientes('telefonesAdicionais', true),
  },
  // The chat header's cliente link and the inbox cliente filter.
  {
    file: 'app/(app)/chat/_hooks/useClienteLink.ts',
    needle: "where: { field: 'userCliente', op: 'in', value: candidates! }",
    index: clientes('userCliente'),
  },
  {
    file: 'app/(app)/chat/_components/ClientePickerModal.tsx',
    needle: "where: { field: 'cpf_cnpj', op: 'in', value: [busca.cpf, formatCPF(busca.cpf)] }",
    index: clientes('cpf_cnpj'),
  },
  // Exact SKUs.
  {
    file: 'lib/reports/printSales.ts',
    needle: "where: { field: 'sku', op: 'in', value: LEGACY_PRINT_SKUS }",
    index: { collectionGroup: 'produtos', queryScope: 'COLLECTION', field: 'sku' },
  },
  {
    file: 'lib/tiktok-stock/stock.ts',
    needle: "where: { field: 'sku', op: 'in', value: lote }",
    index: { collectionGroup: 'produtos', queryScope: 'COLLECTION', field: 'sku' },
  },
  // A marketplace item id under every site prefix — collection groups.
  {
    file: 'lib/produtos/buscaProduto.ts',
    needle: "buscar('id', 'itemId', item.candidates)",
    index: { collectionGroup: 'produtoMercadoLivre', queryScope: 'COLLECTION_GROUP', field: 'id' },
  },
  {
    file: 'lib/produtos/buscaProduto.ts',
    needle: "buscar('id', 'itemId', item.candidates)",
    index: {
      collectionGroup: 'variacaoMercadoLivre',
      queryScope: 'COLLECTION_GROUP',
      field: 'itemId',
    },
  },
  // A Shopee listing id (a NUMBER) and an Amazon ASIN — collection groups.
  {
    file: 'lib/produtos/buscaProduto.ts',
    needle: "where: { field: 'item_id', op: '==', value: item.numeroItem }",
    index: { collectionGroup: 'prodshopee', queryScope: 'COLLECTION_GROUP', field: 'item_id' },
  },
  {
    file: 'lib/produtos/buscaProduto.ts',
    needle: "where: { field: 'asin', op: '==', value: asin }",
    index: { collectionGroup: 'prodAmazon', queryScope: 'COLLECTION_GROUP', field: 'asin' },
  },
];

const describeIndex = (i: RequiredIndex) =>
  `${i.queryScope === 'COLLECTION_GROUP' ? 'CG ' : ''}${i.collectionGroup} (${i.field}${i.array ? ' CONTAINS' : ''})`;

describe('lookupByValue call sites — the single-field index each pipeline rides', () => {
  it.each(LOOKUPS.map((l) => [l.file, describeIndex(l.index), l] as const))(
    '%s → %s',
    (_file, _index, lookup) => {
      expect(
        readFileSync(resolve(lookup.file), 'utf8').includes(lookup.needle),
        `the lookup changed — re-check its index here, then update the needle: ${lookup.needle}`,
      ).toBe(true);
      expect(
        isDeclared(lookup.index),
        `missing index — add to firestore.indexes.json: ${describeIndex(lookup.index)}`,
      ).toBe(true);
    },
  );

  it('refuses the right field in the wrong scope or of the wrong kind', () => {
    const cg: IndexEntry[] = [
      {
        collectionGroup: 'variacaoMercadoLivre',
        queryScope: 'COLLECTION',
        fields: [{ fieldPath: 'itemId', order: 'ASCENDING' }],
      },
    ];
    const required: RequiredIndex = {
      collectionGroup: 'variacaoMercadoLivre',
      queryScope: 'COLLECTION_GROUP',
      field: 'itemId',
    };
    expect(isDeclared(required, cg)).toBe(false);
    const ordered: IndexEntry[] = [
      {
        collectionGroup: 'clientes',
        fields: [{ fieldPath: 'telefonesAdicionais', order: 'ASCENDING' }],
      },
    ];
    expect(isDeclared(clientes('telefonesAdicionais', true), ordered)).toBe(false);
    // The exact entries are accepted, so the refusals above are not vacuous.
    expect(isDeclared(required, [{ ...cg[0]!, queryScope: 'COLLECTION_GROUP' }])).toBe(true);
    expect(
      isDeclared(clientes('telefonesAdicionais', true), [
        {
          collectionGroup: 'clientes',
          fields: [{ fieldPath: 'telefonesAdicionais', arrayConfig: 'CONTAINS' }],
        },
      ]),
    ).toBe(true);
  });
});
