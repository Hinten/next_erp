import { FirebaseError } from 'firebase/app';
import { getDoc, getDocs, type Firestore } from 'firebase/firestore';
import { buildQuery, groupQuery, limit as limitConstraint, whereEqual } from '@delfrance/data';
import {
  type Produto,
  gtinFiscal,
  parseDocumentIdTerm,
  parseMarketplaceIdTerm,
  limparTermoBusca,
  MAX_PRODUTOS_BUSCA,
  type EtapaIdentificador,
  parseProdutoMercadoLivreOuterRef,
} from '@delfrance/schemas';
import type { SearchIdResolution } from '@delfrance/ui';
import { produtoCollection } from '@/lib/data/produtoCollection';
import { produtoMercadoLivreLinkCollection } from '@/lib/data/produtoMercadoLivreLinkCollection';
import { variacaoMercadoLivreLinkCollection } from '@/lib/data/variacaoMercadoLivreLinkCollection';
import { getDocsByIds } from '@/lib/data/getDocsByIds';
import { lookupByValue } from '@/lib/data/lookupByValue';

/** Dedupe, cap, and report whether the cap threw anything away. */
function limitarIds(
  bruto: ReadonlyArray<string | null | undefined>,
  cap: number,
): { ids: string[]; truncated: boolean } {
  const unicos = new Set<string>();
  for (const id of bruto) if (id) unicos.add(id);
  const todos = [...unicos];
  // ⚠️ Dedupe BEFORE the cap. The same produto legitimately matches several of
  // the queries below (its SKU and its listing id), so capping the raw list
  // would both drop real matches and report a truncation that never happened.
  return { ids: todos.slice(0, cap), truncated: todos.length > cap };
}

export {
  parseDocumentIdTerm,
  parseMarketplaceIdTerm,
  limparTermoBusca,
  MAX_PRODUTOS_BUSCA,
  etapasBuscaProduto,
  filtroSkuProduto,
  type EtapaIdentificador,
  type EtapaProduto,
  type DocumentIdTerm,
  type MarketplaceIdTerm,
} from '@delfrance/schemas';

export interface ProdutoEncontrado {
  id: string;
  data: Produto;
}

export async function consultarProduto(
  db: Firestore,
  term: string,
  etapa: 'codigo' | 'documento',
  limit: number,
): Promise<ProdutoEncontrado[]> {
  if (etapa === 'documento') {
    const doc = parseDocumentIdTerm(term);
    if (!doc) return [];
    const snap = await getDoc(produtoCollection.docRef(db, {}, doc.id)).catch((err: unknown) => {
      // Only a speculative offline point miss may fall through to cached queries.
      if (!doc.fromPath && err instanceof FirebaseError && err.code === 'unavailable') return null;
      throw err;
    });
    return snap?.exists() ? [{ id: snap.id, data: snap.data() }] : [];
  }
  // The equality must read the CLEANED term: an invisible character left in
  // would make `sku == term` miss a code that looks identical on screen.
  const codigo = limparTermoBusca(term);
  const fields = gtinFiscal(codigo) ? ['gtin', 'sku'] : ['sku'];
  const matches = await Promise.all(
    fields.map(async (field) => {
      const snap = await getDocs(
        buildQuery(produtoCollection.ref(db, {}), [
          whereEqual(field, codigo),
          limitConstraint(limit),
        ]),
      );
      return snap.docs.map((d) => ({ id: d.id, data: d.data() }));
    }),
  );
  return matches.flat();
}

