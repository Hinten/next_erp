'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Pill,
  PillsInput,
  Select,
  Stack,
  Text,
  type ComboboxData,
  type ComboboxProps,
} from '@mantine/core';
import { useDebouncedValue } from '@mantine/hooks';
import type { Firestore, WhereFilterOp } from 'firebase/firestore';
import type { ZodObject, ZodRawShape, z } from 'zod';
import {
  type CollectionHandle,
  type PipelineFieldFilter,
  PipelineUnsupportedError,
  buildPipeline,
  buildQuery,
  isPipelineSupported,
  limit as limitConstraint,
  orderByField,
  whereOp,
} from '@delfrance/data';
import { useDocSnapshot, usePipelineSnapshot, useSnapshot } from '@delfrance/data/hooks';
import { dereferenceOuterRef } from '@/lib/data/dereferenceOuterRef';
import { getFirebaseFirestore } from '@/lib/firebase/client';
import { useRecentSelections } from './useRecentSelections';

const DEFAULT_LIMIT = 15;
const SEARCH_DEBOUNCE_MS = 250;
/** Firestore prefix-range upper sentinel — sorts above any string with the prefix. */
const PREFIX_MAX = String.fromCharCode(0xffff);

export interface CollectionSelectProps<S extends ZodObject<ZodRawShape>> {
  collection: CollectionHandle<S>;
  /** Field on the referenced doc used as the visible label (e.g. `nome`). */
  labelField: string;
  /** Doc fields a typed term is matched against. Defaults to `[labelField]`. */
  searchFields?: string[];
  /**
   * An exact lookup that answers a term it recognises ALONE: neither the
   * default nor the supplementary search runs for it (ClientePicker: a valid
   * CPF/CNPJ). `match` turns the term into the lookup key, or null to search
   * normally; `run` answers once per key — one-shot, like `extraSearch` and
   * for the same reason. Must be a STABLE reference (a module-level constant).
   */
  exclusiveSearch?: {
    match: (term: string) => string | null;
    run: (
      db: Firestore,
      key: string,
      limit: number,
    ) => Promise<Array<{ id: string; data: z.infer<S> }>>;
  };
  /** Replaces both default query paths while a non-empty term is typed. */
  searchOptions?: (
    db: Firestore,
    term: string,
    options: {
      filters?: PipelineFieldFilter[];
      limit: number;
      excludeIds?: string[];
      signal: AbortSignal;
    },
  ) => Promise<{ rows: { id: string; data: z.infer<S> }[] }>;

