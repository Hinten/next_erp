import { type DeleteSubtreeReport, deleteDocumentSubtree } from '@delfrance/data/admin';
import type { DocumentReference, Firestore } from 'firebase-admin/firestore';

/**
 * Delete each ref and its whole subtree on ONE shared `BulkWriter`, then fail
 * loudly when any queued delete failed.
 *
 * Why this exists: `deleteDocumentSubtree` queues every delete fire-and-forget
 * and records a permanent failure (PERMISSION_DENIED, quota…) only in
 * `report.failedDeletes`, from a `.catch` that runs when the writer FLUSHES.
 * `BulkWriter.close()` itself resolves whether or not the writes succeeded. A
 * cleanup that throws the reports away therefore logs "removed N" and exits 0
 * over a subtree that is still there.
 *
 * ⚠️ The counters are read only AFTER `writer.close()`: before the flush they
 * are still 0, so a check inside the `try` would never fire. The throw sits
 * after the `finally` so it cannot mask an error from the walk itself.
 *
 * Every walk is kinded and bounded to one parent's subcollections
 * (`listCollections()` + `select().limit()` pages) — no kindless descendant
 * scan, no declared index needed. See `packages/data/src/admin/deleteSubtree.ts`.
 */
export async function deleteSubtreesOrThrow(
  firestore: Firestore,
  refs: readonly DocumentReference[],
  label: string,
): Promise<DeleteSubtreeReport[]> {
  const writer = firestore.bulkWriter();
  const reports: DeleteSubtreeReport[] = [];
  try {
    for (const ref of refs) {
      reports.push(await deleteDocumentSubtree(firestore, ref, { writer }));
    }
  } finally {
    await writer.close();
  }
  const falha = resumirFalhas(reports);
  if (falha.failed > 0 || falha.truncated) {
    throw new Error(
      `[${label}] ${falha.failed} delete(s) failed` +
        `${falha.truncated ? ' (walk truncated)' : ''}; first: ${String(falha.firstError)}`,
    );
  }
  return reports;
}

export interface ResumoFalhas {
  /** Documents whose queued delete failed, summed over every report. */
  failed: number;
  /** The first failure in REPORT order (the order the refs were walked). */
  firstError: unknown;
  /** True when any walk stopped early with work left behind. */
  truncated: boolean;
}

/**
 * Pure fold over the reports. `failedDeletes` counts DOCUMENTS, not roots, and a
 * report cannot say which document failed beyond `firstError` — so the caller
 * gets a count and one error, never a per-root "removed" figure.
 */
export function resumirFalhas(reports: readonly DeleteSubtreeReport[]): ResumoFalhas {
  let failed = 0;
  let firstError: unknown = undefined;
  let truncated = false;
  for (const report of reports) {
    failed += report.failedDeletes;
    if (firstError === undefined && report.failedDeletes > 0) firstError = report.firstError;
    if (report.truncated) truncated = true;
  }
  return { failed, firstError, truncated };
}
