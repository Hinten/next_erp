import type { ComponentesKit } from '../produto/collection/embedded/kit';
import { componentesKitEntries } from '../produto/pureLogic/kitEstoque';
import { naoDocId } from '../shared/outerRef';
import type { OrderReportFilters } from './filtros';

export interface TopProductsSaleGroup {
  produtoId: string | null;
  quantidade: number;
  invalidLines: number;
}

export interface TopProductsVariation {
  produtoId: string;
  quantidade: number;
}

export interface TopProductsRow extends TopProductsVariation {
  variations: TopProductsVariation[];
}

export type TopProductsDiagnosticKind =
  | 'unlinked-items'
  | 'invalid-quantity'
  | 'missing-product'
  | 'invalid-product'
  | 'invalid-kit'
  | 'nested-kit';

export interface TopProductsDiagnostic {
  kind: TopProductsDiagnosticKind;
  produtoId: string | null;
  /** Known sold units affected; not an estimate of unknown component quantities. */
  quantidade: number;
  message: string;
}

export interface TopProductsReport {
  rows: TopProductsRow[];
  totalQuantidade: number;
  diagnostics: TopProductsDiagnostic[];
}

/** Raw projections remain unknown until their individual fields are inspected. */
export interface TopProductsProduct {
  [key: string]: unknown;
  paiId?: unknown;
  ehKit?: unknown;
  componentesKit?: unknown;
}

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function validId(value: unknown): value is string {
  return typeof value === 'string' && !naoDocId(value);
}

/** Aggregate rows are ad-hoc records and bypass collection converters. */
export function topProductsGroupFromResult(data: Record<string, unknown>): TopProductsSaleGroup {
  if (
    typeof data.quantidade !== 'number' ||
    !Number.isFinite(data.quantidade) ||
    data.quantidade < 0 ||
    typeof data.invalidLines !== 'number' ||
    !Number.isSafeInteger(data.invalidLines) ||
    data.invalidLines < 0 ||
    typeof data.produtoId !== 'string'
  ) {
    throw new TypeError('Quantidade de produtos vendidos inválida.');
  }
  return {
    produtoId: validId(data.produtoId) && data.produtoId !== 'NONE' ? data.produtoId : null,
    quantidade: data.quantidade,
    invalidLines: data.invalidLines,
  };
}

/**
 * Expand kits using their CURRENT catalog recipe, once, including every
 * component. limitarEstoque is deprecated and must not change sales counts.
 * Parent ranking happens only AFTER all direct and expanded variation units join.
 */