  /** Search term shown when this picker is first mounted. */
  initialSearch?: string;
  /** RHF field path — makes the per-instance recents cache key unique. */
  fieldName: string;
  /** Current form value — DocumentReference, `{path}` object, doc-path/id string, or null. */
  value: unknown;
  /**
   * Emits a `documents/<col>/<id>` doc-path string, or null when cleared.
   * On pick, optional `meta` carries the option label and `optionHintField`
   * value so callers can resolve side-data (e.g. parent breadcrumb) without
   * racing a follow-up `getDoc` before save.
   */
  onChange: (next: unknown, meta?: { label: string; hint?: string }) => void;
  onBlur?: () => void;
  label: string;
  hint?: string;
  required?: boolean;
  disabled?: boolean;
  error?: string;
  /** Firestore query cap. Default 15. */
  limit?: number;
  /**
   * Ordering for the option list (initial AND searched), pipeline path only.
   * Defaults to `[{ field: labelField, direction: 'asc' }]`. Multi-key sorts
   * are supported (e.g. recency: `ultimaModificacao desc, timestamp desc` —
   * pipeline sorts treat a missing field as null instead of excluding the
   * doc). The non-pipeline fallback keeps the labelField-asc prefix query —
   * classic `orderBy` on a possibly-missing field would silently EXCLUDE
   * legacy docs, and pipelines are the supported path on Firestore
   * Enterprise anyway.
   */
  orderBy?: ReadonlyArray<{ field: string; direction?: 'asc' | 'desc' }>;
  /**
   * Doc field rendered as a dimmed second line under each option label
   * (e.g. `cpf_cnpj` on a cliente). Query-result options only — "Recentes"
   * entries cache just the label.
   */
  optionHintField?: string;
  /**
   * Additional exact-match search (for array fields, for example), merged by id
   * into the options. Always bounded by its caller, and must be a STABLE
   * reference (a module-level function), since it keys the effect that runs it.
   *
   * ⚠️ One-shot, not a `Query`: a live `onSnapshot` is a Listen, and on
   * Firestore Enterprise a Listen `in` / `OR` walks the whole collection
   * whatever index exists (`lib/data/lookupByValue.ts`).
   */
  extraSearch?: (db: Firestore, term: string) => Promise<Array<{ id: string; data: z.infer<S> }>>;
  /** Richer option description; receives the debounced term to identify a historical match. */
  optionDescription?: (data: z.infer<S>, term: string) => string | undefined;
  /**
   * Per-field equality/comparison filters AND-combined onto the option query
   * (e.g. exclude kits with `[{ field: 'ehKit', op: 'eq', value: false }]`).
   * Applied to BOTH query paths. NB the comparison drops docs where the field
   * is null/absent (Firestore equality semantics), and the "Recentes" group is
   * NOT filtered — callers that must hard-exclude a value should also guard on
   * select. The pipeline path supports all ops; the non-pipeline fallback
   * supports only the comparison ops (`eq`/`lt`/`lte`/`gt`/`gte`).
   */
  filters?: PipelineFieldFilter[];
  /**
   * Doc ids to hide from the option list AND the "Recentes" group (e.g. a kit's
   * own produto + its variations, which can't be its own components). Filtered
   * client-side after the query, so the visible list may show a few fewer than
   * `limit` rows.
   */
  excludeIds?: string[];
  /**
   * Passed through to the inner `<Select>`'s dropdown.
   *
   * ⚠️ The one caller that needs it is a TableView column-filter popover, and it
   * needs `{ withinPortal: false }`. Mantine portals a dropdown by default, and
   * inside a `Popover.Dropdown` that is fatal twice over: clicking an option
   * reads as a click-outside and closes the popover before the pick lands, and
   * the e2e helpers — which scope every control to
   * `getByRole('dialog', { name: 'Filtrar <label>' })` — cannot reach a listbox
   * that renders outside the dialog. `ColumnFilter.tsx`'s own inputs all set it
   * for exactly these reasons.
   *
   * ⚠️ Deliberately NOT the default. Every other caller is a form picker inside
   * a scrolling modal, where the portal is what keeps the dropdown from being
   * clipped.
   */
  comboboxProps?: ComboboxProps;
}

/** Fallback-query operator for each comparison filter op (substring ops are pipeline-only). */
const FALLBACK_FILTER_OP: Partial<Record<PipelineFieldFilter['op'], WhereFilterOp>> = {
  eq: '==',
  lt: '<',
  lte: '<=',
  gt: '>',
  gte: '>=',
};

/**
 * Convert whatever the form holds (Firestore DocumentReference, opaque
 * `{path}` object, doc-path string — possibly Flutter-ODM `documents/...`
 * prefixed — plain id string, or null) into the doc id Mantine's `<Select>`
 * consumes. Anything unrecognised becomes `null`.
 */
function valueToId(value: unknown): string | null {
  if (value == null) return null;
  if (typeof value === 'string') {
    if (value.length === 0) return null;
    const segs = value.split('/').filter(Boolean);
    return segs[segs.length - 1] ?? null;
  }
  if (typeof value !== 'object') return null;
  const v = value as { id?: unknown; path?: unknown };
  if (typeof v.id === 'string' && v.id.length > 0) return v.id;
  if (typeof v.path === 'string' && v.path.length > 0) {
    const segs = v.path.split('/');
    return segs[segs.length - 1] ?? null;
  }
  return null;
}

/** Read a string-typed field off a Firestore doc payload. */
function readLabelField(data: unknown, labelField: string): string | undefined {
  if (data == null || typeof data !== 'object') return undefined;
  const v = (data as Record<string, unknown>)[labelField];
  return typeof v === 'string' ? v : undefined;
}

