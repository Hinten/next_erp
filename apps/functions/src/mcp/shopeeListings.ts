import { z } from 'zod';
import {
  ALVO_EDICAO_SHOPEE,
  anuncioShopeeEditavel,
  camposDoRascunhoShopee,
  decidirCriacaoShopee,
  decidirEdicaoShopee,
  edicaoErpPendenteShopee,
  ehRascunhoShopee,
  estadoPublicacaoRascunhoShopee,
  itemIdEnderecavelShopee,
  lerAtributosArmazenadosShopee,
  marcaParaRascunhoShopee,
  MAX_DESCRIPTION_RASCUNHO_SHOPEE,
  MAX_ITEM_NAME_RASCUNHO_SHOPEE,
  conteudoRascunhoShopeeSchema,
  pendenciasDoRascunhoShopee,
  textoDaPendenciaRascunhoShopee,
  toOuterRef,
  vinculosQueExigemConfirmacaoShopee,
  type CamposRascunhoShopee,
} from '@delfrance/schemas';
import {
  shopeeCategoryId,
  shopeeDocumentId,
  type ShopeePreflight,
  type ShopeePreflightCategoria,
  type ShopeePreflightResult,
} from '@delfrance/schemas/shopee-preflight';
import {
  integracaoCollection,
  produtoShopeeLinkCollection,
} from '@delfrance/data/admin/collections';
import { digest } from './auth';
import { edit, see } from './mlCommon';
import { Problems } from './problems';
import {
  applyShopeeAttributes,
  attributeProblems,
  shopeeAttributeChanges,
  storedAttributesView,
} from './shopeeAttributes';
import { categoryPath, shopeeCategoryView } from './shopeeCategories';
import { shopeeAccount, shopeeBrands, shopeeProduct } from './shopeeCommon';
import { McpError, type Tool, type ToolContext } from './types';

const target = z.strictObject({
  integracaoId: shopeeDocumentId,
  produtoId: shopeeDocumentId,
  linkDocId: shopeeDocumentId.nullish(),
});
const audit = target.extend({
  online: z.boolean().default(true),
  categoria: shopeeCategoryId.nullish(),
});
const propose = target.extend({
  novo: z.boolean().default(false),
  motivo: z.string().trim().min(1).max(800),
  item_name: z.string().trim().min(1).max(MAX_ITEM_NAME_RASCUNHO_SHOPEE).optional(),
  description: z.string().max(MAX_DESCRIPTION_RASCUNHO_SHOPEE).nullable().optional(),
  category_id: shopeeCategoryId.optional(),
  brand_id: z.number().int().nonnegative().optional(),
  attributes: shopeeAttributeChanges.optional(),
});
type Audit = z.infer<typeof audit>;
type Remote = ShopeePreflightResult | null;
type Produto = Awaited<ReturnType<typeof shopeeProduct>>;

export function shopeeListingRead(
  name: string,
  input: Record<string, unknown>,
): ShopeePreflight['consulta'] | undefined {
  if (name === 'auditar_anuncios_shopee') {
    const r = audit.parse(input);
    if (!r.online) return undefined;
    const { produtoId, linkDocId, categoria } = r;
    return {
      tipo: 'anuncio',
      produtoId,
      linkDocId: linkDocId ?? null,
      categoria: categoria ?? null,
    };
  }
  if (name === 'propor_anuncio_shopee') {
    const { produtoId, linkDocId, category_id } = propose.parse(input);
    return {
      tipo: 'anuncio',
      produtoId,
      linkDocId: linkDocId ?? null,
      categoria: category_id ?? null,
    };
  }
  return undefined;
}

const daCategoria = (remote: Remote, id: number | null) =>
  remote?.categorias?.find((c) => c.categoryId === id);

