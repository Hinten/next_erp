import { naoDocId, toDocPathOrNull, type OuterRef } from './shared/outerRef';

/** This app's user collection — `usuarioMeta.collectionPath`. */
export const COLECAO_USUARIOS = 'usuarios';

/**
 * The legacy Flutter app's user collection (`USUARIO_COLLECTION = 'user'`,
 * `.old/packages/user/lib/src/models.dart`). Every imported `usarioOuterRef`
 * and `userCliente` names it. `migrate:acesso-legado` copies `user/<uid>` to
 * `usuarios/<uid>` under the SAME uid, so the two name one person.
 */
export const COLECAO_USUARIO_LEGADA = 'user';

const COLECOES_USUARIO: ReadonlySet<string> = new Set([COLECAO_USUARIOS, COLECAO_USUARIO_LEGADA]);

/**
 * The uid a stored USUARIO ref names, or `null` — THE reader for every
 * comparison of a ref to a person: `conversa.usarioOuterRef`,
 * `cliente.userCliente`.
 *
 * Four stored spellings name the same person. Two differ by prefix only: the
 * canonical `documents/<col>/<uid>` the Flutter ODM wrote with
 * `pathWithDocuments`, and the bare `<col>/<uid>` that `conversa.dart` also
 * wrote. The other two differ by collection: this app's `usuarios`, and the
 * legacy `user` that every imported document still names, because
 * `outer-ref-formato` (#2307) fixes the prefix and never the collection. A
 * reader that compares the RAW strings, or that keeps only `usuarios`, sees no
 * link on the whole legacy corpus. The chat's cliente lookup did exactly that
 * (#1173): every legacy thread read "no cliente" and offered to create a
 * DUPLICATE.
 *
 * Total over untrusted input (a raw snapshot field, a legacy document): a value
 * that does not name exactly ONE ROOT document of `usuarios` or `user` degrades
 * to `null`. Built on {@link toDocPathOrNull}, so it tolerates what that reader
 * tolerates (a leading `/`, empty separators) and nothing more.
 *
 * Equal (⇒ `'X'`): `'documents/usuarios/X'` ≡ `'usuarios/X'` ≡
 * `'documents/user/X'` ≡ `'user/X'` ≡ `'/user/X'`.
 * Distinct: the uid is returned VERBATIM — `'user/x'` ⇒ `'x'` (uids are
 * case-sensitive), `'user/X '` keeps its space, `'user/XY'` ⇒ `'XY'`.
 * `null`: another collection (`'documents/clientes/X'`, `'users/X'`,
 * `'Usuarios/X'`), a SUBCOLLECTION document (`'clientes/c1/user/X'`, whose
 * last two segments alone would read as a usuario), a nested document under a
 * usuario (`'usuarios/X/sub/Y'`), the bare collection, a NAKED uid `'X'` (an id
 * is not a ref), `'user/.'`, `'user/..'`, `''` and any non-string.
 */
export function usuarioIdDaRef(ref: unknown): string | null {
  const caminho = toDocPathOrNull(ref);
  if (caminho === null) return null;
  const segmentos = caminho.split('/');
  // A ROOT document is exactly `<col>/<uid>`; more is a subcollection doc.
  if (segmentos.length !== 2) return null;
  const [colecao, uid] = segmentos as [string, string];
  return COLECOES_USUARIO.has(colecao) && !naoDocId(uid) ? uid : null;
}

/**
 * The ref this app WRITES for a usuario: `documents/usuarios/<uid>`, the form
 * `authContext`, the MP link writer and the `/clientes/novo` prefill use. A
 * legacy `user/<uid>` is never written back: after the cutover `usuarios/<uid>`
 * exists under the same uid (`migrate:acesso-legado`), and
 * {@link usuarioIdDaRef} reads both.
 */
export function refCanonicaDeUsuario(uid: string): OuterRef {
  return `documents/${COLECAO_USUARIOS}/${uid}`;
}

/**
 * Every STORED spelling of a usuario ref that {@link usuarioIdDaRef} reads as
 * `uid`, for a Firestore `in` (a `where` cannot fold the stored value, so the
 * fold is enumerated instead). Canonical form first. Separator variants such as
 * a leading `/` are left out: the fold tolerates them, but no writer, legacy or
 * current, stores one.
 */
export function formasArmazenadasDaRefDeUsuario(uid: string): string[] {
  return [
    refCanonicaDeUsuario(uid),
    `${COLECAO_USUARIOS}/${uid}`,
    `documents/${COLECAO_USUARIO_LEGADA}/${uid}`,
    `${COLECAO_USUARIO_LEGADA}/${uid}`,
  ];
}
