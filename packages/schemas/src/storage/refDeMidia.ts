import { naoDocId, parseRef, toOuterRefOrNull } from '../shared/outerRef';
import { ARQUIVOS_COLLECTION } from './arquivo';

/**
 * The `arquivos` document id a stored MEDIA ref names, or `null` — THE reader for
 * every comparison of produto / tabela-de-medidas media refs: `fotos[]`
 * (`arquivoOuterRef` and the three derivative refs), `videos[]` and `anexos[]`.
 *
 * Two stored forms name the same document: the bare `arquivos/<id>` the app
 * writes today (`buildFotoRefs`, `idRefSchema`) and the canonical
 * `documents/arquivos/<id>` (`outerRefSchema`) the legacy Flutter ODM wrote with
 * `pathWithDocuments` and the app is moving to. A reader that compares the RAW
 * strings sees two different arquivos — and the readers that did were the
 * arquivo sweeps, where "not referenced" means DELETE, and the marketplace
 * publishes, where "not resolvable" means the photo is silently dropped. So
 * media refs are compared by the id this returns, never by string.
 *
 * Total over untrusted input (a raw snapshot field, a legacy document, a request
 * body): anything that does not name exactly ONE document of the `arquivos`
 * collection degrades to `null`, which every caller reads as "references no
 * arquivo". Built on {@link toOuterRefOrNull}, so it tolerates what that reader
 * tolerates (a leading `/`, empty separators) and nothing more.
 *
 * Equal (⇒ `'X'`): `'arquivos/X'` ≡ `'documents/arquivos/X'` ≡ `'/arquivos/X'`.
 * Distinct: the id is returned VERBATIM — `'arquivos/x'` ⇒ `'x'` (ids are
 * case-sensitive), `'arquivos/X '` keeps its space, `'arquivos/XY'` ⇒ `'XY'`.
 * `null`: another collection (`'documents/outra/X'`, `'outra/X'`), a nested
 * document (`'arquivos/X/sub/Y'`, `'produtos/p/arquivos/X'`), the bare collection
 * `'arquivos'`, a NAKED id `'X'` (an id is not a ref), `'arquivos/.'`,
 * `'arquivos/..'`, `''` and any non-string.
 */
export function arquivoIdDaRefDeMidia(ref: unknown): string | null {
  const canonica = toOuterRefOrNull(ref);
  if (canonica === null) return null;
  // `documents/<col>/<id>` is exactly three segments; more is a nested document.
  if (canonica.split('/').length !== 3) return null;
  const { collection, id } = parseRef(canonica);
  return collection === ARQUIVOS_COLLECTION && !naoDocId(id) ? id : null;
}