export function aggregateTopProducts(
  groups: readonly TopProductsSaleGroup[],
  products: ReadonlyMap<string, TopProductsProduct>,
): TopProductsReport {
  const diagnostics: TopProductsDiagnostic[] = [];
  const quantities = new Map<string, number>();
  const add = (id: string, quantity: number) => {
    const next = (quantities.get(id) ?? 0) + quantity;
    if (!Number.isFinite(next)) throw new RangeError('Quantidade de produtos fora do limite.');
    quantities.set(id, next);
  };
  const diagnostic = (
    kind: TopProductsDiagnosticKind,
    produtoId: string | null,
    quantidade: number,
    message: string,
  ) => diagnostics.push({ kind, produtoId, quantidade, message });

  for (const group of groups) {
    const { produtoId, quantidade } = group;
    if (group.invalidLines > 0) {
      diagnostic(
        'invalid-quantity',
        produtoId,
        quantidade,
        group.invalidLines +
          ' item(ns) com quantidade ou estrutura inválida foram desconsiderados.',
      );
    }
    if (quantidade <= 0) continue;
    if (produtoId === null) {
      diagnostic(
        'unlinked-items',
        null,
        quantidade,
        'Itens sem vínculo com produto foram desconsiderados.',
      );
      continue;
    }
    const product = products.get(produtoId);
    if (!product) {
      add(produtoId, quantidade);
      diagnostic(
        'missing-product',
        produtoId,
        quantidade,
        'Produto não encontrado; quantidade mantida pelo identificador.',
      );
      continue;
    }
    if (product.ehKit != null && typeof product.ehKit !== 'boolean') {
      diagnostic(
        'invalid-product',
        produtoId,
        quantidade,
        'Tipo de produto inválido; composição não pôde ser determinada.',
      );
      continue;
    }
    if (product.ehKit !== true) {
      add(produtoId, quantidade);
      continue;
    }
    if (!record(product.componentesKit) || Object.keys(product.componentesKit).length === 0) {
      diagnostic(
        'invalid-kit',
        produtoId,
        quantidade,
        'Kit sem composição válida; unidades de componentes desconhecidas.',
      );
      continue;
    }
    // This shared helper deliberately accepts soft-read legacy values. Its
    // output is checked below before a component participates in arithmetic.
    const components = componentesKitEntries(product.componentesKit as ComponentesKit);
    let invalid = components.length !== Object.keys(product.componentesKit).length;
    for (const [componentId, component] of components) {
      if (
        !validId(componentId) ||
        typeof component.quantidade !== 'number' ||
        !Number.isSafeInteger(component.quantidade) ||
        component.quantidade <= 0
      ) {
        invalid = true;
        continue;
      }
      const componentProduct = products.get(componentId);
      if (componentProduct?.ehKit === true) {
        diagnostic(
          'nested-kit',
          produtoId,
          quantidade,
          'Kit contendo outro kit; componente não expandido.',
        );
        continue;
      }
      if (componentProduct?.ehKit != null && typeof componentProduct.ehKit !== 'boolean') {
        diagnostic(
          'invalid-product',
          componentId,
          quantidade,
          'Tipo do componente inválido; composição não pôde ser determinada.',
        );
        continue;
      }
      const expanded = quantidade * component.quantidade;
      if (!Number.isFinite(expanded))
        throw new RangeError('Quantidade de componentes fora do limite.');
      add(componentId, expanded);
      if (!componentProduct) {
        diagnostic(
          'missing-product',
          componentId,
          expanded,
          'Componente não encontrado; quantidade mantida pelo identificador.',
        );
      }
    }
    if (invalid) {
      diagnostic(
        'invalid-kit',
        produtoId,
        quantidade,
        'Composição do kit contém componentes inválidos; relatório parcial.',
      );
    }
  }

  const parents = new Map<string, TopProductsRow>();
  for (const [produtoId, quantidade] of quantities) {
    const rawParent = products.get(produtoId)?.paiId;
    const parentId = validId(rawParent) ? rawParent : produtoId;
    if (rawParent != null && rawParent !== '' && !validId(rawParent)) {
      diagnostic(
        'invalid-product',
        produtoId,
        quantidade,
        'Produto pai inválido; quantidade mantida no produto.',
      );
    }
    const row = parents.get(parentId) ?? { produtoId: parentId, quantidade: 0, variations: [] };
    row.quantidade += quantidade;
    if (!Number.isFinite(row.quantidade))
      throw new RangeError('Quantidade de produtos fora do limite.');
    row.variations.push({ produtoId, quantidade });
    parents.set(parentId, row);
  }
  const rank = (a: TopProductsVariation, b: TopProductsVariation) =>
    b.quantidade - a.quantidade ||
    (a.produtoId < b.produtoId ? -1 : a.produtoId > b.produtoId ? 1 : 0);
  const rows = [...parents.values()].sort(rank);
  for (const row of rows) row.variations.sort(rank);
  const totalQuantidade = rows.reduce((total, row) => total + row.quantidade, 0);
  if (!Number.isFinite(totalQuantidade))
    throw new RangeError('Quantidade de produtos fora do limite.');
  return { rows, totalQuantidade, diagnostics };
}

/** Fields the aggregation needs of each sold product and kit component. */
export const TOP_PRODUCTS_STRUCTURAL_FIELDS = ['paiId', 'ehKit', 'componentesKit'] as const;

/** The two reads of a ranking. Each SDK supplies its own. */
export interface TopProductsReader {
  /** The raw rows of `buildTopProductsPipeline`. */
  salesGroups(filters: OrderReportFilters): Promise<readonly Record<string, unknown>[]>;
  /** Existing products only, by ID, with at least the requested fields. */
  readProducts(
    ids: readonly string[],
    fields: readonly string[],
  ): Promise<ReadonlyMap<string, TopProductsProduct>>;
}

