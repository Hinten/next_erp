import { getDoc, type Firestore } from 'firebase/firestore';
import { precoDoProdutoNaLista, type Produto } from '@delfrance/schemas';
import { produtoCollection } from '@/lib/data/produtoCollection';

/** Reads one produto by id; `undefined` when the document does not exist. */
export type LerProduto = (id: string) => Promise<Produto | undefined>;

/** A {@link LerProduto} over the `produtos` collection — one `getDoc` per call. */
export function lerProduto(db: Firestore): LerProduto {
  return async (id) => (await getDoc(produtoCollection.docRef(db, {}, id))).data();
}

/**
 * A {@link LerProduto} that reads each id at most ONCE for its whole life, so
 * a reprice where N lines are variations of one family reads their parent
 * once instead of N times. Scope it to one batch: it never refreshes, so a
 * long-lived one would keep pricing from a parent that has since changed. A
 * rejected read stays rejected for that batch too — every line of the family
 * lands in the caller's "no price found" branch, as it would have anyway.
 */
export function lerProdutoUmaVez(db: Firestore): LerProduto {
  const ler = lerProduto(db);
  const lidos = new Map<string, Promise<Produto | undefined>>();
  return (id) => {
    let lido = lidos.get(id);
    if (lido === undefined) {
      lido = ler(id);
      lidos.set(id, lido);
    }
    return lido;
  };
}

/**
 * {@link precoDoProdutoNaLista} with the parent read. A variation child ALWAYS
 * costs one parent read — its own price can no longer short-circuit, because
 * only the parent's flag says whether that price counts. Pass
 * {@link lerProdutoUmaVez} as `lerPai` when pricing several lines at once.
 */
export async function precoFromProduto(
  db: Firestore,
  produto: Produto,
  listaId: string,
  lerPai: LerProduto = lerProduto(db),
): Promise<number | null> {
  const pai = produto.paiId ? await lerPai(produto.paiId) : undefined;
  return precoDoProdutoNaLista(produto, pai, listaId);
}
