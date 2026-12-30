'use client';

import { useQuery } from '@tanstack/react-query';
import { getCountFromServer, query, where } from 'firebase/firestore';
import { SITUACAO_PROBLEMA_ANUNCIO } from '@delfrance/schemas';
import { problemaAnuncioCollection } from '@/lib/data/problemaAnuncioCollection';
import { getFirebaseFirestore } from '@/lib/firebase/client';
import { EFEITOS_PRINCIPAIS } from './efeitosPrincipais';

export const CHAVE_CONTAGEM_PROBLEMAS = ['problemasAnuncioAbertos'] as const;

/**
 * How many open listing problems the page opens on (`EFEITOS_PRINCIPAIS`): a
 * listing removed for good stays open until someone ignores it, and counting
 * those would hide the ones that can be fixed.
 *
 * A server-side count, on load and when the window regains focus (at most once a
 * minute): the menu is on every page, so a listener here would stay open all day
 * in every tab. One count per effect, each on (situacao, efeito, detectadoEm).
 *
 * `null` while loading and after a failed read — never a zero nobody counted.
 */
export function useContagemProblemas(): number | null {
  const { data } = useQuery({
    queryKey: CHAVE_CONTAGEM_PROBLEMAS,
    queryFn: async () => {
      const ref = problemaAnuncioCollection.ref(getFirebaseFirestore(), {});
      const contagens = await Promise.all(
        EFEITOS_PRINCIPAIS.map((efeito) =>
          getCountFromServer(
            query(
              ref,
              where('situacao', '==', SITUACAO_PROBLEMA_ANUNCIO.aberto),
              where('efeito', '==', efeito),
            ),
          ),
        ),
      );
      return contagens.reduce((soma, snap) => soma + snap.data().count, 0);
    },
    staleTime: 60_000,
    refetchOnWindowFocus: true,
  });
  return data ?? null;
}
