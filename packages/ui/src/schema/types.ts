import type { ReactNode } from 'react';
import type { MantineColor } from '@mantine/core';
import type { z, ZodTypeAny } from 'zod';
import type { PipelineFieldFilter, PipelineFilterOp } from '@delfrance/data';
import type { SnapshotRow } from '@delfrance/data/hooks';
import type { QueryPredicate } from '@delfrance/schemas';

/**
 * Discrete renderer "kind" a field maps to. Drives both cell renderers in
 * the TableView and input renderers in the ObjectView.
 */
export type FieldKind =
  | 'string'
  | 'longText'
  | 'email'
  | 'tel'
  | 'url'
  | 'number'
  | 'integer'
  | 'currency'
  | 'boolean'
  | 'enum'
  | 'date'
  | 'datetime'
  | 'reference'
  | 'array'
  | 'object'
  | 'unknown';

export interface FieldDescriptor {
  /** Top-level key inside the Zod object. */
  key: string;
  kind: FieldKind;
  optional: boolean;
  nullable: boolean;
  /** Human label (from `.describe()` JSON, plain string, or humanized key). */
  label: string;
  hint?: string;
  /** Populated when `kind === 'enum'`. */
  enumValues?: Array<{ value: string; label: string }>;
  /**
   * Epoch unit for `kind === 'datetime'` (numeric-epoch fields built with
   * `millisSinceEpoch()` / `microsSinceEpoch()`). Drives the ×/÷1000 the date
   * picker and cell renderer apply when converting to/from a `Date`.
   */
  dateUnit?: 'ms' | 'us';
  /** Collection name for references (parsed from describe JSON). */
  referenceCollection?: string;
  /**
   * The value of the field's outermost `.default()`, present only when one is
   * declared. Read by `buildEmptyDefaults` for booleans.
   */
  defaultValue?: unknown;
  /** Original Zod type (unwrapped — not the optional/nullable wrapper). */
  zodType: ZodTypeAny;
}

/**
 * The subset of a `FieldDescriptor` the per-column filter UI + URL parser
 * actually read. A full `FieldDescriptor` satisfies it structurally, and a
 * virtual column can synthesize one (e.g. for a nested path like
 * `freteInicial.estado`) without a real Zod descriptor.
 */
export type FilterableField = Pick<
  FieldDescriptor,
  'key' | 'kind' | 'label' | 'enumValues' | 'dateUnit'
> & { preset?: boolean; smart?: TextColumnFilterOptions['smart'] };

/**
 * A single column filter — the value emitted by a ColumnFilter / virtual
 * filter and pushed to the Pipeline `where` (or applied client-side on the
 * fallback path). Subcollection-lookup filters (e.g. the pedido NF column)
 * encode their chosen child field inside `value` as `"<subfield>:<term>"` so
 * the whole filter round-trips through the URL sync unchanged.
 *
 * The LIST form is exclusively for `array-contains-any` (membership of a
 * document array against several candidates) — the same contract
 * `PipelineFieldFilter.value` states, so a filter entry spreads straight into
 * the pipeline `where`. Every other op takes a scalar, and an EMPTY list means
 * "no rows": `buildPipeline` throws on it rather than querying, so a caller
 * emitting one must short-circuit (see the TableView guard) or, better, emit
 * `undefined` and drop the filter entirely.
 */
/**
 * Ops a column filter may carry. A superset of `PipelineFilterOp`: `between` and
 * `isNull` are UI-ONLY ops that become real predicates at query-build time.
 *
 * Neither is added to `PipelineFilterOp`, and for the same reason. The data
 * layer's op set describes what Firestore can be asked directly; `between` is a
 * presentation of two of those and `isNull` is a presentation of one, and
 * letting either reach `buildPipeline` would mean teaching the query builder
 * about an operand shape it has no field for. Expansion happens in exactly one
 * place — {@link expandColumnFilter}.
 *
 * ⚠️ `isNull` exists because the VALUE cannot carry the distinction on its own.
 * `{ op: 'eq', value: null }` works on click and then dies in the URL:
 * `encodeFilterValue` stringifies it to `"null"` and `parseFiltersFromParams`
 * coerces by the field's `kind`, so a string column hydrates back the literal
 * string `'null'` and a datetime column hydrates back `0`. Carrying the intent
 * in the OP makes the round trip lossless, and — because this union widens while
 * {@link expandColumnFilter} still returns `PipelineFilterOp` — makes every
 * consumer that forgot about it a compile error rather than a silent no-op.
 */
