import type { SnapshotRow } from '@delfrance/data/hooks';
import { buildSimilarityRegExp } from '@delfrance/data/pipeline-queries';
import type { ColumnFilterValue } from './ColumnFilter';
import type { FieldConfig } from '../schema/types';

/**
 * Apply per-column filters to already-fetched rows, matching the Pipeline
 * `filters` semantics (see `filterExpr` in
 * packages/data/src/pipeline-queries.ts). Used on the non-Pipeline row sources
 * — the classic `buildQuery` fallback and `queryOverride` — which can't push
 * column filters to the server, so without this they were silently ignored.
 *
 * Scope note: filtering happens within the already-fetched page window
 * (the query's `limit`), not across the whole collection — same as any
 * client-side narrowing of a paged result.
 */
export function applyColumnFilters<T>(
  rows: SnapshotRow<T>[],
  filters: Record<string, ColumnFilterValue>,
  fields?: Readonly<Record<string, FieldConfig>>,
): SnapshotRow<T>[] {
  const entries = Object.entries(filters);
  if (entries.length === 0) return rows;
  // Compile each filter to a value predicate ONCE per pass: a `contains` filter
  // builds a similarity RegExp that depends only on the filter value, not the
  // row, so compiling it per row (over a whole page) is wasted work.
  const predicates = entries.map(([field, filter]) => {
    const override = fields?.[field]?.tableFilter;
    const test = override
      ? (value: unknown) => override.matches(value, filter)
      : compileFilter(filter);
    return [field, test] as const;
  });
  return rows.filter((row) =>
    predicates.every(([field, test]) => test(getByPath(row.data, field))),
  );
}

/**
 * Read a (possibly nested) dotted field path off a row — `'freteInicial.estado'`
 * resolves the nested map value, matching the server-side `field('a.b')`
 * semantics. A flat key (no dot) is a plain lookup.
 */
function getByPath(data: unknown, path: string): unknown {
  if (!path.includes('.')) return (data as Record<string, unknown>)?.[path];
  let cur: unknown = data;
  for (const seg of path.split('.')) {
    if (cur == null || typeof cur !== 'object') return undefined;
    cur = (cur as Record<string, unknown>)[seg];
  }
  return cur;
}

/**
 * Build a value predicate for a single column filter. Mirrors the Pipeline
 * `filterExpr` semantics; any per-value derivation (the `contains` RegExp,
 * numeric coercion of the bound) happens here, once, instead of per row.
 */
function compileFilter(f: ColumnFilterValue): (value: unknown) => boolean {
  switch (f.op) {
    case 'between': {
      // A STRING range — the prefix a smart text search answers — compares
      // lexically, as Firestore does. `Number()` below would turn both bounds
      // into NaN and let every row through.
      if (typeof f.value === 'string' || typeof f.valueTo === 'string') {
        const lo = f.value == null ? null : String(f.value);
        const hi = f.valueTo == null ? null : String(f.valueTo);
        return (value) => {
          if (typeof value !== 'string') return false;
          if (lo !== null && value < lo) return false;
          if (hi !== null && value > hi) return false;
          return true;
        };
      }
      // Inclusive both ends, matching the gte+lte that `expandColumnFilter`
      // emits server-side.
      // absent bound is not a constraint — the same degradation the server
      // side gets, where the missing predicate is simply not emitted.
      const lo = f.value == null ? null : Number(f.value);
      const hi = f.valueTo == null ? null : Number(f.valueTo);
      return (value) => {
        if (value == null) return false;
        const n = Number(value);
        if (lo !== null && n < lo) return false;
        if (hi !== null && n > hi) return false;
        return true;
      };
    }
    case 'contains': {
      // Case- and accent-insensitive substring, like regexContains server-side.
      const re = buildSimilarityRegExp(String(f.value));
      return (value) => (value == null ? false : re ? re.test(String(value)) : true);
    }
    case 'startsWith': {
      const prefix = String(f.value);
      return (value) => value != null && String(value).startsWith(prefix);
    }
    case 'literalContains': {
      const term = String(f.value);
      return (value) => typeof value === 'string' && value.includes(term);
    }
    case 'endsWith': {
      const term = String(f.value);
      return (value) => typeof value === 'string' && value.endsWith(term);
    }
    case 'eq':
      // eq null matches missing/null; otherwise strict equality.
      return (value) => (f.value === null ? value == null : value === f.value);
    case 'isNull':
      // `expandColumnFilter` turns this into `eq null` server-side, so the two
      // branches must agree — hence `== null`, matching the `eq` case above
      // rather than a stricter `=== null` that would disagree with its own
      // sibling.
      //
      // ⚠️ One knowing divergence from the server, inherited from `eq`: this
      // also matches an ABSENT field, while Firestore's `equal(f, null)` does
      // not (a missing field has no index entry). Both branches are reachable
      // only on the classic / `queryOverride` transports, where the whole page
      // window is already in memory; the Pipelines path never runs this.
      return (value) => value == null;
    case 'lt': {
      const bound = Number(f.value);
      return (value) => value != null && Number(value) < bound;
    }
    case 'lte': {
      const bound = Number(f.value);
      return (value) => value != null && Number(value) <= bound;
    }
    case 'gt': {
      const bound = Number(f.value);
      return (value) => value != null && Number(value) > bound;
    }
    case 'gte': {
      const bound = Number(f.value);
      return (value) => value != null && Number(value) >= bound;
    }
    case 'array-contains':
      // A single scalar candidate. The built-in ColumnFilter UI never emits it,
      // but a virtual column's `renderFilter` can, `buildPipeline` can wire it
      // by hand as an `extraFilter`, and the client-side fallback has to agree
      // with what the server would return.
      return (value) => Array.isArray(value) && value.includes(f.value);
    case 'array-contains-any': {
      // Membership against a LIST of candidates — `ColumnFilterValue.value`
      // carries the array form for this op alone (see its jsdoc). A scalar is
      // still accepted and behaves as a one-candidate list, which is what
      // `arrayContainsAny` does server-side.
      //
      // An EMPTY list means "no rows" and must never reach here: `buildPipeline`
      // throws on it, and TableView short-circuits before querying. Matching
      // nothing keeps the two paths agreeing if it somehow does.
      const candidates = new Set<unknown>(Array.isArray(f.value) ? f.value : [f.value]);
      return (value) =>
        Array.isArray(value) && value.some((entry) => candidates.has(entry as unknown));
    }
    default:
      return () => true;
  }
}