/**
 * Mantine `<Select>` bound to a Firestore collection.
 *
 *  - Loads at most `limit` (default 15) docs, ordered by `labelField`.
 *  - Pipeline-backed search: a typed term is matched (case/accent-insensitive
 *    substring) against `searchFields` via the Firestore Pipeline API; falls
 *    back to a single-field prefix query when pipelines are unavailable.
 *  - Lock-after-select: once a value is set the field renders as a removable
 *    chip; clearing the chip returns it to the searchable state.
 *  - Remembers the last 5 picks per instance in localStorage (24h TTL) and
 *    surfaces them in a "Recentes" group.
 *
 * On change it emits a `documents/<col>/<id>` doc-path string; on load it
 * normalises a stored `DocumentReference` / `{path}` / id-string back to the
 * doc id (legacy reads stay tolerant).
 */
/**
 * Runs `run` once per non-null `key` and returns its answer — only while `key`
 * is still the current one, so a slow answer for an older term is never shown.
 * A rejection becomes `error`, its message.
 */
function useOneShot<T>(
  key: string | null,
  run: ((key: string) => Promise<T>) | undefined,
): { value?: T; error?: string } | undefined {
  const [answer, setAnswer] = useState<{ key: string; value?: T; error?: string }>();
  useEffect(() => {
    if (key === null || !run) return;
    let cancelled = false;
    void run(key).then(
      (value) => {
        if (!cancelled) setAnswer({ key, value });
      },
      (err: unknown) => {
        if (!cancelled) setAnswer({ key, error: err instanceof Error ? err.message : String(err) });
      },
    );
    return () => {
      cancelled = true;
    };
  }, [key, run]);
  return key !== null && answer?.key === key ? answer : undefined;
}

