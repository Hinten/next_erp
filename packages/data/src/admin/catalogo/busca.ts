import {
  etapasBuscaProduto,
  gtinFiscal,
  limparTermoBusca,
  parseAsinTerm,
  parseDocumentIdTerm,
  parseMarketplaceIdTerm,
  type EtapaIdentificador,
} from '@delfrance/schemas';
import {
  produtoAmazonLinkCollection,
  produtoCollection,
  produtoMercadoLivreLinkCollection,
  produtoShopeeLinkCollection,
  variacaoMercadoLivreLinkCollection,
} from '../collections';
import {
  CatalogoError,
  fromSnapshot,
  productRef,
  readProducts,
  type Item,
  type LeituraCatalogo,
} from './leitura';

/**
 * Resolve a marketplace term to the produtos that own its link docs — the same
 * three channels as the /produtos search (`consultarVinculos` in apps/web):
 * Mercado Livre (`MLB…`, `MLBU…`, a bare number under every site prefix, a
 * variation id), Shopee (a bare number as `prodshopee.item_id`) and Amazon (an
 * ASIN as `prodAmazon.asin`).
 *
 * A hit returns the produto that OWNS the link doc, as for an ML variation link: a child carries its `paiId` in the summary, and
 * `obter_produto` resolves the family from either id. A Shopee listing link
 * always sits on the anchor; an Amazon link sits on the sellable unit, which
 * can be a variation child.
 *
 * Every shape is a single-field equality on a collection group, served by its
 * declared single-field CG index in `firestore.indexes.json` (Enterprise
 * full-scans an undeclared one, rule 1). These are Admin reads inside a
 * transaction, not web listens, so no `__name__` twin is needed.
 */
async function byLink(ctx: LeituraCatalogo, term: string, step: EtapaIdentificador, limit: number) {
  const ml = parseMarketplaceIdTerm(term);
  const asin = parseAsinTerm(term);
  const parents = produtoMercadoLivreLinkCollection.groupQuery(ctx.db);
  const children = variacaoMercadoLivreLinkCollection.groupQuery(ctx.db);
  const queries = [];
  if (step === 'links')
    queries.push(parents.where('sku', '==', term), children.where('sku', '==', term));
  if (ml) {
    const first = ml.candidates[0]!;
    if (first.startsWith('MLBU'))
      queries.push(
        parents.where('userProductId', '==', first),
        children.where('userProductId', '==', first),
      );
    else
      queries.push(
        parents.where('id', 'in', ml.candidates),
        children.where('itemId', 'in', ml.candidates),
      );
    if (ml.variationId != null) queries.push(children.where('id', '==', ml.variationId));
  }
  // `item_id` is stored as a NUMBER: the string form of the same digits
  // matches nothing, so query the parsed number, never `term`.
  if (ml?.numeroItem != null)
    queries.push(
      produtoShopeeLinkCollection.groupQuery(ctx.db).where('item_id', '==', ml.numeroItem),
    );
  if (asin) queries.push(produtoAmazonLinkCollection.groupQuery(ctx.db).where('asin', '==', asin));
  const snapshots = await Promise.all(queries.map((query) => ctx.tx.get(query.limit(limit))));
  const ids = new Set<string>();
  for (const snap of snapshots)
    for (const doc of snap.docs) {
      const owner = doc.ref.parent.parent;
      if (owner?.parent.path === produtoCollection.resolvePath({})) ids.add(owner.id);
    }
  const items = await readProducts(ctx, [...ids].slice(0, limit));
  return {
    items: [...items.values()],
    truncated: snapshots.some((s) => s.size === limit) || ids.size > limit,
  };
}

export const MODOS_BUSCA = ['automatico', 'nome', 'codigo', 'documento', 'anuncio'] as const;

/**
 * Finds products by what identifies them: document id, SKU or GTIN, a marketplace
 * id, or the start of the name (case-sensitive). `automatico` tries the steps the
 * product picker does, in its order, and stops at the first that finds something.
 *
 * Its text-search steps are skipped: Enterprise search stages cannot run in an
 * Admin transaction.
 */
export async function buscarPorIdentificador(
  ctx: LeituraCatalogo,
  {
    termo,
    limite,
    modo = 'automatico',
    vinculos,
  }: {
    termo: string;
    limite: number;
    modo?: (typeof MODOS_BUSCA)[number];
    /** May it read the links to marketplace accounts? If not, a listing id is refused. */
    vinculos: boolean;
  },
): Promise<{ etapa: string | null; itens: Item[]; truncado: boolean }> {
  const nada = { etapa: null, itens: [], truncado: false };
  const term = limparTermoBusca(termo);
  if (!term) return nada;
  const collection = produtoCollection.ref(ctx.db, {});
  const steps =
    modo === 'automatico'
      ? etapasBuscaProduto(term, 'seletor')
      : [modo === 'nome' ? 'prefixo' : modo];
  const limit = limite + 1;
  for (const step of steps) {
    let found: Item[] = [];
    let truncated = false;
    if (step === 'documento') {
      const id = parseDocumentIdTerm(term)?.id;
      if (!id) continue;
      const doc = await ctx.tx.get(productRef(ctx, id));
      if (doc.exists) found.push(fromSnapshot(doc));
    } else if (step === 'codigo') {
      const fields = gtinFiscal(term) ? ['gtin', 'sku'] : ['sku'];
      const results = await Promise.all(
        fields.map((field) => ctx.tx.get(collection.where(field, '==', term).limit(limit))),
      );
      found = results.flatMap((r) => r.docs.map((s) => fromSnapshot(s)));
    } else if (step === 'prefixo') {
      const snap = await ctx.tx.get(
        collection
          .where('nome', '>=', term)
          .where('nome', '<=', term + '\uf8ff')
          .orderBy('nome')
          .limit(limit),
      );
      found = snap.docs.map((s) => fromSnapshot(s));
    } else if (step === 'links' || step === 'anuncio') {
      if (!vinculos) {
        if (step === 'anuncio')
          throw new CatalogoError(
            'É necessário acesso de leitura a integrações para buscar anúncios.',
          );
        continue;
      }
      const links = await byLink(ctx, term, step, limit);
      found = links.items;
      truncated = links.truncated;
    } else continue;
    const unique = [...new Map(found.map((p) => [p.id, p])).values()];
    if (unique.length || truncated)
      return {
        etapa: step,
        itens: unique.slice(0, limite),
        truncado: truncated || unique.length > limite,
      };
  }
  return nada;
}
