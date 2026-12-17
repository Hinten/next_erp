import {
  getDocsFromServer,
  limit as limitConstraint,
  query,
  where,
  type DocumentReference,
  type Firestore,
} from 'firebase/firestore';
import {
  arrayContainsAny,
  equal,
  equalAny,
  execute,
  type BooleanExpression,
} from 'firebase/firestore/pipelines';
import type { z } from 'zod';
import { groupQuery, isPipelineSupported, type CollectionHandle } from '@delfrance/data';

/**
 * One-shot exact lookup by field value, run as a PIPELINE instead of a Listen.
 *
 * ⚠️ Why this exists — Firestore Enterprise. The web SDK sends `getDocs`,
 * `getDocsFromServer` and `onSnapshot` as Listen targets, and Listen orders
 * every query by `__name__` implicitly. For an `in` or an `OR` the planner
 * answers that by walking the `__key__` index — the WHOLE collection — and no
 * index fixes it: a `(field, __name__)` index rescues `==` / `array-contains`
 * (see `listenLookups.indexes.test.ts`) but not `in`. Measured on production
 * on 2026-12-16 with the implied `sort(__name__)`:
 *
 * - `clientes cpf_cnpj ==` miss: 131,582 docs, 138k read units, 20.8 s — and
 *   the duplicate check ran four such lookups on every debounced keystroke.
 * - `produtos sku in [4 SKUs]`: 46.9k read units, 5.2 s.
 * - `pedidos numero in [2]` limit 1: 60,830 docs, 65.8k read units, 9 s.
 *
 * The same filters as a pipeline WITHOUT a sort ride the plain single-field
 * index: 0–2 read units, a few ms.
 *
 * Two rules keep it that way, and both are why this helper is narrow:
 *
 * 1. **No `sort`.** Adding `sort(__name__)` rebuilds the full scan. Rows come
 *    back in index order, so they are sorted by path HERE, client-side, for a
 *    stable display; but with a `limit` below the match count WHICH rows come
 *    back is the server's pick. Every caller asks for an exact key, where any
 *    match is as good as another.
 * 2. **One condition on one field.** An `OR` across two fields full-scans even
 *    as a pipeline (18k read units on `clientes`), so there is no way to say
 *    it here: run one lookup per field and merge by id (see
 *    `components/pickers/clientePhoneSearch.ts`).
 *
 * When the installed SDK lacks the Pipelines API (`isPipelineSupported`) the
 * same condition runs as a classic query — the `TableView` pattern: one spec,
 * two executors, so they cannot drift. Every error propagates.
 *
 * Both executors read the SERVER, never the local cache: a pipeline has none,
 * and the classic one is `getDocsFromServer` to match. So an empty answer is
 * the server's — `findClientesByDocumento` relies on that before a document
 * may be sent to a public lookup service.
 *
 * Rows carry RAW stored data — a pipeline bypasses the collection converter,
 * so parse with `parseSoftRead` when a typed shape is needed, and expect the
 * legacy shapes the converter would have normalised.
 */

export type LookupValue = string | number | boolean | null;

export type LookupCondition =
  | { field: string; op: '=='; value: LookupValue }
  | { field: string; op: 'in' | 'array-contains-any'; value: readonly LookupValue[] };

type Handle = Pick<CollectionHandle<z.ZodTypeAny>, 'resolvePath' | 'ref' | 'converter'>;

/**
 * A root collection through its handle (`{ collection: clienteCollection }`), or
 * a collection group named with the handle of one of its members
 * (`{ group: 'variacaoMercadoLivre', handle: variacaoMercadoLivreLinkCollection }`).
 */
export type LookupSource = { collection: Handle } | { group: string; handle: Handle };

export interface LookupSpec {
  source: LookupSource;
  where: LookupCondition;
  /** Omit only when the value list itself bounds the result (e.g. 30 exact SKUs). */
  limit?: number;
}

export interface LookupRow {
  id: string;
  ref: DocumentReference;
  /** Raw stored data, NOT schema-parsed. */
  data: Record<string, unknown>;
}

function pipelineCondition(c: LookupCondition): BooleanExpression {
  switch (c.op) {
    case '==':
      return equal(c.field, c.value);
    case 'in':
      return equalAny(c.field, [...c.value]);
    case 'array-contains-any':
      return arrayContainsAny(c.field, [...c.value]);
  }
}

async function viaPipeline(db: Firestore, spec: LookupSpec): Promise<LookupRow[]> {
  const source =
    'collection' in spec.source
      ? db.pipeline().collection(spec.source.collection.resolvePath({}))
      : db.pipeline().collectionGroup(spec.source.group);
  let pipe = source.where(pipelineCondition(spec.where));
  if (spec.limit !== undefined) pipe = pipe.limit(spec.limit);
  const snap = await execute(pipe);
  return snap.results.flatMap((r) => {
    // No `select` stage, so every result is a document and carries its ref.
    const ref = r.ref;
    return ref ? [{ id: ref.id, ref, data: r.data() as Record<string, unknown> }] : [];
  });
}

async function viaClassicQuery(db: Firestore, spec: LookupSpec): Promise<LookupRow[]> {
  // `withConverter(null)`: raw rows, exactly what the pipeline executor returns.
  const base =
    'collection' in spec.source
      ? spec.source.collection.ref(db, {}).withConverter(null)
      : groupQuery(db, spec.source.group, spec.source.handle.converter).withConverter(null);
  const { field, op, value } = spec.where;
  const snap = await getDocsFromServer(
    query(
      base,
      where(field, op, value),
      ...(spec.limit === undefined ? [] : [limitConstraint(spec.limit)]),
    ),
  );
  return snap.docs.map((d) => ({ id: d.id, ref: d.ref, data: d.data() }));
}

export async function lookupByValue(db: Firestore, spec: LookupSpec): Promise<LookupRow[]> {
  // An empty candidate list matches nothing. Answering here keeps both
  // executors from seeing it: the classic `in []` throws, and neither should
  // be asked a question whose answer is already known.
  if (Array.isArray(spec.where.value) && spec.where.value.length === 0) return [];
  const rows = isPipelineSupported(db)
    ? await viaPipeline(db, spec)
    : await viaClassicQuery(db, spec);
  return rows.sort((a, b) => (a.ref.path < b.ref.path ? -1 : a.ref.path > b.ref.path ? 1 : 0));
}
