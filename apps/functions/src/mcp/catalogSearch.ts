import { z } from 'zod';
import { PERM } from '@delfrance/auth';
import {
  categoriaCollection,
  grupoDeVariacoesCollection,
  integracaoCollection,
  listaDePrecosCollection,
  produtoAmazonLinkCollection,
  produtoCollection,
  produtoMercadoLivreLinkCollection,
  produtoShopeeLinkCollection,
  variacaoMercadoLivreLinkCollection,
} from '@delfrance/data/admin/collections';
import {
  etapasBuscaProduto,
  gtinFiscal,
  INTEGRACAO_TIPO_LABELS,
  limparTermoBusca,
  MAX_PRODUTOS_BUSCA,
  parseAsinTerm,
  parseDocumentIdTerm,
  parseMarketplaceIdTerm,
  type EtapaIdentificador,
} from '@delfrance/schemas';
import {
  catalogId,
  catalogTool,
  dimensoesNaTransacao,
  readFamily,
  readExtra,
  readProducts,
  summary,
  productFields,
  extraFields,
  mediaView,
  fromSnapshot,
  productRef,
  productLink,
} from './catalogBase';
import { McpError, type ToolContext } from './types';

/**
 * Resolve a marketplace term to the produtos that own its link docs — the same
 * three channels as the /produtos search (`consultarVinculos` in apps/web):
 * Mercado Livre (`MLB…`, `MLBU…`, a bare number under every site prefix, a
 * variation id), Shopee (a bare number as `prodshopee.item_id`) and Amazon (an
 * ASIN as `prodAmazon.asin`).
 *
 * A hit returns the produto that OWNS the link doc, as this tool always has for
 * an ML variation link: a child carries its `paiId` in the summary, and
 * `obter_produto` resolves the family from either id. A Shopee listing link
 * always sits on the anchor; an Amazon link sits on the sellable unit, which
 * can be a variation child.
 *
 * Every shape is a single-field equality on a collection group, served by its
 * declared single-field CG index in `firestore.indexes.json` (Enterprise
 * full-scans an undeclared one, rule 1). These are Admin reads inside a
 * transaction, not web listens, so no `__name__` twin is needed.
 */
async function byLink(ctx: ToolContext, term: string, step: EtapaIdentificador, limit: number) {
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

const searchSchema = z.strictObject({
  termo: z.string().max(500),
  limite: z.number().int().min(1).max(MAX_PRODUTOS_BUSCA).default(15),
  modo: z.enum(['automatico', 'nome', 'codigo', 'documento', 'anuncio']).default('automatico'),
});
export const buscarProdutos = catalogTool(
  'Busque por prefixo do nome, SKU ou GTIN exato, ID ou caminho do produto, código ML ou MLBU, ID do anúncio Shopee ou ASIN da Amazon. Retorna os IDs reais. Não use coincidências ambíguas para editar.',
  searchSchema,
  'read',
  async (ctx, { termo, limite, modo }) => {
    const term = limparTermoBusca(termo);
    if (!term) throw new McpError('Informe um termo de busca.');
    const collection = produtoCollection.ref(ctx.db, {});
    const steps =
      modo === 'automatico'
        ? etapasBuscaProduto(term, 'seletor')
        : [modo === 'nome' ? 'prefixo' : modo];
    const limit = limite + 1;
    for (const step of steps) {
      let found = [];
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
        if ((ctx.bits & PERM.integracao.read) === 0n) {
          if (step === 'anuncio')
            throw new McpError(
              'É necessário acesso de leitura a integrações para buscar anúncios.',
            );
          continue;
        }
        const links = await byLink(ctx, term, step, limit);
        found = links.items;
        truncated = links.truncated;
      } else continue; // Enterprise text-search stages cannot run in an Admin transaction.
      const unique = [...new Map(found.map((p) => [p.id, summary(p)])).values()];
      if (unique.length || truncated)
        return {
          preview: {
            etapa: step,
            produtos: unique.slice(0, limite),
            truncado: truncated || unique.length > limite,
          },
        };
    }
    return { preview: { produtos: [], truncado: false } };
  },
);

