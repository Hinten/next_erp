'use client';

import { useEffect, useMemo, useState, type ReactNode } from 'react';
import type { Firestore } from 'firebase/firestore';
import { documentId, execute, field } from 'firebase/firestore/pipelines';
import type { SnapshotRow } from '@delfrance/data/hooks';
import {
  buildPipeline,
  PIPELINE_ID_FIELD,
  type PipelineSpec,
} from '@delfrance/data/pipeline-queries';
import type { VirtualColumn } from '../schema/types';

export interface RankedResult<T> {
  value: string;
  ids: readonly string[];
  /** Computed cells only. Their data comes from the ranking, not the document. */
  columns: readonly VirtualColumn<T>[];
}

export interface RankedFilter<T> {
  key: string;
  label: string;
  afterColumn: string;
  formatValue: (value: string) => string;
  renderControl: (props: {
    value: string | undefined;
    onChange: (value: string | undefined) => void;
    publish: (result: RankedResult<T> | null) => void;
  }) => ReactNode;
}

/** Several rankings as one: the ids of the first, kept only where every other has them. */
interface CombinedRanking<T> {
  ids: readonly string[];
  columns: readonly { afterColumn: string; columns: RankedResult<T>['columns'] }[];
}

type Publish<T> = (result: RankedResult<T> | null) => void;

/**
 * The rankings the URL has switched on. `ranked` with a null `ranking` means at
 * least one is still loading: no row may show yet, or it would ignore a filter
 * whose chip is already on screen.
 */
export function useRankings<T>(
  definitions: readonly RankedFilter<T>[],
  filters: Readonly<Record<string, { value: unknown } | undefined>>,
) {
  const [published, setPublished] = useState<Record<string, RankedResult<T> | null>>({});
  // The cursor restarts whenever `ranking` changes identity, and a page may build
  // its definitions on every render: depend on what they say, not on the objects.
  const definitionsKey = JSON.stringify(definitions.map((d) => [d.key, d.afterColumn]));
  const spec = useMemo(() => {
    const pairs = JSON.parse(definitionsKey) as [key: string, afterColumn: string][];
    return {
      pairs,
      rankKeys: pairs.map(([key]) => key),
      // Stable, because each control publishes from an effect that depends on it.
      publishers: new Map<string, Publish<T>>(
        pairs.map(([key]) => [
          key,
          (result) => setPublished((current) => ({ ...current, [key]: result })),
        ]),
      ),
    };
  }, [definitionsKey]);
  const rankValueOf = (key: string) => {
    const value = filters[key]?.value;
    return typeof value === 'string' ? value : undefined;
  };
  const activeKey = JSON.stringify(
    spec.pairs.flatMap(([key, afterColumn]) => {
      const value = rankValueOf(key);
      return value === undefined ? [] : [[key, afterColumn, value]];
    }),
  );
  const active = JSON.parse(activeKey) as [key: string, afterColumn: string, value: string][];
  const results = active.map(([key, , value]) => {
    const result = published[key];
    return result?.value === value ? result : null;
  });
  // Only what the ACTIVE rankings say. A control whose chip was just removed
  // publishes `null`, and that must not restart the cursor of the others.
  const [inputs, setInputs] = useState({ activeKey, results });
  if (inputs.activeKey !== activeKey || results.some((r, i) => r !== inputs.results[i])) {
    setInputs({ activeKey, results });
  }
  const ranking = useMemo<CombinedRanking<T> | null>(() => {
    const active = JSON.parse(inputs.activeKey) as [key: string, afterColumn: string][];
    const ready = active.flatMap(([, afterColumn], i) => {
      const result = inputs.results[i];
      return result ? [{ afterColumn, result }] : [];
    });
    const [first, ...others] = ready;
    if (!first || ready.length < active.length) return null;
    const allowed = others.map(({ result }) => new Set(result.ids));
    return {
      ids: first.result.ids.filter((id) => allowed.every((set) => set.has(id))),
      columns: ready.map(({ afterColumn, result }) => ({ afterColumn, columns: result.columns })),
    };
  }, [inputs]);
  return {
    ranked: activeKey !== '[]',
    ranking,
    rankKeys: spec.rankKeys,
    rankValueOf,
    publisherOf: (key: string) => spec.publishers.get(key)!,
  };
}

/** A cursor over one immutable ranking and one set of catalog constraints.
 * documents() does not promise input order. Keep every batch in ranking order
 * and keep reading past missing or filtered documents until the window fills. */
export function rankedCursor<T>(db: Firestore, ranking: readonly string[], spec: PipelineSpec) {
  const allowed = spec.idIn && new Set(spec.idIn);
  let ids = allowed ? ranking.filter((id) => allowed.has(id)) : ranking;
  let offset = 0;
  const rows: SnapshotRow<T>[] = [];
  const { textSearch, orderBy, ...documentSpec } = spec;
  // For a prefix on a large ranking, seek the catalog index once instead
  // of testing every sold product for a rare (or nonexistent) name.
  const batchSize = 30;
  let seekIds = !!textSearch || (!!orderBy && ids.length > batchSize);
  return async (limit: number, cancelled: () => boolean) => {
    // The indexed search stage needs a collection source. Intersect the IDs
    // before pagination instead of limiting by name and losing top sellers.
    if (ids.length && seekIds) {
      const matches = await execute(
        buildPipeline(db, {
          collection: spec.collection,
          textSearch,
          orderBy,
          filters: spec.filters,
          predicate: spec.predicate,
        }).select(documentId(field('__name__')).as(PIPELINE_ID_FIELD)),
      );
      if (cancelled()) return;
      const hits = new Set(matches.results.map((r) => r.data()[PIPELINE_ID_FIELD]));
      ids = ids.filter((id) => hits.has(id));
      seekIds = false;
    }
    while (offset < ids.length && rows.length < limit && !cancelled()) {
      const batch = ids.slice(offset, offset + batchSize);
      const snapshot = await execute(buildPipeline(db, { ...documentSpec, idIn: batch }));
      if (cancelled()) return;
      const byId = new Map<string, SnapshotRow<T>>();
      for (const result of snapshot.results) {
        const { [PIPELINE_ID_FIELD]: projected, ...data } = result.data();
        const id = result.ref?.id ?? result.id ?? projected;
        if (typeof id !== 'string' || !batch.includes(id))
          throw new TypeError('Registro sem identificação.');
        byId.set(id, { id, path: spec.collection + '/' + id, data: data as T });
      }
      for (const id of batch) {
        const row = byId.get(id);
        if (row) rows.push(row);
      }
      offset += batch.length;
    }
    return { data: rows.slice(0, limit), more: rows.length > limit || offset < ids.length };
  };
}

export function useRankedRows<T>(cursor: ReturnType<typeof rankedCursor<T>> | null, limit: number) {
  const [settled, setSettled] = useState<{
    cursor: typeof cursor;
    limit: number;
    data?: SnapshotRow<T>[];
    more?: boolean;
    error?: Error;
  }>();
  useEffect(() => {
    if (!cursor) return;
    let cancelled = false;
    void cursor(limit, () => cancelled).then(
      (page) => {
        if (!cancelled && page) setSettled({ cursor, limit, ...page });
      },
      (error: Error) => {
        if (!cancelled) setSettled({ cursor, limit, error });
      },
    );
    return () => {
      cancelled = true;
    };
  }, [cursor, limit]);
  const current = settled?.cursor === cursor ? settled : undefined;
  return {
    loading: !!cursor && current?.limit !== limit,
    data: current?.data,
    error: current?.error,
    more: current?.more,
  };
}
