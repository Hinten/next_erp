'use client';

import { useMemo } from 'react';
import type { Firestore } from 'firebase/firestore';
import { buildQuery, groupQuery, limit, whereEqual } from '@delfrance/data';
import { useSnapshot } from '@delfrance/data/hooks';
import { type VariacaoMercadoLivreLink, toOuterRef } from '@delfrance/schemas';

import { variacaoMercadoLivreLinkCollection } from '@/lib/data/variacaoMercadoLivreLinkCollection';

/**
 * How many members are subscribed to at once. Generous — a família is a handful
 * of listings — but a cap reached silently reads as "this is all of them", which
 * on a status table is exactly the wrong thing to imply, so the table says when
 * it bites. Mirrors `MAX_LINKS` in the editor.
 */
export const MAX_MEMBROS = 60;

/** One member link of a User-Products anúncio, as the snapshot delivers it. */
export interface MembroDoAnuncio {
  id: string;
  data: VariacaoMercadoLivreLink;
}

/** The member links of ONE anúncio — what both of their readers need. */
export interface MembrosDoAnuncio {
  /** `undefined` while loading, after a failed read, and on a legacy listing. */
  data: readonly MembroDoAnuncio[] | undefined;
  error: { message: string } | null;
}

/**
 * The live member links (`variacaoMercadoLivre`) of one User-Products anúncio.
 *
 * Two readers share this ONE subscription, which is why it lives in a hook that
 * {@link AnuncioBlock} calls rather than inside either of them: the
 * per-variation table (#1142) and the parent strip's "ver no Mercado Livre",
 * which links to a member's own item when the parent's stored id is a família
 * that no string transform can turn into a page.
 *
 * ⚠️ Called once per anúncio, from `AnuncioBlock`, never from the editor: the
 * editor renders N listings, and subscribing per listing from there would mean N
 * hooks for a variable N, which React forbids.
 *
 * ⚠️ A **classic** query, never a Pipeline. `usePipelineSnapshot` is one-shot
 * (no `onSnapshot` analogue in firebase@12) and reports `fromCache: undefined`
 * because it never touches the local cache, so a Pipeline would pay a full server
 * round trip on every mount AND leave the table stale after every "Reverificar
 * anúncio" — whose entire feedback model is the live snapshot repainting. Nothing
 * here needs a Pipeline anyway: no join, no aggregate, one indexed equality.
 *
 * ⚠️ ONE indexed equality reaches Firestore; everything else — ordering, the
 * variation label, the fold marker, which member to link — is computed in memory
 * off the cached snapshot (root `CLAUDE.md` rule 1: an unindexed collection-group
 * read does not fail on Enterprise, it silently full-scans and bills the data
 * scanned). Never widen this query.
 *
 * A legacy listing builds NO query (`null`): its members are rows inside one ML
 * item, not listings, and have nothing to show or link to.
 */
export function useMembrosDoAnuncio(
  db: Firestore,
  produtoId: string,
  linkDocId: string,
  isUserProducts: boolean,
): MembrosDoAnuncio {
  // Rebuilt rather than read off a member: every writer stores this ref through
  // `variacaoMercadoLivreLinkCollection.parse()` and `toOuterRef` normalises to
  // `documents/…`, so an exact `==` is safe and it is the same key the server's
  // own fold reads by. Rides the `(produtoMercadoLivreOuterRef, __name__)`
  // COLLECTION_GROUP index: this is a Listen, which orders by `__name__`, and
  // past the plain `(produtoMercadoLivreOuterRef)` index Enterprise scanned the
  // whole group (27k docs). Pinned by `lib/data/listenLookups.indexes.test.ts`.
  const membrosQuery = useMemo(
    () =>
      isUserProducts
        ? buildQuery(
            groupQuery(db, 'variacaoMercadoLivre', variacaoMercadoLivreLinkCollection.converter),
            [
              whereEqual(
                'produtoMercadoLivreOuterRef',
                toOuterRef(`produtos/${produtoId}/produtoMercadoLivre/${linkDocId}`),
              ),
              limit(MAX_MEMBROS),
            ],
          )
        : null,
    [db, isUserProducts, produtoId, linkDocId],
  );
  const snap = useSnapshot(membrosQuery);
  return { data: snap.data, error: snap.error ?? null };
}