export const obterProduto = catalogTool(
  'Consulte o cadastro completo por ID do pai ou de uma variação: campos, descrição (extraData), custo, preços, variações e os índices de fotos, vídeos e anexos usados por ver_foto_produto, organizar_fotos e organizar_midia. As fotos de referência ficam em listar_fotos_referencia.',
  z.strictObject({ produtoId: catalogId }),
  'read',
  async (ctx, { produtoId }) => {
    const selected = fromSnapshot(await ctx.tx.get(productRef(ctx, produtoId)));
    const family = await readFamily(ctx, selected.data.paiId || produtoId);
    const extra = await readExtra(ctx, family.parent.id);
    // A kit's weight and box are computed from its components (#2358), never its
    // stored copy. Every child's parent is a root here, so a family with no kit
    // costs no extra read.
    const dimensoes = await dimensoesNaTransacao(ctx, [family.parent, ...family.children]);
    return {
      preview: {
        produtoId: family.parent.id,
        selecionado: produtoId,
        forma: family.forma,
        ...productFields(family.parent.data, dimensoes.get(family.parent.id)),
        extraData: extra.data ? extraFields.parse(extra.data) : null,
        ...mediaView(family.parent.data),
        variacoes: family.children.map((c) => ({
          produtoId: c.id,
          ...productFields(c.data, dimensoes.get(c.id)),
        })),
      },
      links: [productLink(family.parent.id)],
    };
  },
);

/** The account fields an agent may see. Everything else on the document stays unread. */
export const CONTA_FIELDS = ['nome', 'tipo', 'ativo'] as const;
export function contaView(id: string, raw: unknown) {
  const { nome, tipo, ativo } = integracaoCollection.parseRead(raw);
  return { integracaoId: id, nome, tipo: INTEGRACAO_TIPO_LABELS[tipo], ativo };
}

const OPCOES = {
  variacoes: { handle: grupoDeVariacoesCollection, permission: 0n, recusa: '' },
  precos: { handle: listaDePrecosCollection, permission: 0n, recusa: '' },
  contas: {
    handle: integracaoCollection,
    permission: PERM.integracao.read,
    recusa: 'É necessário acesso de leitura a integrações para listar contas.',
  },
  categorias: {
    handle: categoriaCollection,
    permission: PERM.categoria.read,
    recusa: 'É necessário acesso de leitura a categorias para listar categorias.',
  },
};
export const opcoesCatalogo = catalogTool(
  'Consulte por prefixo do nome: grupos e respectivas opções de variação, listas de preço ativas, contas de venda ou categorias de produto.',
  z.strictObject({
    prefixo: z.string().max(180).default(''),
    tipo: z.enum(['variacoes', 'precos', 'contas', 'categorias']),
  }),
  'read',
  async (ctx, { prefixo, tipo }) => {
    const { handle, permission, recusa } = OPCOES[tipo];
    if ((ctx.bits & permission) !== permission) throw new McpError(recusa);
    const byName = handle.ref(ctx.db, {}).orderBy('nome');
    const range = prefixo ? byName.startAt(prefixo).endAt(prefixo + '\uf8ff') : byName;
    const snap = await ctx.tx.get(
      (tipo === 'contas' ? range.select(...CONTA_FIELDS) : range).limit(31),
    );
    return {
      preview: {
        truncado: snap.size > 30,
        opcoes: snap.docs.slice(0, 30).flatMap((s): Record<string, unknown>[] => {
          if (tipo === 'contas') return [contaView(s.id, s.data())];
          if (tipo === 'categorias') {
            const { nome, nomeCompleto } = categoriaCollection.parseRead(s.data());
            return [{ categoriaId: s.id, nome, nomeCompleto }];
          }
          if (tipo === 'precos') {
            const lista = listaDePrecosCollection.parseRead(s.data());
            return lista.ativo ? [{ listaId: s.id, nome: lista.nome }] : [];
          }
          const group = grupoDeVariacoesCollection.parseRead(s.data());
          return [
            {
              grupoId: s.id,
              nome: group.nome,
              opcoes:
                group.variacoes?.map(({ id, nome, codigo }) => ({
                  varianteId: id,
                  nome,
                  codigo: codigo ?? null,
                })) ?? [],
            },
          ];
        }),
      },
    };
  },
);
