'use client';

import { runTransaction, type Firestore } from 'firebase/firestore';
import { nowMillis } from '@delfrance/core/datetime';
import type { NFeConfig } from '@delfrance/schemas';

import { NFE_CONFIG_DOC_ID, nfeConfigCollection } from '@/lib/data/nfeConfigCollection';
import {
  SIMPLES_CONFIG_DOC_ID,
  simplesNacionalConfigCollection,
} from '@/lib/data/simplesNacionalConfigCollection';
import type { NfeConfigSavePort } from './saveNfeConfig';

/**
 * The Firestore half of {@link NfeConfigSavePort} — the only place the
 * Contingência panel touches the SDK, so every save decision stays
 * unit-testable.
 *
 * A transaction, not a `merge()`, because the guard has to compare against a doc
 * read in the same atomic step: three writers touch this document (this panel,
 * `apps/nfe`'s numeração allocation, and the emission's counter advance) and the
 * browser SDK has no `lastUpdateTime` precondition to lean on
 * (`apps/web/CLAUDE.md` rule 3).
 */
export function createNfeConfigPort(db: Firestore, filialId: string): NfeConfigSavePort {
  const ref = nfeConfigCollection.docRef(db, { filialId }, NFE_CONFIG_DOC_ID);
  const simplesRef = simplesNacionalConfigCollection.docRef(
    db,
    { filialId },
    SIMPLES_CONFIG_DOC_ID,
  );
  return {
    now: () => nowMillis(),
    async update(nextFor, { lerSimples }) {
      await runTransaction(db, async (tx) => {
        const snap = await tx.get(ref);
        const current = snap.exists() ? snap.data() : null;
        const simples = lerSimples ? await tx.get(simplesRef) : null;
        const simplesLigado = simples?.exists() ? simples.data().enviarIbsCbsNaNfe : false;
        // `nextFor` throws to abort — a missing doc, a detected conflict, or the
        // two IBS/CBS switches on together.
        const next: NFeConfig = nextFor(current, simplesLigado);
        tx.set(ref, next);
      });
    },
  };
}
