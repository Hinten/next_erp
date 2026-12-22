/**
 * The pure family rules of a produto's Amazon screens (master plan step 11): which produtos'
 * `prodAmazon` partitions belong to the produto an operator opened.
 *
 * No React, no Firestore I/O, no clock.
 */
import { ehFamiliaDeUm, naoDocId } from '@delfrance/schemas';

/**
 * The member a family-of-one root names, as a document id; `null` when none can be used.
 *
 * It is the id `filhoUnicoId` names when the produto is the parent of a family of one
 * (`ehFamiliaDeUm`: a produto with a `paiId` is a child, so a child that kept a stale pointer
 * names nobody), and only when that id can name a document: a string that passes `naoDocId` and
 * is not the produto's own id. `ehKit` is not read: a kit root names its sole member as any
 * root does.
 *
 * The fields are read as stored, so any value may arrive. `filhoUnicoId` is a denormalisation
 * that can go stale, while `paiId` cannot: the answer is the member the root NAMES, and a caller
 * that must know the member belongs to this family checks the member's own `paiId`.
 *
 * Total and non-throwing. `null` for: a number, `''`, `'a/b'`, `'.'` or `'..'` as the pointer; a
 * pointer to the produto itself; a produto with a `paiId`; no pointer at all.
 */
export function membroUnicoDaRaizAmazon(
  produtoId: string,
  produto: { readonly paiId?: unknown; readonly filhoUnicoId?: unknown },
): string | null {
  const { paiId, filhoUnicoId } = produto;
  if (typeof filhoUnicoId !== 'string' || naoDocId(filhoUnicoId) || filhoUnicoId === produtoId) {
    return null;
  }
  // A stored `paiId` of another type is still a set `paiId` (a child), as `ehFamiliaDeUm`
  // reads it; this only narrows the type the shared rule takes.
  if (paiId !== undefined && paiId !== null && typeof paiId !== 'string') return null;
  return ehFamiliaDeUm({ id: produtoId, paiId, filhoUnicoId }) ? filhoUnicoId : null;
}
