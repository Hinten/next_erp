'use client';

import { useQuery } from '@tanstack/react-query';
import { getCountFromServer, query, where } from 'firebase/firestore';
import { SITUACAO_PROBLEMA_ANUNCIO } from '@delfrance/schemas';
import { problemaAnuncioCollection } from '@/lib/data/problemaAnuncioCollection';
import { getFirebaseFirestore } from '@/lib/firebase/client';

export const CHAVE_CONTAGEM_PROBLEMAS = ['problemasAnuncioAbertos'] as const;

/**
 * How many listing problems are open. A server-side count, on load and when the
 * window regains focus (at most once a minute): the menu is on every page, so a
 * listener here would stay open all day in every tab.
 *
 * `null` while loading and after a failed read — never a zero nobody counted.
 */
export function useContagemProblemas(): number | null {
  const { data } = useQuery({
    queryKey: CHAVE_CONTAGEM_PROBLEMAS,
    queryFn: async () => {
      const snap = await getCountFromServer(
        query(
          problemaAnuncioCollection.ref(getFirebaseFirestore(), {}),
          where('situacao', '==', SITUACAO_PROBLEMA_ANUNCIO.aberto),
        ),
      );
      return snap.data().count;
    },
    staleTime: 60_000,
    refetchOnWindowFocus: true,
  });
  return data ?? null;
}
