/**
 * The server twin of the pedido Frete tab's produto read (`fetchProdutoPesoMap` in `apps/web`):
 * the weight and box of every produto behind a pedido's items, for `pesoPedido` +
 * `estimarDimensoes` + `volumePadrao` (`@delfrance/schemas`). The Loja Integrada order importer
 * builds an imported order's default Volume from it, so a server-built Volume and a Frete-tab one
 * agree for the same items.
 *
 * ## Two waves, the same as the browser's
 *
 * 1. Every distinct **normalized** produto id (`idsDosProdutosParaMedidas`).
 * 2. The parents of the variations that can supply neither their own weight nor their own box
 *    (`idsPaisParaMedidas`), so both variation→parent fallbacks resolve from ONE map.
 *
 * Both waves and their projection (`medidasDoProdutoArmazenado`) are `@delfrance/schemas`', so
 * the two surfaces cannot drift on which produtos to read or how a stored one reads.
 *
 * ## Cost
 *
 * Reads by id — `getAll` masked to `CAMPOS_MEDIDAS_PRODUTO`, so no query, no index and no scan: one
 * billed read per document. Nothing is read for an empty list, and the second wave only when a
 * variation needs its parent.
 *
 * ## Failure
 *
 * A read failure propagates. A missing produto reads `null` (`pesoPedido`'s 1 kg-per-unit
 * fallback), and only a read that SUCCEEDED may say so — a transient failure must never quietly
 * become that fallback and be persisted in a Volume.
 */
import type { DocumentSnapshot, Firestore } from 'firebase-admin/firestore';
import {
  CAMPOS_MEDIDAS_PRODUTO,
  idsDosProdutosParaMedidas,
  idsPaisParaMedidas,
  medidasDoProdutoArmazenado,
  type ProdutoMedidas,
} from '@delfrance/schemas';

import { produtoCollection } from '../collections';

/** The most produtos one masked `getAll` names. */
export const MAX_PRODUTOS_POR_LEITURA_MEDIDAS = 300;

/** Keyed by normalized produto id; `null` = the read succeeded and the produto does not exist. */
export type MedidasDosProdutos = Record<string, ProdutoMedidas | null>;

function medidasDoSnapshot(snap: DocumentSnapshot | undefined): ProdutoMedidas | null {
  if (snap === undefined || !snap.exists) return null;
  return medidasDoProdutoArmazenado(snap.data());
}

async function lerOnda(db: Firestore, ids: readonly string[], destino: MedidasDosProdutos) {
  for (let i = 0; i < ids.length; i += MAX_PRODUTOS_POR_LEITURA_MEDIDAS) {
    const fatia = ids.slice(i, i + MAX_PRODUTOS_POR_LEITURA_MEDIDAS);
    const snaps = await db.getAll(...fatia.map((id) => produtoCollection.docRef(db, {}, id)), {
      fieldMask: [...CAMPOS_MEDIDAS_PRODUTO],
    });
    fatia.forEach((id, n) => {
      destino[id] = medidasDoSnapshot(snaps[n]);
    });
  }
}

/**
 * The weight and box of the produtos named by `produtoUids` (bare ids or legacy full paths, `null`
 * and repeats welcome) and of the parents their variations fall back to — see the module doc.
 */
export async function lerMedidasDosProdutosAdmin(
  db: Firestore,
  produtoUids: readonly (string | null | undefined)[],
): Promise<MedidasDosProdutos> {
  const medidas: MedidasDosProdutos = {};
  await lerOnda(db, idsDosProdutosParaMedidas(produtoUids), medidas);
  const pais = idsPaisParaMedidas(medidas);
  if (pais.length > 0) await lerOnda(db, pais, medidas);
  return medidas;
}