/** The five fields the agent proposes, with the names the operator reads. */
function listingView(campos: CamposRascunhoShopee, remote: Remote) {
  const categoria = daCategoria(remote, campos.category_id);
  const { marca } = campos;
  return {
    item_name: campos.item_name,
    description: campos.description,
    category_id: campos.category_id,
    categoria: categoria ? categoryPath(categoria) : null,
    brand_id: marca?.brand_id ?? null,
    marca:
      marca === null
        ? null
        : marca.brand_id === 0
          ? 'Sem marca'
          : (marca.original_brand_name ?? 'Marca ' + String(marca.brand_id)),
    attributes: storedAttributesView(campos.attributes, categoria ?? null),
  };
}

/** What would still stop the publish, as far as the ERP can tell. Never a refusal here. */
function pending(
  campos: CamposRascunhoShopee,
  rascunho: boolean,
  { produto, descricao }: Produto,
  categoria: ShopeePreflightCategoria | undefined,
) {
  const issues = pendenciasDoRascunhoShopee(campos, {
    nomeProduto: produto.nome,
    descricaoProduto: descricao,
    limites: categoria?.limites ?? null,
    arvore: categoria?.isLeaf ? categoria : null,
  })
    // The brand rule is a draft's: a published listing keeps the one it has on Shopee.
    .filter((p) => rascunho || p.tipo !== 'marca-nao-escolhida')
    .map(textoDaPendenciaRascunhoShopee);
  if (campos.category_id !== null) {
    if (!categoria) issues.push('A categoria gravada não existe na Shopee.');
    else if (!categoria.isLeaf) issues.push('A categoria não é final.');
    else
      issues.push(
        ...attributeProblems(categoria, lerAtributosArmazenadosShopee(campos.attributes).atributos),
      );
  }
  if (!produto.fotos?.length) issues.push('Produto sem foto.');
  return issues;
}

/** The preflight's row of one link, refusing an answer about another version of it. */
function liveRow(remote: ShopeePreflightResult, linkDocId: string, raw: Record<string, unknown>) {
  const row = remote.anuncios?.find((a) => a.linkDocId === linkDocId);
  if (!row || row.itemId !== itemIdEnderecavelShopee(raw.item_id))
    throw new McpError('O anúncio mudou durante a consulta.');
  return row;
}

async function readListings(ctx: ToolContext, r: Audit, diagnose: boolean) {
  const remote = await shopeeAccount(ctx, r.integracaoId);
  const lido = await shopeeProduct(ctx, r.produtoId, r.integracaoId);
  const selected = lido.daConta.filter((v) => !r.linkDocId || v.id === r.linkDocId);
  if (r.linkDocId && !selected.length)
    throw new McpError('Anúncio não encontrado neste produto e conta.');
  const now = Date.now();
  const anuncios = selected.map(({ id, data }) => {
    const campos = camposDoRascunhoShopee(data);
    const rascunho = ehRascunhoShopee(data);
    const kit = data.kitNativo === true;
    return {
      linkDocId: id,
      item_id: itemIdEnderecavelShopee(data.item_id),
      tipo: kit ? 'kitNativo' : rascunho ? 'rascunho' : 'publicado',
      editavel: rascunho || anuncioShopeeEditavel(data),
      status: data.item_status ?? null,
      estado: data.estadoAnuncio ?? null,
      ...(rascunho ? { publicacao: estadoPublicacaoRascunhoShopee(data, now).tipo } : {}),
      edicaoNaoEnviada: edicaoErpPendenteShopee(data),
      ...listingView(campos, remote),
      canaisDeEnvio: campos.logistic_info,
      ...(remote
        ? {
            pendencias: kit
              ? []
              : pending(campos, rascunho, lido, daCategoria(remote, campos.category_id)),
            naShopee: liveRow(remote, id, data).aoVivo,
          }
        : {}),
    };
  });
  return {
    preview: {
      produtoId: r.produtoId,
      integracaoId: r.integracaoId,
      nomeDoProduto: lido.produto.nome,
      anuncios,
      ...(diagnose
        ? {
            consulta: remote ? 'Shopee e ERP' : 'Apenas ERP',
            categorias: (remote?.categorias ?? []).map(shopeeCategoryView),
          }
        : {}),
    },
    links: ['/produtos/' + r.produtoId],
    warnings: [
      ...(diagnose
        ? ['Diagnóstico sem publicação. A validação final ocorre no envio pelo ERP.']
        : []),
      ...(anuncios.length
        ? []
        : [
            'Este produto não tem anúncio nesta conta. Para criar um, escolha a categoria com buscar_categorias_shopee e use propor_anuncio_shopee com novo = true.',
          ]),
    ],
  };
}