export type ColumnFilterOp = PipelineFilterOp | 'between' | 'isNull';

export interface ColumnFilterValue {
  /** Preserve the selected mode separately from the resolved query operator. */
  smart?: boolean;
  /** Replaces the scalar constraint. The op still controls range ordering. */
  predicate?: QueryPredicate;
  smartLabel?: string;
  op: ColumnFilterOp;
  value: string | number | boolean | null | ReadonlyArray<string>;
  /**
   * Upper bound. `between` only, and required there — the lower bound rides
   * `value`. Anything else must leave it undefined (`isNull` included; it
   * carries `value: null` and nothing else).
   */
  valueTo?: string | number | null;
}

/**
 * The one place a `ColumnFilterValue` becomes real query predicates.
 *
 * `between` is the only op that expands to more than one, and it expands to an
 * INCLUSIVE pair — `gte` lower, `lte` upper — which is what an operator means by
 * "de X até Y" for both a date range and a value range.
 *
 * ⚠️ A range makes the field an inequality, so it must lead the `orderBy` or the
 * query stops matching its composite index (silently, on Enterprise). Callers
 * must derive a forced sort from an active range; see `TableView`.
 *
 * ⚠️ An incomplete range is NOT a range. A `between` whose `valueTo` never
 * arrived degrades to the single bound it does have rather than emitting a
 * comparison against `undefined`, which would match nothing and look like an
 * empty result set.
 *
 * `isNull` expands to a single `eq null`, which Firestore answers from the
 * index like any other equality (it is live in `produto.paiId` and
 * `aviso.resolvidoEm`). ⚠️ It is an EQUALITY, not an inequality — so it must
 * never be fed to `TableView`'s range-forced-sort logic, which exists to make an
 * inequality lead the `orderBy`. Forcing a sort here would break the very
 * composite-index match the filter rides.
 *
 * ⚠️ `eq null` matches a field stored as null, NOT a field that is absent.
 * Every writer in this repo materializes its optional fields
 * (`.nullable().default(null)`), so the gap is legacy-import corpus only.
 */
export function expandColumnFilter(
  field: string,
  v: ColumnFilterValue,
): Array<{ field: string; op: PipelineFilterOp; value: ColumnFilterValue['value'] }> {
  if (v.op === 'isNull') {
    return [{ field, op: 'eq', value: null }];
  }
  if (v.op !== 'between') {
    return [{ field, op: v.op, value: v.value }];
  }
  const lo = v.value;
  const hi = v.valueTo;
  const out: Array<{ field: string; op: PipelineFilterOp; value: ColumnFilterValue['value'] }> = [];
  if (lo !== null && lo !== undefined && lo !== '') out.push({ field, op: 'gte', value: lo });
  if (hi !== null && hi !== undefined && hi !== '') out.push({ field, op: 'lte', value: hi });
  return out;
}

/**
 * Props passed to a custom `renderInput`. The form integration is opaque to
 * the consumer: receive `value`/`onChange`/`error` and render any widget.
 */
export interface FieldRenderProps {
  name: string;
  label: string;
  hint?: string;
  value: unknown;
  onChange: (next: unknown) => void;
  onBlur: () => void;
  disabled?: boolean;
  error?: string;
  /**
   * Raw RHF error node for this field. For array fields it is a sparse array
   * of per-row error maps (`errorTree[i].cepInicial.message`, plus an
   * optional `root`); for object fields a map of per-key errors. The flat
   * `error` string above only carries the field's OWN message — custom
   * editors of composite values read row/child messages from here.
   */
  errorTree?: unknown;
  descriptor: FieldDescriptor;
}

