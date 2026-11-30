/**
 * Firestore's storage formula (https://firebase.google.com/docs/firestore/storage-size) — the ONE
 * measure the daily reconcile sizes what it stores with (the stock candidate list,
 * `candidatosReconcile.ts`, and the price documents, `estadoPrecoReconcile.ts`), so a byte budget
 * bounds what Firestore will count against its 1 MiB document limit, never a shorter figure. Pure:
 * no clock, no I/O.
 *
 * A document is its name (each path segment UTF-8 + 1, plus 16), its fields (each name UTF-8 + 1,
 * and its value) and 32 additional bytes. A MAP value is sized "the same way as" a document, with
 * no name: its fields plus its OWN 32 — so every map inside a document carries 32 more, at any
 * depth, inside a map or inside an array. An array is the sum of its values and nothing of its
 * own. Leaving a map's 32 out undercounts a list of small maps by more than half of what it stores
 * (`candidatosReconcile.ts`).
 */
import { DocumentReference, GeoPoint, Timestamp } from 'firebase-admin/firestore';

/**
 * The fixed 32 bytes of the formula: a document's, and — the formula sizing a map value as it
 * sizes a document — every map value's, at any depth. An array adds none.
 */
const BYTES_ADICIONAIS_FIRESTORE_LI = 32;

/** UTF-8 bytes of a string. */
function bytesUtf8(texto: string): number {
  return new TextEncoder().encode(texto).length;
}

/** A document name's size (a reference's too): each path segment UTF-8 + 1, plus 16. */
function bytesDoNomeLi(caminho: string): number {
  return caminho.split('/').reduce((s, segmento) => s + bytesUtf8(segmento) + 1, 16);
}

/**
 * A stored value's size: `null` and a boolean 1 byte, a number 8, a string its UTF-8 bytes + 1, a
 * timestamp 8, a geo point 16, bytes their length, a reference its document name, an array the
 * sum of its values and nothing of its own, and a MAP its fields ({@link bytesDosCamposLi}) plus
 * its own 32 — so a map inside a map or an array carries its 32 too, at every depth. `undefined`
 * is never stored (0). The other types are measured so a stored field read back from Firestore is
 * never walked as if it were a map.
 */
export function bytesArmazenadosLi(valor: unknown): number {
  if (valor === null || typeof valor === 'boolean') return 1;
  if (typeof valor === 'number' || typeof valor === 'bigint') return 8;
  if (typeof valor === 'string') return bytesUtf8(valor) + 1;
  if (valor instanceof Timestamp) return 8;
  if (valor instanceof GeoPoint) return 16;
  if (valor instanceof Uint8Array) return valor.byteLength;
  if (valor instanceof DocumentReference) return bytesDoNomeLi(valor.path);
  if (Array.isArray(valor)) {
    return (valor as readonly unknown[]).reduce<number>((s, v) => s + bytesArmazenadosLi(v), 0);
  }
  if (typeof valor === 'object') return bytesDosCamposLi(valor) + BYTES_ADICIONAIS_FIRESTORE_LI;
  return 0;
}

/**
 * The fields of a map or of a document, WITHOUT its own 32: each name (UTF-8 + 1) and its value
 * ({@link bytesArmazenadosLi}, so a map value carries its own 32). The document and the map add
 * their 32 once each, where they are sized.
 */
export function bytesDosCamposLi(campos: object): number {
  return Object.entries(campos).reduce<number>((s, [nome, v]) => s + bytesDoCampoLi(nome, v), 0);
}

/** One field: its name (UTF-8 + 1) and its value ({@link bytesArmazenadosLi}). */
export function bytesDoCampoLi(nome: string, valor: unknown): number {
  return bytesUtf8(nome) + 1 + bytesArmazenadosLi(valor);
}

/**
 * A whole document as Firestore stores it: its name, its fields ({@link bytesDosCamposLi}) and
 * its own 32, counted ONCE.
 */
export function bytesDoDocumentoLi(caminho: string, campos: object): number {
  return bytesDoNomeLi(caminho) + BYTES_ADICIONAIS_FIRESTORE_LI + bytesDosCamposLi(campos);
}
