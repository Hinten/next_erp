/**
 * The Firestore reads of a produto's Amazon screens (master plan step 11): a produto by id, one
 * produto's `prodAmazon` partition, several of them a few at a time, and a family's children. One-shot
 * reads only: the stock and price tasks write their outcomes on these link docs, and a listener
 * would bill a read for each write. Nothing here writes.
 *
 * No React. The rules that read the answers are `familia.ts` and `vinculo.ts`.
 */
import { FirebaseError } from 'firebase/app';
import { getDoc, getDocs, type Firestore } from 'firebase/firestore';
import { buildQuery, limit, orderByField, whereEqual } from '@delfrance/data';

import { conferirAusencia } from '@/lib/data/lerDocConferido';
import { produtoCollection } from '@/lib/data/produtoCollection';
import { prodAmazonCollection } from '@/lib/data/produtoMarketplaceSubcollections';
import {
  CAMPOS_INDICE_FILHOS_FAMILIA_AMAZON,
  LIMITE_FILHOS_FAMILIA_AMAZON,
  type ProdutoLidoFamiliaAmazon,
} from './familia';
import type { DocVinculoAmazon } from './vinculo';

/** How many partitions {@link lerParticoesAmazon} reads at once by default. */
export const LEITURAS_SIMULTANEAS_FAMILIA_AMAZON = 5;

/** One produto read by id: whether it exists, where the answer came from, and the stored doc. */
export interface ProdutoAbertoFamiliaAmazon {
  readonly id: string;
  readonly existe: boolean;
  /** The answer came from this browser's cache: a miss there does not prove the doc is gone. */
  readonly doCache: boolean;
  /** `existe: false`, but the server HAS the doc: this browser's cache is damaged. */
  readonly cacheDanificado: boolean;
  /** The doc as stored, or `null` when it does not exist. */
  readonly raw: Readonly<Record<string, unknown>> | null;
}

/**
 * One produto doc by id, as stored: no converter, so no schema default fills in and an imported
 * shape arrives untouched, as the children read does.
 *
 * Offline, `getDoc` answers a doc it has cached, and REJECTS `unavailable` for one it has not.
 * That rejection is a miss in the cache, which does not prove the doc is gone, so it is returned
 * as one (`existe: false, doCache: true`). Any other error is thrown.
 *
 * ⚠️ A miss that `getDoc` reports as the server's own is checked again directly
 * (`conferirAusencia`, one more read): a damaged cache reports a live doc that way. Only a miss
 * the server confirmed is returned with `doCache: false`.
 */
export async function lerProdutoFamiliaAmazon(
  db: Firestore,
  id: string,
): Promise<ProdutoAbertoFamiliaAmazon> {
  try {
    const ref = produtoCollection.docRef(db, {}, id).withConverter(null);
    const snap = await getDoc(ref);
    if (snap.exists()) {
      return {
        id,
        existe: true,
        doCache: snap.metadata.fromCache,
        cacheDanificado: false,
        raw: snap.data() ?? null,
      };
    }
    const ausencia = snap.metadata.fromCache ? 'sem-resposta' : await conferirAusencia(ref);
    return {
      id,
      existe: false,
      doCache: ausencia !== 'ausente',
      cacheDanificado: ausencia === 'cache-danificado',
      raw: null,
    };
  } catch (err) {
    if (err instanceof FirebaseError && err.code === 'unavailable') {
      return { id, existe: false, doCache: true, cacheDanificado: false, raw: null };
    }
    throw err;
  }
}

/** One produto's whole `prodAmazon` subcollection: a handful of docs, so no filter. */
export async function lerParticaoAmazon(
  db: Firestore,
  produtoId: string,
  ler: typeof getDocs,
): Promise<{ docs: DocVinculoAmazon[]; doCache: boolean }> {
  const snap = await ler(prodAmazonCollection.ref(db, { produtoId }));
  return {
    docs: snap.docs.map((d) => ({ produtoId, linkId: d.id, dados: d.data() })),
    doCache: snap.metadata.fromCache,
  };
}

/**
 * The `prodAmazon` docs of every produto in `ids`, `emVoo` partitions at a time (a batch waits
 * for the one before it), each id read once however often it is listed. `doCache`: at least
 * one partition came from this browser's cache, so the list was not checked with the server.
 *
 * `ler` defaults to `getDocs`, which answers from the cache offline.
 *
 * @throws {RangeError} an `emVoo` that is not a positive integer (a bug, never a case).
 */
export async function lerParticoesAmazon(
  db: Firestore,
  ids: readonly string[],
  opcoes: { readonly emVoo?: number; readonly ler?: typeof getDocs } = {},
): Promise<{ docs: DocVinculoAmazon[]; doCache: boolean }> {
  const { emVoo = LEITURAS_SIMULTANEAS_FAMILIA_AMAZON, ler = getDocs } = opcoes;
  if (!Number.isInteger(emVoo) || emVoo < 1) {
    throw new RangeError('lerParticoesAmazon: emVoo precisa ser um inteiro positivo');
  }
  const unicos = [...new Set(ids)];
  const docs: DocVinculoAmazon[] = [];
  let doCache = false;
  for (let i = 0; i < unicos.length; i += emVoo) {
    const lote = await Promise.all(
      unicos.slice(i, i + emVoo).map((id) => lerParticaoAmazon(db, id, ler)),
    );
    for (const particao of lote) {
      docs.push(...particao.docs);
      doCache ||= particao.doCache;
    }
  }
  return { docs, doCache };
}

/**
 * The children of a family's root, as the page lists them: `produtos where paiId == <raizId>
 * orderBy nome limit LIMITE_FILHOS_FAMILIA_AMAZON + 2`, built from
 * `CAMPOS_INDICE_FILHOS_FAMILIA_AMAZON` and served by the declared
 * `produtos (paiId ASC, nome ASC)` composite. Whole docs, as stored (no converter), each
 * child's id with its raw data.
 *
 * `filhos`: the first {@link LIMITE_FILHOS_FAMILIA_AMAZON} by `nome`, never the root itself.
 * `excedeLimite`: the read found one more, so the family has more children than the page lists.
 * The limit holds two more than the page lists: one to know there are more, and one for a root
 * stored with its own id as `paiId`, which this read returns too. `doCache`: the answer came from
 * this browser's cache.
 *
 * ⚠️ The order also FILTERS: a child stored WITHOUT `nome` is not returned, so its links are
 * not on the page. The produto schema requires `nome` on every document, so such a child exists
 * only outside the schema. An unordered `paiId ==` read would return it, but which children
 * come back under the limit would then not be fixed.
 */
export async function lerFilhosDaFamiliaAmazon(
  db: Firestore,
  raizId: string,
): Promise<{ filhos: ProdutoLidoFamiliaAmazon[]; excedeLimite: boolean; doCache: boolean }> {
  const [campoPai, campoOrdem] = CAMPOS_INDICE_FILHOS_FAMILIA_AMAZON;
  const snap = await getDocs(
    buildQuery(produtoCollection.ref(db, {}).withConverter(null), [
      whereEqual(campoPai, raizId),
      orderByField(campoOrdem),
      limit(LIMITE_FILHOS_FAMILIA_AMAZON + 2),
    ]),
  );
  const filhos = snap.docs.filter((d) => d.id !== raizId);
  return {
    filhos: filhos.slice(0, LIMITE_FILHOS_FAMILIA_AMAZON).map((d) => ({ id: d.id, raw: d.data() })),
    excedeLimite: filhos.length > LIMITE_FILHOS_FAMILIA_AMAZON,
    doCache: snap.metadata.fromCache,
  };
}