export interface FieldConfig<TValue = unknown> {
  label?: string;
  hint?: string;
  /** Override the inferred kind. Useful for `z.string()` that is actually a URL. */
  kind?: FieldKind;
  /** Override or supply enum options (overrides `descriptor.enumValues`). */
  options?: Array<{ value: string; label: string }>;
  /** ObjectView section/tab grouping. */
  section?: string;
  /**
   * Drop this field from the RENDERED surface — the value itself is untouched.
   * In `ObjectView` it renders no input but is still validated (its errors
   * surface through `hiddenErrors`) and still SAVED, `prepareForSave` included;
   * in `TableView` it is neither rendered NOR offered by the ColumnPicker —
   * "not a column at all", not "off by default" (use
   * `meta.defaultQuery.columns` / `defaultColumns` for that). The two
   * TableView lists that must agree on it are `visibleColumns` and
   * `pickerFields`; honouring it in only one of them is a checkbox that ticks,
   * persists and renders nothing.
   *
   * ⚠️ It does NOT narrow the query, so it is the wrong tool for COST.
   * `selectFields` derives the Pipelines `select()` projection from
   * `visibleKeys`, which still carries the hidden key — the field is fetched
   * and billed while rendering nowhere. To stop paying for a heavy field, drop
   * it from `defaultQuery.columns` / `defaultColumns` as well (root
   * `CLAUDE.md` rule 1: Enterprise bills data SCANNED).
   */
  hidden?: boolean;
  editable?: boolean;
  renderCell?: (value: TValue, row: unknown) => ReactNode;
  renderInput?: (props: FieldRenderProps) => ReactNode;
  /** Text modes for a column using the standard query and row predicates. */
  textFilter?: TextColumnFilterOptions;
  /** TableView filter backed by search fields derived from this column. */
  tableFilter?: {
    toFilters: (filter: ColumnFilterValue) => readonly PipelineFieldFilter[];
    matches: (value: unknown, filter: ColumnFilterValue) => boolean;
    text?: TextColumnFilterOptions;
  };
  /**
   * Transform this field's value immediately before it is written on save
   * (create or update). The app convention is staged deletion: an editor field
   * marks items for removal in-place (see `DELETE_MARK`) and `prepareForSave`
   * (e.g. `stripMarkedForDeletion`) drops them + strips the transient marker at
   * save time, so nothing is destroyed until the user saves. Must be pure.
   *
   * Honoured at any depth: declared on a sub-field under `fields`, it runs for
   * that sub-field's value (#870). A parent's transform runs BEFORE its own
   * descendants', so the more specific config wins for its own key. On update
   * the dirty gate is per TOP-LEVEL key — Firestore replaces a nested object
   * wholesale, so a dirty parent normalizes ALL of its sub-fields, and a
   * pristine parent normalizes none. A `null` parent (a nullable object whose
   * Switch is off) is skipped, never materialized.
   */
  prepareForSave?: (value: TValue) => unknown;
  /**
   * Per-field overrides for the sub-fields of a `kind: 'object'` field.
   * Keyed by the nested key (e.g. `sede.cpf_cnpj` → `{ cpf_cnpj: {...} }`).
   * Lets callers hide/relabel address fields without flattening the schema.
   *
   * What a nested entry actually does: `label`, `hint`, `kind`, `options`,
   * `hidden`, `editable` and `renderInput` are honoured by `FieldRenderer`, and
   * `prepareForSave` by `ObjectView`'s save + resolver pipeline. `defaultValue`
   * is honoured only when the nested entry is ITSELF a nullable
   * `kind: 'object'` field — its one consumer repo-wide is the Switch's
   * `seedObject`, so on a leaf it is inert. `section` and `renderCell` are
   * top-level-only: the first groups TOP-LEVEL fields into tabs, the second
   * belongs to `TableView`, which has no nested surface.
   *
   * ⚠️ One asymmetry, in the opposite direction to the one #870 fixed. When the
   * PARENT declares a `renderInput`, `FieldRenderer` skips its nested branch
   * entirely (`kind === 'object' && !config?.renderInput`) and never reads
   * `fields` — the custom widget owns the whole subtree. The `prepareForSave`
   * walk has no such gate, so under such a parent a nested transform still runs
   * while every rendering key above is ignored. That is deliberate: the
   * transform is about the VALUE being written, which the widget edits either
   * way, and gating it would silently drop it — the exact failure mode this
   * type's `prepareForSave` doc exists to rule out. Nothing in the repo pairs a
   * parent `renderInput` with `fields` today.
   */
  fields?: Record<string, FieldConfig>;
  /**
   * Seed merged over the schema's empty defaults when a NULLABLE
   * `kind: 'object'` field is toggled on (see the FieldRenderer nullable-object
   * Switch). Lets callers preset hidden sub-fields — e.g. a freight origin
   * address that should default to Brazil (`cPais: '1058'`, `pais: 'Brasil'`).
   * Ignored for non-nullable objects.
   */
  defaultValue?: Record<string, unknown>;
  /**
   * How this field MERGES when an ADR 0011 tier-3 conflict collides on it, instead
   * of one side winning wholesale. Top-level fields of an `ObjectView` only.
   *
   * Without it, a conflicting list is all-or-nothing: "Recarregar do servidor"
   * takes the server's list and drops every edit the operator made to it, and
   * "Salvar mesmo assim" writes the operator's list over everything another
   * writer added meanwhile. With it, BOTH buttons apply `merge`:
   *
   *  - "Recarregar do servidor" puts the merged value in the form (dirty) and
   *    waits, so the operator sees it before saving;
   *  - "Salvar mesmo assim" puts it in the form and, only when nothing
   *    `collided`, saves it — through the form's validation, against the
   *    server's version as the new baseline, so a third writer still raises
   *    the modal again. When something collided it stops instead: the operator
   *    looks first.
   *
   * A merge that collided is never silent: the form switches to the field's tab
   * and a notice names the field (on "Salvar mesmo assim", that nothing was
   * saved), so what collided is on screen before the next save. The modal row
   * of a merging field is named by its override `label`, as the form names it.
   *
   * Either way the field's form default becomes the server's value, so whatever
   * the form compares against "what was loaded" (a `validate` that judges only
   * what this save changed) now compares against the version just accepted.
   */
  rebaseOnConflict?: ConflictRebase;
}

