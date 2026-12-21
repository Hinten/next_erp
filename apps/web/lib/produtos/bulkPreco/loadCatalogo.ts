/**
 * Streamed catalog load for the bulk price-recalculation screen (#544) — every
 * PARENT produto (`paiId == null`), projected down to the slim fields the
 * price-formula engine (`calcularPreco` + the kit cost/weight helpers) needs.
 *
 * Mirrors the cursor-paginated pattern in
 * `apps/web/lib/nfe/export/exportQuery.ts`: each page's raw docs are mapped to
 * slim `ProdutoPrecoRow`s immediately, so the full `Produto` documents are
 * never retained across pages — only `sku`/`nome`/`custo`/`precos`/weights/kit
 * shape survive. `startAfter` cursors off the LAST RAW SNAPSHOT of the
 * previous page, same as `pageNotes`.
 */
import {
  type Firestore,
  type QueryConstraint,
  type QueryDocumentSnapshot,
  getCountFromServer,
  getDocs,
  startAfter,
} from 'firebase/firestore';
import { buildQuery, limit, orderByField, whereEqual } from '@delfrance/data';
import {
  idFromRef,
  temComposicaoDeKit,
  type KitResolucaoComDimensoes,
  type ProdutoPrecoRow,
  type Produto,
} from '@delfrance/schemas';

import { getDocsByIds } from '@/lib/data/getDocsByIds';
import { produtoCollection } from '@/lib/data/produtoCollection';
import { fetchMedidasParaDimensoes, type MapaMedidasParaDimensoes } from '@/lib/produtos/medidas';

export type { KitResolucao, KitResolucaoComDimensoes, ProdutoPrecoRow } from '@delfrance/schemas';

/** Project a raw parent-produto snapshot to its slim row. Exported (pure, no
 * Firestore call) so the mapping — including the `categoriaId` extraction and
 * null-safety on every optional field — is unit-testable without mocking the
 * SDK. */
export function toProdutoPrecoRow(d: QueryDocumentSnapshot<Produto>): ProdutoPrecoRow {
  const p = d.data();
  return {
    id: d.id,
    sku: p.sku,
    nome: p.nome,
    custo: p.custo,
    precos: p.precos,
    categoriaId: p.categoriaProdutoOuterRef ? idFromRef(p.categoriaProdutoOuterRef) : null,
    pesoBrutoKg: p.pesoBrutoKg,
    pesoLiquidoKg: p.pesoLiquidoKg,
    ehKit: p.ehKit,
    componentesKit: p.componentesKit,
  };
}

/** Page size for `pageParentProdutos` — smaller than `exportQuery.ts`'s 500
 * because every row here also feeds the kit-resolution by-ids fetch. */
export const CATALOGO_PAGE = 300;

/** Server-side count of parent produtos (`paiId == null`) — the `total` for
 * the load progress bar. */
export async function countParentProdutos(db: Firestore): Promise<number> {
  const snap = await getCountFromServer(
    buildQuery(produtoCollection.ref(db, {}), [whereEqual('paiId', null)]),
  );
  return snap.data().count;
}

export interface PageParentProdutosOptions {
  pageSize?: number;
  /** Checked at each page boundary; an aborted signal stops the stream by
   * throwing (see the `AbortError` docs below) instead of silently returning
   * a truncated result. */
  signal?: AbortSignal;
  /** Extra constraints inserted after the `paiId`/`orderBy` constraints (e.g.
   * a name-prefix filter), same slot `defaultQueryConstraints` reserves. */
  extraConstraints?: QueryConstraint[];
}

/** No repo-wide `AbortError` class exists yet — `grep -r AbortError` over
 * `apps/web` turns up nothing. This follows the platform-standard shape
 * (`DOMException` with `name: 'AbortError'`, the same shape `fetch`/
 * `AbortController` throw) so callers can narrow with
 * `err instanceof DOMException && err.name === 'AbortError'`. */
function throwIfAborted(signal: AbortSignal | undefined): void {
  if (signal?.aborted) {
    throw new DOMException('Carregamento do catálogo cancelado', 'AbortError');
  }
}

/**
 * Stream every parent produto (`paiId == null`, ordered by `nome`) page by
 * page. Every filter is server-side; cursor pagination via `startAfter` on
 * the previous page's last raw doc, exactly the `pageNotes` pattern in
 * `exportQuery.ts`.
 */
export async function* pageParentProdutos(
  db: Firestore,
  opts: PageParentProdutosOptions = {},
): AsyncGenerator<ProdutoPrecoRow[]> {
  const { pageSize = CATALOGO_PAGE, signal, extraConstraints = [] } = opts;
  const baseQ = buildQuery(produtoCollection.ref(db, {}), [
    whereEqual('paiId', null),
    orderByField('nome'),
    ...extraConstraints,
  ]);

  let cursor: QueryDocumentSnapshot<Produto> | undefined;

  for (;;) {
    throwIfAborted(signal);
    const pageConstraints = cursor ? [limit(pageSize), startAfter(cursor)] : [limit(pageSize)];
    const snap = await getDocs(buildQuery(baseQ, pageConstraints));
    throwIfAborted(signal);
    if (snap.empty) break;
    const docs = snap.docs as QueryDocumentSnapshot<Produto>[];

    yield docs.map(toProdutoPrecoRow);

    if (docs.length < pageSize) break;
    cursor = docs[docs.length - 1];
  }
}