/** The fields this proposal writes, or a refusal with everything there is to fix. */
async function patchOf(
  ctx: ToolContext,
  r: z.infer<typeof propose>,
  atual: CamposRascunhoShopee,
  remote: ShopeePreflightResult,
) {
  const problems = new Problems();
  const patch: Record<string, unknown> = {};
  if (r.item_name !== undefined) patch.item_name = r.item_name;
  if (r.description !== undefined) patch.description = r.description;

  const trocou = r.category_id !== undefined && r.category_id !== atual.category_id;
  const categoria = daCategoria(remote, r.category_id ?? atual.category_id);
  if (r.category_id !== undefined && !categoria?.isLeaf)
    problems.add('Escolha uma categoria final da Shopee com buscar_categorias_shopee.');
  else if (trocou) {
    patch.category_id = r.category_id;
    if (atual.attributes?.length && !r.attributes)
      problems.add(
        'Trocar a categoria apaga os atributos atuais. Envie junto, em attributes, os da nova categoria.',
      );
  }
  if (r.attributes) {
    if (categoria?.isLeaf) {
      const guardados = trocou ? [] : lerAtributosArmazenadosShopee(atual.attributes).atributos;
      const novos = await problems.run(() =>
        applyShopeeAttributes(categoria, guardados, r.attributes!),
      );
      patch.attributes = novos?.length ? novos : null;
    } else if (r.category_id === undefined)
      problems.add(
        'Os atributos dependem de uma categoria final. Escolha uma com buscar_categorias_shopee e envie category_id.',
      );
  }
  if (r.brand_id !== undefined && r.brand_id !== atual.marca?.brand_id) {
    const marca =
      r.brand_id === 0
        ? { brand_id: 0, original_brand_name: null }
        : (await shopeeBrands(ctx, r.integracaoId))
            .filter((m) => m.brandId === r.brand_id)
            .map(marcaParaRascunhoShopee)[0];
    if (marca) patch.marca = marca;
    else problems.add('Marca não cadastrada nesta conta. Escolha uma com buscar_marcas_shopee.');
  }
  problems.done();
  return conteudoRascunhoShopeeSchema.omit({ logistic_info: true }).parse(patch);
}