export async function loadTopProducts(
  reader: TopProductsReader,
  filters: OrderReportFilters,
): Promise<TopProductsReport> {
  const groups = (await reader.salesGroups(filters)).map(topProductsGroupFromResult);
  const soldIds = groups.flatMap((group) =>
    group.produtoId && group.quantidade > 0 ? [group.produtoId] : [],
  );
  const products = new Map(await reader.readProducts(soldIds, TOP_PRODUCTS_STRUCTURAL_FIELDS));
  const componentIds = new Set<string>();
  for (const product of products.values()) {
    if (product.ehKit !== true || !record(product.componentesKit)) continue;
    for (const id of Object.keys(product.componentesKit)) {
      if (validId(id) && !products.has(id)) componentIds.add(id);
    }
  }
  const components = await reader.readProducts([...componentIds], TOP_PRODUCTS_STRUCTURAL_FIELDS);
  for (const [id, product] of components) products.set(id, product);
  return aggregateTopProducts(groups, products);
}

/**
 * Read `inputIds` once each, in batches, a few in flight. A ranking can name
 * thousands of SKUs. Awaiting one batch at a time made the report as slow as
 * the sum of every round trip.
 */
export async function readInBatches(
  inputIds: readonly string[],
  { size, concurrency }: { size: number; concurrency: number },
  readBatch: (ids: string[]) => Promise<void>,
): Promise<void> {
  const ids = [...new Set(inputIds)].filter(validId);
  let next = 0;
  let failed = false;
  const worker = async () => {
    while (!failed && next < ids.length) {
      const batch = ids.slice(next, next + size);
      next += size;
      let read = false;
      try {
        await readBatch(batch);
        read = true;
      } finally {
        // Stop the other workers from billing reads for a result already lost.
        if (!read) failed = true;
      }
    }
  };
  // Promise.all rejects on the first failed batch, so a partial result is never
  // returned as if it were complete.
  const workers = Math.min(concurrency, Math.ceil(ids.length / size));
  await Promise.all(Array.from({ length: workers }, worker));
}

const DIAGNOSTIC_KINDS: ReadonlySet<string> = new Set([
  'unlinked-items',
  'invalid-quantity',
  'missing-product',
  'invalid-product',
  'invalid-kit',
  'nested-kit',
]);

export function isTopProductsVariation(value: unknown): value is TopProductsVariation {
  return (
    record(value) &&
    validId(value.produtoId) &&
    typeof value.quantidade === 'number' &&
    Number.isFinite(value.quantidade) &&
    value.quantidade > 0
  );
}

export function isTopProductsRow(value: unknown): value is TopProductsRow {
  if (
    !record(value) ||
    !isTopProductsVariation(value) ||
    !Array.isArray(value.variations) ||
    value.variations.length === 0 ||
    !value.variations.every(isTopProductsVariation)
  )
    return false;
  const ids = new Set(
    value.variations.map((variation: TopProductsVariation) => variation.produtoId),
  );
  if (ids.size !== value.variations.length) return false;
  const total = value.variations.reduce(
    (sum: number, variation: TopProductsVariation) => sum + variation.quantidade,
    0,
  );
  // Ranking changes summation order. Permit only floating-point addition noise,
  // never a materially different component total in a persisted decoration.
  const tolerance =
    Number.EPSILON *
    Math.max(1, Math.abs(total), Math.abs(value.quantidade)) *
    value.variations.length;
  return Number.isFinite(total) && Math.abs(total - value.quantidade) <= tolerance;
}

/** Runtime boundary for browser-persisted report records. */
export function isTopProductsReport(value: unknown): value is TopProductsReport {
  return (
    record(value) &&
    Array.isArray(value.rows) &&
    value.rows.every(isTopProductsRow) &&
    new Set(value.rows.map((row: TopProductsRow) => row.produtoId)).size === value.rows.length &&
    value.rows.reduce((total: number, row: TopProductsRow) => total + row.quantidade, 0) ===
      value.totalQuantidade &&
    typeof value.totalQuantidade === 'number' &&
    Number.isFinite(value.totalQuantidade) &&
    value.totalQuantidade >= 0 &&
    Array.isArray(value.diagnostics) &&
    value.diagnostics.every(
      (diagnostic: unknown) =>
        record(diagnostic) &&
        typeof diagnostic.kind === 'string' &&
        DIAGNOSTIC_KINDS.has(diagnostic.kind) &&
        (diagnostic.produtoId === null || validId(diagnostic.produtoId)) &&
        typeof diagnostic.quantidade === 'number' &&
        Number.isFinite(diagnostic.quantidade) &&
        diagnostic.quantidade >= 0 &&
        typeof diagnostic.message === 'string',
    )
  );
}
