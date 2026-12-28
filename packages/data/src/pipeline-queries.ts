import type { Firestore } from 'firebase/firestore';
// Side-effect: registers db.pipeline() on the Firestore type via module
// augmentation (see node_modules/@firebase/firestore/pipelines/pipelines.d.ts).
// Has to come before any consumer of `db.pipeline` for TS to see the method.
import 'firebase/firestore/pipelines';
import {
  type BooleanExpression,
  type Pipeline,
  and,
  arrayContains,
  arrayContainsAny,
  ascending,
  descending,
  documentId,
  documentMatches,
  equal,
  equalAny,
  endsWith,
  field,
  greaterThan,
  greaterThanOrEqual,
  lessThan,
  lessThanOrEqual,
  or,
  regexContains,
  startsWith,
  stringContains,
} from 'firebase/firestore/pipelines';
import { mapQueryPredicate, type QueryPredicate } from '@delfrance/schemas';

/**
 * Field alias under which `buildPipeline` projects the document id when a
 * `select` is requested. `.select()` makes the server return ad-hoc records
 * with no document key, so `PipelineResult.ref` is `undefined`. The id is
 * carried as a normal field via `documentId(field('__name__'))` — `__name__`
 * is the SDK's special-cased synthetic field for the document path.
 * `usePipelineSnapshot` reads this back and strips it from the row data.
 *
 * Plain alias (no leading/trailing `__`): `__`-pattern names are reserved
 * by Firestore and can't be used as projection output names.
 */
export const PIPELINE_ID_FIELD = 'rowId';

/**
 * Thrown when the installed firebase SDK does not expose the Pipelines API
 * (`db.pipeline()`). Callers can catch this and fall back to the classic
 * `query()`+`buildQuery()` pipeline used by the rest of the data layer.
 */
export class PipelineUnsupportedError extends Error {
  constructor() {
    super(
      'firebase/firestore does not expose pipeline() in this version. ' +
        'Fall back to buildQuery() until the SDK is upgraded.',
    );
    this.name = 'PipelineUnsupportedError';
  }
}

export interface PipelineSearchSpec {
  fields: string[];
  term: string;
}

export interface PipelineOrderSpec {
  field: string;
  direction?: 'asc' | 'desc';
}

export type PipelineFilterOp =
  | 'contains'
  | 'literalContains'
  | 'startsWith'
  | 'endsWith'
  | 'eq'
  | 'lt'
  | 'lte'
  | 'gt'
  | 'gte'
  | 'array-contains'
  | 'array-contains-any';

export interface PipelineFieldFilter {
  /** For contains on normalized CPF/CNPJ fragments, allow legacy separators between characters. */
  ignoreDocumentPunctuation?: boolean;
  field: string;
  op: PipelineFilterOp;
  /**
   * The array form is ONLY for `array-contains-any` (membership against a
   * list of candidates) — `buildPipeline` throws if any other op receives an
   * array. `array-contains-any` with an EMPTY list also throws — an empty
   * candidate set means "no rows", and callers must short-circuit to an
   * empty result set instead of querying.
   */
  value: string | number | boolean | null | ReadonlyArray<string | number | boolean | null>;
}

/**
 * One `select` projection entry: a bare field path passed through as-is, or
 * `{ field, as }` to project `field` under an alias (Pipeline
 * `field(entry.field).as(entry.as)`). Aliasing lets a caller pull a single
 * nested value (e.g. `changes.precos`) out under a short, stable row key
 * instead of the caller having to know the source field's dotted path.
 */
export type PipelineSelectEntry = string | { field: string; as: string };