/** Resolve one marketplace stage. Pickers can select a child directly. */
export async function consultarVinculos(
  db: Firestore,
  term: string,
  etapa: 'anuncio' | 'links',
  limit: number,
  parents: boolean,
) {
  const codigo = limparTermoBusca(term);
  const item = parseMarketplaceIdTerm(codigo);
  const pml = groupQuery(db, 'produtoMercadoLivre', produtoMercadoLivreLinkCollection.converter);
  const variacao = groupQuery(
    db,
    'variacaoMercadoLivre',
    variacaoMercadoLivreLinkCollection.converter,
  );
  const semOuterRef: string[] = [];
  const consultas: Promise<(string | undefined)[]>[] = [];
  function buscar(field: string, variationField: string, value: string | string[]) {
    if (typeof value !== 'string') {
      buscarCandidatos(field, variationField, value);
      return;
    }
    consultas.push(
      getDocs(buildQuery(pml, [whereEqual(field, value), limitConstraint(limit)])).then((snap) =>
        snap.docs.map((d) => d.ref.parent.parent?.id),
      ),
    );
    buscarVariacao(whereEqual(variationField, value));
  }
  function buscarVariacao(filter: ReturnType<typeof whereEqual>) {
    consultas.push(
      getDocs(buildQuery(variacao, [filter, limitConstraint(limit)])).then((snap) =>
        snap.docs.map((d) => idDaVariacao(d.ref, () => d.data().produtoMercadoLivreOuterRef)),
      ),
    );
  }
  /**
   * An item id is looked up under EVERY site prefix it could carry — an `in`,
   * and on Firestore Enterprise a Listen `in` walks the whole collection group
   * whatever index exists (see `lookupByValue`). So these two run as one-shot
   * pipelines; the `==` lookups above stay Listens, rescued by their
   * `(field, __name__)` indexes.
   */
  function buscarCandidatos(field: string, variationField: string, candidates: string[]) {
    consultas.push(
      lookupByValue(db, {
        source: { group: 'produtoMercadoLivre', handle: produtoMercadoLivreLinkCollection },
        where: { field, op: 'in', value: candidates },
        limit,
      }).then((rows) => rows.map((r) => r.ref.parent.parent?.id)),
      lookupByValue(db, {
        source: { group: 'variacaoMercadoLivre', handle: variacaoMercadoLivreLinkCollection },
        where: { field: variationField, op: 'in', value: candidates },
        limit,
      }).then((rows) =>
        rows.map((r) => idDaVariacao(r.ref, () => r.data.produtoMercadoLivreOuterRef)),
      ),
    );
  }
  /**
   * A variation link lives under the CHILD; with `parents` its outer ref names
   * the anchor. The ref is read only then — a picker never needs the data.
   */
  function idDaVariacao(
    ref: { parent: { parent: { id: string } | null } },
    lerOuterRef: () => unknown,
  ) {
    const child = ref.parent.parent?.id;
    if (!parents) return child;
    const anchor = parseProdutoMercadoLivreOuterRef(lerOuterRef());
    if (!anchor && child) semOuterRef.push(child);
    return anchor?.produtoId;
  }
  if (etapa === 'links') buscar('sku', 'sku', codigo);
  if (item) {
    const id = item.candidates[0]!;
    if (id.startsWith('MLBU')) buscar('userProductId', 'userProductId', id);
    else buscar('id', 'itemId', item.candidates);
    if (item.variationId !== null) buscarVariacao(whereEqual('id', item.variationId));
  }
  const ids = (await Promise.all(consultas)).flat();
  if (semOuterRef.length) {
    const filhos = await getDocsByIds(db, produtoCollection, semOuterRef.slice(0, limit));
    for (const [id, filho] of filhos) ids.push(filho.paiId ?? id);
  }
  return ids.filter((id): id is string => !!id);
}

export async function resolverEtapaProduto(
  db: Firestore,
  term: string,
  etapa: EtapaIdentificador,
  cap = MAX_PRODUTOS_BUSCA,
): Promise<SearchIdResolution> {
  const ids =
    etapa === 'codigo' || etapa === 'documento'
      ? (await consultarProduto(db, term, etapa, cap + 1)).map((row) => row.data.paiId ?? row.id)
      : await consultarVinculos(db, term, etapa, cap + 1, true);
  return limitarIds(ids, cap);
}
