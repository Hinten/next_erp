'use client';

/**
 * Live state of the batch dialog's in-flight notes (`EmitirLoteDialog`).
 *
 * An async lote (>1 NF-e) answers cStat 103 and the `reconciliarNfe` task
 * authorizes it seconds later, so the POST's own response leaves nearly every
 * row in "Em processamento". This hook watches ONLY those rows, one document
 * listener each on `pedidos/{pedidoId}/nfev4/{nfeId}` — an exact path, so no
 * index and no scan: one read at subscribe plus one per change. A listener is
 * dropped as soon as its note reaches a final estado, and all of them when the
 * dialog closes. A lote is at most 50 pedidos, so the worst case is ~100 reads.
 *
 * ⚠️ Only SERVER snapshots are applied. With `persistentLocalCache` the first
 * emission may come from the IndexedDB cache, and re-emitting a rejeitada note
 * REUSES its nfeId — so a cached copy can be the PREVIOUS attempt's `rejeitada`.
 * Applying it would paint a false Falha and, being final, stop the listener
 * before the real outcome arrived.
 */
import { useEffect, useMemo, useState } from 'react';
import { FirebaseError } from 'firebase/app';
import { onSnapshot, type Unsubscribe } from 'firebase/firestore';
import type { NFeEmitError, NFeEmitResult } from '@delfrance/integrations-nfe/http-provider';
import { isNFeEmitError } from '@delfrance/integrations-nfe/http-provider';

import { nfeCollection } from '@/lib/data/nfeCollection';
import { getFirebaseFirestore } from '@/lib/firebase/client';

import { chaveAoVivo, classifyEmitResult, estaEmVoo, type NfeAoVivo } from './emitirLoteBuckets';

export interface ResultadosAoVivo {
  /** The latest server state per in-flight result, keyed by {@link chaveAoVivo}. */
  readonly porChave: Readonly<Record<string, NfeAoVivo>>;
  /** How many listeners are still open — the dialog's "updating" cue. */
  readonly escutando: number;
}

interface Alvo {
  readonly chave: string;
  readonly pedidoId: string;
  readonly nfeId: string;
}

const NENHUM: ReadonlyArray<Alvo> = [];

export function useResultadosAoVivo(
  results: ReadonlyArray<NFeEmitResult | NFeEmitError>,
): ResultadosAoVivo {
  const alvos = useMemo(() => {
    const lista = results.flatMap((r) =>
      !isNFeEmitError(r) && classifyEmitResult(r) === 'processando'
        ? [{ chave: chaveAoVivo(r), pedidoId: r.pedidoId, nfeId: r.nfeId }]
        : [],
    );
    return lista.length > 0 ? lista : NENHUM;
  }, [results]);

  const [porChave, setPorChave] = useState<Record<string, NfeAoVivo>>({});
  const [encerrados, setEncerrados] = useState<ReadonlySet<string>>(new Set());

  useEffect(() => {
    // A new lote (or a closed dialog) starts from nothing.
    /* eslint-disable react-hooks/set-state-in-effect -- reset on a new target set; converges */
    setPorChave({});
    setEncerrados(new Set());
    /* eslint-enable react-hooks/set-state-in-effect */
    if (alvos.length === 0) return;

    const db = getFirebaseFirestore();
    const encerrar = (chave: string) =>
      setEncerrados((s) => (s.has(chave) ? s : new Set(s).add(chave)));

    const unsubs = alvos.map(({ chave, pedidoId, nfeId }) => {
      // A holder, not a `let`: the callback may finish the doc before
      // `onSnapshot` has even returned its unsubscribe.
      const escuta: { unsub?: Unsubscribe; final: boolean } = { final: false };
      escuta.unsub = onSnapshot(
        nfeCollection.docRef(db, { pedidoId }, nfeId),
        // Metadata changes too, so the cache → server hand-off of an unchanged
        // doc still delivers the server snapshot this hook waits for.
        { includeMetadataChanges: true },
        (snap) => {
          if (escuta.final || snap.metadata.fromCache) return;
          const doc = snap.data();
          // A doc deleted mid-flight: nothing to show, the row keeps its state.
          if (doc === undefined) return;
          setPorChave((m) => ({
            ...m,
            [chave]: { estado: doc.estado, cStat: doc.cStat, xMotivo: doc.xMotivo },
          }));
          if (!estaEmVoo(doc.estado)) {
            escuta.final = true;
            escuta.unsub?.();
            encerrar(chave);
          }
        },
        (err) => {
          // A refused or dropped listener: the row keeps the last state it
          // showed, and the NF column behind the dialog stays the source of truth.
          if (!(err instanceof FirebaseError)) throw err;
          escuta.final = true;
          encerrar(chave);
        },
      );
      if (escuta.final) escuta.unsub();
      return escuta.unsub;
    });
    return () => {
      for (const u of unsubs) u();
    };
  }, [alvos]);

  const escutando = alvos.filter((a) => !encerrados.has(a.chave)).length;
  return { porChave, escutando };
}
