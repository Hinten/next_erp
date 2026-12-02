/**
 * Firestore's storage formula (https://firebase.google.com/docs/firestore/storage-size) — the ONE
 * measure every byte budget and every "stays under 1 MiB" pin sizes a stored value with, so a
 * budget bounds what Firestore counts against its 1 MiB document limit, never a shorter figure.
 * Pure and total: no clock, no I/O, no SDK — so it lives here, where a server surface and a schema
 * test can both reach it (`apps/loja-integrada`'s `bytesFirestoreLi.ts` adds the Admin SDK's
 * value types through {@link MedidaDoSdkFirestore}).
 *
 * A document is its name (each path segment UTF-8 + 1, plus 16), its fields (each name UTF-8 + 1,
 * and its value) and 32 additional bytes. A MAP value is sized "the same way as" a document, with
 * no name: its fields plus its OWN 32 — so every map inside a document carries 32 more, at any
 * depth, inside a map or inside an array. An array is the sum of its values and nothing of its
 * own. Leaving a map's 32 out undercounts a list of small maps by more than half of what it stores.
 */

/**
 * The fixed 32 bytes of the formula: a document's, and — the formula sizing a map value as it
 * sizes a document — every map value's, at any depth. An array adds none.
 */
const BYTES_ADICIONAIS_FIRESTORE = 32;

/**
 * The size of a value that is an object but NOT a map — an SDK's timestamp, geo point or document
 * reference — or `undefined` for "not one of mine, walk it as usual". Asked first for every
 * non-null object at every depth, so such a value inside a map or an array is sized as itself and
 * never walked as a map (a reference's client is circular: walked, it never ends).
 */
export type MedidaDoSdkFirestore = (valor: object) => number | undefined;

/** UTF-8 bytes of a string. */
function bytesUtf8(texto: string): number {
  return new TextEncoder().encode(texto).length;
}

/** A document name's size (a reference's too): each path segment UTF-8 + 1, plus 16. */
export function bytesDoNomeFirestore(caminho: string): number {
  return caminho.split('/').reduce((s, segmento) => s + bytesUtf8(segmento) + 1, 16);
}

/**
 * A stored value's size: `null` and a boolean 1 byte, a number 8, a string its UTF-8 bytes + 1,
 * bytes their length, an array the sum of its values and nothing of its own, and a MAP its fields
 * ({@link bytesDosCamposFirestore}) plus its own 32 — so a map inside a map or an array carries its
 * 32 too, at every depth. `undefined` is never stored (0). An object `medirDoSdk` recognises is
 * sized by it instead of as a map.
 */
export function bytesArmazenadosFirestore(
  valor: unknown,
  medirDoSdk?: MedidaDoSdkFirestore,
): number {
  if (valor === null || typeof valor === 'boolean') return 1;
  if (typeof valor === 'number' || typeof valor === 'bigint') return 8;
  if (typeof valor === 'string') return bytesUtf8(valor) + 1;
  if (valor instanceof Uint8Array) return valor.byteLength;
  if (typeof valor !== 'object') return 0;
  const doSdk = medirDoSdk?.(valor);
  if (doSdk !== undefined) return doSdk;
  if (Array.isArray(valor)) {
    return (valor as readonly unknown[]).reduce<number>(
      (s, v) => s + bytesArmazenadosFirestore(v, medirDoSdk),
      0,
    );
  }
  return bytesDosCamposFirestore(valor, medirDoSdk) + BYTES_ADICIONAIS_FIRESTORE;
}

/**
 * The fields of a map or of a document, WITHOUT its own 32: each name (UTF-8 + 1) and its value
 * ({@link bytesArmazenadosFirestore}, so a map value carries its own 32). The document and the map
 * add their 32 once each, where they are sized.
 */
export function bytesDosCamposFirestore(campos: object, medirDoSdk?: MedidaDoSdkFirestore): number {
  return Object.entries(campos).reduce<number>(
    (s, [nome, v]) => s + bytesDoCampoFirestore(nome, v, medirDoSdk),
    0,
  );
}

/** One field: its name (UTF-8 + 1) and its value ({@link bytesArmazenadosFirestore}). */
export function bytesDoCampoFirestore(
  nome: string,
  valor: unknown,
  medirDoSdk?: MedidaDoSdkFirestore,
): number {
  return bytesUtf8(nome) + 1 + bytesArmazenadosFirestore(valor, medirDoSdk);
}

/**
 * A whole document as Firestore stores it: its name, its fields ({@link bytesDosCamposFirestore})
 * and its own 32, counted ONCE.
 */
export function bytesDoDocumentoFirestore(
  caminho: string,
  campos: object,
  medirDoSdk?: MedidaDoSdkFirestore,
): number {
  return (
    bytesDoNomeFirestore(caminho) +
    BYTES_ADICIONAIS_FIRESTORE +
    bytesDosCamposFirestore(campos, medirDoSdk)
  );
}
