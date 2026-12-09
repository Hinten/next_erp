import { ARQUIVOS_COLLECTION, arquivoIdDaRefDeMidia } from '@delfrance/schemas';

/** Shared by the gallery and viewer; both stored ref encodings resolve to one id. */
export { idFromRefOrNull as idFromRef } from '@delfrance/schemas';

/**
 * The key a media editor (photos, videos, attachments) dedups, merges and keys a
 * stored ref by: `arquivos/<id>` for every ref naming an arquivo, so the bare and
 * the `documents/` spelling of ONE file are one key — a re-upload of it is a
 * duplicate, and a gallery already holding it refuses it — and the raw string
 * for anything else.
 *
 * ⚠️ Never compare the raw `arquivoOuterRef`: both spellings are stored, and a
 * raw comparison reads one file as two. The two key shapes cannot collide — a raw
 * string of the form `arquivos/<id>` is one {@link arquivoIdDaRefDeMidia}
 * accepts, so it never reaches the fallback. The id is compared verbatim, like
 * the fold itself: `arquivos/x` and `arquivos/X` stay two keys.
 */
export function chaveDeMidia(ref: string): string {
  const id = arquivoIdDaRefDeMidia(ref);
  return id === null ? ref : `${ARQUIVOS_COLLECTION}/${id}`;
}
