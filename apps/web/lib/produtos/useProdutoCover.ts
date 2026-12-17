'use client';

import { skipToken, useQuery } from '@tanstack/react-query';
import { getDoc, type Firestore } from 'firebase/firestore';
import { fotosForVariacao, type Produto } from '@delfrance/schemas';
import { produtoCollection } from '@/lib/data/produtoCollection';

type CoverProduto = Pick<Produto, 'fotos'> & Partial<Pick<Produto, 'paiId' | 'variacoesUid'>>;

export function useProdutoCover(db: Firestore, produto: CoverProduto | null) {
  const ownCover = produto?.fotos?.[0];
  const paiId = !ownCover && produto?.paiId && !produto.paiId.includes('/') ? produto.paiId : null;
  const parent = useQuery({
    queryKey: ['produto-foto-pai', paiId],
    queryFn:
      paiId === null
        ? skipToken
        : async () => {
            const snap = await getDoc(produtoCollection.docRef(db, {}, paiId));
            return snap.data()?.fotos ?? null;
          },
  });

  return {
    cover: ownCover ?? fotosForVariacao(null, parent.data, produto?.variacoesUid)[0] ?? null,
    pending: paiId !== null && parent.isPending,
  };
}
