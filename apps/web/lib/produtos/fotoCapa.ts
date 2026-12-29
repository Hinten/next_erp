'use client';

import { useEffect, useMemo, useState } from 'react';
import { FirebaseError } from 'firebase/app';
import { getDoc, onSnapshot, type Firestore } from 'firebase/firestore';
import { useQuery, useQueryClient, type DefaultOptions } from '@tanstack/react-query';
import { arquivoCollection } from '@delfrance/storage';

/**
 * Lazy cover-photo URL resolution for produto rows. A produto's `fotos` carry
 * only arquivo REFS (`arquivos/<id>`); the public download `url` lives on the
 * arquivo doc, so a row cannot render a photo from the projected produto alone.
 *
 * Resolved per row with a ONE-SHOT cached `useQuery` keyed by the candidate
 * list — not a realtime listener per row. That matters on a list: `/produtos`
 * paints 50 rows at a time, and `ProdutoThumbnail`
 * (`components/ProdutoThumbnail.tsx`) would open 50 `onSnapshot` listeners for
 * data that does not change while you look at it. Keying by the ids also means
 * two produtos sharing a photo share one fetch, and `enabled` gates the query
 * so produtos WITHOUT a photo never read at all.
 *
 * The shared photo cell uses this in checkout and the /produtos Foto column.
 *
 * ⚠️ Which documents to try, and why the ladder is on document EXISTENCE rather
 * than on a non-null ref string, lives in the React-free `./fotoRefs` — the
 * print assembler needs the same ladder without pulling in React.
 */

export {
  type FotoVariante,
  PREFERENCIA_MINIATURA,
  arquivoIdFromRef,
  coverArquivoId,
  coverArquivoIds,
  fotoArquivoIdCandidates,
} from './fotoRefs';

/** Separator for the candidate-list dep key. NUL cannot occur in a Firestore id. */
const KEY_SEP = '\u0000';

/**
 * Mirrors `SERVER_SYNC_LISTEN_OPTIONS` in `packages/data/src/hooks/useSnapshot.ts`
 * (module-private there), and here it is **load-bearing, not a formality**.
 *
 * With the IndexedDB persistent cache, `onSnapshot` emits a `fromCache: true`
 * snapshot FIRST, and for a document the cache has never seen, that snapshot
 * says the document does not exist. Advancing on it would release the rung and
 * permanently pick a LOWER-quality photo for a derivative that IS present on
 * the server — a choice this hook cannot walk back, because the rung is already
 * released. Without these options the SDK also drops the cache→server
 * transition whenever the data is unchanged, so `fromCache` would never flip
 * and the mistake would be undetectable. Enforced repo-wide by
 * `packages/config-eslint/rules/snapshot-metadata-changes.test.js`.
 */
const SERVER_SYNC_LISTEN_OPTIONS = { includeMetadataChanges: true } as const;

/**
 * The first of `ids` whose `arquivos` document exists AND carries a `url`, read
 * live — walking the ladder with **exactly one `onSnapshot` open at a time**.
 * The winning rung stays subscribed, so a later edit to that document still
 * updates the thumbnail; every rung it rejected is released.
 *
 * ⚠️ **This is deliberately ONE effect, not a chain of `useDocSnapshot` calls
 * gated on each other.** That shape was tried and is measurably wrong, twice
 * over: `useDocSnapshot` starts at `{ data: undefined, loading: true }` and only
 * subscribes in an effect, so gating rung N+1 on "rung N has no url" opens ALL
 * of them on the first render (null reads as "still loading" and as "settled
 * empty"); and adding `&& !loading` does not fix it either, because a listener
 * that was just handed a new ref sits at `{ data: undefined, loading: false }`
 * for one render and reads as "settled empty" again. A correct chain needs to
 * know which ref the state belongs to — which is what walking the list inside a
 * single effect gives for free. The release is also one-directional in the
 * chained form: an EARLIER rung producing a url releases the later ones, but a
 * later rung producing it releases nothing, so the degraded case this whole PR
 * exists for held three permanent listeners per thumbnail. Reviewed on #1315.
 */
export function useFirstExistingArquivoUrl(
  db: Firestore,
  ids: readonly string[],
): { url: string | null; resolved: boolean } {
  // Depend on the CONTENT of `ids`, not its identity — callers rebuild the array
  // every render. Split back inside the effect so the dep list stays honest.
  const key = useMemo(() => ids.join(KEY_SEP), [ids]);
  const [state, setState] = useState<{ url: string | null; resolved: boolean; key: string }>(
    () => ({ url: null, resolved: false, key }),
  );

  useEffect(() => {
    // Nothing to resolve — answered at the return below, so the effect never
    // has to setState synchronously (react-hooks/set-state-in-effect).
    if (key === '') return;
    const lista = key.split(KEY_SEP);
    let cancelado = false;
    let unsub: (() => void) | undefined;

    // ⚠️ Advancing is deferred a microtask so that `unsub` is always assigned
    // before the next rung tries to release it. A snapshot callback can fire
    // BEFORE `onSnapshot` returns, and advancing inline from inside it would
    // read a stale `unsub` and leak the listener it meant to close.
    const percorrer = (i: number) => {
      if (cancelado) return;
      // Release the rung we are leaving BEFORE opening the next one.
      unsub?.();
      unsub = undefined;
      if (i >= lista.length) {
        setState({ url: null, resolved: true, key });
        return;
      }
      unsub = onSnapshot(
        arquivoCollection.docRef(db, {}, lista[i]!),
        SERVER_SYNC_LISTEN_OPTIONS,
        (snap) => {
          if (cancelado) return;
          // A missing doc AND a doc whose `url` is still null (the transient
          // state of a create-first upload) both fall through to the next rung.
          const url = snap.data()?.url ?? null;
          if (url === null) {
            // ⚠️ Only SERVER truth may advance. A `fromCache` snapshot reports
            // a never-cached document as absent, and advancing on that would
            // release this rung for good and settle on a lower-quality photo
            // that the server could have answered better. Holding costs a
            // skeleton for one round trip; advancing costs the right photo.
            if (snap.metadata.fromCache) return;
            queueMicrotask(() => percorrer(i + 1));
            return;
          }
          // `includeMetadataChanges` means re-emissions carrying identical data;
          // returning the previous object lets React bail out of the re-render.
          setState((anterior) =>
            anterior.key === key && anterior.url === url && anterior.resolved
              ? anterior
              : { url, resolved: true, key },
          );
        },
        // A denied/failed read is a resolved absence for this rung, not a stall.
        () => queueMicrotask(() => percorrer(i + 1)),
      );
    };
    percorrer(0);

    return () => {
      cancelado = true;
      unsub?.();
    };
  }, [db, key]);

  // No candidates at all — settled, with nothing to show. Derived rather than
  // stored so a produto swapped to one WITHOUT a photo settles immediately
  // instead of waiting for a state write the effect no longer makes.
  if (key === '') return { url: null, resolved: true };
  // Between a candidate change and the effect running, `state` still describes
  // the PREVIOUS list — report pending rather than the wrong photo.
  return state.key === key
    ? { url: state.url, resolved: state.resolved }
    : { url: null, resolved: false };
}

