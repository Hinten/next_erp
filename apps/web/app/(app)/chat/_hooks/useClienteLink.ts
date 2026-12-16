'use client';

import { useQuery } from '@tanstack/react-query';
import { getDoc } from 'firebase/firestore';
import { formasArmazenadasDaRefDeUsuario, usuarioIdDaRef } from '@delfrance/schemas';
import { clienteCollection } from '@/lib/data/clienteCollection';
import { lookupByValue } from '@/lib/data/lookupByValue';
import { getFirebaseFirestore } from '@/lib/firebase/client';
import { refDeClienteOuNull } from '@/lib/data/readClienteByRef';

/**
 * The cliente behind a conversa's `usarioOuterRef` (legacy `conversa.dart:85-130`
 * — tap the avatar → `Cliente.documents.userCliente__isEqualTo(user).first()` →
 * open the cliente, or `novoClienteDialog` prefilled with `userCliente`).
 */
export type ClienteLink =
  | { status: 'loading' }
  | { status: 'no-user' }
  | { status: 'found'; clienteId: string; nome: string }
  | { status: 'not-found' }
  | { status: 'error' };

/**
 * The `cliente.userCliente` values to match a conversa's `usarioOuterRef`
 * against, or `null` when there is no uid to match: an anonymous conversa
 * (no ref) or a ref that names no ROOT usuario (`usuarioIdDaRef`).
 *
 * The uid is read through `usuarioIdDaRef`, the one usuario-ref fold in
 * `@delfrance/schemas`. Firestore cannot fold a stored value inside a `where`,
 * so the query matches every stored spelling of that uid with an `in`:
 * `documents/usuarios/<uid>` and `usuarios/<uid>` (this app's writers), and
 * `documents/user/<uid>` and `user/<uid>` (the legacy Flutter `user`
 * collection, which every imported cliente still names, #1173). Matching only
 * the `usuarios` spellings read every legacy thread as "no cliente" and offered
 * to create a duplicate one.
 */
export function clienteUserRefCandidates(
  usarioOuterRef: string | null | undefined,
): string[] | null {
  const uid = usuarioIdDaRef(usarioOuterRef);
  return uid === null ? null : formasArmazenadasDaRefDeUsuario(uid);
}

/**
 * @param clienteOuterRef `conversa.clienteOuterRef` — the direct link. When
 *   present it wins and the query below becomes a single `getDoc`, skipping the
 *   `usuarios` hop entirely.
 * @param usarioOuterRef `conversa.usarioOuterRef` — the legacy path, still the
 *   only link on Flutter-written and WhatsApp conversas.
 *
 * ⚠️ Direct ref FIRST, and the order is load-bearing rather than cosmetic. Doc
 * ids for ML conversas are byte-exact legacy digests, so the first post-cutover
 * redelivery for an old thread `merge()`s onto the Flutter-written document —
 * and a merge does not clear `usarioOuterRef`. Those docs therefore carry BOTH
 * fields, and only preferring the direct one resolves them to the right cliente.
 */
export function useClienteLink(
  clienteOuterRef: string | null | undefined,
  usarioOuterRef: string | null | undefined,
): ClienteLink {
  const db = getFirebaseFirestore();
  const clienteRef = refDeClienteOuNull(db, clienteOuterRef);
  const clienteId = clienteRef?.id ?? null;
  const invalidDirectRef = clienteOuterRef != null && clienteRef == null;
  const candidates = clienteOuterRef != null ? null : clienteUserRefCandidates(usarioOuterRef);
  // A ref that is there but names no usuario is not an anonymous conversa:
  // reading it as `no-user` would hide the link, and as `not-found` would offer
  // "Criar cliente" with a ref no lookup can find again.
  const invalidUserRef = clienteOuterRef == null && !!usarioOuterRef && candidates === null;
  const enabled = !invalidDirectRef && (clienteId != null || candidates !== null);

  const { data, isFetching, isError } = useQuery({
    // Keyed by the uid, not the raw ref: `documents/user/X` and
    // `documents/usuarios/X` are one person and one lookup.
    queryKey: [
      'clienteLink',
      clienteId != null ? 'cliente' : 'usuario',
      clienteId ?? usuarioIdDaRef(usarioOuterRef),
    ],
    enabled,
    staleTime: 60_000,
    queryFn: async (): Promise<{ clienteId: string; nome: string } | null> => {
      const pickNome = (raw: unknown): string =>
        typeof raw === 'string' && raw.trim() !== '' ? raw : '(sem nome)';

      // Direct ref — one doc read, no query, so no index question arises.
      if (clienteId) {
        const snap = await getDoc(clienteCollection.docRef(db, {}, clienteId));
        if (!snap.exists()) return null;
        return { clienteId: snap.id, nome: pickNome(snap.data()?.nome) };
      }

      // A one-shot pipeline, never a `getDocs`: on Firestore Enterprise a Listen
      // `in` walks the whole `clientes` collection whatever index exists
      // (`lib/data/lookupByValue.ts`), and this runs per opened conversa.
      const [row] = await lookupByValue(db, {
        source: { collection: clienteCollection },
        where: { field: 'userCliente', op: 'in', value: candidates! },
        limit: 1,
      });
      if (!row) return null;
      return { clienteId: row.id, nome: pickNome(row.data.nome) };
    },
  });

  // A malformed direct link is unavailable, even if this legacy key has cached data.
  if (invalidDirectRef || invalidUserRef) return { status: 'error' };
  if (!enabled) return { status: 'no-user' };
  // A query FAILURE (permissions/network) must NOT read as 'not-found' — that
  // would offer "Criar cliente" and risk a duplicate. Surface it as 'error'.
  if (isError && data === undefined) return { status: 'error' };
  if (isFetching && data === undefined) return { status: 'loading' };
  if (data) return { status: 'found', clienteId: data.clienteId, nome: data.nome };
  return { status: 'not-found' };
}