export interface TextColumnFilterOptions {
  /**
   * The "Inteligente" mode: classifies what the operator typed into the filter
   * to issue. A `between` answer is a string RANGE (`value` ≤ field ≤
   * `valueTo`, e.g. a prefix bounded by `'\uf8ff'`), and TableView forces a
   * `between` field to lead the sort, so the range is an index seek rather than
   * the regex scan a `contains` is.
   *
   * ⚠️ The URL keeps a smart filter as `smart:<value>` and calls this again on
   * reload, so it must be idempotent on its own `value`.
   */
  smart?: (
    input: string,
  ) => Pick<ColumnFilterValue, 'predicate' | 'smartLabel'> &
    ({ op: 'eq' | 'contains'; value: string } | { op: 'between'; value: string; valueTo: string });
  /**
   * Label of the "Contém" mode in the mode picker. A column whose substring
   * search is a full scan says so here, since choosing it is the only way left
   * to issue one once `smart` stops answering `contains`.
   */
  containsLabel?: string;
  exactLabel?: string;
  /** Broaden a standalone smart filter only after the filtered query returns no rows. */
  smartFallbacks?: (input: string) => ColumnFilterValue[];
  allowSuffix?: boolean;
  description: string;
  isValid: (value: string) => boolean;
}

/** What a field's {@link ConflictRebase} merges. */
export interface ConflictRebaseInput {
  /** The field as this form LOADED it: what the operator's edits were made against. */
  readonly loaded: unknown;
  /** The field as the server holds it NOW (another writer's version). */
  readonly server: unknown;
  /** The operator's unsaved value, exactly as the form holds it (staged marks included). */
  readonly mine: unknown;
}

export interface ConflictRebaseResult {
  /**
   * The merged value, in the FORM's shape (staged marks allowed): the server's,
   * with the operator's own changes re-applied on top.
   */
  readonly value: unknown;
  /**
   * Whether some change of the operator could NOT be re-applied, because the
   * server changed the same part too. `value` then keeps the server's version
   * there (marked however the field's editor shows it), and "Salvar mesmo
   * assim" does not save.
   */
  readonly collided: boolean;
}

