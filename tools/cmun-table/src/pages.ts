import { FieldPath, type Query, type QueryDocumentSnapshot } from 'firebase-admin/firestore';

/** Page size for the `__name__` walk. Keeps memory bounded on ~11k docs. */
export const PAGE_SIZE = 1_000;

/**
 * Page a `CMUN` query by document id — the ONE key walk of this tool, shared by
 * the dump (the whole row) and the import's pre-flight (`select('cepInicial')`).
 *
 * ⚠️ On Firestore Enterprise this rides the DECLARED key index `CMUN(__name__ ASC)`
 * in `firestore.indexes.json` — Enterprise has no implicit document-key ordering.
 * Without it each page walks another index (or the whole table) end to end and
 * sorts in memory: #1874/#1895 measured 313 index rows read per page of 100 on
 * `arquivos` and a full table scan per page on a collection group with no index,
 * so ~11 pages of 1,000 would read the collection ~11 times. #1874 showed
 * Enterprise accepts a `__name__`-only index and seeks the cursor on it. The
 * legacy STANDARD project serves key order natively, but after the cutover
 * production is Enterprise, and seeding or re-exporting any Enterprise project
 * walks the same way. `src/dump.indexes.test.ts` pins the pairing — this module's
 * `orderBy`, both callers' `db.collection('CMUN')`, and the index entry. Same
 * idiom as `tools/migrations` (`key-walks.json`).
 *
 * A projection (`select`) on the query is fine: the cursor is the document name,
 * which a projected snapshot still carries.
 */
export async function* pagesByDocId(query: Query): AsyncGenerator<QueryDocumentSnapshot[]> {
  let cursor: QueryDocumentSnapshot | undefined;
  for (;;) {
    let page = query.orderBy(FieldPath.documentId()).limit(PAGE_SIZE);
    if (cursor) page = page.startAfter(cursor);
    const snap = await page.get();
    if (snap.empty) return;
    yield snap.docs;
    if (snap.docs.length < PAGE_SIZE) return;
    cursor = snap.docs[snap.docs.length - 1];
  }
}
