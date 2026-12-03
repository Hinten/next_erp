/**
 * The ONLY documents the UPtin repair (#2094) may read by path or write: parent
 * links, variation links and the takeover's receipts. Every path in a plan, a
 * pre-image or a restore goes through {@link refDoCaminho}, which builds the
 * reference through that collection's handle — and refuses any other path.
 *
 * That refusal is a safety property, not tidiness: an evidence file is plain
 * text an operator can edit, and no edit to it can make `reparar --apply` or
 * `restaurar --apply` touch a produto, an estoque row or a pedido.
 */
import type { DocumentReference, Firestore } from 'firebase-admin/firestore';
import {
  migracaoUptinMercadoLivreCollection,
  produtoMercadoLivreLinkCollection,
  variacaoMercadoLivreLinkCollection,
} from '@delfrance/data/admin/collections';

const RECIBOS = migracaoUptinMercadoLivreCollection.resolvePath({});

export class CaminhoForaDoReparoError extends Error {
  constructor(readonly path: string) {
    super(`O reparo UPtin não lê nem escreve ${JSON.stringify(path)}.`);
    this.name = 'CaminhoForaDoReparoError';
  }
}

export function refDoCaminho(db: Firestore, path: string): DocumentReference {
  const s = path.split('/');
  if (s.some((segmento) => segmento === '')) throw new CaminhoForaDoReparoError(path);
  if (s.length === 4 && s[0] === 'produtos' && s[2] === 'produtoMercadoLivre') {
    return produtoMercadoLivreLinkCollection.docRef(db, { produtoId: s[1]! }, s[3]!);
  }
  if (s.length === 4 && s[0] === 'produtos' && s[2] === 'variacaoMercadoLivre') {
    return variacaoMercadoLivreLinkCollection.docRef(db, { produtoId: s[1]! }, s[3]!);
  }
  if (s.length === 2 && s[0] === RECIBOS) {
    return migracaoUptinMercadoLivreCollection.docRef(db, {}, s[1]!);
  }
  throw new CaminhoForaDoReparoError(path);
}
