'use client';

import { runTransaction, type Firestore } from 'firebase/firestore';

import { nowMillis } from '@delfrance/core/datetime';
import type { SimplesNacionalConfig } from '@delfrance/schemas';

import { NFE_CONFIG_DOC_ID, nfeConfigCollection } from '@/lib/data/nfeConfigCollection';
import {
  SIMPLES_CONFIG_DOC_ID,
  simplesNacionalConfigCollection,
} from '@/lib/data/simplesNacionalConfigCollection';
import type { SimplesConfigSavePort } from './saveSimplesConfig';

/**
 * The Firestore half of {@link SimplesConfigSavePort} — the only place this
 * panel touches the SDK, so every save decision stays unit-testable.
 *
 * A transaction rather than a `merge()` because the guard has to compare
 * against a document read in the same atomic step: this document has two
 * writers (this panel and the monthly apuração runner) and the browser SDK has
 * no `lastUpdateTime` precondition to lean on (`apps/web/CLAUDE.md` rule 3).
 *
 * It also reads `nfeconfig`, without writing it: Firestore verifies at commit
 * that a document only read has not changed either, so the other tab cannot turn
 * the Reforma Tributária on in between.
 */
export function createSimplesConfigPort(db: Firestore, filialId: string): SimplesConfigSavePort {
  const ref = simplesNacionalConfigCollection.docRef(db, { filialId }, SIMPLES_CONFIG_DOC_ID);
  const nfeRef = nfeConfigCollection.docRef(db, { filialId }, NFE_CONFIG_DOC_ID);
  return {
    now: () => nowMillis(),
    async update(nextFor) {
      await runTransaction(db, async (tx) => {
        const [snap, nfeSnap] = await Promise.all([tx.get(ref), tx.get(nfeRef)]);
        const current = snap.exists() ? snap.data() : null;
        const rtc = nfeSnap.exists() && (nfeSnap.data().emitirReformaTributaria ?? false);
        // `nextFor` throws to abort — a detected conflict, a lost create, or a
        // result the emission would refuse.
        const next: SimplesNacionalConfig = nextFor(current, rtc);
        tx.set(ref, next);
      });
    },
  };
}