/** The slim shape `loadKitResolucao` needs from a fetched kit-component doc for
 * the COST maps — a subset of `Produto`, matched by `getDocsByIds`' return value. */
export interface ComponenteProdutoData {
  custo: number | null;
  paiId: string | null;
}

/** DI seam for the cost by-ids fetch — defaults to the real `getDocsByIds`
 * against `produtoCollection`; tests inject a stub so no Firestore mocking is
 * needed. */
export type FetchComponentesByIds = (
  db: Firestore,
  ids: string[],
) => Promise<Map<string, ComponenteProdutoData>>;

/** DI seam for the kit-weight load — defaults to the shared client loader
 * `fetchMedidasParaDimensoes` (`@/lib/produtos/medidas`). */
export type FetchMedidas = (
  db: Firestore,
  raizes: readonly string[],
) => Promise<MapaMedidasParaDimensoes>;

async function defaultFetchComponentesByIds(
  db: Firestore,
  ids: string[],
): Promise<Map<string, ComponenteProdutoData>> {
  const docs = await getDocsByIds(db, produtoCollection, ids);
  const out = new Map<string, ComponenteProdutoData>();
  for (const [id, p] of docs) out.set(id, { custo: p.custo, paiId: p.paiId });
  return out;
}

/**
 * Build the kit-resolution inputs for a batch of already-loaded parent rows —
 * two independent batched loads, run concurrently, ONCE for the whole catalogue
 * (never per row):
 *
 * - **Cost** (`custoByProdutoId` / `paiByProdutoId`): seeded from the parents
 *   themselves (a parent's own `paiId` is always `null` — that's the query that
 *   produced them), then one `getDocsByIds` for whichever kit-component ids
 *   aren't already in that set. A component id that's STILL missing after the
 *   fetch (a dangling reference) stays absent — `custoDoKit` reports it via
 *   `faltando` rather than this function throwing.
 * - **Weight** (`dimensoesByProdutoId`, #2358): the shared client loader with
 *   every row that IS a kit with components as a root, so it reads each kit's
 *   components, the parents they fall back to and any sub-kit's own recipe —
 *   exactly what the kit reader asks for. A kit row is then weighed from its
 *   components as every send path weighs it (a nested sub-kit by its computed
 *   weight, not its stored copy), and a kit whose components could not be read
 *   becomes an error row instead of a crude 0.25 kg. No kit rows ⇒ no read.
 *
 * ⚠️ The loader forces `source: 'server'` and REJECTS on a failed read; the
 * screen surfaces a `FirebaseError` as "Falha ao carregar catálogo".
 */
export async function loadKitResolucao(
  db: Firestore,
  produtos: ProdutoPrecoRow[],
  fetchComponentesByIds: FetchComponentesByIds = defaultFetchComponentesByIds,
  fetchMedidas: FetchMedidas = fetchMedidasParaDimensoes,
): Promise<KitResolucaoComDimensoes> {
  const custoByProdutoId: Record<string, number | null | undefined> = {};
  const paiByProdutoId: Record<string, string | null | undefined> = {};

  for (const p of produtos) {
    custoByProdutoId[p.id] = p.custo;
    paiByProdutoId[p.id] = null;
  }

  const missing = new Set<string>();
  const kits: string[] = [];
  for (const p of produtos) {
    if (!p.ehKit) continue;
    for (const componentId of Object.keys(p.componentesKit ?? {})) {
      if (!(componentId in custoByProdutoId)) missing.add(componentId);
    }
    // The rows are parents (`paiId == null`), so this is `ehKit` + a valid recipe.
    if (temComposicaoDeKit({ ...p, paiId: null })) kits.push(p.id);
  }

  const [fetched, dimensoesByProdutoId] = await Promise.all([
    missing.size > 0
      ? fetchComponentesByIds(db, [...missing])
      : Promise.resolve(new Map<string, ComponenteProdutoData>()),
    kits.length > 0 ? fetchMedidas(db, kits) : Promise.resolve({}),
  ]);
  for (const [id, data] of fetched) {
    custoByProdutoId[id] = data.custo;
    paiByProdutoId[id] = data.paiId;
  }

  return {
    custoByProdutoId,
    paiByProdutoId,
    // Deprecated, unread since #2358 — the weight comes from `dimensoesByProdutoId`.
    pesoBrutoByProdutoId: {},
    pesoLiquidoByProdutoId: {},
    dimensoesByProdutoId,
  };
}
