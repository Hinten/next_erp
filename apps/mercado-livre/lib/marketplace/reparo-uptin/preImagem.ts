/**
 * Pre-images of the documents the repair DELETES (#2094, decision 2), and the
 * typed codec that lets `restaurar` put them back exactly.
 *
 * Plain `JSON.stringify` of a Firestore document is lossy: a `Timestamp`
 * becomes `{_seconds,_nanoseconds}` and comes back as a MAP, a
 * `DocumentReference` becomes an object graph, bytes become noise. Each of
 * those is tagged here and restored as the native type.
 *
 * ⚠️ One loss remains and is documented, not hidden: Firestore stores integer
 * and double separately, while a JS number does not record which one it was,
 * so a double whose value is whole (`2.0`) comes back as the integer `2`. No
 * field the link documents use distinguishes the two.
 */
import { DocumentReference, GeoPoint, Timestamp, type Firestore } from 'firebase-admin/firestore';

import type { Evidencia } from './jsonl';
import type { DocLido } from './tipos';

const TIPO = '__tipo';

/** Encode one Firestore value as plain JSON, tagging the types JSON cannot carry. */
export function codificar(valor: unknown): unknown {
  if (valor instanceof Timestamp) {
    return { [TIPO]: 'timestamp', s: valor.seconds, ns: valor.nanoseconds };
  }
  if (valor instanceof DocumentReference) return { [TIPO]: 'ref', path: valor.path };
  if (valor instanceof GeoPoint) {
    return { [TIPO]: 'geo', lat: valor.latitude, lng: valor.longitude };
  }
  if (valor instanceof Uint8Array) {
    return { [TIPO]: 'bytes', base64: Buffer.from(valor).toString('base64') };
  }
  if (typeof valor === 'number' && !Number.isFinite(valor)) {
    return { [TIPO]: 'numero', valor: String(valor) };
  }
  if (Array.isArray(valor)) return valor.map(codificar);
  if (valor !== null && typeof valor === 'object') {
    const campos = Object.fromEntries(
      Object.entries(valor as Record<string, unknown>).map(([k, v]) => [k, codificar(v)]),
    );
    // A stored map that itself has a `__tipo` key is wrapped, so it can never
    // be mistaken for one of the tags above.
    return TIPO in campos ? { [TIPO]: 'mapa', campos } : campos;
  }
  return valor;
}

/** Inverse of {@link codificar}. */
export function decodificar(valor: unknown, db: Firestore): unknown {
  if (Array.isArray(valor)) return valor.map((v) => decodificar(v, db));
  if (valor === null || typeof valor !== 'object') return valor;
  const obj = valor as Record<string, unknown>;
  switch (obj[TIPO]) {
    case 'timestamp':
      return new Timestamp(obj.s as number, obj.ns as number);
    case 'ref':
      // A stored reference VALUE may name any collection; it is rebuilt
      // verbatim as data, never used to read or write.
      // eslint-disable-next-line no-restricted-syntax -- see above
      return db.doc(obj.path as string);
    case 'geo':
      return new GeoPoint(obj.lat as number, obj.lng as number);
    case 'bytes':
      return Buffer.from(obj.base64 as string, 'base64');
    case 'numero':
      return Number(obj.valor);
    case 'mapa':
      return Object.fromEntries(
        Object.entries(obj.campos as Record<string, unknown>).map(([k, v]) => [
          k,
          decodificar(v, db),
        ]),
      );
    default:
      return Object.fromEntries(Object.entries(obj).map(([k, v]) => [k, decodificar(v, db)]));
  }
}

/** Where a unit's deletions are recorded before they happen. */
export interface RegistroDePreImagens {
  readonly caminho: string;
  /** Recorded and fsynced INSIDE the transaction callback, before any write is queued. */
  intencao(unidade: string, tentativa: number, docs: readonly DocLido[]): void;
  /** Recorded after the transaction committed. */
  confirmar(unidade: string): void;
}

export function registroDePreImagens(evidencia: Evidencia): RegistroDePreImagens {
  return {
    caminho: evidencia.caminho,
    intencao(unidade, tentativa, docs) {
      for (const doc of docs) {
        evidencia.escrever({
          kind: 'intencao',
          unidade,
          tentativa,
          path: doc.path,
          data: codificar(doc.data),
        });
      }
    },
    confirmar(unidade) {
      evidencia.escrever({ kind: 'confirmado', unidade });
    },
  };
}