export const shopeeListingTools: Record<string, Tool> = {
  consultar_anuncios_shopee: {
    kind: 'read',
    permissions: see,
    description:
      'Consulte os rascunhos e anúncios de um produto numa conta da Shopee, como estão no ERP, sem perguntar à Shopee. Para ver nomes de categoria e atributos e as pendências, use auditar_anuncios_shopee.',
    schema: target,
    run: (ctx, raw) => readListings(ctx, { ...target.parse(raw), online: false }, false),
  },
  auditar_anuncios_shopee: {
    kind: 'read',
    permissions: see,
    description:
      'Revise até dez anúncios de um produto numa conta da Shopee: pendências, atributos da categoria e o que está no ar na Shopee. Leia antes de propor_anuncio_shopee. Não grava nada.',
    schema: audit,
    run: (ctx, raw) => readListings(ctx, audit.parse(raw), true),
  },
  propor_anuncio_shopee: {
    kind: 'proposal',
    permissions: edit,
    description:
      'Proponha uma correção num rascunho ou anúncio publicado da Shopee (linkDocId), ou prepare um novo rascunho (novo = true): título, descrição, categoria, marca e atributos. A aprovação salva no ERP; publicar ou republicar é do operador. Não altera preço, estoque, fotos nem canais de envio.',
    schema: propose,
    async run(ctx, raw) {
      const r = propose.parse(raw);
      const { integracaoId, produtoId } = r;
      if (!!r.linkDocId === r.novo)
        throw new McpError('Informe o vínculo existente ou peça explicitamente um novo anúncio.');
      const remote = await shopeeAccount(ctx, integracaoId);
      if (!remote) throw new McpError('Confirme os metadados da Shopee.');
      const lido = await shopeeProduct(ctx, produtoId, integracaoId);
      const found = r.novo ? undefined : lido.daConta.find((v) => v.id === r.linkDocId);
      if (!r.novo && !found) throw new McpError('Vínculo ausente ou de outra conta.');
      if (found?.data.kitNativo === true)
        throw new McpError(
          'Este anúncio é um kit nativo da Shopee, que o MCP não edita. Use a tela do produto.',
        );
      if (found) liveRow(remote, found.id, found.data);

      // The editor's own id shape, derived from the proposal so that a retry reuses it.
      const linkDocId = found?.id ?? digest(ctx.id).slice(0, 20);
      const ref = produtoShopeeLinkCollection.docRef(ctx.db, { produtoId }, linkDocId);
      if (!found && (await ctx.tx.get(ref)).exists)
        throw new McpError('O identificador deste anúncio já está em uso.');

      const atual = camposDoRascunhoShopee(found?.data ?? {});
      const patch = await patchOf(ctx, r, atual, remote);
      const rascunho = !found || ehRascunhoShopee(found.data);
      // ⚠️ The clock of THIS run, never `ctx.now` (when the proposal was created): the
      // publish lock is read at it and the stamps hold it. It is not in the preview,
      // which the approval compares with the reviewed one.
      const nowMs = Date.now();
      const decisao = found
        ? decidirEdicaoShopee({
            raw: found.data,
            integracaoId,
            linkDocId,
            alvo: rascunho ? ALVO_EDICAO_SHOPEE.rascunho : ALVO_EDICAO_SHOPEE.anuncio,
            base: atual,
            patch,
            nowMs,
          })
        : decidirCriacaoShopee({
            produto: lido.bruto,
            vinculos: lido.vinculos,
            integracaoId,
            contaOuterRef: toOuterRef(integracaoCollection.docPath({}, integracaoId)),
            produtoId,
            linkDocId,
            conteudo: patch,
            // Asked of the operator below, as a confirmation of the review.
            confirmarSegundoAnuncio: true,
            nowMs,
          });
      if (decisao.tipo === 'recusa') throw new McpError(decisao.recusa.mensagem);
      if (decisao.tipo === 'sem-mudanca') throw new McpError('Nenhuma alteração no anúncio.');
      const escrita = 'escrita' in decisao ? decisao.escrita : decisao.dados;
      const depois = camposDoRascunhoShopee({ ...found?.data, ...escrita });
      const outros = found
        ? []
        : vinculosQueExigemConfirmacaoShopee(lido.vinculos, integracaoId, linkDocId);
      return {
        preview: {
          produtoId,
          integracaoId,
          linkDocId,
          itemId: found ? itemIdEnderecavelShopee(found.data.item_id) : null,
          shopId: remote.shopId,
          tipo: !found ? 'novo' : rascunho ? 'rascunho' : 'publicado',
          motivo: r.motivo,
          antes: found ? listingView(atual, remote) : null,
          depois: listingView(depois, remote),
          pendencias: pending(depois, rascunho, lido, daCategoria(remote, depois.category_id)),
        },
        warnings: [
          rascunho
            ? 'A aprovação salva o rascunho no ERP. Para enviar à Shopee, use «Publicar» na aba Shopee do produto.'
            : 'A aprovação salva no ERP. O anúncio só muda na Shopee depois de «Republicar» na aba Shopee do produto.',
        ],
        confirmations: outros.length
          ? ['Criar mais um anúncio para este produto na mesma conta da Shopee.']
          : [],
        links: ['/produtos/' + produtoId],
        apply: () => {
          if (found) ctx.tx.update(ref, produtoShopeeLinkCollection.parseMerge(escrita));
          else ctx.tx.create(ref, produtoShopeeLinkCollection.parse(escrita));
        },
      };
    },
  },
};
