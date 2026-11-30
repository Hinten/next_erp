/**
 * Firestore's storage formula (https://firebase.google.com/docs/firestore/storage-size) — the ONE
 * measure the daily reconcile sizes what it stores with (the stock candidate list,
 * `candidatosReconcile.ts`, and the price documents, `estadoPrecoReconcile.ts`), so a byte budget
 * bounds what Firestore will count against its 1 MiB document limit, never a shorter figure. Pure:
 * no clock, no I/O.
 *
 * The formula itself is `@delfrance/schemas`' (`shared/bytesFirestore.ts`), where the import job's
 * size pins measure with it too: a document is its name, its fields and 32 bytes; a MAP value its
 * fields plus its OWN 32, at every depth; an array the sum of its values. This module adds only
 * the Admin SDK's stored types that are NOT maps — a timestamp 8, a geo point 16, a reference its
 * document name — so a field read back from Firestore (`snap.data()`) is never walked as if it
 * were a map (a reference's client is circular: walked, it never ends).
 */
import { DocumentReference, GeoPoint, Timestamp } from 'firebase-admin/firestore';
import {
  type MedidaDoSdkFirestore,
  bytesArmazenadosFirestore,
  bytesDoCampoFirestore,
  bytesDoDocumentoFirestore,
  bytesDoNomeFirestore,
  bytesDosCamposFirestore,
} from '@delfrance/schemas';

/** The Admin SDK's stored types that are not maps; `undefined` for every other value. */
const medirTipoDoAdminLi: MedidaDoSdkFirestore = (valor) => {
  if (valor instanceof Timestamp) return 8;
  if (valor instanceof GeoPoint) return 16;
  if (valor instanceof DocumentReference) return bytesDoNomeFirestore(valor.path);
  return undefined;
};

/**
 * A stored value's size: `null` and a boolean 1 byte, a number 8, a string its UTF-8 bytes + 1, a
 * timestamp 8, a geo point 16, bytes their length, a reference its document name, an array the
 * sum of its values and nothing of its own, and a MAP its fields ({@link bytesDosCamposLi}) plus
 * its own 32 — so a map inside a map or an array carries its 32 too, at every depth. `undefined`
 * is never stored (0).
 */
export function bytesArmazenadosLi(valor: unknown): number {
  return bytesArmazenadosFirestore(valor, medirTipoDoAdminLi);
}

/**
 * The fields of a map or of a document, WITHOUT its own 32: each name (UTF-8 + 1) and its value
 * ({@link bytesArmazenadosLi}, so a map value carries its own 32). The document and the map add
 * their 32 once each, where they are sized.
 */
export function bytesDosCamposLi(campos: object): number {
  return bytesDosCamposFirestore(campos, medirTipoDoAdminLi);
}

/** One field: its name (UTF-8 + 1) and its value ({@link bytesArmazenadosLi}). */
export function bytesDoCampoLi(nome: string, valor: unknown): number {
  return bytesDoCampoFirestore(nome, valor, medirTipoDoAdminLi);
}

/**
 * A whole document as Firestore stores it: its name, its fields ({@link bytesDosCamposLi}) and
 * its own 32, counted ONCE.
 */
export function bytesDoDocumentoLi(caminho: string, campos: object): number {
  return bytesDoDocumentoFirestore(caminho, campos, medirTipoDoAdminLi);
}