export interface PipelineSpec {
  collection: string;
  /**
   * Substring search across multiple fields, OR-combined. Each field is
   * matched with `regexContains` using a case-insensitive, accent-folded
   * pattern so "ana" matches "Aná" / "Aná" / "AnA" and "açaí" matches
   * "Acai". Empty / whitespace-only `term` skips the filter entirely so
   * callers can pass the user input as-is without branching.
   */
  search?: PipelineSearchSpec;
  /**
   * Per-field column filters, AND-combined and applied as a second `where`
   * stage after the global search (which is OR-combined). Use this for the
   * "filter icon" affordance in each TableView column header.
   */
  filters?: PipelineFieldFilter[];
  /** A typed AND/OR tree, combined with the scalar filters. */
  predicate?: QueryPredicate;
  orderBy?: PipelineOrderSpec[];
  /**
   * Project only these fields (Pipeline `select` stage) to cut data
   * transfer. `.select()` strips `PipelineResult.ref`, so `buildPipeline`
   * automatically appends the document id as a field aliased to
   * `PIPELINE_ID_FIELD` — `usePipelineSnapshot` reads it back. Row identity
   * is preserved; callers just pass the fields they want. Entries may be a
   * bare field path or `{ field, as }` to project under an alias.
   */
  select?: PipelineSelectEntry[];
  /**
   * Restrict the source to a specific set of document ids (within
   * `collection`). When present and non-empty the pipeline sources from
   * `documents([...])` instead of the whole `collection(...)`, then applies the
   * same filters/sort/select/limit. Used by subcollection-lookup filters (e.g.
   * the pedido NF column) that resolve a sibling collection-group query to a
   * handful of parent ids. An empty array means "no rows" — callers must skip
   * building the pipeline entirely (`buildPipeline` THROWS on `[]`; falling
   * through to the collection source would silently full-scan it, the exact
   * Enterprise data-scanned billing trap, mirroring the `array-contains-any`
   * empty-list rule).
   */
  idIn?: string[];
  limit?: number;
  /**
   * Firestore Enterprise TEXT SEARCH, emitted as a `search` stage against the
   * declared text index. Whole-word matching over an analyzed field — a
   * different mechanism from {@link PipelineSpec.search}, which is a
   * `regexContains` substring scan and needs no index.
   *
   * ⚠️⚠️ THE STAGE MUST BE FIRST, and that is a cost decision, not a style one.
   * Firestore requires `search` to be the source-adjacent stage, so every other
   * constraint becomes a POST-FILTER: on `/produtos` the parents-only
   * `paiId == null` no longer narrows the retrieval, it discards from it. The
   * stage pulls every document containing the token and throws most away, so
   * cost scales with MATCHES, not with the rows the caller wanted. Measured on
   * staging: 54 read units against the prefix range's 22 for the same term.
   *
   * ⚠️ It matches WHOLE WORDS ONLY. Measured, with a trailing `*` as a control:
   * `Bandeja` returns 5 rows while `Bandej`, `Bande`, `Band` and all three
   * starred forms return zero. So this can never replace a prefix range in an
   * as-you-type box — it only widens one that has come back empty.
   *
   * `query` is a search-DSL string, not a literal term. Run caller input
   * through {@link sanitizeSearchDsl} first.
   */
  textSearch?: PipelineTextSearchSpec;
}

export interface PipelineTextSearchSpec {
  /** A search-DSL string. See {@link sanitizeSearchDsl}. */
  query: string;
  /**
   * How many documents the search stage pulls from the index BEFORE anything
   * downstream runs. Since every filter here is a post-filter, the depth is
   * spent on rows that will be discarded too, and a short page then looks
   * exactly like a small collection.
   *
   * Left unset by default: measured on staging, unset / 200 / 1000 all returned
   * the same rows, so the backend default is not what binds at this catalogue
   * size. That is a fact about today's data, not a property of the stage.
   */
  retrievalDepth?: number;
}

export type { Pipeline };

/**
 * Characters the search DSL treats as OPERATORS, replaced with spaces so a term
 * an operator typed is read as words rather than as syntax.
 *
 * ⚠️ The term is PARSED, which is the trap: `-` negates, so `Porta-lápis` asks
 * the engine for "Porta, but NOT lápis", and the empty result that can follow is
 * indistinguishable from "nothing matched".
 *
 * ⚠️ And the obvious fix is wrong. Quoting the whole term neutralises the
 * operators, but measured on staging it ALSO suppresses the analyzer: `cerâmicas`
 * returns 3 rows unquoted and 0 quoted, and `Leao` reaches `Leão` unquoted and
 * nothing quoted. So quoting trades a parse failure for a matching failure, and
 * this strips instead.
 */
