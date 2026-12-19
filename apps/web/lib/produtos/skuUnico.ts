import { type Firestore, getDocsFromServer } from 'firebase/firestore';
import { buildQuery, limit, whereEqual } from '@delfrance/data';
import { mintarSkuUnico } from '@delfrance/schemas';
import { produtoCollection } from '@/lib/data/produtoCollection';

/**
 * Mint a produto SKU no other produto holds — the "Gerar SKU único" button and
 * "Duplicar produto". The rule (≤9 digits, 10 tries, `jaMintados`, fail-closed)
 * is `mintarSkuUnico` in `@delfrance/schemas`, shared with the catalog MCP;
 * this wrapper supplies `Math.random` and the client-SDK probe.
 *
 * ⚠️ The probe is a SERVER read: a cache-served empty result could hand back a
 * SKU that already exists. A probe error PROPAGATES (`FirebaseError`). The
 * query rides the existing `produtos(sku)` index.
 *
 * Returns `null` when every try was taken — the caller decides whether that is
 * a failure or an empty SKU.
 */
export async function gerarSkuUnico(
  db: Firestore,
  jaMintados?: ReadonlySet<string>,
): Promise<string | null> {
  return mintarSkuUnico({
    sortear: () => Math.random(),
    jaMintados,
    emUso: async (candidato) => {
      const snap = await getDocsFromServer(
        buildQuery(produtoCollection.ref(db, {}), [whereEqual('sku', candidato), limit(1)]),
      );
      return !snap.empty;
    },
  });
}