export function CollectionSelect<S extends ZodObject<ZodRawShape>>({
  collection,
  labelField,
  searchFields,
  searchOptions,
  initialSearch = '',
  fieldName,
  value,
  onChange,
  onBlur,
  label,
  hint,
  required,
  disabled,
  error,
  limit = DEFAULT_LIMIT,
  orderBy,
  optionHintField,
  exclusiveSearch,
  extraSearch,
  optionDescription,
  filters,
  excludeIds,
  comboboxProps,
}: CollectionSelectProps<S>) {
  const db = getFirebaseFirestore();

  const selectedId = valueToId(value);
  const locked = selectedId !== null;

  // One recents cache per (collection, field). `resolvePath({})` is safe —
  // every collection wired to this component is placeholder-free.
  const cacheKey = `delfrance:collectionselect:recents:${collection.resolvePath({})}:${fieldName}`;
  const { recents, record } = useRecentSelections(cacheKey);

  const [searchValue, setSearchValue] = useState(initialSearch);
  const trimmedSearch = searchValue.trim();
  const [debounced] = useDebouncedValue(trimmedSearch, SEARCH_DEBOUNCE_MS);
  // While locked the dropdown is closed — ignore the search term so a stale
  // value can't fire a phantom query.
  const term = locked ? '' : debounced;

  // Value-stable keys for the array props so the query memos below don't
  // rebuild (and re-query) on every render.
  const searchFieldsKey = (searchFields ?? [labelField]).join('|');
  const orderByKey = JSON.stringify(orderBy ?? [{ field: labelField, direction: 'asc' }]);
  const filtersKey = JSON.stringify(filters ?? []);
  const excludeKey = JSON.stringify(excludeIds ?? []);
  const excludeSet = useMemo(() => new Set(JSON.parse(excludeKey) as string[]), [excludeKey]);

  const custom = !!searchOptions && !locked && !!(term || trimmedSearch);
  const request = useMemo(() => {
    if (!searchOptions || !term || term !== trimmedSearch) return null;
    return (signal: AbortSignal) =>
      searchOptions(db, term, {
        filters: JSON.parse(filtersKey) as PipelineFieldFilter[],
        limit,
        excludeIds: JSON.parse(excludeKey) as string[],
        signal,
      });
  }, [searchOptions, db, term, trimmedSearch, filtersKey, limit, excludeKey]);
  const [answer, setAnswer] = useState<{
    request: typeof request;
    rows?: { id: string; data: z.infer<S> }[];
    error?: string;
  }>();
  useEffect(() => {
    if (!request) return;
    const controller = new AbortController();
    void request(controller.signal).then(
      ({ rows }) => {
        if (!controller.signal.aborted) setAnswer({ request, rows });
      },
      (err: unknown) => {
        if (!controller.signal.aborted)
          setAnswer({ request, error: err instanceof Error ? err.message : String(err) });
      },
    );
    return () => controller.abort();
  }, [request]);
  const current = custom && request && answer?.request === request ? answer : undefined;

  // A term the exclusive lookup recognises is answered by that lookup alone.
  const exclusiveKey = term && !custom && exclusiveSearch ? exclusiveSearch.match(term) : null;
  const exclusive = exclusiveKey !== null;

  // Primary source: the Firestore Pipeline API — a typed term is matched
  // (case/accent-insensitive substring) against every `searchFields` entry,
  // OR-combined. Runs fully client-side.
  const pipeline = useMemo(() => {
    if (locked || custom || exclusive) return null;
    if (!isPipelineSupported(db)) return null;
    try {
      const parsedFilters = JSON.parse(filtersKey) as PipelineFieldFilter[];
      return buildPipeline(db, {
        collection: collection.resolvePath({}),
        ...(term !== '' ? { search: { fields: searchFieldsKey.split('|'), term } } : {}),
        ...(parsedFilters.length > 0 ? { filters: parsedFilters } : {}),
        orderBy: JSON.parse(orderByKey) as Array<{ field: string; direction?: 'asc' | 'desc' }>,
        limit,
      });
    } catch (err) {
      if (err instanceof PipelineUnsupportedError) return null;
      throw err;
    }
  }, [
    db,
    collection,
    locked,
    custom,
    exclusive,
    term,
    searchFieldsKey,
    orderByKey,
    filtersKey,
    limit,
  ]);

  // Fallback when the SDK lacks the Pipeline API: a single-field Firestore
  // prefix-range query — substring / multi-field search is pipeline-only.
  const fallbackQuery = useMemo(() => {
    if (pipeline || locked || custom || exclusive) return null;
    const constraints = [orderByField(labelField, 'asc')];
    for (const f of JSON.parse(filtersKey) as PipelineFieldFilter[]) {
      const op = FALLBACK_FILTER_OP[f.op];
      if (op) constraints.push(whereOp(f.field, op, f.value));
    }
    if (term !== '') {
      constraints.push(whereOp(labelField, '>=', term));
      constraints.push(whereOp(labelField, '<=', `${term}${PREFIX_MAX}`));
    }
    constraints.push(limitConstraint(limit));
    return buildQuery(collection.ref(db, {}), constraints);
  }, [db, collection, pipeline, exclusive, locked, custom, labelField, term, filtersKey, limit]);

  // Pipelines are one-shot — each debounced term re-executes; the fallback
  // path stays real-time. Both hooks run every render (Rules of Hooks); only
  // the active one receives a non-null argument.
  const fromPipeline = usePipelineSnapshot<z.infer<S>>(pipeline);
  const fromQuery = useSnapshot<z.infer<S>>(fallbackQuery);
  // The supplementary and exclusive searches are one-shot too: each runs once
  // per debounced term, and an answer that arrives for an older term is never
  // shown.
  const runExtra = useMemo(
    () => (extraSearch ? (key: string) => extraSearch(db, key) : undefined),
    [db, extraSearch],
  );
  const extraKey = runExtra && term && !locked && !exclusive ? term : null;
  const extra = useOneShot(extraKey, runExtra);
  const runExclusive = useMemo(
    () => (exclusiveSearch ? (key: string) => exclusiveSearch.run(db, key, limit) : undefined),
    [db, exclusiveSearch, limit],
  );
  const exact = useOneShot(exclusiveKey, runExclusive);
  const primaryData = custom
    ? current?.rows
    : exclusive
      ? exact?.value
      : (pipeline ? fromPipeline : fromQuery).data;
  const waitingForExact = exclusive && (!exact || term !== trimmedSearch);
  const exactError = exact?.error
    ? 'Não foi possível consultar os registros. Tente novamente.'
    : undefined;
  const listData = useMemo(() => {
    if (waitingForExact || exactError) return [];
    if (extraKey === null) return primaryData;
    const unique = new Map((primaryData ?? []).map((row) => [row.id, row]));
    for (const row of extra?.value ?? []) unique.set(row.id, row);
    return [...unique.values()];
  }, [primaryData, extraKey, extra, waitingForExact, exactError]);

  // The saved value may point to a doc outside the limited list — fetch it
  // directly so its label still renders.
  const selectedRef = useMemo(() => dereferenceOuterRef(db, value), [db, value]);
  const { data: selectedDoc } = useDocSnapshot(selectedRef);

  const selectedLabel =
    readLabelField(selectedDoc?.data, labelField) ??
    recents.find((r) => r.id === selectedId)?.label ??
    selectedId ??
    '';

  const resultItems = useMemo(
    () =>
      (listData ?? [])
        .filter((row) => !excludeSet.has(row.id))
        .map((row) => ({
          value: row.id,
          label: readLabelField(row.data, labelField) ?? row.id,
        })),
    [listData, labelField, excludeSet],
  );

  // id → hint lookup for renderOption (recents entries carry no hint).
  const optionHints = useMemo(() => {
    if (!optionHintField && !optionDescription) return null;
    const hints: Record<string, string> = {};
    for (const row of listData ?? []) {
      const hintValue = optionDescription
        ? optionDescription(row.data, term)
        : readLabelField(row.data, optionHintField!);
      if (hintValue) hints[row.id] = hintValue;
    }
    return hints;
  }, [listData, optionHintField, optionDescription, term]);

  const data: ComboboxData = useMemo(() => {
    if (term !== '' || custom) {
      return resultItems;
    }
    // "Recentes" is a localStorage cache (not query-filtered) — apply excludeIds here.
    const visibleRecents = recents.filter((r) => !excludeSet.has(r.id));
    const recentIds = new Set(visibleRecents.map((r) => r.id));
    const todos = resultItems.filter((o) => !recentIds.has(o.value));
    return [
      ...(visibleRecents.length > 0
        ? [
            {
              group: 'Recentes',
              items: visibleRecents.map((r) => ({ value: r.id, label: r.label })),
            },
          ]
        : []),
      ...(todos.length > 0 ? [{ group: 'Todos', items: todos }] : []),
    ];
  }, [term, custom, resultItems, recents, excludeSet]);

  const handleChange = useCallback(
    (id: string | null) => {
      if (!id) {
        setSearchValue('');
        onChange(null);
        return;
      }
      const picked = resultItems.find((o) => o.value === id) ?? recents.find((r) => r.id === id);
      const label = picked?.label ?? id;
      record(id, label);
      const hint = optionHints?.[id];
      onChange(`documents/${collection.resolvePath({})}/${id}`, {
        label,
        ...(hint !== undefined ? { hint } : {}),
      });
    },
    [onChange, resultItems, recents, record, collection, optionHints],
  );

  // Locked: the value renders as a removable chip inside a field-shaped
  // container — visibly "set & locked" until the user clears it.
  if (locked && selectedId) {
    return (
      <PillsInput
        label={label}
        description={hint}
        required={required}
        error={error}
        disabled={disabled}
      >
        <Pill.Group>
          <Pill
            withRemoveButton={!disabled}
            disabled={disabled}
            removeButtonProps={{ 'aria-label': 'Limpar' }}
            onRemove={() => handleChange(null)}
          >
            {selectedLabel}
          </Pill>
        </Pill.Group>
      </PillsInput>
    );
  }

  return (
    <Select
      label={label}
      description={hint}
      comboboxProps={comboboxProps}
      data={data}
      value={selectedId}
      onChange={handleChange}
      onBlur={onBlur}
      required={required}
      disabled={disabled}
      error={error ?? current?.error ?? exactError ?? extra?.error}
      searchable
      searchValue={searchValue}
      onSearchChange={setSearchValue}
      filter={({ options }) => options}
      placeholder={listData === undefined ? 'Carregando…' : undefined}
      nothingFoundMessage={
        (custom && !current) || waitingForExact
          ? 'Buscando…'
          : (current?.error ?? exactError ?? 'Nenhum registro')
      }
      renderOption={
        optionHints
          ? ({ option }) => (
              <Stack gap={0}>
                <Text size="sm">{option.label}</Text>
                {optionHints[option.value] && (
                  <Text size="xs" c="dimmed">
                    {optionHints[option.value]}
                  </Text>
                )}
              </Stack>
            )
          : undefined
      }
    />
  );
}
