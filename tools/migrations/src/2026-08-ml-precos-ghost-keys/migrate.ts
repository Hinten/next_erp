import {
  FieldPath,
  FieldValue,
  type CollectionReference,
  type Query,
  type QueryDocumentSnapshot,
} from 'firebase-admin/firestore';
import {
  isMainModule,
  type MigrationContext,
  type MigrationSummary,
  runMigration,
} from '../runner';
import { ghostFieldPath, PLAN_FIELDS, planGhostKeysForDoc } from './transform';

/**
 * Cleanup: remove the unreadable `listaDePrecos/<id>` ghost keys the legacy
 * Flutter ML price handler accumulated in `produto.precos` (#803). Idempotent
 * (a second run finds nothing), dry-run by default.
 *
 *   pnpm --filter @delfrance/migrations migrate:ml-precos-ghost-keys \
 *     --project <staging-id>            # dry-run: logs what it would remove
 *   pnpm --filter @delfrance/migrations migrate:ml-precos-ghost-keys \
 *     --project <staging-id> --apply    # write
 *
 * ---- Cost: this walks every produto, and Firestore Enterprise bills DATA
 * SCANNED. The walk is paged by document id, riding the DECLARED key index
 * `produtos(__name__ ASC)` (#1895, listed in `key-walks.json`) — Enterprise has
 * no implicit key index, and without it every page re-scans the collection
 * (staging, #1895: 1,665 index rows read per page of 300 on `pedidos`). That key
 * index is the only one it needs; the ghost test runs in code on the fetched
 * page. There is deliberately no server-side filter: no query can ask
 * "has a map key containing a slash", and inventing an indexed marker field for
 * a one-off cleanup would cost a write per produto to save a read per produto.
 *
 * The walk is PROJECTED to {@link PLAN_FIELDS} (`precos`): same key index, same
 * page count, but each page carries one map per produto instead of whole
 * produtos with their media, kit and integration fields.
 */

const PAGE_SIZE = 300;

/** Page a collection by document id — a stable cursor with bounded memory. */
async function* pagesByDocId(
  coll: CollectionReference | Query,
): AsyncGenerator<QueryDocumentSnapshot[]> {
  let cursor: QueryDocumentSnapshot | undefined;
  for (;;) {
    let q: Query = coll.orderBy(FieldPath.documentId()).limit(PAGE_SIZE);
    if (cursor) q = q.startAfter(cursor);
    const snap = await q.get();
    if (snap.empty) return;
    yield snap.docs;
    if (snap.size < PAGE_SIZE) return;
    cursor = snap.docs[snap.docs.length - 1];
  }
}

/** Exported for `migrate.test.ts`; the entrypoint guard below keeps imports inert. */
export async function run(ctx: MigrationContext): Promise<MigrationSummary> {
  let docsScanned = 0;
  let docsChanged = 0;

  // ⚠️ The projection IS the plan's input: `PLAN_FIELDS` lives next to
  // `planGhostKeysForDoc`, and its test fails if the plan reads anything else.
  for await (const docs of pagesByDocId(ctx.db.collection('produtos').select(...PLAN_FIELDS))) {
    for (const doc of docs) {
      docsScanned += 1;
      const plan = planGhostKeysForDoc(doc.data() as Record<string, unknown>);
      if (plan.deletes.length === 0) continue;

      // FieldPath varargs, NOT an object of dotted string keys: every key here
      // contains a `/` by construction, which the SDK rejects in the string
      // form (see `ghostFieldPath`). One `update` per doc regardless of count.
      const fields: unknown[] = [];
      for (const key of plan.deletes) {
        // `to: null` in the log is the sentinel for "removed" — the sink writes
        // JSON, and a FieldValue sentinel does not serialize meaningfully.
        ctx.sink.change(doc.ref.path, `precos.${key}`, 'ghost key', null);
        fields.push(ghostFieldPath(key), FieldValue.delete());
      }
      const [first, firstValue, ...rest] = fields;
      await ctx.writer.updateFields(doc.ref, first as FieldPath, firstValue, ...rest);
      docsChanged += 1;
    }
  }

  return { docsScanned, docsChanged };
}

if (isMainModule(import.meta.url)) {
  runMigration('ml-precos-ghost-keys', run).catch((err: unknown) => {
    console.error(err);
    process.exitCode = 1;
  });
}