const DSL_OPERATOR_CHARS = /["()+:~^*?-]/g;

/**
 * Turn raw operator input into a search-DSL string, or `undefined` when nothing
 * searchable survives.
 *
 * Deliberately blunt: every operator character goes, including an INFIX hyphen
 * that measurement suggests is harmless (`Porta-lápis` reached its document raw
 * and sanitised alike, 1 row each). One word is not a grammar, and the
 * conservative strip costs nothing on the evidence available — where a leading
 * `-` on a token is documented negation and silently empties the result.
 *
 * ⚠️ It folds, so it decides which two terms are the SAME query. What it must
 * NOT fold is the analyzer's job: `Camiseta` and `Camisetas` come out distinct
 * here, and stemming is what relates them at query time.
 */
export function sanitizeSearchDsl(term: string): string | undefined {
  const limpo = term.replace(DSL_OPERATOR_CHARS, ' ').replace(/\s+/g, ' ').trim();
  return limpo === '' ? undefined : limpo;
}

/**
 * Quick predicate so callers (and TableView) can pick fallback paths without
 * hand-rolling try/catch around `buildPipeline`. Takes the Firestore instance
 * because `pipeline()` is an instance method registered via the side-effect
 * import above — not a module-level export.
 */
export function isPipelineSupported(db: Firestore): boolean {
  return typeof (db as Firestore & { pipeline?: unknown }).pipeline === 'function';
}

// Each ASCII letter expands to a character class covering its accented
// variants (and cedilla for c). The (?i) flag in the final pattern handles
// case. Letters not in this map are matched literally.
const ACCENT_GROUPS: Record<string, string> = {
  a: '[aàáâãäå]',
  e: '[eèéêë]',
  i: '[iìíîï]',
  o: '[oòóôõö]',
  u: '[uùúûü]',
  c: '[cç]',
  n: '[nñ]',
  y: '[yýÿ]',
};

function escapeRegex(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * Build a case- and accent-insensitive regex pattern for substring search.
 * Input is trimmed, NFD-stripped of diacritics, lowercased, regex-escaped,
 * then each ASCII letter is expanded to its accent class. Returns `''` for
 * empty / whitespace-only input so callers can skip the `where` entirely.
 *
 * Example: "Açaí" → "(?i)[aàáâãäå][cç][aàáâãäå][iìíîï]"
 */
export function buildSimilarityPattern(term: string, ignoreDocumentPunctuation = false): string {
  const trimmed = term.trim();
  if (!trimmed) return '';
  const ascii = trimmed.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();
  // Only interpolate bounded alphanumeric fragments. All other input still
  // goes through the normal literal escaping path.
  const escaped =
    ignoreDocumentPunctuation && /^[a-z0-9]{1,14}$/.test(ascii)
      ? ascii.split('').join('[./-]?')
      : escapeRegex(ascii);
  const expanded = escaped.replace(/[aeiouncy]/g, (ch) => ACCENT_GROUPS[ch] ?? ch);
  return `(?i)${expanded}`;
}

/**
 * JS `RegExp` form of {@link buildSimilarityPattern} for client-side filtering
 * (the classic-query / queryOverride paths can't push a regex to the server).
 * Strips the server-only `(?i)` inline flag and applies the `i` flag instead.
 * Returns `null` for empty / whitespace-only input so callers can skip the
 * filter (matching the server-side "empty pattern → no filter" semantics).
 */
export function buildSimilarityRegExp(
  term: string,
  ignoreDocumentPunctuation = false,
): RegExp | null {
  const pattern = buildSimilarityPattern(term, ignoreDocumentPunctuation);
  if (!pattern) return null;
  return new RegExp(pattern.replace(/^\(\?i\)/, ''), 'i');
}

export function pipelinePredicate(predicate: QueryPredicate): BooleanExpression {
  return mapQueryPredicate(predicate, {
    and: (children) =>
      children.length === 1 ? children[0]! : and(children[0]!, children[1]!, ...children.slice(2)),
    or: (children) =>
      children.length === 1 ? children[0]! : or(children[0]!, children[1]!, ...children.slice(2)),
    leaf: (leaf) =>
      leaf.op === 'in' ? equalAny(field(leaf.field), [...leaf.value]) : filterExpr(leaf),
  });
}

/** The conditions a predicate requires together, with nested ANDs flattened. */
function conjuncts(predicate: QueryPredicate): QueryPredicate[] {
  return 'and' in predicate ? predicate.and.flatMap(conjuncts) : [predicate];
}

/**
 * Split a predicate on its first `fanOut` membership: one predicate per distinct
 * value, each with an equality in its place. `null` when there is none.
 *
 * Only a condition the whole predicate requires qualifies; under an OR the
 * branches would overlap. Values are de-duplicated because `union` keeps
 * duplicates, so a repeated value would repeat its rows.
 */
function fanOutPredicate(predicate: QueryPredicate): QueryPredicate[] | null {
  const all = conjuncts(predicate);
  for (const [at, leaf] of all.entries()) {
    if (!('field' in leaf) || leaf.op !== 'in' || !leaf.fanOut || !leaf.value.length) continue;
    return [...new Set(leaf.value)].map((value) => ({
      and: all.map((p, i) => (i === at ? { field: leaf.field, op: 'eq' as const, value } : p)),
    }));
  }
  return null;
}

function filterExpr(f: PipelineFieldFilter): BooleanExpression {
  // Only `array-contains-any` takes a candidate LIST; every other op compares
  // against a single scalar. The type on `PipelineFieldFilter.value` admits
  // the array form for all ops, so guard at runtime — otherwise an array
  // would be passed silently into equal()/lessThan()/arrayContains()/… and
  // produce a nonsense server-side comparison instead of a clear failure.
  if (f.op !== 'array-contains-any' && Array.isArray(f.value)) {
    throw new Error(
      `buildPipeline: op "${f.op}" on "${f.field}" received an array value. ` +
        `Only "array-contains-any" accepts a list; pass a scalar instead.`,
    );
  }
  const fld = field(f.field);
  switch (f.op) {
    case 'contains': {
      // Default string-column filter: case- and accent-insensitive
      // substring match, same semantics as the (now removed) global
      // search. Empty pattern would match everything — guard with `(?i)`.
      const pattern = buildSimilarityPattern(String(f.value), f.ignoreDocumentPunctuation);
      return regexContains(f.field, pattern || '(?i)');
    }
    case 'literalContains':
      return stringContains(f.field, String(f.value));
    case 'endsWith':
      return endsWith(f.field, String(f.value));
    case 'startsWith':
      return startsWith(f.field, String(f.value));
    case 'eq':
      return equal(fld, f.value);
    case 'lt':
      return lessThan(fld, f.value);
    case 'lte':
      return lessThanOrEqual(fld, f.value);
    case 'gt':
      return greaterThan(fld, f.value);
    case 'gte':
      return greaterThanOrEqual(fld, f.value);
    case 'array-contains':
      return arrayContains(f.field, f.value);
    case 'array-contains-any': {
      const values = Array.isArray(f.value) ? f.value : [f.value];
      // Empty candidate list means "no rows" — callers must short-circuit to
      // an empty result set instead of querying (mirrors the `idIn: []` rule).
      if (values.length === 0) {
        throw new Error(
          `buildPipeline: array-contains-any on "${f.field}" received an empty ` +
            `value list. Skip the query and render an empty result set instead.`,
        );
      }
      return arrayContainsAny(f.field, [...values]);
    }
  }
}

/**
 * Build a Firestore Pipeline from a declarative spec. Throws
 * `PipelineUnsupportedError` when the installed SDK predates the Pipelines
 * API; callers should fall back to `buildQuery` in that case.
 *
 * The wrapper covers the subset TableView uses today: collection source,
 * multi-field prefix search (OR of `startsWith`), per-column filters
 * (AND-combined), sort, projection, limit.
 */
export function buildPipeline(db: Firestore, spec: PipelineSpec): Pipeline {
  if (!isPipelineSupported(db)) throw new PipelineUnsupportedError();

  // An empty id set means "no rows" — falling through to the collection
  // source would silently FULL-SCAN it (Enterprise bills data scanned), so
  // fail loudly instead, mirroring the `array-contains-any` empty-list rule.
  if (spec.idIn && spec.idIn.length === 0) {
    throw new Error(
      `buildPipeline: idIn on "${spec.collection}" received an empty id list. ` +
        `Skip the query and render an empty result set instead.`,
    );
  }

  // `idIn` sources from the specific parent documents a subcollection lookup
  // resolved to; otherwise scan the whole collection. `eqAny`/`in` over
  // `__name__` isn't in the Pipelines API of this SDK, so the
  // `documents([...])` source stage is how we constrain to an id set.
  // Two different matchers over one term is never what a caller meant: `search`
  // is an unindexed accent-folded SUBSTRING scan, `textSearch` an indexed
  // whole-word one. AND-ing them would quietly return their intersection, which
  // is neither mechanism's meaning and reads as "text search found less than it
  // should".
  if (spec.textSearch && spec.search) {
    throw new Error(
      `buildPipeline: "${spec.collection}" set both search (regexContains substring) ` +
        `and textSearch (indexed whole-word). Pick one — they are alternatives.`,
    );
  }

  // Everything up to the sort: source, search stages and `where`s.
  const matching = (predicate: QueryPredicate | undefined): Pipeline => {
    let pipe: Pipeline = spec.idIn
      ? db.pipeline().documents(spec.idIn.map((id) => `${spec.collection}/${id}`))
      : db.pipeline().collection(spec.collection);

    // ⚠️ FIRST, before every `where` below, because Firestore requires it — see
    // PipelineSpec.textSearch for what that costs. Moving this after the filters
    // does not reorder a plan, it makes the pipeline invalid.
    if (spec.textSearch) {
      pipe = pipe.search({
        query: documentMatches(spec.textSearch.query),
        ...(spec.textSearch.retrievalDepth === undefined
          ? {}
          : { retrievalDepth: spec.textSearch.retrievalDepth }),
      });
    }

    if (spec.search && spec.search.fields.length > 0) {
      const pattern = buildSimilarityPattern(spec.search.term);
      if (pattern) {
        const perField = spec.search.fields.map((f) => regexContains(f, pattern));
        pipe =
          perField.length === 1
            ? pipe.where(perField[0]!)
            : pipe.where(or(perField[0]!, perField[1]!, ...perField.slice(2)));
      }
    }

    if (spec.filters?.length) {
      const exprs = spec.filters.map(filterExpr);
      pipe =
        exprs.length === 1
          ? pipe.where(exprs[0]!)
          : pipe.where(and(exprs[0]!, exprs[1]!, ...exprs.slice(2)));
    }

    return predicate ? pipe.where(pipelinePredicate(predicate)) : pipe;
  };

  const sorted = (pipe: Pipeline): Pipeline => {
    if (!spec.orderBy?.length) return pipe;
    const orderings = spec.orderBy.map((o) =>
      (o.direction ?? 'asc') === 'desc' ? descending(field(o.field)) : ascending(field(o.field)),
    );
    return pipe.sort(orderings[0]!, ...orderings.slice(1));
  };

  // ⚠️ A `fanOut` membership becomes a union of equality branches. For an `in`
  // (even of ONE value) or an OR with a sort and a limit, Enterprise walks the
  // index that serves the SORT and discards rows until the page is full, so a
  // value with fewer rows than a page reads everything. Measured in production
  // on 2026-12-22 for the /pedidos seller filter: 40,904 rows read to return 10,
  // 4.5 s on average and 18 s at worst. The equalities seek
  // `(vendedorPedidoOuterRef, ehSaida, timestamp desc)`: 14 rows read for 14.
  // Each branch sorts and limits itself, or it would hand the union every row it
  // matches; the sort and limit below then rank the merged rows. Not for `idIn`
  // (point reads) or `textSearch` (its own index).
  const { limit } = spec;
  const branches =
    spec.predicate && spec.orderBy?.length && !spec.idIn && !spec.textSearch
      ? fanOutPredicate(spec.predicate)
      : null;
  let pipe: Pipeline;
  if (branches && branches.length > 1 && limit !== undefined) {
    pipe = branches
      .map((predicate) => sorted(matching(predicate)).limit(limit))
      .reduce((merged, branch) => merged.union(branch));
  } else {
    pipe = matching(branches?.length === 1 ? branches[0] : spec.predicate);
  }
  pipe = sorted(pipe);

  if (spec.select?.length) {
    // Project the requested fields PLUS the document id. `.select()` drops
    // `PipelineResult.ref` (the server omits the document key for projected
    // results), so without this the row identity is lost. `field('__name__')`
    // is the SDK-special-cased reference to the document path; `documentId()`
    // extracts the short id from it. The alias is RESERVED: a caller selection
    // that would emit its own output field under the same name would collide
    // with the appended id projection and break row-id reading downstream.
    for (const entry of spec.select) {
      const outputName = typeof entry === 'string' ? entry : entry.as;
      if (outputName === PIPELINE_ID_FIELD) {
        throw new Error(
          `buildPipeline: select output "${PIPELINE_ID_FIELD}" is reserved for the ` +
            `document-id projection. Pick a different alias/field name.`,
        );
      }
    }
    const idSelection = documentId(field('__name__')).as(PIPELINE_ID_FIELD);
    // Bare-string entries pass through unchanged; `{ field, as }` entries
    // become `field(entry.field).as(entry.as)` so the caller can pull a
    // nested value out under a short, stable alias.
    const requested = spec.select.map((entry) =>
      typeof entry === 'string' ? entry : field(entry.field).as(entry.as),
    );
    const selections = [...requested, idSelection];
    pipe = pipe.select(selections[0]!, ...selections.slice(1));
  }

  if (typeof spec.limit === 'number') pipe = pipe.limit(spec.limit);

  return pipe;
}
