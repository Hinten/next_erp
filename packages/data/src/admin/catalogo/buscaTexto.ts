import type { Firestore } from 'firebase-admin/firestore';
import { limparTermoBusca, sanitizeSearchDsl } from '@delfrance/schemas';
import { produtoCollection } from '../collections';

/** A family can have 50 variations, and all of them match the same words. */
const MAX_LIDOS = 100;

/**
 * The products whose name, or the name of one of their variations, has every word of
 * `termo`. Uses the text index of `produtos.nome`: whole words only, and accents may
 * matter. Order is not by relevance.
 *
 * Variations are searched too because the colour is often only in their name; each
 * hit answers with its parent's id. Run it outside any transaction and read the ids
 * again inside one.
 *
 * ⚠️ `query` is a plain string on purpose. An expression would need
 * `@google-cloud/firestore/pipelines`, which every app that bundles this package
 * would then have to keep external.
 */
export async function buscarFamiliasPorTexto(
  db: Firestore,
  termo: string,
): Promise<{ ids: string[]; truncado: boolean }> {
  const query = sanitizeSearchDsl(limparTermoBusca(termo));
  // The emulator has no search stage.
  if (!query || process.env.FIRESTORE_EMULATOR_HOST) return { ids: [], truncado: false };
  const { results } = await db
    .pipeline()
    .collection(produtoCollection.resolvePath({}))
    .search({ query })
    .limit(MAX_LIDOS)
    .execute();
  const ids = new Set<string>();
  for (const r of results) {
    const paiId: unknown = r.data().paiId;
    const id = typeof paiId === 'string' && paiId !== '' ? paiId : r.ref?.id;
    if (id) ids.add(id);
  }
  return { ids: [...ids], truncado: results.length === MAX_LIDOS };
}