/**
 * The first of `arquivoIds` whose record carries a download URL, read ONE-SHOT
 * and best first — a missing derivative degrades to the original instead of to
 * nothing, and a lower rung is read only after the one above it missed.
 *
 * A record this user may not read is an EMPTY RUNG, exactly like a missing one:
 * the walk goes on to the next candidate, as the live ladder above already
 * does. Only `permission-denied` degrades — every other failure (`unavailable`,
 * a non-Firebase error) still rejects at once, so an outage is never painted as
 * "Sem foto" by a cached empty answer (root `CLAUDE.md` rule 6).
 *
 * ⚠️ A walk that found NO url and met a refusal on the way REJECTS with that
 * refusal (the first one); it does not resolve `null`. `null` means "these
 * records have no photo", a fact about the records, and `useProdutoFotoUrl`
 * keeps it for the whole session (`staleTime: Infinity`). "They may not be
 * read" is a fact about the reader and can change within a session — a
 * permission is granted, another person signs in on the same tab — so kept as
 * `null` it would go on painting "Sem foto" over photos that can now be read.
 * A rejection is not kept: the cell settles to "Sem foto" all the same, and
 * the next mount reads again. A LOWER rung that did answer is a real photo and
 * is kept as usual.
 */
export async function firstArquivoWithUrl(
  db: Firestore,
  arquivoIds: readonly string[],
): Promise<{ id: string; url: string } | null> {
  let refused: FirebaseError | null = null;
  for (const id of arquivoIds) {
    let url: unknown;
    try {
      url = (await getDoc(arquivoCollection.docRef(db, {}, id))).data()?.url;
    } catch (err) {
      if (err instanceof FirebaseError && err.code === 'permission-denied') {
        refused ??= err;
        continue;
      }
      throw err;
    }
    if (typeof url === 'string' && url.trim() !== '') return { id, url };
  }
  if (refused !== null) throw refused;
  return null;
}

type QueryRetry = NonNullable<DefaultOptions['queries']>['retry'];

/**
 * The client's own `retry`, with one exception: a refusal is never retried.
 *
 * A read that was refused is refused again a second later, so the retry would
 * only walk the whole ladder twice per cell and hold the skeleton for the
 * delay in between. Every other failure keeps exactly what the client is
 * configured to do — `base` is read from the client, not restated here, so the
 * app default (`QUERY_DEFAULT_OPTIONS`) stays the one place that decides it.
 * The last line is TanStack's own fallback for a client that configures none
 * (query-core `retryer.ts`).
 */
export function retryExceptRefusal(
  base: QueryRetry,
): (failureCount: number, error: Error) => boolean {
  return (failureCount, error) => {
    if (error instanceof FirebaseError && error.code === 'permission-denied') return false;
    if (typeof base === 'function') return base(failureCount, error);
    if (typeof base === 'boolean') return base;
    return failureCount < (base ?? 3);
  };
}

/**
 * Resolve the first candidate with a download URL. Return its id so the caller
 * can resume after that file if the browser cannot load it.
 *
 * `resolved` distinguishes a pending lookup from a finished or empty one,
 * so the cell can stop showing a skeleton when every candidate is unavailable.
 */
export function useProdutoFotoUrl(
  db: Firestore,
  arquivoIds: readonly string[],
): { photo: { id: string; url: string } | null; resolved: boolean } {
  const client = useQueryClient();
  const query = useQuery({
    queryKey: ['produto-foto-capa', arquivoIds],
    enabled: arquivoIds.length > 0,
    // Photos are immutable within a session — cache aggressively.
    staleTime: Infinity,
    queryFn: () => firstArquivoWithUrl(db, arquivoIds),
    // A refused walk settles at once; anything else retries as the client says.
    retry: retryExceptRefusal(client.getDefaultOptions().queries?.retry),
  });
  // No refs to resolve → already settled. Otherwise wait for success OR error:
  // a failed read is a resolved absence, not a permanent pending state. Nothing
  // reports the error either: the app's client has no global error handler, so
  // a refused walk is a quiet "Sem foto", never a notification per cell.
  const resolved = arquivoIds.length === 0 || query.isSuccess || query.isError;
  return { photo: query.data ?? null, resolved };
}