/** {@link FieldConfig.rebaseOnConflict}. */
export interface ConflictRebase {
  /**
   * The conflict modal's "Sua gravação" cell for this field, in place of
   * "Sobrescreve" — e.g. `'mescla por vínculo'`.
   */
  readonly label: string;
  /** Pure, total and deterministic: it runs once per button click. */
  readonly merge: (input: ConflictRebaseInput) => ConflictRebaseResult;
}

/**
 * Action declared by the TableView consumer. `requiresSelection: true`
 * disables the action until rows are checked. `refreshOnComplete: true`
 * marks a data-mutating action (e.g. delete) — the TableView re-runs its
 * query once after the action finishes.
 */
export interface ActionConfig<T> {
  id: string;
  label: string;
  color?: MantineColor;
  /**
   * Optional icon — rendered as the Menu.Item's leftSection when the
   * ActionBar collapses into the overflow menu. Ignored in inline layout
   * (inline buttons render label-only to keep the toolbar compact).
   */
  icon?: ReactNode;
  requiresSelection?: boolean;
  /**
   * When true and nothing is selected, if the table currently shows **exactly
   * one** visible row, treat that row as the selection (button stays enabled
   * and `run` receives it). Port of the Flutter InfiniteScrollingTableAction
   * perk used by Download Anexos (`intent.selected` empty + `intent.data.length
   * == 1`). Other bulk actions leave this off.
   */
  fallbackToSingleVisibleRow?: boolean;
  /**
   * Cap on how many checked rows the action accepts. Above it the button
   * disables and its `title` says why, so an over-wide selection is refused
   * up front instead of being silently truncated at `run` time.
   *
   * Set `1` for an action that is only meaningful one record at a time — e.g.
   * the Mercado Livre bulk jobs, which are minutes-long and quota-consuming
   * per account (#816). Leave unset for a genuine bulk action.
   */
  maxSelection?: number;
  refreshOnComplete?: boolean;
  /**
   * Why THIS row cannot take the action, or `null` when it can.
   *
   * A refused row is dropped from the rows `run` receives, and the confirm
   * dialog names it with this reason — so an operator who selected twelve
   * pedidos and had two skipped is told which two and why, rather than watching
   * the count quietly disagree with their selection.
   *
   * Returns the REASON, not a boolean: a boolean predicate cannot carry one, and
   * the pair would drift. `actionDisabledReason` already uses this shape.
   *
   * ⚠️ May read ONLY fields listed in {@link rowEligibilityFields}. `row.data` is
   * a Pipelines `select()` projection on the static path, so an undeclared field
   * arrives `undefined` and the predicate refuses EVERY row while looking
   * correct — a disabled button with a plausible tooltip. Three existing pedido
   * actions re-read the whole document specifically to dodge this
   * (`useDevolucaoIntegralAction`: "hiding a column strips its `dependsOn`
   * fields, which would falsely reject every row").
   */
  rowIneligibleReason?: (row: SnapshotRow<T>) => string | null;
  /**
   * Fields {@link rowIneligibleReason} reads. Unioned into the Pipelines
   * `select()` exactly like `VirtualColumn.dependsOn`, and with the same escape
   * hatch: declaring a predicate WITHOUT this forces a full-document read rather
   * than letting it run against a projection that may be missing its inputs.
   */
  rowEligibilityFields?: ReadonlyArray<string>;
  run: (rows: SnapshotRow<T>[]) => Promise<void> | void;
  confirm?: { title: string; message: string };
}

/**
 * Helper alias used by call sites that need to type narrowing on a known
 * schema; mirrors `z.infer` semantics on the descriptor's payload.
 */
export type InferRow<T extends ZodTypeAny> = z.infer<T>;

/**
 * Filter backing for a virtual column. A virtual column has no Zod descriptor,
 * so it declares here the (possibly nested) document field it filters on plus
 * how to render the input. Provide EITHER `kind` (the generic ColumnFilter
 * input) OR `renderFilter` (a fully custom popover body, e.g. a picker).
 */
