'use client';

import { useQuery } from '@tanstack/react-query';
import { getDocs, type Firestore } from 'firebase/firestore';
import { buildQuery, limit, orderByField, whereOp } from '@delfrance/data';
import { intFreteCollection } from './intFreteCollection';

/** The active freight integrations, by name. One cache for every list of them. */
export const useIntFreteAtivos = (db: Firestore) =>
  useQuery({
    queryKey: ['intFreteAtivosPicker'],
    queryFn: async () => {
      const snap = await getDocs(
        buildQuery(intFreteCollection.ref(db, {}), [
          whereOp('ativo', '==', true),
          orderByField('nome'),
          limit(100),
        ]),
      );
      return snap.docs.map((d) => ({ id: d.id, data: d.data() }));
    },
  });
