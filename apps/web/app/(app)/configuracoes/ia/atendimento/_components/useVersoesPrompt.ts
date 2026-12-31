'use client';

import { useQuery } from '@tanstack/react-query';
import { getDocs } from 'firebase/firestore';
import { buildQuery, limit, orderByField } from '@delfrance/data';
import {
  CONFIG_ATENDIMENTO_IA_WHATSAPP_DOC_ID as DOC_ID,
  PROMPT_PADRAO_ATENDIMENTO_IA,
  type VersaoPromptIa,
} from '@delfrance/schemas';
import { versaoPromptIaCollection } from '@/lib/data/configAtendimentoIaCollection';
import { getFirebaseFirestore } from '@/lib/firebase/client';

export type Versao = Pick<VersaoPromptIa, 'numero' | 'prompt'> & Partial<VersaoPromptIa>;
const PADRAO: Versao = { numero: 0, prompt: PROMPT_PADRAO_ATENDIMENTO_IA };
export const nome = (v: Versao) => (v.numero === 0 ? 'Texto do sistema' : `Versão ${v.numero}`);

/** The published prompts, newest first, then the text shipped with the system. */
export function useVersoesPrompt(versaoPublicada: number | null) {
  const query = useQuery({
    // The published number in the key: a new version is a new list.
    queryKey: ['configAtendimentoIa', DOC_ID, 'versoes', versaoPublicada],
    queryFn: async (): Promise<Versao[]> => {
      const ref = versaoPromptIaCollection.ref(getFirebaseFirestore(), { agenteId: DOC_ID });
      const snap = await getDocs(buildQuery(ref, [orderByField('numero', 'desc'), limit(50)]));
      return [...snap.docs.map((d) => d.data()), PADRAO];
    },
  });
  const versoes = query.data ?? [];
  return { query, versoes, emUso: versoes.find((v) => v.numero === (versaoPublicada ?? 0)) };
}