export interface VirtualColumnFilter {
  /** (Possibly nested) document path used in the server-side `where()`. */
  readonly field: string;
  /** Popover/affordance label (defaults to the column label). */
  readonly label?: string;
  /** Declarative input kind — drives the generic ColumnFilter + URL coercion. */
  readonly kind?: FieldKind;
  /** Enum choices when `kind === 'enum'`. */
  readonly options?: Array<{ value: string; label: string }>;
  /** Epoch unit when `kind === 'datetime'` (drives the date picker conversion). */
  readonly dateUnit?: 'ms' | 'us';
  /** Custom popover body — owns the filter UI and emits a `ColumnFilterValue`. */
  readonly renderFilter?: (props: {
    value: ColumnFilterValue | undefined;
    onChange: (next: ColumnFilterValue | undefined) => void;
  }) => ReactNode;
  /**
   * Render the CURRENT value as text, for the active-filter chip above the
   * table. Needed whenever the stored value is not self-describing — a
   * `renderFilter` that emits opaque ids (the produtos "Canais de venda"
   * filter stores bare integração ids) would otherwise be summarised as a bare
   * count. A `subcollectionLookup` filter gets a sensible default without
   * declaring this, from its own `fields` labels.
   */
  readonly formatValue?: (value: ColumnFilterValue['value']) => string;
  /**
   * Resolve this filter via a sibling subcollection (collection-group) lookup
   * rather than a direct `where()` on the listed collection: the emitted value's
   * `subfield` + `value` select which child field to match, the matching child
   * docs are mapped to their parent ids, and those ids constrain the main query.
   * Used by the pedido NF column (the `nfev4` subcollection holds `numeracao` /
   * `chave`, which are not on the pedido doc).
   */
  readonly subcollectionLookup?: {
    readonly subcollection: string;
    /**
     * Selectable child fields. `numeric: true` coerces the term to a number for
     * the equality match (e.g. `numeracao`); leave it off for string fields
     * like a 44-character `chave`, which must NOT be parsed as a number —
     * and cannot be since NT 2026.004, where positions 6-17 may hold `A-Z`.
     */
    readonly fields: ReadonlyArray<{ value: string; label: string; numeric?: boolean }>;
  };
}

/**
 * A column declared OUTSIDE the Zod schema — for cells whose value
 * is derived (computed from the row), async (subscribes to a sibling
 * subcollection), or dereferenced (follows an outer reference).
 *
 * Virtual columns interleave with schema-derived columns via the
 * TableView's `defaultColumns` prop: each key is resolved against
 * the schema first, then against `virtualColumns`. They appear in the
 * ColumnPicker so users can toggle visibility, and — when they declare
 * `sortField` / `filter` — render a sort handle and/or filter affordance
 * backed by a (possibly nested) document field.
 */
export interface VirtualColumn<T> {
  /** Stable identifier, used in `defaultColumns` ordering + ColumnPicker. */
  readonly key: string;
  readonly label: string;
  readonly tooltip?: string;
  /** Receives the full row (id + data) so renderers can subscribe / dereference. */
  readonly renderCell: (row: SnapshotRow<T>) => ReactNode;
  /** Optional width hint (CSS units or px number). */
  readonly width?: number | string;
  /**
   * Schema fields this cell reads from `row.data`. When every visible virtual
   * column declares `dependsOn`, TableView keeps Pipeline projection enabled
   * (`select` = visible schema columns ∪ all `dependsOn`), cutting payload.
   * OMIT (or leave any visible virtual column without it) to force a
   * full-document fetch — the safe default when a renderer reads arbitrary
   * fields. An empty array means "reads no schema field" (e.g. uses only
   * `row.id`).
   */
  readonly dependsOn?: ReadonlyArray<string>;
  /**
   * (Possibly nested) document field path to order by server-side. When set,
   * the header renders a sort toggle that issues `orderBy(sortField)` through
   * the Pipeline. Omit for a non-sortable column.
   */
  readonly sortField?: string;
  /** Per-column filter backing (see {@link VirtualColumnFilter}). */
  readonly filter?: VirtualColumnFilter;
}
