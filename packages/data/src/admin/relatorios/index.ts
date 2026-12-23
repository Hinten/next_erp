import type { Firestore } from 'firebase-admin/firestore';
import {
  buildTopProductsPipeline,
  loadTopProducts,
  readInBatches,
  type OrderReportFilters,
  type PipelineOps,
  type TopProductsProduct,
  type TopProductsReport,
} from '@delfrance/schemas';
import { pedidoCollection } from '../collections/pedidoCollection';
import { produtoCollection } from '../collections/produtoCollection';

const DOCUMENT_READS = { size: 100, concurrency: 4 };

/** Existing produtos by ID, raw and limited to `fields`. A deleted one is absent. */
export async function readProdutoFields(
  db: Firestore,
  ids: readonly string[],
  fields: readonly string[],
): Promise<Map<string, TopProductsProduct>> {
  const found = new Map<string, TopProductsProduct>();
  await readInBatches(ids, DOCUMENT_READS, async (batch) => {
    const snapshots = await db.getAll(...batch.map((id) => produtoCollection.docRef(db, {}, id)), {
      fieldMask: [...fields],
    });
    for (const snapshot of snapshots) {
      const data = snapshot.data();
      if (data) found.set(snapshot.id, data);
    }
  });
  return found;
}

/**
 * The best-sellers report on the Admin SDK: the same query, kit expansion and
 * ranking the ERP screen runs in the browser. `ops` is the caller's
 * `@google-cloud/firestore/pipelines`, which this package does not depend on.
 * Outside any transaction: it reads thousands of live orders, one shot.
 */
export function loadTopProductsReport(
  db: Firestore,
  ops: PipelineOps,
  filters: OrderReportFilters,
): Promise<TopProductsReport> {
  return loadTopProducts(
    {
      async salesGroups(input) {
        const orders = db.pipeline().collection(pedidoCollection.resolvePath({}));
        const snapshot = await buildTopProductsPipeline(orders, ops, input).execute();
        return snapshot.results.map((row) => row.data());
      },
      readProducts: (ids, fields) => readProdutoFields(db, ids, fields),
    },
    filters,
  );
}
