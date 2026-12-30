'use client';

import {
  Fragment,
  type MouseEvent,
  type ReactNode,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { useRouter } from 'next/navigation';
import Link from 'next/link';
import { useLocalStorage } from '@mantine/hooks';
import {
  ActionIcon,
  Alert,
  Badge,
  Box,
  Button,
  Center,
  Checkbox,
  Group,
  Skeleton,
  Stack,
  Table,
  Text,
  Title,
  Tooltip,
} from '@mantine/core';
import type { Route } from 'next';
import type { Firestore, Query } from 'firebase/firestore';
import type { z, ZodObject, ZodRawShape } from 'zod';
import {
  type CollectionHandle,
  type PathContext,
  type PipelineFieldFilter,
  buildQuery,
  limit as fsLimit,
  orderByField,
  whereArrayContains,
  whereEqual,
  whereOp,
} from '@delfrance/data';
import type { CollectionMetadata, QueryPredicate } from '@delfrance/schemas';
import {
  type SnapshotRow,
  type SubcollectionLookupSpec,
  useSnapshot,
  useSubcollectionIdLookup,
} from '@delfrance/data/hooks';
import { usePipelineSnapshot } from '@delfrance/data/hooks/usePipelineSnapshot';
import {
  type Pipeline,
  type PipelineOrderSpec,
  type PipelineSearchSpec,
  PipelineUnsupportedError,
  buildPipeline,
  isPipelineSupported,
  sanitizeSearchDsl,
} from '@delfrance/data/pipeline-queries';
import { extractFieldsFromSchema } from '../schema/derive';
import { expandColumnFilter } from '../schema/types';
import type {
  ActionConfig,
  ColumnFilterValue,
  FieldConfig,
  FieldDescriptor,
  FilterableField,
  VirtualColumn,
} from '../schema/types';
import { ActionBar } from './ActionBar';
import { ActionSidePanel } from './ActionSidePanel';
import { ActiveFilters } from './ActiveFilters';
import { useCollectionMonitor } from './useCollectionMonitor';
import {
  LIVE_LABEL,
  STATIC_REASON_LABEL,
  resetControlLabel,
  resolveListMode,
} from './resolveListMode';
import {
  IconArrowDown,
  IconArrowsSort,
  IconArrowUp,
  IconRefreshAlert,
  IconRestore,
} from '@tabler/icons-react';
import { ColumnFilter, FilterPopover } from './ColumnFilter';
import { ColumnPicker } from './ColumnPicker';
import { SearchBar } from './SearchBar';
import { type SearchIdResolver, useSearchIdResolution } from './useSearchIdResolution';
import { SEARCH_CHIP_KEY, buildFilterChips, subcollectionLookupFormatter } from './describeFilter';
import { applyColumnFilters } from './filterRows';
import {
  MAX_PAGES,
  type SortState,
  parseFiltersFromParams,
  parseSortFromParams,
  useTableUrlState,
} from './useTableUrlState';
import { renderCell } from './cell-renderers';
import { resolvePresetFilters, type TablePresetFilter } from './presetFilters';
import { rankedCursor, useRankedRows, useRankings, type RankedFilter } from './useRankedRows';

const NO_PRESETS: readonly TablePresetFilter[] = [];
const NO_RANKINGS: readonly never[] = [];

/**
 * Trailing debounce before a scroll offset is persisted. Long enough that a
 * flick settles into one write, short enough that a deliberate scroll-then-click
 * is captured by the unmount flush rather than lost.
 */
export const SCROLL_PERSIST_DEBOUNCE_MS = 150;

/**
 * Styling for the `rowLinkColumn` anchor. The link is a SEMANTIC affordance,
 * not a visual one: an adopted screen must look exactly as it did, because the
 * row already advertises itself with `highlightOnHover` + a pointer cursor, and
 * the wrapped content is frequently a `<Badge>`/`<Code>` carrying its own
 * colour that an anchor colour would fight rather than unify. What the anchor
 * adds is the focus ring, which is half the point of the feature.
 *
 * `inline-block` rather than the anchor default `inline` because the wrapped
 * content can be a block-level `<Group>`/`<Text>`: an inline box split by a
 * block child renders a broken, discontinuous focus ring.
 */
const ROW_LINK_STYLE = { display: 'inline-block', color: 'inherit', textDecoration: 'none' };

/**
 * Click handler for the `rowLinkColumn` anchor.
 *
 * `stopPropagation` is load-bearing. Without it a plain click runs BOTH
 * handlers in one tick — `next/link` pushes, then the event bubbles to
 * `<Table.Tr>` and that handler pushes the same URL again. Neither is deduped
 * against "the current URL" because both are queued before either commits, so
 * the user needs two Back presses to return to the list, on the single most
 * common gesture in the app.
 *
 * The cost of stopping it is that the row's own text-selection guard never runs
 * for clicks on the link, so it is replicated here. `preventDefault` is what
 * actually cancels the navigation: `next/link` checks `defaultPrevented` after
 * calling this handler and bails, and it also cancels the browser's own anchor
 * activation. Net: select-and-copy over the link behaves exactly as it does
 * over padding.
 *
 * ⚠️ `event.detail > 0` scopes that guard to POINTER clicks, and it is not
 * optional. Copied verbatim from the row it can only ever cancel a mouse click,
 * because the row is mouse-only — but this anchor is reachable by Enter, and
 * `getSelection()` is DOCUMENT-scoped rather than "a selection inside this
 * cell". So: select some text anywhere on the page, Tab to a row link (moving
 * focus does not clear that selection), press Enter — the guard would see the
 * stale selection and cancel the navigation, silently killing the exact gesture
 * this prop exists to enable. A keyboard-activated click carries `detail === 0`,
 * which is how the browser distinguishes the two.
 */
function handleRowLinkClick(event: MouseEvent<HTMLAnchorElement>) {
  event.stopPropagation();
  if (event.detail > 0 && window.getSelection()?.toString()) event.preventDefault();
}

// Re-exported for back-compat; the implementations now live in
// ./useTableUrlState alongside the hook that owns this state.
export { parseFiltersFromParams, parseSortFromParams };
export { MAX_PAGES, MAX_RESTORED_PAGES } from './useTableUrlState';

export interface TableViewProps<S extends ZodObject<ZodRawShape>> {
  /** Title shown above the table. */
  title?: ReactNode;
  /** Page-header description / subtitle. */
  description?: ReactNode;
  schema: S;
  collection: CollectionHandle<S>;
  /** Firestore instance — typically `getFirebaseFirestore()`. */
  db: Firestore;
  pathContext?: PathContext;

  /**
   * Default visible columns AND their order. Keys are resolved against
   * the schema first, then against `virtualColumns`.
   *
   * Prefer declaring the set on the schema as `meta.defaultQuery.columns` —
   * the column set drives the Pipelines `select()` projection, so it belongs
   * with the rest of the query. This prop OVERRIDES that declaration, for the
   * cases where one meta backs several screens with different columns (e.g.
   * `integracaoMeta` serves /canais/balcao, /canais/mercado-livre and
   * /canais/whatsapp) or the screen passes no `meta` at all.
   *
   * Omit both to show every non-`unknown` schema field (in schema order)
   * followed by every virtual column.
   */
  defaultColumns?: string[];

  /**
   * Render the ⚙ column picker (default true).
   *
   * `false` ALSO stops reading and writing the persisted column set. That
   * coupling is the whole point rather than a side effect: the ⚙ is the only
   * way to change columns, so honouring a stale
   * `delfrance:tableview:columns:<path>` entry would strand a returning
   * operator on a set they can no longer edit — and since `selectFields`
   * derives the query projection from that set, it would also make the read
   * cost of the screen depend on a choice nobody can see or undo. With the
   * picker off, columns come straight from `defaultColumns` /
   * `meta.defaultQuery.columns`, which is then the whole truth about the
   * screen.
   *
   * Reorder mode goes with it — the ⚙ is its only entry point.
   */
  showColumnPicker?: boolean;

  /** Per-field overrides keyed by field key. */
  fields?: Record<string, FieldConfig>;

  /**
   * Columns that don't correspond to a Zod schema field — for cells
   * whose value is derived, dereferenced, or asynchronously loaded.
   * Each virtual column declares its own `renderCell(row)` receiving
   * the full `SnapshotRow<T>`. Virtual columns render no sort handle
   * and no filter UI; they DO appear in the ColumnPicker.
   */
  virtualColumns?: ReadonlyArray<VirtualColumn<z.infer<S>>>;

  actions?: Array<ActionConfig<z.infer<S>>>;
  /**
   * How the ActionBar lays out bulk actions — forwarded to `ActionBar`.
   * Defaults to `'auto'` (inline until `overflowThreshold`, then overflow menu).
   */
  actionsLayout?: import('./ActionBar').ActionsLayout;
  /**
   * With `actionsLayout: 'auto'`, collapse into the overflow menu once the
   * action count exceeds this. Default 3. Raise it on screens with more
   * bulk actions so e2e/users still see labeled buttons (e.g. /pedidos).
   */
  overflowThreshold?: number;
  selectable?: boolean;

  /**
   * Create-page route. When set, the ActionBar renders a `<Link>`-based
   * "Copiar" button (enabled only with exactly one selected row) that opens
   * `${copyHref}?copyFrom=<id>` — the create page (ObjectView) pre-fills the
   * form from that document. Setting this prop is the on/off toggle; it also
   * implies row selection.
   */
  copyHref?: Route;

  /**
   * Field the update-monitor orders by (`limit(1)`, descending). `false`
   * disables the monitor; omitted auto-resolves to `ultimaModificacao`, then
   * `timestamp`, then disabled when the schema has neither.
   */
  monitorField?: string | false;

  /** Click-through target for each row. */
  rowHref?: (id: string, row: z.infer<S>) => string;
  /**
   * Row-click handler. When set, clicking a row calls this instead of
   * navigating via `rowHref` — use it to open a modal-based editor for an
   * embedded subcollection table. `rowHref` is ignored while this is set.
   */
  onRowClick?: (id: string, row: z.infer<S>) => void;
  /**
   * Name ONE visible column whose cell content is wrapped in a real `next/link`
   * anchor pointing at this row's `rowHref`. Default off — unset, nothing about
   * the table changes.
   *
   * The row is already clickable, but only by MOUSE: the row handler below
   * takes no event argument, so Tab never reaches a row, Enter never opens one,
   * Cmd/Ctrl-click navigates the CURRENT tab instead of opening a new one, and
   * there is nothing to right-click → "Copy link address". An `<a href>` is the
   * only thing that fixes all four, because all four are browser behaviours OF
   * THE ANCHOR ELEMENT rather than behaviours an `onClick` could grow.
   *
   * The key is matched against the rendered column key — a schema field key OR
   * a `virtualColumns` key — so both cell branches can be linked. It reads no
   * additional field, so `selectFields` and therefore the screen's read cost
   * are untouched, and because the primary stays a schema column it keeps its
   * header sort AND its `<ColumnFilter>` (a virtual column gets a filter only
   * when it declares `filter`, which is how /produtos silently lost its Nome
   * filter when it hand-rolled a link column).
   *
   * ⚠️ Do NOT name a column whose cell ALREADY renders an `<a>` (a hand-rolled
   * `<Anchor component={Link}>` — /produtos' `nomeLink`). React builds the DOM
   * directly, so `<a><a></a></a>` really renders: invalid HTML, and two links
   * with the same accessible name in one row break every
   * `getByRole('link', { name })` locator under Playwright strict mode. Adopt
   * this prop OR keep the hand-rolled link, never both.
   *
   * ⚠️ Never give that anchor an `aria-label` for a cell that HAS text. The
   * row's accessible name is computed FROM CONTENTS, and a descendant's
   * `aria-label` replaces its text in that computation — it would rename every
   * row and break the `getByRole('row', { name })` locators the e2e suite is
   * built on. The one exception is built in below and is the inverse case: when
   * the linked schema value is empty the cell rendered only a `—` placeholder,
   * so there is no text to replace and the link falls back to `Abrir <id>` —
   * without it every such row is an identical em dash in a links list. A
   * VIRTUAL link column gets no fallback: TableView cannot tell an empty render
   * from a deliberately terse one, so name it yourself.
   *
   * Ignored while `onRowClick` is set (that prop outranks `rowHref`, so a link
   * would navigate where the row does not) and for a row with an empty `id`
   * (same reason the row's own `onClick` is skipped there).
   */
  rowLinkColumn?: string;
  /** Optional "Novo" link rendered in the ActionBar. */
  newHref?: string;
  /**
   * Render-prop alternative to `newHref` — typical Next.js usage passes a
   * `<Button component={Link} href="/x/novo">` instance.
   */
  renderNewButton?: () => ReactNode;

  /**
   * Collection metadata — pass the schema's `<x>Meta`. Its `defaultQuery`
   * supplies the initial sort, the base equality filters, and the page size
   * (the single source of truth the Firestore index validators check). Each
   * is individually overridable by the props below; `queryOverride` bypasses
   * all of it.
   */
  meta?: CollectionMetadata;
  /**
   * Values for `meta.defaultQuery.where` entries declared `param: true`
   * (e.g. `{ tipo: 7 }` for a channel slice of a shared collection). Missing
   * a declared param throws — an unbound filter would silently widen the list
   * to the whole collection.
   */
  queryParams?: Record<string, string | number | boolean | null>;

  /** Overrides `meta.defaultQuery.limit`; falls back to 50. */
  pageSize?: number;
  /**
   * Initial sort — overrides `meta.defaultQuery.orderBy`. The user can change
   * it by clicking column headers.
   */
  orderBy?: { field: string; direction?: 'asc' | 'desc' };
  /**
   * Page-owned sort that FORCES the issued order while set, overriding both
   * `meta.defaultQuery.orderBy` and the user's header sort. Unlike `orderBy`
   * (which only seeds the initial state) this is reactive: clear it and the
   * previous order applies again.
   *
   * Exists for Firestore's inequality/orderBy coupling: when a page adds a
   * RANGE `extraFilter` on some field, that field must be the first `orderBy`
   * or the query is invalid (classic path) / stops matching its composite index
   * (Pipelines path, where Enterprise silently full-scans instead of erroring).
   * A header sort would break the same rule, which is why this outranks it.
   * See `apps/web/app/(app)/produtos/page.tsx` — its nome-prefix search.
   */
  forcedOrderBy?: { field: string; direction?: 'asc' | 'desc' };

  /**
   * Page-owned server-side filters, AND-combined with the `meta.defaultQuery`
   * base filters and the user's column filters (applied in that order: base,
   * extra, column). Unlike column filters they carry no filter UI and never
   * round-trip through the URL — the page computes them (e.g. a resolved
   * chave list for an `array-contains-any`). An `array-contains-any` entry
   * whose value is an EMPTY array short-circuits to an empty result set
   * WITHOUT querying (an empty candidate list means "no rows"). An array
   * value on any OTHER op is a programmer error and throws (same guard as
   * `buildPipeline`) rather than silently rendering an empty table. Ignored
   * under `queryOverride` — that query is caller-owned.
   */
  extraFilters?: ReadonlyArray<PipelineFieldFilter>;
  /**
   * Page-owned server-side condition `extraFilters` cannot express (an `in`, an
   * OR), AND-combined with every other filter. Like `extraFilters`, it has no
   * filter UI and makes the list static. Cannot be combined with `queryOverride`.
   */
  basePredicate?: QueryPredicate;
  /** Named URL filters, validated and applied server-side on both transports. */
  presetFilters?: readonly TablePresetFilter[];
  /**
   * External rankings, applied before pagination. Their keys belong to URL state
   * only. The FIRST active one orders the rows; every other active one only
   * restricts them, so put the one whose order matters most first.
   */
  rankedFilters?: readonly RankedFilter<z.infer<S>>[];

  /**
   * Opt-in free-text search box, rendered above the table and owned by this
   * component: the term lives in the URL as `?q=` and is restored with the rest
   * of the list state, which a page-owned `useState` never could.
   *
   * `toFilters` turns the term into server-side filters (AND-combined with
   * `extraFilters`), and `toForcedOrderBy` supplies the sort that term requires
   * — the produtos nome search is a prefix RANGE, and Firestore demands the
   * inequality field be the first `orderBy`. It behaves exactly like the
   * `forcedOrderBy` prop, which still outranks it when both are set.
   *
   * `resolveIds` covers the terms `toFilters` cannot: one whose match lives
   * somewhere the collection cannot be filtered by, so finding it costs a
   * query FIRST (a marketplace item id sits in a produto's link subcollection).
   * Returning `null` declines the term and falls through to `toFilters`, which
   * is what lets ONE box serve two search modes; returning ids constrains the
   * query to them via the same `idIn` a subcollection-lookup filter uses.
   *
   * ⚠️ An empty `ids` array is a real answer — "handled, nothing matched" —
   * and renders an empty table WITHOUT querying the collection. It is NOT the
   * same as `null`: falling through there would run the other mode's filter
   * over a term it was never meant for and report ITS miss instead.
   *
   * ⚠️ `toFilters` and `toForcedOrderBy` are skipped entirely while a
   * resolution is pending or has produced ids. Two search modes must never be
   * AND-ed: a nome range plus an id restriction asks for rows that satisfy
   * both, which is not what either mode means.
   *
   * ⚠️ Without `resolveIds` this prop stays SYNCHRONOUS-only. `/clientes`
   * and `/nfe/comunicacoes` still own their input and their `?q=` handling
   * through `useSearchTermParam` in `apps/web`; they predate `resolveIds` and
   * could migrate onto it, but until they do, do not give them this prop.
   */
  search?: {
    placeholder?: string;
    renderControl?: (props: {
      value: string;
      onChange: (value: string) => void;
      loading: boolean;
    }) => ReactNode;
    formatChip?: (term: string) => string;
    emptyMessage?: string;
    truncatedMessage?: string;
    /** Render the resolver's match labels beside the value in this column. */
    matchLabelColumn?: string;
    toFilters: (term: string) => ReadonlyArray<PipelineFieldFilter>;
    toForcedOrderBy?: (term: string) => { field: string; direction?: 'asc' | 'desc' } | undefined;
    resolveIds?: SearchIdResolver;
    /** Ordered alternatives. Each runs against the same column filters and projection.
     * Advance only after the current pipeline settles empty, including filtered-out ids. */
    stages?: (term: string) => readonly {
      filters?: PipelineFieldFilter[];
      resolveIds?: SearchIdResolver;
      orderBy?: PipelineOrderSpec;
      search?: PipelineSearchSpec;
      textSearch?: { query: string };
      notice?: string;
    }[];
    /**
     * Opt into WIDENING an empty result with a Firestore text search, on the
     * declared text index. Return the term to search for, or `undefined` to
     * decline this one.
     *
     * ⚠️⚠️ A WIDENING, not a replacement, and the difference is measured rather
     * than stylistic. Text search matches WHOLE WORDS: on staging `Bandeja`
     * returns 5 rows while `Bandej`, `Bande` and `Band` return zero, with or
     * without a trailing `*`. Putting it in front of `toFilters` would empty the
     * table until a whole word was typed, so it runs BEHIND: only once the
     * primary query has answered, and answered with nothing.
     *
     * What that buys is the thing a prefix range structurally cannot do — a word
     * in the MIDDLE of a name. Measured: `Gatinho` against "Bandeja De Madeira
     * Enfeitada Gatinho" returns 1 row here and 0 through the range.
     *
     * ⚠️ Known gap, accepted on purpose: a term that IS a name prefix never
     * widens, because the primary query is not empty. `Camiseta` still misses
     * produtos carrying it mid-name. Closing that means running both on every
     * search and merging, which costs a second query per search.
     *
     * ⚠️ Pipelines path ONLY. There is no classic-query text search, so the
     * fallback (and therefore the emulator e2e lane) keeps the `toFilters`
     * behaviour and never widens. Do not write a test that can only pass on one
     * of the two.
     *
     * The returned term is run through `sanitizeSearchDsl` here rather than by
     * the caller: the string is a search DSL, `-` negates in it, and a caller
     * that forgot would get a silently empty result instead of an error.
     */
    toTextQuery?: (term: string) => string | undefined;
  };

  /**
   * Escape hatch: pass a custom `Query` (e.g. with composite filters the
   * Pipelines wrapper doesn't cover). When set, search/orderBy/pageSize and
   * `meta.defaultQuery` are ignored — the caller owns the query lifecycle.
   * Column filters still apply client-side to the returned rows.
   */
  queryOverride?: Query<z.infer<S>>;

  /**
   * Opt-in persistent action panel docked to the right of the table. When
   * enabled it REPLACES the top ActionBar — "Novo" / "Copiar" / bulk
   * `actions` move into the panel, still acting on the current selection
   * (the same actions in two places would mean two confirm modals). The
   * panel collapses to a slim rail; the collapsed state persists per
   * collection in localStorage. `width` widens the expanded rail past its
   * 220px default, for panels that host more than buttons (see
   * `renderActionsPanelExtra`).
   */
  actionsPanel?: boolean | { defaultCollapsed?: boolean; width?: number };
  /**
   * Extra content rendered inside the `actionsPanel`, below the buttons —
   * e.g. the live progress of a job the buttons started. Ignored when
   * `actionsPanel` is off. A render prop (same idiom as `renderNewButton`),
   * so the content is a component element and may own hooks. `collapsed`
   * lets the caller shrink to a badge on the slim rail instead of vanishing.
   */
  renderActionsPanelExtra?: (ctx: { collapsed: boolean }) => ReactNode;

  /**
   * Called whenever the checked row set changes (and once with `[]` on
   * mount). Lets a page react to the selection outside an action — e.g. to
   * look up per-row state the panel then renders. Purely observational:
   * TableView owns the selection either way.
   */
  onSelectionChange?: (rows: SnapshotRow<z.infer<S>>[]) => void;
  /**
   * Called whenever the LOADED row set changes (and once with `[]` on mount).
   * Lets a page do per-page work the cells would otherwise do per-row — above
   * all batching reads that a `renderCell` fires one at a time, which is what
   * makes a virtual column's cost scale with `limit`.
   *
   * Purely observational, exactly like {@link onSelectionChange}: TableView owns
   * the rows either way, and a consumer must not assume it is called before the
   * cells render. Anything built on it has to work — more slowly — when it never
   * fires at all.
   */
  onRowsChange?: (rows: SnapshotRow<z.infer<S>>[]) => void;
  /** Below the table when exactly one filtered row is visible, independent of selection.
   * Declare its inputs up front: the pipeline projects fields before the count is known. */
  singleRowDetails?: {
    dependsOn: readonly (keyof z.infer<S> & string)[];
    render: (row: SnapshotRow<z.infer<S>>) => ReactNode;
  };
}

/**
 * Generic TableView. Drives column derivation from the Zod schema, manages
 * per-column filters / sort / ColumnPicker / ActionBar state, and subscribes
 * to a Pipeline (or `queryOverride`) for the row source.
 */
export function TableView<S extends ZodObject<ZodRawShape>>({
  title,
  description,
  schema,
  collection,
  db,
  pathContext = {},
  defaultColumns,
  showColumnPicker = true,
  fields: fieldOverrides = {},
  virtualColumns = [],
  actions = [],
  actionsLayout,
  overflowThreshold,
  selectable = false,
  copyHref,
  monitorField,
  rowHref,
  onRowClick,
  rowLinkColumn,
  newHref,
  renderNewButton,
  meta,
  queryParams,
  pageSize,
  forcedOrderBy,
  orderBy,
  extraFilters,
  basePredicate,
  presetFilters = NO_PRESETS,
  rankedFilters = NO_RANKINGS,
  search: searchConfig,
  queryOverride,
  actionsPanel,
  renderActionsPanelExtra,
  onSelectionChange,
  onRowsChange,
  singleRowDetails,
}: TableViewProps<S>) {
  // Derive once per schema identity.
  const descriptors = useMemo(() => extractFieldsFromSchema(schema), [schema]);

  const defaultQuery = meta?.defaultQuery;
  // pageSize prop wins, then the declared default, then 50.
  const resolvedPageSize = pageSize ?? defaultQuery?.limit ?? 50;

  // Columns visible by default: the `defaultColumns` prop wins, then the
  // schema's declared `meta.defaultQuery.columns`, then every non-unknown
  // schema field (drops embeddings and other opaque blobs automatically)
  // followed by every virtual column.
  //
  // This is not only presentation: `selectFields` below derives the Pipelines
  // projection from the VISIBLE columns, and Enterprise bills data scanned —
  // which is why the declaration lives next to where/orderBy/limit.
  const defaultVisibleKeys = useMemo<string[]>(
    () =>
      defaultColumns ??
      (defaultQuery?.columns ? [...defaultQuery.columns] : undefined) ?? [
        ...descriptors.filter((d) => d.kind !== 'unknown').map((d) => d.key),
        ...virtualColumns.map((v) => v.key),
      ],
    [defaultColumns, defaultQuery, descriptors, virtualColumns],
  );

  // Storage key is per-collection so /clientes and /categorias never
  // collide. resolvePath('clientes') → 'clientes'; for subcollections it
  // includes the parent ids, giving per-parent column prefs.
  const columnsStorageKey = useMemo(
    () => `delfrance:tableview:columns:${collection.resolvePath(pathContext)}`,
    // pathContext is identity-tracked like the rest of the data layer.
    // eslint-disable-next-line react-hooks/exhaustive-deps -- pathContext untracked by design: its {} default is a new object every render (see the comment above)
    [collection],
  );

  // Persisted visible columns. `useLocalStorage` returns defaultValue on
  // the server + first client render, then reads localStorage in an effect
  // (getInitialValueInEffect default) — no hydration mismatch.
  const [storedKeysArr, setVisibleKeysArr] = useLocalStorage<string[]>({
    key: columnsStorageKey,
    defaultValue: defaultVisibleKeys,
  });
  // ⚠️ With no ⚙ there is no way to edit the persisted set, so honouring it
  // would pin a returning operator to whatever they last picked — including a
  // set saved BEFORE the screen went fixed, which is how a newly declared
  // default column reaches nobody who has already opened the page. The hook
  // still runs unconditionally (rules of hooks); only its value is bypassed,
  // and nothing writes the key while `showColumnPicker` is false.
  const visibleKeysArr = showColumnPicker ? storedKeysArr : defaultVisibleKeys;

  // Right-side action panel (opt-in). Collapse state persists per
  // collection, same key scheme as the column prefs above.
  const panelEnabled = !!actionsPanel;
  const panelStorageKey = useMemo(
    () => `delfrance:tableview:actionspanel:${collection.resolvePath(pathContext)}`,
    // pathContext is identity-tracked like the rest of the data layer.
    // eslint-disable-next-line react-hooks/exhaustive-deps -- pathContext untracked by design: its {} default is a new object every render (see the comment above)
    [collection],
  );
  const [panelCollapsed, setPanelCollapsed] = useLocalStorage<boolean>({
    key: panelStorageKey,
    defaultValue:
      typeof actionsPanel === 'object' ? (actionsPanel.defaultCollapsed ?? false) : false,
  });
  const panelWidth = typeof actionsPanel === 'object' ? actionsPanel.width : undefined;

  const visibleKeys = useMemo(() => new Set(visibleKeysArr), [visibleKeysArr]);

  const router = useRouter();
  const [selected, setSelected] = useState<Set<string>>(new Set());
  // Forces the row query to re-execute (the Pipelines path is one-shot — see
  // `pipeline` below). Three writers: a completed `refreshOnComplete` action,
  // from either the bar or the side panel, and the update-monitor's "Atualizar"
  // button — which now only exists on the frozen transport, where re-executing
  // is the whole point. The two action ones are load-bearing regardless: a
  // delete has to make the one-shot pipeline read again.
  const [refreshKey, setRefreshKey] = useState(0);
  // The copy action needs row selection; enabling copy implies `selectable`.
  const selectionEnabled = selectable || !!copyHref;

  // Synthetic filter fields for the virtual columns that declare a `filter`.
  // They carry no Zod descriptor, so build the minimal shape the ColumnFilter
  // UI + the URL value-coercion read (kind drives the input and the number/date
  // coercion). Custom (renderFilter / subcollection-lookup) filters default to
  // string coercion — fine for ref paths and the `"<subfield>:<term>"` NF value.
  const virtualFilterFields = useMemo<FilterableField[]>(
    () =>
      virtualColumns
        .filter((v) => v.filter)
        .map((v) => {
          const f = v.filter!;
          return {
            key: f.field,
            kind: f.kind ?? 'string',
            label: f.label ?? v.label,
            enumValues: f.options,
            dateUnit: f.dateUnit,
          };
        }),
    [virtualColumns],
  );
  const filterableFields = useMemo<FilterableField[]>(
    () => [
      ...descriptors.map((d) => ({ ...d, smart: fieldOverrides[d.key]?.textFilter?.smart })),
      ...virtualFilterFields,
      ...[...rankedFilters, ...presetFilters].map((p) => ({
        key: p.key,
        kind: 'string' as const,
        label: p.label,
        preset: true,
      })),
    ],
    [descriptors, virtualFilterFields, presetFilters, fieldOverrides, rankedFilters],
  );

  // Every field a sort may name — what a `?sort=` arriving in the URL (or the
  // remembered one) is checked against before it reaches the query's
  // `orderBy`. It must list every way this component can itself produce a
  // sort, or a link it wrote would stop reopening:
  //  - a schema column's header (`toggleSort(d.key)`), for EVERY descriptor —
  //    the column picker can show any of them, whatever is visible now;
  //  - a virtual column's `sortField` (often a nested path the schema
  //    descriptors do not list, e.g. `freteInicial.estado`);
  //  - the `orderBy` prop, which seeds the sort state and so is written to the
  //    URL from the first render;
  //  - `meta.defaultQuery.orderBy`, the declared (and indexed) order.
  // Adding a new source of sort fields means adding it here.
  const sortFields = useMemo<ReadonlySet<string>>(
    () =>
      new Set<string>([
        ...descriptors.map((d) => d.key),
        ...virtualColumns.flatMap((v) => (v.sortField ? [v.sortField] : [])),
        ...(orderBy ? [orderBy.field] : []),
        ...(defaultQuery?.orderBy ?? []).map((o) => o.field),
      ]),
    [descriptors, virtualColumns, orderBy, defaultQuery],
  );

  // URL-synced per-column filters + sort + search term (hydrated from the query
  // string, mirrored back via history.replaceState), plus the per-screen
  // sessionStorage memory that reopens this list where it was last left.
  // `orderBy` is the initial-sort fallback when the URL carries none.
  const {
    filters,
    setFilters,
    filtersSerial,
    sort,
    setSort,
    search: searchTerm,
    setSearch,
    clearAll,
    pages,
    setPages,
    resetListState,
    hasOwnState,
    restored,
    rememberScroll,
  } = useTableUrlState(filterableFields, orderBy, {
    collectionPath: collection.resolvePath(pathContext),
    // Only claim `?q=` when this component actually renders the search box;
    // otherwise the param belongs to the page and must survive our URL sync.
    ownsSearch: !!searchConfig,
    sortFields,
  });

  // "Carregar mais": grows the query limit by `resolvedPageSize` per click.
  // Each bump re-reads the whole window (the one-shot pipeline has no cursor) —
  // fine for admin lists; true cursor pagination is deliberately deferred.
  //
  // The count itself is owned by `useTableUrlState`, because it belongs in the
  // URL: mirrored to `?pages=`, browser Back reopens the window the operator had
  // instead of collapsing the list to one page. That hook also applies the
  // ceilings — `MAX_PAGES` to the URL, the lower `MAX_RESTORED_PAGES` to what the
  // sticky memory offers unasked.
  const effectiveLimit = resolvedPageSize * pages;
  const { ranked, ranking, rankKeys, rankValueOf, publisherOf } = useRankings(
    rankedFilters,
    filters,
  );

  // A term whose match cannot be expressed as a filter on this collection is
  // resolved to a candidate id list first — see the `search.resolveIds` prop.
  // `undefined` ids means the resolver declined (or there is none), which is
  // what falls the term through to `toFilters` below.
  // ⚠️ `refreshKey` is passed so a refresh invalidates the RESOLUTION too, not
  // just the row query. Without it a refresh re-reads the documents named by a
  // stale id list — fresh rows, wrong set. A resolved term always puts the list
  // on the frozen transport, so both refresh routes reach here: the monitor's
  // "Atualizar" and a completed action.
  const stages = useMemo(
    () =>
      searchTerm && searchConfig?.stages && isPipelineSupported(db)
        ? searchConfig.stages(searchTerm)
        : [],
    [searchConfig, searchTerm, db],
  );
  // Pagination extends the successful stage. Filters, term and refresh restart it.
  const smartColumn =
    !searchTerm || (searchConfig?.renderControl && !stages.length)
      ? Object.keys(filters).find(
          (field) =>
            filters[field]?.smart &&
            fieldOverrides[field]?.textFilter?.smartFallbacks &&
            (isPipelineSupported(db) || filters[field]?.predicate),
        )
      : undefined;
  const columnFallbacks = smartColumn
    ? (fieldOverrides[smartColumn]?.textFilter?.smartFallbacks?.(
        String(filters[smartColumn]!.value),
      ) ?? [])
    : [];
  const key =
    stages.length || smartColumn
      ? JSON.stringify([searchTerm, filtersSerial, refreshKey, !!ranking])
      : '';
  const [progress, setProgress] = useState({ key, index: 0 });
  if (key !== progress.key) setProgress({ key, index: 0 });
  // Classic snapshots have no pipeline settlement signal. Use the inclusive
  // predicate directly there, so a missed exact lookup cannot hide a match.
  const stageIndex =
    smartColumn && !isPipelineSupported(db)
      ? columnFallbacks.length
      : key === progress.key
        ? progress.index
        : 0;
  const columnFallback = columnFallbacks[stageIndex - 1];
  const stage = stages[stageIndex];
  const searchResolve = useSearchIdResolution(
    ranked && !ranking?.ids.length ? undefined : (stage?.resolveIds ?? searchConfig?.resolveIds),
    searchTerm,
    refreshKey,
  );
  const searchIdsActive = searchResolve.ids !== undefined;
  // While a resolution is in flight we do not yet know WHICH mode the term
  // belongs to, so neither mode may run: issuing the filter search first would
  // paint rows for a term that is about to resolve to different ones.
  // A custom control can encode a relationship, with no direct field fallback.
  const resolutionFailed = !!searchResolve.error && (!!stage || !!searchConfig?.renderControl);
  const searchResolving = searchResolve.loading || resolutionFailed;

  // The page's own extra filters, widened by whatever the search term implies.
  // Kept as one value so every downstream consumer (serial, empty-list guard,
  // pipeline, classic fallback) sees the same set.
  //
  // ⚠️ A resolved term contributes NO filters. The two search modes are
  // alternatives, not conjuncts: AND-ing a nome range onto an id restriction
  // asks for rows satisfying both, which is neither mode's meaning.
  const effectiveExtraFilters = useMemo<ReadonlyArray<PipelineFieldFilter> | undefined>(() => {
    if (!searchConfig || searchTerm === '') return extraFilters;
    if (searchIdsActive || searchResolving) return extraFilters;
    const fromSearch = stage ? (stage.filters ?? []) : searchConfig.toFilters(searchTerm);
    if (fromSearch.length === 0) return extraFilters;
    return [...(extraFilters ?? []), ...fromSearch];
  }, [extraFilters, searchConfig, searchTerm, searchIdsActive, searchResolving, stage]);

  // Value renderers for filters whose stored value is not self-describing.
  // A subcollection-lookup filter packs its child field into the value as
  // `"<subfield>:<term>"`, which a chip would otherwise print raw
  // (`numeracao:1234` on the pedido NF column); a custom popover can supply
  // its own via `filter.formatValue`.
  const filterValueFormatters = useMemo(() => {
    const out: Record<string, (value: ColumnFilterValue['value']) => string> = {};
    for (const v of virtualColumns) {
      const f = v.filter;
      if (!f) continue;
      if (f.formatValue) out[f.field] = f.formatValue;
      else if (f.subcollectionLookup) {
        out[f.field] = subcollectionLookupFormatter(f.subcollectionLookup.fields);
      }
    }
    for (const preset of presetFilters) out[preset.key] = preset.formatValue;
    for (const ranking of rankedFilters) {
      out[ranking.key] = (v) => ranking.formatValue(String(v));
    }
    return out;
  }, [virtualColumns, presetFilters, rankedFilters]);

  // Everything currently narrowing the list, as chips. Labels resolve exactly
  // the way the column HEADER resolves them — a relabelled column whose chip
  // used the raw descriptor label would name a column that is not on screen.
  const activeFilterChips = useMemo(
    () =>
      buildFilterChips({
        filters:
          smartColumn && columnFallback?.smartLabel
            ? { ...filters, [smartColumn]: columnFallback }
            : filters,
        fields: filterableFields,
        labelFor: (f) => fieldOverrides[f.key]?.label ?? f.label,
        formatters: filterValueFormatters,
        search:
          searchTerm && searchConfig?.formatChip ? searchConfig.formatChip(searchTerm) : searchTerm,
      }),
    // filtersSerial stands in for the `filters` object content.
    // eslint-disable-next-line react-hooks/exhaustive-deps -- filtersSerial stands in for filters: a value key, not an identity
    [
      filtersSerial,
      filterableFields,
      fieldOverrides,
      filterValueFormatters,
      searchConfig?.formatChip,
      searchTerm,
      smartColumn,
      stageIndex,
    ],
  );

  // Apply/clear a single column filter (shared by schema + virtual columns).
  function setColumnFilter(field: string, next: ColumnFilterValue | undefined) {
    setFilters((cur) => {
      const copy = { ...cur };
      if (next === undefined) delete copy[field];
      else copy[field] = next;
      return copy;
    });
  }

  // --- Subcollection-lookup filters (e.g. pedido NF by numero/chave) ---------
  // A virtual column may resolve its filter through a sibling collection group
  // instead of a direct where(): parse the active filter's `"<subfield>:<term>"`
  // value, run a collection-group lookup, and constrain the main query to the
  // matching parent ids. Only one such filter is supported at a time (the only
  // consumer is NF); a second would need id-set intersection.
  const subLookupFields = useMemo(
    () => virtualColumns.filter((v) => v.filter?.subcollectionLookup),
    [virtualColumns],
  );
  const subLookupKeys = useMemo(
    () => new Set(subLookupFields.map((v) => v.filter!.field)),
    [subLookupFields],
  );
  const subLookupSpec = useMemo<SubcollectionLookupSpec | null>(() => {
    for (const v of subLookupFields) {
      const f = v.filter!;
      const active = filters[f.field];
      if (!active) continue;
      const raw = String(active.value ?? '');
      const sep = raw.indexOf(':');
      const subfield = sep >= 0 ? raw.slice(0, sep) : '';
      const term = sep >= 0 ? raw.slice(sep + 1) : raw;
      if (!subfield || term === '') continue;
      const spec = f.subcollectionLookup!.fields.find((x) => x.value === subfield);
      if (!spec) continue;
      // A numeric child field (e.g. nfev4.numeracao) must parse cleanly — skip
      // the lookup on a non-numeric term rather than push NaN into the query.
      const value = spec.numeric ? Number(term) : term;
      if (spec.numeric && !Number.isFinite(value as number)) continue;
      return {
        subcollection: f.subcollectionLookup!.subcollection,
        match: [{ field: subfield, value }],
      };
    }
    return null;
    // filtersSerial stands in for `filters`.
    // eslint-disable-next-line react-hooks/exhaustive-deps -- filtersSerial stands in for filters: a value key, not an identity
  }, [subLookupFields, filtersSerial]);

  const subLookup = useSubcollectionIdLookup(db, subLookupSpec);
  const lookupActive = subLookupSpec !== null;

  // TWO independent id restrictions can now be active at once: a
  // subcollection-lookup filter (the pedido NF column) and an async search
  // term (`search.resolveIds`). Both mean "the row must be one of these", so
  // the only correct combination is the INTERSECTION — a union would widen
  // each past what its own control asked for, and honouring just one would
  // silently drop the other's restriction while its chip still claims to apply.
  const combinedIds = useMemo<string[] | undefined>(() => {
    // undefined removes the id restriction. Pending and failed lookups must
    // keep it, even when a separate text search already supplied ids.
    const fromLookup = lookupActive ? (subLookup.ids ?? []) : undefined;
    const fromSearch = searchResolve.ids;
    if (fromLookup && fromSearch) {
      const keep = new Set(fromSearch);
      return fromLookup.filter((id) => keep.has(id));
    }
    if (fromLookup) return [...fromLookup];
    return fromSearch ? [...fromSearch] : undefined;
  }, [lookupActive, subLookup.ids, searchResolve.ids]);

  const lookupLoading =
    (lookupActive && subLookup.loading) || searchResolve.loading || (ranked && !ranking);
  // No eligible ids yet (or no matches) → don't query the whole collection.
  const lookupEmpty = (combinedIds !== undefined && combinedIds.length === 0) || resolutionFailed;
  const idIn = combinedIds;
  // Is the row set restricted to a resolved id list at all — from EITHER
  // source, and including while one is still resolving? Only the pipeline can
  // honour `idIn`, so the classic fallback keys on this to render nothing
  // rather than the whole collection. ⚠️ `lookupActive` alone is not this
  // question: it covers the subcollection filter only, and a search resolution
  // that fell back would silently paint the entire catalog under a term that
  // matched one produto.
  const idRestrictionActive = ranked || lookupActive || searchIdsActive || searchResolving;
  // JSON (not join) so an id containing the separator can't collide and strand
  // the pipeline memo on a stale value.
  const idInSerial = idIn ? JSON.stringify(idIn) : '';

  // Filters pushed to the server / applied client-side, EXCLUDING the
  // subcollection-lookup keys (which are resolved via `idIn`, not a where()).
  const serverFilters = useMemo<Record<string, ColumnFilterValue>>(() => {
    const presetKeys = new Set(presetFilters.map((p) => p.key));
    const active = Object.fromEntries(
      Object.entries(filters).filter(
        ([k]) => !rankKeys.includes(k) && !subLookupKeys.has(k) && !presetKeys.has(k),
      ),
    );
    if (smartColumn && columnFallback) active[smartColumn] = columnFallback;
    return active;
    // eslint-disable-next-line react-hooks/exhaustive-deps -- fallbacks derive from filtersSerial
  }, [filtersSerial, subLookupKeys, presetFilters, smartColumn, stageIndex, rankKeys]);
  const resolvedPresets = useMemo(
    () => resolvePresetFilters(presetFilters, filters),
    // eslint-disable-next-line react-hooks/exhaustive-deps -- serialized filter values
    [presetFilters, filtersSerial],
  );
  // A compound column replaces its scalar filter on both Firestore paths.
  // In particular, rechecking the scalar locally would drop shipping matches.
  const predicates: QueryPredicate[] = [basePredicate, resolvedPresets.predicate].filter(
    (p) => p !== undefined,
  );
  const scalarFilters: Record<string, ColumnFilterValue> = {};
  for (const [field, filter] of Object.entries(serverFilters)) {
    if (filter.predicate) predicates.push(filter.predicate);
    else scalarFilters[field] = filter;
  }
  const predicate = predicates.length > 1 ? { and: predicates } : predicates[0];
  const presetSerial = JSON.stringify([resolvedPresets, predicate]);
  const serverFiltersSerial = useMemo(
    () =>
      JSON.stringify(
        Object.keys(serverFilters)
          .sort()
          .map((k) => [k, serverFilters[k]]),
      ),
    [serverFilters],
  );

  // Stable serial for `queryParams` so the base-filter memo rebuilds only when
  // a bound value actually changes (callers needn't memoize the object).
  const queryParamsSerial = useMemo(() => JSON.stringify(queryParams ?? null), [queryParams]);

  // Base equality filters from `meta.defaultQuery.where`. Always applied,
  // independent of user column filters — silently dropping them (e.g. listing
  // variation children on a catalog screen) would be a data bug. `param`
  // entries are bound from `queryParams`; a missing binding throws.
  const baseFilters = useMemo<PipelineFieldFilter[]>(() => {
    const where = defaultQuery?.where;
    if (!where || where.length === 0) return [];
    return where.map((w) => {
      if ('param' in w) {
        if (!queryParams || !(w.field in queryParams)) {
          throw new Error(
            `TableView: meta.defaultQuery declares param "${w.field}" but no ` +
              `queryParams value was provided. Pass queryParams={{ ${w.field}: … }}.`,
          );
        }
        return { field: w.field, op: 'eq' as const, value: queryParams[w.field] ?? null };
      }
      return { field: w.field, op: 'eq' as const, value: w.value };
    });
    // queryParamsSerial stands in for queryParams; defaultQuery is identity-
    // tracked like meta itself.
    // eslint-disable-next-line react-hooks/exhaustive-deps -- queryParamsSerial stands in for queryParams: a value key, not an identity
  }, [defaultQuery, queryParamsSerial]);
  const baseFiltersSerial = useMemo(() => JSON.stringify(baseFilters), [baseFilters]);

  // Page-owned extra filters (see the prop jsdoc). Serialized for memo deps
  // so callers needn't memoize the array. An `array-contains-any` entry whose
  // candidate list resolved to nothing means "no rows" — short-circuit instead
  // of querying, mirroring `lookupEmpty`. Scoped to that op on purpose: an
  // empty array on any other op is a programmer error that must reach the
  // `buildPipeline` guard (or the fallback guard below) and throw, not render
  // an empty table. Under `queryOverride` the extras (and the short-circuit)
  // don't apply: that query is caller-owned.
  const extraFiltersSerial = useMemo(
    () => JSON.stringify(effectiveExtraFilters ?? null),
    [effectiveExtraFilters],
  );
  // Same rule for a USER column filter carrying a candidate list (a virtual
  // column's `renderFilter` can emit `array-contains-any`). Its UI is expected
  // to emit `undefined` rather than `[]` — dropping the filter is what "nothing
  // selected" means — so this is the backstop for the one that doesn't: an
  // empty list reaches `buildPipeline` as a THROW, which blanks the screen with
  // an uncaught error instead of rendering zero rows.
  const columnPipelineFilters = Object.entries(scalarFilters).flatMap(
    ([field, filter]) =>
      fieldOverrides[field]?.tableFilter?.toFilters(filter) ?? expandColumnFilter(field, filter),
  );
  const columnPipelineFiltersSerial = JSON.stringify(columnPipelineFilters);
  const columnFilterEmpty = columnPipelineFilters.some(
    (f) => f.op === 'array-contains-any' && Array.isArray(f.value) && f.value.length === 0,
  );
  const extraEmpty =
    columnFilterEmpty ||
    (!queryOverride &&
      (effectiveExtraFilters ?? []).some(
        (f) => f.op === 'array-contains-any' && Array.isArray(f.value) && f.value.length === 0,
      ));

  // Sort actually issued to Firestore: an explicit user/prop sort wins;
  // otherwise the declared default `orderBy` (full array — supports multi-key
  // defaults and matches the declared composite index).
  // The built-in search box forces its own order for the same reason the prop
  // exists: a prefix RANGE has to be the first `orderBy` or the query is
  // invalid on the classic path and silently stops matching its composite
  // index on the Pipelines path. The explicit prop still outranks it — a page
  // that states its order means it.
  // ⚠️ A term resolved to ids contributes no order either: its forced sort
  // exists to make the RANGE `toFilters` builds index-seekable, and that range
  // is not being issued. Forcing `nome asc` anyway would re-sort the id hits by
  // a rule nothing on screen is applying.
  const searchForcedOrderBy =
    searchConfig && searchTerm !== '' && !searchIdsActive && !searchResolving
      ? stage
        ? stage.orderBy
        : searchConfig.toForcedOrderBy?.(searchTerm)
      : undefined;
  /**
   * A `between` filter makes its field an INEQUALITY, and Firestore requires an
   * inequality field to lead the `orderBy`. Sorting by anything else silently
   * stops matching the composite index — no error on Enterprise, just a scan
   * billed by data read. So an active range takes the sort, exactly as the
   * legacy app did for its despacho range (`pedidoTableView.dart:210,218`).
   *
   * ⚠️ Only the FIRST range wins. A second inequality is a post-filter that,
   * per Firestore's own docs, "does not reduce the number of index entries
   * scanned" (root CLAUDE.md, #785) — so a second range cannot be served by
   * leading the sort with it, and pretending otherwise would just move the scan.
   * The UI should keep one range active; this makes the query honest either way.
   *
   * ⚠️ `between` ONLY — never widen this to the other UI-only op. `isNull`
   * expands to an `eq`, which is an EQUALITY: forcing it to lead the `orderBy`
   * would break the very composite-index match it already rides
   * (`(ehSaida, <field>, timestamp)`) and turn a served query into a scan.
   */
  const rangeFilterField = useMemo(
    () => Object.entries(serverFilters).find(([, v]) => v.op === 'between')?.[0],
    // eslint-disable-next-line react-hooks/exhaustive-deps -- serverFiltersSerial stands in for serverFilters: a value key, not an identity
    [serverFiltersSerial],
  );
  const rangeForcedOrderBy = rangeFilterField
    ? {
        field: rangeFilterField,
        // The range field must LEAD the orderBy; its direction is free, and both
        // are index-legal. So a header click on that column still flips it —
        // otherwise the one sort that IS legal here would be the one the
        // operator could not reach, and the arrow would sit on a control that
        // does nothing.
        direction:
          sort?.field === rangeFilterField
            ? sort.direction
            : rangeFilterField === smartColumn && !serverFilters[rangeFilterField]?.predicate
              ? ('asc' as const)
              : ('desc' as const),
      }
    : undefined;
  /**
   * ⚠️ Search outranks a column range, and the order of these three is the whole
   * point.
   *
   * `/produtos`' search emits a `nome` PREFIX RANGE and forces `nome asc` to
   * keep it leading — its docstring says that leaving another sort in place
   * "silently stop[s] using `produtos(paiId, nome)`, turning the seek this
   * search exists to be into the full scan". A column range on any datetime
   * column (`ultimaModificacao` is one, and is a declared produtos column) is
   * therefore the SECOND inequality, and the second one is a post-filter either
   * way — so the lead belongs to the search, which has an index built for it.
   *
   * Ranked the other way round, typing in the search box while a date range was
   * open silently demoted the search's own range to a post-filter and scanned.
   */
  const resolvedForcedOrderBy =
    resolvedPresets.orderBy ?? forcedOrderBy ?? searchForcedOrderBy ?? rangeForcedOrderBy;
  const forcedSort: SortState | undefined = resolvedForcedOrderBy
    ? {
        field: resolvedForcedOrderBy.field,
        direction: resolvedForcedOrderBy.direction ?? 'asc',
      }
    : undefined;
  // Keyed on the primitives, never the objects: `forcedSort` is rebuilt every
  // render, and this memo feeds both query memos, so an object dependency would
  // re-run the query on every render.
  const forcedSortField = forcedSort?.field;
  const forcedSortDirection = forcedSort?.direction;
  const sortField = sort?.field;
  const sortDirection = sort?.direction;
  const effectiveOrderBy = useMemo<PipelineOrderSpec[] | undefined>(() => {
    // `forcedOrderBy` outranks the user sort on purpose — see its prop doc.
    if (forcedSortField !== undefined && forcedSortDirection !== undefined) {
      return [{ field: forcedSortField, direction: forcedSortDirection }];
    }
    if (sortField !== undefined && sortDirection !== undefined) {
      return [{ field: sortField, direction: sortDirection }];
    }
    if (defaultQuery?.orderBy?.length) {
      return defaultQuery.orderBy.map((o) => ({ field: o.field, direction: o.direction }));
    }
    return undefined;
  }, [forcedSortField, forcedSortDirection, sortField, sortDirection, defaultQuery]);
  // Column the header arrow points at. Mirrors what was actually issued, so a
  // forced sort is visible to the user rather than silently disagreeing with
  // the arrow.
  const displaySort: SortState | undefined = ranked
    ? undefined
    : (forcedSort ??
      sort ??
      (defaultQuery?.orderBy?.[0]
        ? { field: defaultQuery.orderBy[0].field, direction: defaultQuery.orderBy[0].direction }
        : undefined));

  // --- Transport: live stream vs static snapshot ---------------------------
  // Live query shapes must be covered by deriveLiveIndexes.
  const orderBySerial = useMemo(() => JSON.stringify(effectiveOrderBy ?? []), [effectiveOrderBy]);
  const declaredOrderBySerial = useMemo(
    () =>
      JSON.stringify(
        (defaultQuery?.orderBy ?? []).map((o) => ({ field: o.field, direction: o.direction })),
      ),
    [defaultQuery],
  );
  const columnFilterCount =
    Object.keys(serverFilters).length + presetFilters.filter((p) => filters[p.key]).length;
  const extraFilterCount = (effectiveExtraFilters?.length ?? 0) + (basePredicate ? 1 : 0);
  const candidate = columnPipelineFilters.length === 1 ? columnPipelineFilters[0] : undefined;
  const indexedEquality =
    candidate?.op === 'eq' &&
    typeof candidate.value === 'string' &&
    candidate.value.length > 0 &&
    serverFilters[candidate.field]?.op === 'eq' &&
    defaultQuery?.liveEqualityFields?.includes(candidate.field)
      ? candidate
      : undefined;
  const hasIndexedEquality = !!indexedEquality;
  const listMode = useMemo(
    () =>
      resolveListMode({
        hasQueryOverride: !!queryOverride,
        hasDeclaredQuery: !!defaultQuery,
        columnFilterCount,
        hasIndexedEquality,
        extraFilterCount,
        searchTerm,
        idRestrictionActive,
        orderBySerial,
        declaredOrderBySerial,
      }),
    [
      queryOverride,
      defaultQuery,
      columnFilterCount,
      hasIndexedEquality,
      extraFilterCount,
      searchTerm,
      idRestrictionActive,
      orderBySerial,
      declaredOrderBySerial,
    ],
  );

  // Pipeline projection (`select`). Project the visible schema columns to cut
  // payload; `buildPipeline` re-appends the doc id. Visible virtual columns
  // can read arbitrary fields from `row.data`, so a visible virtual WITHOUT a
  // `dependsOn` declaration disables projection (full-doc read); otherwise we
  // widen the projection by every declared dependsOn. `undefined` = no select.
  const selectFields = useMemo<string[] | undefined>(() => {
    const schemaKeys = [...visibleKeys].filter((k) => descriptors.some((d) => d.key === k));
    const visibleVirtuals = virtualColumns.filter((v) => visibleKeys.has(v.key));
    // An action's eligibility predicate reads `row.data` too, so its inputs
    // must survive the projection. Same contract and same escape hatch as a
    // virtual column's `dependsOn`: an UNDECLARED predicate forces a
    // full-document read, because the alternative is a predicate silently
    // running against fields that arrive `undefined` and refusing every row
    // behind a plausible tooltip.
    const eligibilityActions = actions.filter((a) => a.rowIneligibleReason);
    if (eligibilityActions.some((a) => a.rowEligibilityFields === undefined)) return undefined;
    if (visibleVirtuals.some((v) => v.dependsOn === undefined)) return undefined;
    const union = new Set(schemaKeys);
    for (const v of visibleVirtuals) for (const f of v.dependsOn ?? []) union.add(f);
    for (const a of eligibilityActions) for (const f of a.rowEligibilityFields ?? []) union.add(f);
    for (const f of singleRowDetails?.dependsOn ?? []) union.add(f);
    return [...union];
  }, [visibleKeys, descriptors, virtualColumns, actions, singleRowDetails]);
  const selectFieldsSerial = useMemo(
    () => (selectFields ? selectFields.join('|') : '*'),
    [selectFields],
  );

  // Clicking a header cycles that column's sort. Flip relative to the
  // *displayed* sort (`displaySort`, which includes the meta default), not the
  // raw `sort` state — otherwise the first click on a column shown ascending
  // by the meta default would re-set ascending (a visual no-op) instead of
  // going to descending. A different column starts ascending.
  // While a forced sort is active the headers are not interactive — see
  // `toggleSort`. Say so rather than leaving a pointer cursor on a dead control.
  const FORCED_SORT_TITLE = ranked
    ? 'Ordenação fixada pelo filtro de classificação'
    : 'Ordenação fixada pela busca ativa';
  const sortable = !forcedSort && !ranked;

  function toggleSort(fieldKey: string) {
    // A forced sort outranks the user's, so recording their click would do
    // nothing NOW and then silently re-sort the list the moment the forced sort
    // clears — a delayed jump with no visible cause, which reads worse than the
    // click being inert. Ignore it while forced; the header renders as
    // non-interactive so it should not be reachable anyway.
    if (!sortable) return;
    const current = displaySort?.field === fieldKey ? displaySort.direction : undefined;
    const next: SortState = {
      field: fieldKey,
      direction: current === 'asc' ? 'desc' : 'asc',
    };
    // Sorting off the declared order leaves the streaming path
    // (`resolveListMode`). A toast used to announce that; the "Resultado fixo"
    // badge in the toolbar states it standing, and the reset control beside it
    // is now how you undo it — a notification on top of both is noise.
    setSort(next);
  }

  // --- Data source selection ----------------------------------------------
  // Always use the classic Query path when an override is supplied. Otherwise,
  // try Pipelines first; fall back to buildQuery when unsupported by the SDK.
  const pipeline: Pipeline | null = useMemo(() => {
    if (ranked) return null;
    if (resolvedPresets.error) return null;
    // fallbackQuery streams the default shape or a declared indexed equality.
    if (listMode.mode === 'live') return null;
    if (queryOverride) return null;
    if (!isPipelineSupported(db)) return null;
    // A subcollection-lookup filter is active but still resolving, or it
    // resolved to zero parent ids — either way don't query the collection.
    if (lookupLoading || lookupEmpty) return null;
    // An extraFilters entry carries an empty candidate list → no rows; don't
    // query at all (buildPipeline would throw on the empty list).
    if (extraEmpty) return null;
    try {
      return buildPipeline(db, {
        ...(stage?.search && { search: stage.search }),
        ...(stage?.textSearch && { textSearch: stage.textSearch }),
        predicate,
        collection: collection.resolvePath(pathContext),
        // Base equality filters (from meta.defaultQuery), the page-owned
        // extraFilters, AND the user's per-column filters (minus
        // subcollection-lookup keys, applied via `idIn`). Base first so it
        // reads like the declared query.
        filters: [
          ...baseFilters,
          ...(effectiveExtraFilters ?? []),
          // `flatMap`, not `map`: a `between` filter is ONE piece of UI state
          // that expands to TWO predicates (`expandColumnFilter`). The query
          // builder never learns about the UI op.
          ...columnPipelineFilters,
        ],
        // Constrain to the parent ids a subcollection lookup resolved (NF
        // by numero/chave). Undefined when no such filter is active.
        idIn,
        // Project the visible schema columns (+ any virtual-column
        // `dependsOn`) to cut data transfer; `undefined` reads the full doc.
        // See `selectFields` above. `buildPipeline` re-appends the document-id
        // projection so row identity survives `.select()` (PIPELINE_ID_FIELD).
        select: selectFields,
        orderBy: effectiveOrderBy,
        limit: effectiveLimit,
      });
    } catch (err) {
      // Only the documented "SDK lacks pipeline()" signal falls back to
      // buildQuery; anything else (bad field path, SDK bug) must surface.
      if (err instanceof PipelineUnsupportedError) return null;
      throw err;
    }
    // `pathContext` is intentionally not stringified; consumers should keep
    // the object stable across renders (matches the rest of the data layer).
    // eslint-disable-next-line react-hooks/exhaustive-deps -- keyed on value serials (filters, idIn, selectFields) and pathContext is untracked: an identity dep here re-executes a billed pipeline on every render
  }, [
    ranked,
    db,
    collection,
    queryOverride,
    effectiveLimit,
    effectiveOrderBy,
    baseFiltersSerial,
    extraFiltersSerial,
    extraEmpty,
    stage,
    columnPipelineFiltersSerial,
    idInSerial,
    lookupLoading,
    lookupEmpty,
    selectFieldsSerial,
    listMode,
    presetSerial,
    refreshKey,
  ]);

  const fallbackQuery: Query<z.infer<S>> | null = useMemo(() => {
    if (ranked) return null;
    if (resolvedPresets.error) return null;
    if (queryOverride && predicate)
      throw new Error('TableView presets cannot be combined with queryOverride.');
    if (lookupActive) return null; // A classic override cannot apply the resolved ids.
    if (queryOverride) return extraEmpty ? null : queryOverride;
    if (pipeline) return null;
    // An id restriction resolves via `idIn` (pipeline-only) — a subcollection
    // lookup or an async search term. On the classic fallback we can't honor
    // it, so render nothing rather than the whole list.
    if (idRestrictionActive) return null;
    // Same short-circuit as the pipeline path: an empty extra-filter
    // candidate list means "no rows" — don't build a query.
    if (extraEmpty) return null;
    const base = collection.ref(db, pathContext);
    const constraints = [];
    // Base equality filters first (same as the pipeline path) — these must
    // never be dropped. equality + orderBy is a legal classic query.
    for (const f of baseFilters) constraints.push(whereEqual(f.field, f.value));
    if (listMode.mode === 'live' && indexedEquality) {
      constraints.push(whereEqual(indexedEquality.field, indexedEquality.value));
    }
    // Page-owned extraFilters stay server-side on the classic path too. The
    // pipeline-only ops degrade: `array-contains-any` maps to the classic
    // operator, which caps the candidate list at 30 values (Firestore limit —
    // callers must truncate); `contains`/`startsWith` have no classic
    // equivalent, so extra filters using them are pipeline-only by contract.
    for (const f of effectiveExtraFilters ?? []) {
      // Mirror `buildPipeline`'s guard: only `array-contains-any` takes a
      // list. Surfacing the error beats silently querying nonsense.
      if (f.op !== 'array-contains-any' && Array.isArray(f.value)) {
        throw new Error(
          `TableView: extraFilters op "${f.op}" on "${f.field}" received an array ` +
            `value; only "array-contains-any" accepts a list.`,
        );
      }
      switch (f.op) {
        case 'eq':
          constraints.push(whereEqual(f.field, f.value));
          break;
        case 'lt':
          constraints.push(whereOp(f.field, '<', f.value));
          break;
        case 'lte':
          constraints.push(whereOp(f.field, '<=', f.value));
          break;
        case 'gt':
          constraints.push(whereOp(f.field, '>', f.value));
          break;
        case 'gte':
          constraints.push(whereOp(f.field, '>=', f.value));
          break;
        case 'array-contains':
          constraints.push(whereArrayContains(f.field, f.value));
          break;
        case 'array-contains-any':
          constraints.push(whereOp(f.field, 'array-contains-any', f.value));
          break;
        case 'contains':
        case 'literalContains':
        case 'startsWith':
        case 'endsWith':
          throw new Error(
            `TableView: extraFilters op "${f.op}" on "${f.field}" is pipeline-only ` +
              `and has no classic-query fallback.`,
          );
      }
    }
    for (const o of effectiveOrderBy ?? []) constraints.push(orderByField(o.field, o.direction));
    constraints.push(fsLimit(effectiveLimit));
    return buildQuery(base, constraints, predicate);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- keyed on value serials (base/extra filters) and pathContext is untracked: an identity dep here reopens the listener on every render
  }, [
    db,
    collection,
    queryOverride,
    pipeline,
    ranked,
    lookupActive,
    // ⚠️ `idRestrictionActive`, never `lookupActive` alone: the body reads the
    // former, and a TYPED search turns it on without touching any other dep
    // here — the memo then kept the unrestricted query, which painted the
    // whole collection on the classic path and held the streaming listener
    // open (billed) behind "Nenhum resultado" on the Pipelines one (#1704).
    idRestrictionActive,
    effectiveLimit,
    effectiveOrderBy,
    listMode,
    indexedEquality?.field,
    indexedEquality?.value,
    baseFiltersSerial,
    extraFiltersSerial,
    extraEmpty,
    presetSerial,
    refreshKey,
  ]);

  const fromPipeline = usePipelineSnapshot<z.infer<S>>(pipeline);
  const fromQuery = useSnapshot<z.infer<S>>(fallbackQuery);
  // Keep the cursor across "Carregar mais" so earlier product batches are never re-read.
  const cursor = useMemo(() => {
    if (!ranking || lookupLoading || lookupEmpty || extraEmpty || resolvedPresets.error)
      return null;
    return rankedCursor<z.infer<S>>(db, ranking.ids, {
      collection: collection.resolvePath(pathContext),
      filters: [...baseFilters, ...(effectiveExtraFilters ?? []), ...columnPipelineFilters],
      predicate,
      idIn,
      select: selectFields,
      search: stage?.search,
      textSearch: stage?.textSearch,
      // A prefix stage declares the index order for its ID lookup only.
      orderBy: stage?.filters?.length && stage.orderBy ? [stage.orderBy] : undefined,
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps -- same serialized query inputs as the pipeline above, excluding limit and order
  }, [
    ranking,
    db,
    collection,
    baseFiltersSerial,
    extraFiltersSerial,
    columnPipelineFiltersSerial,
    presetSerial,
    idInSerial,
    selectFieldsSerial,
    stage,
    lookupLoading,
    lookupEmpty,
    extraEmpty,
    refreshKey,
  ]);
  const rankedRows = useRankedRows(cursor, effectiveLimit);
  const snap = ranked ? rankedRows : pipeline ? fromPipeline : fromQuery;

  // Rows to display. The Pipeline path applies per-column filters server-side;
  // the classic fallback and `queryOverride` paths can't, so narrow them here
  // to match (base meta filters are already in the fallback query / owned by
  // the override). Everything below — selection, counts, the table body —
  // reads `rows`, not `snap.data`, so it all stays consistent with the filter.
  const primaryRows = useMemo<SnapshotRow<z.infer<S>>[] | undefined>(
    () => {
      if (resolvedPresets.error) return [];
      // A subcollection lookup that matched nothing, or an extra filter with
      // an empty candidate list → no rows (no query ran).
      if (lookupEmpty || extraEmpty) return [];
      if (ranked || pipeline || !snap.data) return snap.data;
      return applyColumnFilters(snap.data, scalarFilters, fieldOverrides);
    },
    // serverFiltersSerial stands in for the `serverFilters` object content.
    // eslint-disable-next-line react-hooks/exhaustive-deps -- serverFiltersSerial stands in for serverFilters: a value key, not an identity
    [
      pipeline,
      ranked,
      snap.data,
      serverFiltersSerial,
      fieldOverrides,
      lookupEmpty,
      extraEmpty,
      presetSerial,
    ],
  );

  const tryNextStage =
    (!ranked || !!ranking?.ids.length) &&
    (stageIndex + 1 < stages.length || stageIndex < columnFallbacks.length) &&
    !lookupLoading &&
    !extraEmpty &&
    !resolvedPresets.error &&
    !searchResolve.error &&
    !subLookup.error &&
    (lookupEmpty ||
      ((ranked ? !rankedRows.loading : pipeline && fromPipeline.settledFor === pipeline) &&
        primaryRows?.length === 0));
  if (tryNextStage) setProgress({ key, index: stageIndex + 1 });

  // The window the rows `snap` currently holds were fetched at.
  //
  // ⚠️ `pages` is READ here but must never TRIGGER this effect, which is why
  // it is deliberately absent from the dependency array. `snap.loading` lags
  // `pages` by exactly one commit: on the click render the widened pipeline has
  // been built but `usePipelineSnapshot` has not yet flipped `loading`, so an
  // effect woken by `pages` sees a settled snapshot and records the NEW count
  // against the OLD rows — after which `loadedPagesRef.current < pages` is false
  // for the whole refetch and the mechanism below is a silent no-op. Woken only
  // by the snapshot, it runs when a result actually settles, which is the thing
  // it means to record. Idempotent under the StrictMode double-invocation
  // `apps/web/next.config.ts` turns on, and read during render because the
  // comparison is a fact about the rows on screen, not about a transition.
  const loadedPagesRef = useRef<number | null>(null);

  /**
   * True while a "Carregar mais" re-read is in flight over rows that are still
   * correct — the one refetch whose previous result may stay on screen.
   *
   * This is what keeps the scroll position, and it works by removing the height
   * change rather than by restoring the offset afterwards. The WINDOW is the
   * scroller here, so swapping a 50-row table for three skeletons collapses the
   * document below the current offset and the browser clamps `scrollY` to 0 —
   * and because that clamp fires a real scroll event, the persister below then
   * writes the 0 over the remembered offset as well.
   *
   * ⚠️ Scoped to a growth, never to a refetch in general. Rows that no longer
   * match the chips above them would be actively misleading, so a filter, sort,
   * param or refresh re-read still shows skeletons: each of those either leaves
   * `pages` alone or drops it to 1 through the reset effect below, and only the
   * button ever raises it.
   */
  /**
   * True from the click that widens the window until the wider result lands.
   *
   * ⚠️ Deliberately NOT gated on `snap.loading`, which lags `pages` by the
   * one commit the effect above describes. Anything keyed on that flag is
   * ABSENT on the click render: the footer's own fullness test has already gone
   * false (the held rows no longer fill the widened limit), so a footer admitted
   * only by `growingWindow` unmounts for exactly one commit — and the two
   * commits are separated by a passive effect React schedules as its own task,
   * so the browser is free to lay out and paint a ~36px shrink in between. That
   * is the height change this whole mechanism exists to remove, and it can fire
   * a real clamp event while `showSkeleton` is still false.
   *
   * `snap.data` still gates it, so a failed read hides the footer rather than
   * leaving a button spinning forever.
   */
  // Ranked cursors tag the answer with its limit synchronously, so the last
  // page can hide the button in the very render that delivers its rows.
  const pendingGrowth = ranked
    ? rankedRows.loading && !!rankedRows.data
    : !!snap.data && loadedPagesRef.current !== null && loadedPagesRef.current < pages;

  // --- Widening: the second query that runs only when the first found nothing
  //
  // See `search.toTextQuery` for why it sits BEHIND the primary query and not in
  // front of it. Everything here is gated on the primary having ANSWERED, so on
  // the common path this block builds nothing and issues nothing.
  const textQuerySolicitada =
    searchConfig?.toTextQuery && searchTerm !== '' && !searchIdsActive && !searchResolving
      ? searchConfig.toTextQuery(searchTerm)
      : undefined;
  // ⚠️ Sanitised HERE, once, rather than trusted from the caller — the string is
  // a search DSL where `-` negates, and a raw `Porta-lápis` asks for "Porta but
  // NOT lápis" and comes back empty with no error to notice.
  const textQuery = textQuerySolicitada ? sanitizeSearchDsl(textQuerySolicitada) : undefined;

  // ⚠️ `snap.loading` AND `snap.error` both have to clear first. Widening on a
  // still-loading query would fire on every keystroke's empty first frame, and
  // widening on a FAILED one would answer a question the primary never asked —
  // an error would render as "nothing starts with this, here is what contains
  // it", quietly replacing a failure with a plausible result set.
  // ⚠️ `pendingGrowth` is what lets a "Carregar mais" click SURVIVE here. Growing
  // the window refetches the primary too, so a bare `!snap.loading` tore the
  // widening down mid-click: `widenPipeline` went null, the widened rows on
  // screen vanished, and the table emptied until the primary settled — over a
  // result the operator was reading. A growth is not a new question, so the
  // answer "the primary found nothing" still stands while it is in flight.
  const primarioVazio =
    !!pipeline &&
    !snap.error &&
    (primaryRows?.length ?? -1) === 0 &&
    (!snap.loading || pendingGrowth);

  const widenPipeline: Pipeline | null = useMemo(() => {
    if (resolvedPresets.error) return null;
    if (!primarioVazio || !textQuery) return null;
    if (lookupLoading || lookupEmpty || extraEmpty) return null;
    try {
      return buildPipeline(db, {
        collection: collection.resolvePath(pathContext),
        textSearch: { query: textQuery },
        predicate,
        // ⚠️ `extraFilters`, NOT `effectiveExtraFilters`. The latter carries the
        // search's own `toFilters` output — the very prefix range that just
        // returned nothing — and re-applying it would guarantee this query
        // returns nothing too, silently, forever.
        filters: [...baseFilters, ...(extraFilters ?? []), ...columnPipelineFilters],
        idIn,
        select: selectFields,
        orderBy: effectiveOrderBy,
        limit: effectiveLimit,
      });
    } catch (err) {
      if (err instanceof PipelineUnsupportedError) return null;
      throw err;
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- keyed on value serials (filters, idIn, selectFields) and pathContext is untracked: an identity dep here re-executes a billed pipeline on every render
  }, [
    db,
    collection,
    primarioVazio,
    presetSerial,
    textQuery,
    effectiveLimit,
    effectiveOrderBy,
    baseFiltersSerial,
    extraFiltersSerial,
    extraEmpty,
    columnPipelineFiltersSerial,
    idInSerial,
    lookupLoading,
    lookupEmpty,
    selectFieldsSerial,
    refreshKey,
  ]);

  const fromWiden = usePipelineSnapshot<z.infer<S>>(widenPipeline);
  const widenRows = widenPipeline ? fromWiden.data : undefined;
  // The banner claims the list is showing widened results, so it must be keyed
  // on rows actually arriving — not on the widening having been attempted.
  const widenAtivo = !!widenPipeline && (widenRows?.length ?? 0) > 0;

  /**
   * ⚠️ ONE value, read by BOTH the skeleton branch and the table branch below.
   *
   * It was written inline in the skeleton branch only, and the table body then
   * rendered UNDERNEATH it: while the widening is in flight the primary has
   * already answered, so `snap.loading` is false and `rows` is `[]` — the
   * skeletons and the `Nenhum resultado.` row painted at the same time, and the
   * widened rows still swapped in a beat later. That is precisely the flash the
   * skeleton was added to prevent, so the duplicated expression did not merely
   * repeat itself, it silently did nothing.
   */
  const widenLoading = !!widenPipeline && fromWiden.loading;

  /**
   * The FETCHED window of whichever query produced the rows on screen — what
   * "Carregar mais" is gauged on, far below.
   *
   * ⚠️ It cannot stay `snap.data`. A widening only exists BECAUSE the primary
   * returned nothing, so while widened rows are on screen `snap.data` is `[]`
   * and can never equal `effectiveLimit` — the button never appeared, and a
   * whole-word term matching more than one page showed its first page with no
   * affordance and no signal that anything was cut. The query side already
   * works: `widenPipeline` carries `effectiveLimit`, so a click refetches
   * deeper. Only the gauge did not know which query it was measuring.
   *
   * Still the FETCHED window and not `rows`, for the original reason: on the
   * paths that filter client-side, a full server page can shrink below the
   * limit and would wrongly hide the button.
   */
  const fetchedWindow = widenAtivo ? widenRows : snap.data;

  // ⚠️ Declared beside its ref above but EVALUATED here, after `widenLoading`
  // exists. A dependency array is read during RENDER, so leaving this where the
  // ref is declared throws `Cannot access 'widenLoading' before initialization`
  // on the first paint — the effect BODY would have been fine, which is exactly
  // what makes the mistake easy to talk yourself into.
  useEffect(() => {
    // ⚠️ `widenLoading` belongs here for the same reason the other two do, and
    // it is easy to miss: under a widening the PRIMARY settles first and
    // trivially (it returns nothing — that is why the widening exists). Without
    // this term the window would be recorded against rows the widened query has
    // not delivered yet, `pendingGrowth` would go false mid-flight, and the
    // skeletons this whole mechanism removes would come back for the widened
    // set alone.
    //
    // ⚠️⚠️ REASONED, NOT PINNED — recorded rather than dressed up. Removing this
    // term does not fail any test: the harness could not be driven into the
    // ordering it defends (primary settled, widening still in flight, a growth
    // pending), because the effect never re-ran under `rerender`, verified with
    // a temporary run-counter rather than assumed. A test was written for it and
    // DELETED once it proved unable to fail, since a green test over an
    // undefended guard is worse than an honest note. The neighbouring
    // `primarioVazio` growth term IS mutation-proven; this one is not.
    if (snap.loading || lookupLoading || widenLoading || !snap.data) return;
    loadedPagesRef.current = pages;
    // Waking this effect on `pages` is precisely the bug described above.
    // eslint-disable-next-line react-hooks/exhaustive-deps -- `pages` is read here, never a trigger
  }, [snap.loading, lookupLoading, widenLoading, snap.data]);

  /**
   * A failed WIDENING is not the table's error, and must not be rendered as one.
   *
   * The operator asked for "names starting with X". The primary query answered
   * that, successfully, with nothing — so `Nenhum resultado.` is the honest
   * result and stays. The widening is an extra they never asked for; surfacing
   * its failure turns a query that WORKED into a red alert carrying a raw
   * Firestore message.
   *
   * ⚠️ Not hypothetical, and this PR is the proof twice over. The index deploy
   * and the app deploy are separate manual steps in either order, so an app that
   * ships first meets no text index at all — and the very fault this work exists
   * to repair (`9 FAILED_PRECONDITION: Found multiple global text search
   * indexes`) would have been shown to the operator on every empty search.
   *
   * So it degrades to "no widening", the same way an empty widened result
   * already does. Reported to the console rather than swallowed, on the
   * `rowLinkColumn` precedent above: keyed on the error so a re-render does not
   * re-warn, and an effect so rendering stays pure.
   */
  useEffect(() => {
    if (!fromWiden.error) return;
    console.warn(
      `TableView: the text-search widening failed and was skipped — ` +
        `${fromWiden.error.message}. The list still shows the primary query's ` +
        `result, which succeeded.`,
    );
  }, [fromWiden.error]);

  // Everything below — selection, counts, the table body — reads `rows`, so the
  // widened set has to land HERE rather than at the render site, or a selected
  // row would not be one the actions can act on.
  const rows = widenAtivo ? widenRows : primaryRows;
  const growingWindow =
    (snap.loading || lookupLoading || widenLoading) &&
    // Rows to KEEP, not merely a defined array: `rows` is `[]` when a lookup or
    // an extra filter resolved to no candidates, and holding an empty table on
    // screen in place of the skeleton says nothing to anyone.
    !!rows &&
    rows.length > 0 &&
    pendingGrowth;

  // Skeletons only when there is nothing trustworthy to show. See above.
  const showSkeleton = (snap.loading || lookupLoading || widenLoading) && !growingWindow;
  // Mirrored for the scroll persister, which has to know whether the table is
  // on screen at the moment a scroll event arrives. Assigned during render
  // rather than from an effect on purpose: the browser clamps and fires that
  // event during the commit that removes the rows, which is BEFORE any passive
  // effect runs, so a mirror kept by `useEffect` would still be reporting the
  // previous frame exactly when it is asked.
  const skeletonRef = useRef(showSkeleton);
  skeletonRef.current = showSkeleton;

  // The fetched window came back full, so there may be more behind it.
  //
  // ⚠️ `fetchedWindow`, never `snap.data`. A widening exists BECAUSE the primary
  // returned nothing, so while widened rows are on screen `snap.data` is `[]`
  // and can never equal `effectiveLimit` — the footer vanished over every
  // widened result and a whole-word term matching more than one page showed its
  // first page with no affordance and no signal that anything was cut.
  const windowFull = ranked
    ? !!rankedRows.more
    : !!fetchedWindow && fetchedWindow.length === effectiveLimit;

  // Nothing left to offer: the window is as wide as it is allowed to get. Says
  // so out loud rather than hiding the button, because a limit the operator
  // cannot see is indistinguishable from a list that ended.
  const atPageCeiling = pages >= MAX_PAGES && windowFull && !pendingGrowth;

  // Collapse "Carregar mais" back to one page whenever the query shape changes
  // (filters, sort, base filters or bound params) — the expanded window only
  // makes sense for the result set the user was looking at.
  //
  // ⚠️ Keyed on the query SHAPE, not on "have I run before". The window is now
  // seeded from the URL (or the sticky memory) by `useTableUrlState`, so this
  // effect's mount run must not collapse it — but a "skip the first run" ref does NOT
  // survive contact with React StrictMode, which `apps/web/next.config` turns
  // on: StrictMode mounts, unmounts and remounts on the SAME fiber, so the ref
  // is already armed on the second run, `setPages(1)` fires, and the restored
  // window silently disappears in `next dev` while production behaves
  // correctly. Comparing the shape is idempotent under double-invocation —
  // the second run computes the same signature and finds nothing changed — and
  // it also says what this effect actually means: reset when the result set
  // the window described is no longer the one being queried.
  // Declared here rather than beside its own effect so the shape effect below
  // can burn it: the two halves of the restored position have to expire
  // together.
  const scrollRestoredRef = useRef(false);

  const basePredicateSerial = JSON.stringify(basePredicate);
  const pagesResetShape = useRef<string | null>(null);
  useEffect(() => {
    const shape = JSON.stringify([
      filtersSerial,
      baseFiltersSerial,
      extraFiltersSerial,
      basePredicateSerial,
      queryParamsSerial,
      sort?.field,
      sort?.direction,
      forcedSort?.field,
      forcedSort?.direction,
    ]);
    if (pagesResetShape.current === shape) return;
    const firstRun = pagesResetShape.current === null;
    pagesResetShape.current = shape;
    if (firstRun) return;
    setPages(1);
    // The remembered offset described the result set the operator LEFT, so it
    // is meaningless against a different one. Burn the latch rather than let it
    // sit armed: the search box and the chip row are interactive while the
    // first (possibly slow, restored-window-sized) query is still loading, so
    // an operator who types there would otherwise be thrown down a result set
    // they never scrolled the moment their own rows land.
    scrollRestoredRef.current = true;
    // `setPages` is a `useState` setter reached through the hook's return
    // object, so its identity is stable and listing it never re-runs this.
  }, [
    filtersSerial,
    baseFiltersSerial,
    extraFiltersSerial,
    basePredicateSerial,
    queryParamsSerial,
    sort?.field,
    sort?.direction,
    forcedSort?.field,
    forcedSort?.direction,
    setPages,
  ]);

  // Remember where the operator was scrolled to. The window is not persisted
  // here any more — it rides in the URL, and `useTableUrlState` mirrors that
  // same string into the memory.
  //
  // The WINDOW is the scroller, not any element here: this component wraps the
  // table in plain `Stack`/`Group` with no vertical overflow (the table's own
  // box scrolls HORIZONTALLY only — it has no height), and Mantine's `AppShell`
  // runs in its default `mode: "fixed"`, where `AppShell.Main` sets a
  // `min-height` and no overflow at all. Reading a container's `scrollTop`
  // would sample a constant zero.
  // Debounced on a TRAILING edge rather than coalesced per animation frame: a
  // frame-coalesced write still runs ~60 `JSON.stringify` + `setItem` pairs a
  // second for the whole gesture, and not one of them is ever read — the offset
  // is only consumed by `resolveInitialTableState` on the NEXT mount. One write
  // when the gesture settles is equivalent and two orders of magnitude cheaper.
  useEffect(() => {
    let handle = 0;
    let moved = false;
    // Where the operator actually was, as of the last real scroll event.
    let at = 0;
    const onScroll = () => {
      // ⚠️ A scroll event fired while the skeletons are up is the BROWSER
      // clamping the offset to a document that just collapsed, not the operator
      // moving — persisting it overwrites the remembered position with ~0, and
      // the one-shot restore latch is long since burned. Every gate that swaps
      // the table out does this: a filter or sort change, an "Atualizar", a
      // lookup resolution, a failed read.
      if (skeletonRef.current) return;
      moved = true;
      // ⚠️ Sampled HERE, never inside the timeout. The guard above ignores the
      // clamp EVENT, but a timer armed by a real scroll is not disarmed by it —
      // so a callback reading `window.scrollY` 150ms later would read whatever
      // a collapse landing inside that window clamped it to. Needs only a
      // gesture ending on "Atualizar" or a chip, and `lookupLoading` flipping
      // is not human-timed at all. Capturing is also simply more accurate: it
      // persists where the operator was, not where they are 150ms later.
      at = window.scrollY;
      window.clearTimeout(handle);
      handle = window.setTimeout(() => rememberScroll(at), SCROLL_PERSIST_DEBOUNCE_MS);
    };
    window.addEventListener('scroll', onScroll, { passive: true });
    return () => {
      window.removeEventListener('scroll', onScroll);
      window.clearTimeout(handle);
      // Flush what the debounce still owes — otherwise clicking a row within
      // the debounce window of the last scroll loses that scroll entirely,
      // which is exactly the gesture this feature exists to remember.
      //
      // ⚠️ Only when this mount actually saw a scroll. StrictMode mounts,
      // cleans up and remounts immediately, and an unconditional flush there
      // would persist `scrollY` 0 over the offset the restore is still on its
      // way to putting back.
      // Flushes the CAPTURED offset for the same reason, which also makes the
      // skeleton guard unnecessary here: `moved` is only ever set by a real
      // scroll, so `at` is a genuine position and is worth keeping even when
      // the table happens to be mid-refetch as the operator leaves.
      if (moved) rememberScroll(at);
    };
  }, [rememberScroll]);

  // Put it back, once, after the rows that give the page its height exist —
  // scrolling to an offset the document is not yet tall enough for silently
  // lands at the bottom instead.
  useEffect(() => {
    if (scrollRestoredRef.current) return;
    if (!restored || restored.scroll <= 0) return;
    if (!rows || rows.length === 0) return;
    scrollRestoredRef.current = true;
    const target = restored.scroll;
    window.requestAnimationFrame(() => window.scrollTo(0, target));
  }, [rows, restored]);

  // Drop selected ids that left the current row set (filter change, refresh,
  // delete in another tab) so bulk actions and the header checkbox never act
  // on ghost rows. Returns the same Set when nothing changed, so the effect
  // can't loop on Set identity.
  useEffect(() => {
    if (!rows) return;
    // eslint-disable-next-line react-hooks/set-state-in-effect -- prunes ghost ids from the selection when rows change; returns the same Set when nothing changed, so it converges
    setSelected((cur) => {
      if (cur.size === 0) return cur;
      const live = new Set(rows.map((r) => r.id));
      const next = new Set([...cur].filter((id) => live.has(id)));
      return next.size === cur.size ? cur : next;
    });
  }, [rows]);

  /**
   * Ordered list of columns to render — schema descriptors AND virtual
   * columns interleaved. Each entry is tagged with its kind so the
   * header / cell render switches cleanly without re-doing the lookup.
   *
   * Order is exactly `visibleKeysArr`: the persisted, user-reorderable
   * list of visible keys (seeded from `defaultVisibleKeys`, then edited
   * via the ColumnPicker's visibility checkboxes and reorder mode).
   * Unknown-kind descriptors, `fieldOverrides[k].hidden` descriptors and
   * keys that match neither a descriptor nor a virtual column are skipped.
   */
  const visibleColumns = useMemo(() => {
    const schemaByKey = new Map(descriptors.map((d) => [d.key, d]));
    const virtualByKey = new Map(virtualColumns.map((v) => [v.key, v]));
    const out: Array<
      | { kind: 'schema'; descriptor: FieldDescriptor }
      | { kind: 'virtual'; column: VirtualColumn<z.infer<S>> }
    > = [];
    const seen = new Set<string>();
    for (const key of visibleKeysArr) {
      if (seen.has(key)) continue;
      seen.add(key);
      const descriptor = schemaByKey.get(key);
      if (descriptor) {
        if (descriptor.kind === 'unknown') continue;
        if (fieldOverrides[key]?.hidden) continue;
        out.push({ kind: 'schema', descriptor });
        continue;
      }
      const virtual = virtualByKey.get(key);
      if (virtual) out.push({ kind: 'virtual', column: virtual });
    }
    // Backwards, so that two rankings after the same column keep their order.
    for (const { afterColumn, columns } of [...(ranking?.columns ?? [])].reverse()) {
      const index = out.findIndex(
        (col) => (col.kind === 'virtual' ? col.column.key : col.descriptor.key) === afterColumn,
      );
      out.splice(index + 1, 0, ...columns.map((column) => ({ kind: 'virtual' as const, column })));
    }
    return out;
  }, [visibleKeysArr, descriptors, virtualColumns, fieldOverrides, ranking]);

  /**
   * A `rowLinkColumn` that can never render is otherwise SILENT — the row still
   * navigates on click, the anchor just never appears, and every cause presents
   * identically as "the prop does nothing". Report the ones that are DESIGN-TIME
   * facts, i.e. inert for every row on every render, and name which one it is:
   *
   * - by configuration: no `rowHref` (nothing to link to), or `onRowClick` set
   *   (it outranks `rowHref`, so a link would navigate where the row does not);
   * - by key: matches nothing, an `unknown`-kind descriptor, or one hidden via
   *   `fields[key].hidden` (the shape /produtos uses to replace a schema column
   *   with a virtual one — naming the hidden key there renders nothing, ever).
   *
   * A key the USER merely unticked in the ColumnPicker is a legitimate runtime
   * state, not a bug, so it is deliberately not reported.
   *
   * `console.warn` rather than the `throw` used for query misconfiguration
   * above: those guard correctness of a BILLED read, where failing silently
   * widens the scan. This one degrades to exactly today's behaviour.
   */
  const rowLinkInertReason = useMemo(() => {
    if (!rowLinkColumn) return null;
    // Inert by CONFIGURATION, not by key — and these two are likelier than a
    // typo'd key, which at least has the key itself as a clue. `rowHref` and
    // `rowLinkColumn` sit adjacent in the skill's snippet, so copying one
    // without the other is the plausible slip.
    if (!rowHref) return 'rowHref is not set, so there is no target to link to';
    if (onRowClick) return 'onRowClick is set, and it outranks rowHref';
    // Inert by key.
    if (virtualColumns.some((v) => v.key === rowLinkColumn)) return null;
    const descriptor = descriptors.find((d) => d.key === rowLinkColumn);
    if (!descriptor) return 'it matches no schema field and no virtualColumns key';
    if (descriptor.kind === 'unknown') return 'that field is of unknown kind, so it never renders';
    if (fieldOverrides[rowLinkColumn]?.hidden) {
      return `fields.${rowLinkColumn}.hidden is set, so that column never renders`;
    }
    return null;
  }, [rowLinkColumn, rowHref, onRowClick, descriptors, virtualColumns, fieldOverrides]);

  // Keyed on the derived reason, not on its inputs: callers pass `fields={{…}}`
  // as an inline literal, so an effect depending on `fieldOverrides` directly
  // would re-warn on every render.
  useEffect(() => {
    if (!rowLinkInertReason) return;
    console.warn(
      `TableView: rowLinkColumn="${rowLinkColumn}" renders no row link — ` +
        `${rowLinkInertReason}. The row's own click navigation is unaffected.`,
    );
  }, [rowLinkInertReason, rowLinkColumn]);

  /**
   * Columns offered by the ColumnPicker. It MUST apply the same exclusions as
   * `visibleColumns` above: `hidden` is a design-time decision by the page, so
   * a hidden field is not a column the user may turn on, and offering its
   * checkbox anyway is a control that does nothing — it ticks, it persists, and
   * no column appears. #1264 shipped exactly that on /produtos, where the
   * picker's label search matched only the dead "Integracoes Com Produto"
   * entry and never the virtual "Canais de venda" column that replaced it.
   *
   * The label comes from the override too, so the picker names a column exactly
   * as its header does (same expression as the schema header below).
   */
  const pickerFields = useMemo(
    () => [
      ...descriptors
        .filter((d) => d.kind !== 'unknown' && !fieldOverrides[d.key]?.hidden)
        .map((d) => ({ key: d.key, label: fieldOverrides[d.key]?.label ?? d.label })),
      ...virtualColumns.map((v) => ({ key: v.key, label: v.label })),
    ],
    [descriptors, fieldOverrides, virtualColumns],
  );

  // Hiding drops the key; showing appends it to the end of the order. The
  // array doubles as the display order — see `visibleColumns` above.
  function toggleColumn(key: string) {
    setVisibleKeysArr((cur) => (cur.includes(key) ? cur.filter((k) => k !== key) : [...cur, key]));
  }

  function reorderColumns(next: string[]) {
    setVisibleKeysArr(next);
  }

  function toggleRow(id: string) {
    setSelected((cur) => {
      const next = new Set(cur);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  function toggleAll() {
    if (!rows) return;
    setSelected((cur) => (cur.size === rows.length ? new Set() : new Set(rows.map((r) => r.id))));
  }

  const selectedRows = useMemo(
    () => (rows ?? []).filter((r) => selected.has(r.id)),
    [rows, selected],
  );

  // Notify on the selected ID SET, never on `selectedRows`: that memo is
  // re-derived on every snapshot tick, so depending on it would re-fire the
  // callback for unrelated row updates. Both the rows and the callback are
  // read through a latest-ref so a consumer passing an inline arrow (the
  // normal case) doesn't turn "set state from the callback" into a loop.
  const selectionNotifyRef = useRef<{
    rows: SnapshotRow<z.infer<S>>[];
    cb: TableViewProps<S>['onSelectionChange'];
  }>({ rows: selectedRows, cb: onSelectionChange });
  useEffect(() => {
    selectionNotifyRef.current = { rows: selectedRows, cb: onSelectionChange };
  });
  useEffect(() => {
    selectionNotifyRef.current.cb?.(selectionNotifyRef.current.rows);
  }, [selected]);

  // Same shape as the selection notifier above, and for the same reason: notify
  // on the row IDENTITY set, never on the `rows` array, so a re-render that
  // produces an equal-but-new array does not re-fire the callback (a consumer
  // that batches reads would re-issue them every render).
  const rowIdsSerial = JSON.stringify((rows ?? []).map((r) => r.id));
  const rowsNotifyRef = useRef<{
    rows: SnapshotRow<z.infer<S>>[];
    cb: TableViewProps<S>['onRowsChange'];
  }>({ rows: rows ?? [], cb: onRowsChange });
  useEffect(() => {
    rowsNotifyRef.current = { rows: rows ?? [], cb: onRowsChange };
  });
  useEffect(() => {
    rowsNotifyRef.current.cb?.(rowsNotifyRef.current.rows);
  }, [rowIdsSerial]);

  /**
   * What the operator is actually looking at.
   *
   * ⚠️ Derived from the TRANSPORT that was selected (`pipeline === null` ⇒ the
   * rows come from `useSnapshot`), never from `listMode`. The two disagree on
   * `queryOverride`: the policy calls it static, but `fallbackQuery` returns the
   * caller's query and `useSnapshot` streams it — so `/clientes`' endereço search
   * is genuinely LIVE while the policy says otherwise. A badge that is wrong on
   * the one screen reaching that branch is worse than no badge.
   *
   * Declared HERE, above the update monitor, because the monitor reads it too:
   * one const, so the badge and the monitor cannot drift apart.
   */
  const transportIsLive = !ranked && pipeline === null;

  /**
   * Update-monitor field: explicit prop wins; otherwise prefer a last-modified
   * field, then the creation timestamp.
   *
   * ⚠️ `null` while the rows STREAM, which switches the monitor off entirely
   * (`useSnapshot(null)` never subscribes). The monitor exists to announce that
   * a FROZEN result set has fallen behind its collection; on the live transport
   * the rows already carry every change, so a second `limit(1)` listener could
   * only raise "desatualizada" over a list that had just updated itself.
   *
   * It reads the TRANSPORT and not `listMode.mode` for the reason above: the
   * policy calls a `queryOverride` static while `useSnapshot` streams it, so the
   * policy would keep a pointless listener on `/clientes`' endereço search AND
   * put that flag beside its "Tempo real" badge.
   */
  const resolvedMonitorField = useMemo<string | null>(() => {
    if (transportIsLive) return null;
    if (monitorField === false) return null;
    if (typeof monitorField === 'string') return monitorField;
    const keys = new Set(descriptors.map((d) => d.key));
    if (keys.has('ultimaModificacao')) return 'ultimaModificacao';
    if (keys.has('timestamp')) return 'timestamp';
    return null;
  }, [transportIsLive, monitorField, descriptors]);

  const monitor = useCollectionMonitor({
    db,
    collection,
    pathContext,
    field: resolvedMonitorField,
    // `pipeline` IS the re-read signal: `usePipelineSnapshot` executes once per
    // identity, so a new object means the rows on screen were just refetched
    // and the notice must come down with them. Non-null whenever the monitor
    // runs at all, since the two are gated on the same transport.
    rowsGeneration: cursor ?? pipeline,
  });

  // The top-right toolbar row. Every member is conditional, so without this
  // guard a screen that has none of them (picker off, nothing stale, actions
  // in the docked rail — exactly /produtos) still renders an empty flex row
  // and pays for its vertical space.
  const actionBarShown =
    !panelEnabled && (actions.length > 0 || !!newHref || !!renderNewButton || !!copyHref);
  // Reads `transportIsLive`, declared above the update monitor because that
  // monitor is gated on it too.
  const transportLabel = transportIsLive
    ? LIVE_LABEL
    : STATIC_REASON_LABEL[ranked ? 'filter' : (listMode.reason ?? 'override')];

  /**
   * Is there anything of the OPERATOR's on this list — exactly what
   * `resetListState` clears, and nothing else?
   *
   * Computed by `useTableUrlState`, not here, because it has to agree with that
   * reset about what "the operator's" means, and the sort makes that subtle:
   * the `orderBy` prop SEEDS the sort state, so a naive `sort !== undefined` is
   * true from the first render on any screen passing it, with no interaction at
   * all — offering a reset for state nobody set.
   *
   * `queryOverride`, a page's `extraFilters`, a `forcedOrderBy` and a missing
   * `meta.defaultQuery` are screen-owned in the same way. They can hold a list
   * on the static path, and nothing in this toolbar can clear them, so they too
   * must not enable a button that would then do nothing.
   */
  const hasOwnListState = hasOwnState;

  // Always shown, because it now carries the transport badge. Two lists that
  // behave differently and look identical is how #40 stayed invisible.
  const headerToolbarShown = true;

  // An id restriction that hit its cap is showing a PREFIX of the real answer.
  // Both sources compute this and neither used to render it, so the 30-row cap
  // read as a complete result set — the failure mode a silent cap always has.
  const lookupTruncated = subLookup.truncated || searchResolve.truncated;

  return (
    <Stack>
      {(title || description) && (
        <Stack gap={2}>
          {title && (typeof title === 'string' ? <Title order={2}>{title}</Title> : title)}
          {description && (
            <Text c="dimmed" size="sm">
              {description}
            </Text>
          )}
        </Stack>
      )}

      {/* Table column + optional right action panel. `minWidth: 0` lets the
          table shrink inside the nowrap flex row instead of overflowing. */}
      <Group align="flex-start" wrap="nowrap" gap="md">
        <Stack style={{ flex: 1, minWidth: 0 }}>
          {headerToolbarShown && (
            <Group justify="flex-end" wrap="nowrap" align="flex-end">
              <Group gap="xs">
                <Tooltip label={transportLabel} withinPortal multiline maw={280}>
                  <Badge
                    variant="light"
                    color={transportIsLive ? 'teal' : 'yellow'}
                    data-list-mode={transportIsLive ? 'live' : 'static'}
                    data-list-policy={listMode.mode}
                    data-list-reason={listMode.reason ?? ''}
                  >
                    {transportIsLive ? 'Tempo real' : 'Resultado fixo'}
                  </Badge>
                </Tooltip>
                {/*
                 * The way back to the declared query — and until it existed the
                 * app asked for something impossible: `STATIC_REASON_LABEL.sort`
                 * says "limpe a ordenação para voltar ao tempo real", but a sort
                 * renders no filter chip, so the chip row (and the only
                 * clear-all in it) was absent in exactly that case.
                 *
                 * ⚠️ The name must never contain "Limpar filtros". The chip
                 * row's own button carries that name, and
                 * `clientes.cadastros.e2e.spec.ts` locates it WITHOUT `exact`
                 * before asserting the count drops to zero — Playwright matches
                 * names by substring, so an always-mounted sibling containing
                 * that phrase reds a spec that never imports this file.
                 */}
                <Tooltip
                  label={
                    // Takes the POLICY, and its signature enforces that — see
                    // the note on `resetControlLabel`. The badge two lines up
                    // reads the TRANSPORT, deliberately, and the two disagree.
                    resetControlLabel(hasOwnListState, listMode.mode)
                  }
                  withinPortal
                  multiline
                  maw={260}
                >
                  {/*
                   * Mantine turns pointer events OFF on a disabled control, so a
                   * Tooltip wrapping one directly never fires — and disabled is
                   * exactly when this tooltip has something to explain.
                   */}
                  <span style={{ display: 'inline-block' }}>
                    <ActionIcon
                      variant="subtle"
                      color="gray"
                      aria-label="Limpar ordenação, filtros e busca"
                      disabled={!hasOwnListState}
                      onClick={resetListState}
                    >
                      <IconRestore size={18} />
                    </ActionIcon>
                  </span>
                </Tooltip>
                {/*
                 * ⚠️ Gated on the TRANSPORT a second time, and the redundancy is
                 * deliberate: `resolvedMonitorField` closes the LISTENER, this
                 * closes the PIXEL. Both read the one `transportIsLive` const,
                 * so there is no second copy of the rule to drift — and a
                 * rendering test can pin this one, which it could not do
                 * through the mocked hook.
                 *
                 * The invariant it buys: a stale flag can never appear beside a
                 * "Tempo real" badge, `queryOverride` included.
                 */}
                {!transportIsLive && monitor.stale && (
                  <Tooltip
                    label="Os dados desta coleção foram alterados desde que a página carregou. Clique para atualizar."
                    withinPortal
                    multiline
                    maw={260}
                  >
                    <ActionIcon
                      variant="subtle"
                      color="yellow"
                      aria-label="Página desatualizada — atualizar"
                      onClick={() => {
                        monitor.acknowledge();
                        setRefreshKey((k) => k + 1);
                      }}
                    >
                      <IconRefreshAlert size={18} />
                    </ActionIcon>
                  </Tooltip>
                )}
                {presetFilters.map(({ key, renderToolbar }) =>
                  renderToolbar ? (
                    <div key={key}>
                      {renderToolbar({
                        value: filters[key],
                        onChange: (next) => setColumnFilter(key, next),
                      })}
                    </div>
                  ) : null,
                )}
                {showColumnPicker && (
                  <ColumnPicker
                    fields={pickerFields}
                    visibleKeys={visibleKeys}
                    onToggle={toggleColumn}
                    order={visibleKeysArr}
                    onReorder={reorderColumns}
                  />
                )}
                {actionBarShown && (
                  <ActionBar
                    actions={actions}
                    selectedRows={selectedRows}
                    visibleRows={rows ?? []}
                    newHref={newHref}
                    renderNewButton={renderNewButton}
                    copyHref={copyHref}
                    actionsLayout={actionsLayout}
                    overflowThreshold={overflowThreshold}
                    onActionComplete={() => {
                      setSelected(new Set());
                      setRefreshKey((k) => k + 1);
                    }}
                  />
                )}
              </Group>
            </Group>
          )}

          {searchConfig?.renderControl
            ? searchConfig.renderControl({
                value: searchTerm,
                onChange: (term) => {
                  if (term && term === searchTerm) setRefreshKey((key) => key + 1);
                  else setSearch(term);
                },
                loading: searchResolve.loading,
              })
            : searchConfig && (
                <SearchBar
                  placeholder={searchConfig.placeholder}
                  value={searchTerm}
                  onChange={setSearch}
                />
              )}

          {rankedFilters.length > 0 && (
            <Group gap="sm" align="flex-start">
              {rankedFilters.map((ranking) => (
                <Fragment key={ranking.key}>
                  {ranking.renderControl({
                    value: rankValueOf(ranking.key),
                    onChange: (value) =>
                      setColumnFilter(
                        ranking.key,
                        value === undefined ? undefined : { op: 'eq', value },
                      ),
                    publish: publisherOf(ranking.key),
                  })}
                </Fragment>
              ))}
            </Group>
          )}
          <ActiveFilters
            chips={activeFilterChips}
            onRemove={(key) =>
              key === SEARCH_CHIP_KEY ? setSearch('') : setColumnFilter(key, undefined)
            }
            onClearAll={clearAll}
          />

          {lookupTruncated && (
            <Text c="dimmed" size="sm">
              {searchResolve.truncated && searchConfig?.truncatedMessage
                ? searchConfig.truncatedMessage
                : 'Mais resultados do que o limite da busca — apenas os primeiros foram carregados. Refine o termo.'}
            </Text>
          )}

          {/* The widening has to SAY it widened. Without this the operator reads
              rows that do not start with what they typed and concludes the
              search is broken — the results are correct, the surprise is not. */}
          {smartColumn &&
            stageIndex > 0 &&
            !serverFilters[smartColumn]?.smartLabel &&
            !showSkeleton &&
            !!rows?.length && (
              <Text c="dimmed" size="sm">
                Exibindo correspondências parciais de{' '}
                {fieldOverrides[smartColumn]?.label ?? smartColumn}.
              </Text>
            )}
          {stage?.notice && !showSkeleton && !!rows?.length && (
            <Text c="dimmed" size="sm">
              {stage.notice}
            </Text>
          )}
          {widenAtivo && (
            <Text c="dimmed" size="sm">
              Nenhum nome começa com “{searchTerm}”. Mostrando nomes que contêm essa palavra.
            </Text>
          )}

          {/* ⚠️ `fromWiden.error` is deliberately NOT here — see the effect that
              logs it. A failed optional widening must not become the error state
              of a primary query that succeeded. */}
          {resolvedPresets.error && (
            <Alert color="red" title="Filtro inválido">
              {resolvedPresets.error}
            </Alert>
          )}
          {(snap.error || subLookup.error || searchResolve.error) && (
            <Alert color="red" title="Erro ao carregar">
              {(snap.error ?? subLookup.error ?? searchResolve.error)?.message}
              {searchResolve.error && (
                <Button size="xs" variant="subtle" onClick={() => setRefreshKey((key) => key + 1)}>
                  Tentar novamente
                </Button>
              )}
            </Alert>
          )}

          {/* ⚠️ The widening counts as loading, and `showSkeleton` is where that
              lives — one value read by this branch AND the table branch below.
              Written inline in only one of them, the table body rendered
              underneath the skeletons: while the widening is in flight the
              primary has already answered, so its `loading` is false and `rows`
              is `[]`. */}
          {showSkeleton && (
            <Stack>
              <Skeleton height={36} />
              <Skeleton height={36} />
              <Skeleton height={36} />
            </Stack>
          )}

          {/* ⚠️ Beside a docked `actionsPanel` the table scrolls INSIDE its
              column and must never overflow it. A table's minimum width is the
              sum of its columns' longest UNBREAKABLE tokens — set by the data,
              not by this code — while the column is the page minus the rail
              (932px on a 1280px window beside /produtos' 300px rail). Without
              this box an outgrown table overflowed the `minWidth: 0` column
              and its LAST columns painted under the rail, which sits a layer up
              (`ActionSidePanel`'s `zIndex: 1`): one long SKU and an operator
              could no longer read "Última modificação" at all, with no
              scrollbar to reach it. A focusable, labelled region so the
              keyboard can scroll it too. Native overflow on purpose — a
              ScrollArea's overlay scrollbar would itself sit on top of the last
              row. It has no height, so it never scrolls vertically: the window
              stays the vertical scroller (see the scroll-memory effect). Pinned
              in a real browser by
              `apps/web/e2e/table-view-wide-table.emulator.e2e.spec.ts` and
              `produtos-lista.cadastros.e2e.spec.ts`. */}
          {!showSkeleton && rows && (
            <Box
              role={panelEnabled ? 'region' : undefined}
              aria-label={panelEnabled ? 'Tabela de registros' : undefined}
              tabIndex={panelEnabled ? 0 : undefined}
              style={panelEnabled ? { overflowX: 'auto' } : undefined}
            >
              <Table striped highlightOnHover>
                <Table.Thead>
                  <Table.Tr>
                    {selectionEnabled && (
                      <Table.Th style={{ width: 36 }}>
                        <Checkbox
                          aria-label="Selecionar todas as linhas"
                          checked={selected.size > 0 && selected.size === rows.length}
                          indeterminate={selected.size > 0 && selected.size < rows.length}
                          onChange={toggleAll}
                        />
                      </Table.Th>
                    )}
                    {visibleColumns.map((col) => {
                      if (col.kind === 'virtual') {
                        const vc = col.column;
                        const sf = vc.sortField;
                        const f = vc.filter;
                        return (
                          <Table.Th
                            key={vc.key}
                            style={vc.width !== undefined ? { width: vc.width } : undefined}
                          >
                            <Group gap={4} wrap="nowrap" justify="space-between">
                              <Group
                                gap={2}
                                wrap="nowrap"
                                style={
                                  sf
                                    ? {
                                        cursor: sortable ? 'pointer' : 'default',
                                        userSelect: 'none',
                                      }
                                    : undefined
                                }
                                onClick={sf ? () => toggleSort(sf) : undefined}
                                title={
                                  sf
                                    ? sortable
                                      ? 'Ordenar por esta coluna'
                                      : FORCED_SORT_TITLE
                                    : vc.tooltip
                                }
                              >
                                <span title={vc.tooltip}>{vc.label}</span>
                                {sf && (
                                  <SortIndicator
                                    active={displaySort?.field === sf}
                                    direction={displaySort?.direction}
                                  />
                                )}
                              </Group>
                              {f &&
                                (f.renderFilter ? (
                                  <FilterPopover
                                    active={filters[f.field] !== undefined}
                                    label={f.label ?? vc.label}
                                  >
                                    {() =>
                                      f.renderFilter!({
                                        value: filters[f.field],
                                        onChange: (next) => setColumnFilter(f.field, next),
                                      })
                                    }
                                  </FilterPopover>
                                ) : (
                                  <ColumnFilter
                                    descriptor={{
                                      key: f.field,
                                      kind: f.kind ?? 'string',
                                      label: f.label ?? vc.label,
                                      enumValues: f.options,
                                      dateUnit: f.dateUnit,
                                    }}
                                    value={filters[f.field]}
                                    onChange={(next) => setColumnFilter(f.field, next)}
                                  />
                                ))}
                            </Group>
                          </Table.Th>
                        );
                      }
                      const d = col.descriptor;
                      return (
                        <Table.Th key={d.key}>
                          <Group gap={4} wrap="nowrap" justify="space-between">
                            <Group
                              gap={2}
                              wrap="nowrap"
                              style={{
                                cursor: sortable ? 'pointer' : 'default',
                                userSelect: 'none',
                              }}
                              onClick={() => toggleSort(d.key)}
                              title={sortable ? 'Ordenar por esta coluna' : FORCED_SORT_TITLE}
                            >
                              <span>{fieldOverrides[d.key]?.label ?? d.label}</span>
                              <SortIndicator
                                active={displaySort?.field === d.key}
                                direction={displaySort?.direction}
                              />
                            </Group>
                            <ColumnFilter
                              descriptor={d}
                              text={
                                fieldOverrides[d.key]?.textFilter ??
                                fieldOverrides[d.key]?.tableFilter?.text
                              }
                              value={filters[d.key]}
                              onChange={(next) => setColumnFilter(d.key, next)}
                            />
                          </Group>
                        </Table.Th>
                      );
                    })}
                  </Table.Tr>
                </Table.Thead>
                <Table.Tbody>
                  {rows.length === 0 && !searchResolve.error && (
                    <Table.Tr>
                      <Table.Td
                        colSpan={visibleColumns.length + (selectionEnabled ? 1 : 0)}
                        align="center"
                      >
                        <Text c="dimmed">
                          {searchResolve.truncated
                            ? 'Nenhum resultado entre os registros carregados.'
                            : (searchTerm && searchConfig?.emptyMessage) || 'Nenhum resultado.'}
                        </Text>
                      </Table.Td>
                    </Table.Tr>
                  )}
                  {rows.map((row) => {
                    const href = rowHref ? rowHref(row.id, row.data) : undefined;
                    // `onRowClick` takes precedence over `rowHref` navigation.
                    const clickable = !!row.id && (!!onRowClick || !!href);
                    // The row link MIRRORS the row's own navigation, so it exists
                    // only where the row would navigate: `clickable` already
                    // carries the empty-id guard (an `<a href="/collection/">`
                    // would be worse than a dead row — it is keyboard-reachable
                    // and lands on a 404), and `onRowClick` outranking `rowHref`
                    // means a link there would go somewhere the row does not.
                    const linkHref = rowLinkColumn && !onRowClick && clickable ? href : undefined;
                    // `emptyValue` drives the accessible-name fallback below. Only
                    // the schema branch can supply it — a virtual column renders
                    // arbitrary nodes and TableView cannot tell "empty" from
                    // "deliberately terse", so a virtual link column names itself.
                    const wrapRowLink = (key: string, content: ReactNode, emptyValue = false) =>
                      linkHref && key === rowLinkColumn ? (
                        // `draggable={false}` is required, not cosmetic: anchors
                        // are draggable by default, so without it a drag across
                        // this cell starts a LINK drag and the text can no longer
                        // be selected at all — which would make the selection
                        // guard in `handleRowLinkClick` unreachable rather than
                        // merely redundant.
                        <Link
                          href={linkHref as Route}
                          // `prefetch={false}` is a cost decision, not a default.
                          // next/link's `prefetch` defaults to `null`, which is
                          // "auto" — it mounts an IntersectionObserver per link
                          // and fires an RSC request as each enters the viewport.
                          // A list page renders `resolvedPageSize` rows (50 by
                          // default) and grows from there, so leaving it on means
                          // ~one App Hosting request PER ROW, per page-grow, on
                          // every list screen. And it buys nothing here: apps/web
                          // is client-first, so a detail route's prefetched
                          // payload is a near-empty shell whose real data is read
                          // from Firestore on mount either way.
                          prefetch={false}
                          draggable={false}
                          // The ONLY case that may carry an `aria-label`, and it
                          // is the inverse of the usual danger. Normally a label
                          // here would REPLACE the cell's text in the row's
                          // name-from-contents computation and rename every row;
                          // when the value is empty there is no text to replace —
                          // the default renderer emitted `—`, so without this the
                          // link's entire accessible name is an em dash and every
                          // such row is indistinguishable from the next in a
                          // screen reader's links list. Nullable primaries are
                          // ordinary here: `pedido.numero` and `cliente.nome` are
                          // both `.nullable().default(null)`, and the app already
                          // falls back to the id elsewhere (as does the selection
                          // checkbox's own label just below).
                          aria-label={emptyValue ? `Abrir ${row.id}` : undefined}
                          onClick={handleRowLinkClick}
                          style={ROW_LINK_STYLE}
                        >
                          {content}
                        </Link>
                      ) : (
                        content
                      );
                    return (
                      <Table.Tr
                        key={row.id}
                        // Whole row navigates when rowHref is supplied, or invokes
                        // `onRowClick` when that's set instead. <Table> has
                        // `highlightOnHover`, so the row highlights and the cursor
                        // becomes a pointer. Empty `id` (e.g. a pipeline that used
                        // .select() and lost the ref) would generate /collection/''
                        // — skip onClick in that case.
                        //
                        // If the user has an active text selection, treat the click
                        // as a select-and-copy gesture and don't act on it.
                        onClick={
                          clickable
                            ? () => {
                                if (window.getSelection()?.toString()) return;
                                if (onRowClick) onRowClick(row.id, row.data);
                                else if (href) router.push(href);
                              }
                            : undefined
                        }
                        style={clickable ? { cursor: 'pointer' } : undefined}
                      >
                        {selectionEnabled && (
                          <Table.Td onClick={(e) => e.stopPropagation()}>
                            <Checkbox
                              aria-label={`Selecionar ${row.id}`}
                              checked={selected.has(row.id)}
                              onChange={() => toggleRow(row.id)}
                            />
                          </Table.Td>
                        )}
                        {visibleColumns.map((col) => {
                          if (col.kind === 'virtual') {
                            return (
                              <Table.Td key={col.column.key}>
                                {wrapRowLink(col.column.key, col.column.renderCell(row))}
                              </Table.Td>
                            );
                          }
                          const d = col.descriptor;
                          const override = fieldOverrides[d.key];
                          const value = (row.data as Record<string, unknown>)[d.key];
                          const content = override?.renderCell
                            ? override.renderCell(value as never, row.data)
                            : renderCell(value, d);
                          const matchLabels =
                            searchConfig?.matchLabelColumn === d.key
                              ? searchResolve.labelsById?.get(row.id)
                              : undefined;
                          // Match what the default renderer treats as empty (it
                          // emits `—` for null/undefined/''), plus the empty array
                          // — `targetsChnfe` is `.default([])` and its override
                          // renders `—` for it, so the placeholder is reached
                          // through both paths.
                          const emptyValue =
                            value === null ||
                            value === undefined ||
                            value === '' ||
                            (Array.isArray(value) && value.length === 0);
                          return (
                            <Table.Td key={d.key}>
                              {wrapRowLink(d.key, content, emptyValue)}
                              {matchLabels?.length ? (
                                <Text c="dimmed" size="xs">
                                  {matchLabels.join(' · ')}
                                </Text>
                              ) : null}
                            </Table.Td>
                          );
                        })}
                      </Table.Tr>
                    );
                  })}
                </Table.Tbody>
              </Table>
            </Box>
          )}

          {singleRowDetails &&
            !showSkeleton &&
            !pendingGrowth &&
            !snap.error &&
            !subLookup.error &&
            !searchResolve.error &&
            rows?.length === 1 && (
              <Box key={rows[0]!.id} style={{ minWidth: 0 }}>
                {singleRowDetails.render(rows[0]!)}
              </Box>
            )}

          {/* A full page implies there may be more — offer to grow the window.
              Gauge "page was full" on the *fetched* window (`fetchedWindow` —
              the widened query's rows when one is on screen, `snap.data`
              otherwise; see its docblock), not
              the post-filter `rows`: client-side column filtering (the fallback
              / queryOverride paths) can shrink `rows` below the limit even when
              the server returned a full page, which would wrongly hide the
              button and strand matches on later pages. The standard heuristic
              over-offers by one click on an exact multiple, which is harmless.
              Hidden entirely under `queryOverride`: that query is caller-owned
              and ignores `effectiveLimit`, so the button couldn't fetch more.

              ⚠️ `pendingGrowth` is its own admission ticket. During a growth
              the rows on screen are the PREVIOUS window, so their count no
              longer equals the widened `effectiveLimit` and the fullness test
              goes false — the footer would vanish mid-click and the page would
              jump under the operator's cursor, which is the shift this whole
              change exists to remove. It is `pendingGrowth` rather than
              `growingWindow` precisely because the latter waits on
              `snap.loading`, which arrives one commit too late to cover the
              click render. */}
          {!queryOverride &&
            (pendingGrowth || (!snap.loading && windowFull)) &&
            (atPageCeiling ? (
              <Text c="dimmed" size="sm" ta="center">
                Limite de carregamento atingido ({MAX_PAGES * resolvedPageSize} registros). Refine
                os filtros ou a busca para ver outros resultados.
              </Text>
            ) : (
              <Center>
                <Button
                  variant="subtle"
                  loading={pendingGrowth}
                  onClick={() => setPages((p) => Math.min(p + 1, MAX_PAGES))}
                >
                  Carregar mais
                </Button>
              </Center>
            ))}
        </Stack>

        {panelEnabled && (
          <ActionSidePanel
            actions={actions}
            selectedRows={selectedRows}
            visibleRows={rows ?? []}
            newHref={newHref}
            renderNewButton={renderNewButton}
            copyHref={copyHref}
            onActionComplete={() => {
              setSelected(new Set());
              setRefreshKey((k) => k + 1);
            }}
            collapsed={panelCollapsed}
            onToggleCollapsed={() => setPanelCollapsed((c) => !c)}
            width={panelWidth}
            extra={renderActionsPanelExtra?.({ collapsed: panelCollapsed })}
          />
        )}
      </Group>
    </Stack>
  );
}

/**
 * Sort arrow shown next to a column title. Filled up/down arrow on the active
 * column; a dimmed neutral icon on the rest to advertise that the header is
 * clickable.
 */
function SortIndicator({ active, direction }: { active: boolean; direction?: 'asc' | 'desc' }) {
  if (!active) {
    return <IconArrowsSort size={14} style={{ opacity: 0.35 }} />;
  }
  return direction === 'desc' ? <IconArrowDown size={14} /> : <IconArrowUp size={14} />;
}
