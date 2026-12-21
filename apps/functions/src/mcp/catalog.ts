import { isDeepStrictEqual } from 'node:util';
import { z } from 'zod';
import { PERM } from '@delfrance/auth';
import {
  categoriaCollection,
  produtoCollection,
  produtoExtraDataCollection,
} from '@delfrance/data/admin/collections';
import { buildMembroUnicoWriteOps, saveProdutoExtraData } from '@delfrance/data/produto';
import { createAdminProdutoPort } from './catalogPort';
import {
  CAMPOS_DIMENSOES_KIT,
  googleMerchantDataSchema,
  planejarSincronizacaoDoMembroUnico,
  produtoExtraDataSchema,
  produtoPageSchema,
  produtoSchema,
} from '@delfrance/schemas';
import {
  catalogId,
  catalogTool,
  extraFields,
  guardFamily,
  productFields,
  productLink,
  productRef,
  readChildren,
  readExtra,
  readFamily,
  recipeView,
  validateProduct,
  version,
} from './catalogBase';
import {
  auditarKit,
  componentInfo,
  loadComponents,
  matchRecipes,
  proporKit,
  recipeInput,
  recipePlan,
  validateStoredRecipes,
} from './catalogKit';
import { newProductMedia, planNewProductMedia } from './catalogMedia';
import { initialPrices, proporPrecos, simularPrecos } from './catalogPrices';
import { buscarProdutos, obterProduto, opcoesCatalogo } from './catalogSearch';
import {
  applyChildren,
  dimensoesDaPrevia,
  planVariants,
  previewChild,
  proporAlteracaoVariacoes,
  proporVariacoes,
  simularVariacoes,
  skuInput,
  validateSkus,
  variantSelection,
  type ChildPlan,
} from './catalogVariants';
import { chartForNewProduct, productChart } from './mlCharts';
import { skuLivre, sorteioDaProposta } from './catalogSku';
import { McpError, type Tool, type ToolContext } from './types';

const extra = produtoExtraDataSchema.shape;
const merchant = googleMerchantDataSchema.shape;
const merchantText = z.string().trim().max(750).nullable();
const merchantInput = z
  .strictObject({
    id: merchantText,
    title: z.string().trim().max(150).nullable(),
    google_product_category: merchantText,
    product_type: merchantText,
    age_group: merchant.age_group.removeDefault(),
    gender: merchant.gender.removeDefault(),
    material: z.string().trim().max(200).nullable(),
    pattern: z.string().trim().max(100).nullable(),
  })
  .partial();
const extraInput = z
  .strictObject({
    descricao: extra.descricao.removeDefault(),
    marca: extra.marca.removeDefault(),
    metaDescricao: extra.metaDescricao.removeDefault(),
    keyWords: z.array(z.string().max(255)).max(100).nullable(),
    youtube: extra.youtube.removeDefault(),
    condicao: extra.condicao.removeDefault(),
    coteudoAdulto: extra.coteudoAdulto.removeDefault(),
    itensNoKit: z.number().int().positive().nullable(),
    googleMerchantData: merchantInput.nullable(),
  })
  .partial();
const shape = produtoSchema.shape;
const measure = z.number().positive().max(999999).nullable();
const fields = z
  .strictObject({
    nome: shape.nome.trim().min(1),
    sku: skuInput,
    gtin: shape.gtin.removeDefault(),
    codPai: shape.codPai.removeDefault(),
    codFornecedor: shape.codFornecedor.removeDefault(),
    categoriaId: catalogId.nullable(),
    custo: z.number().positive().max(99999999),
    alturaCm: measure,
    larguraCm: measure,
    profundidadeCm: measure,
    pesoLiquidoKg: measure,
    pesoBrutoKg: measure,
    crossdocking: shape.crossdocking.removeDefault(),
    ehUsado: shape.ehUsado.removeDefault(),
    ofereceFreteGratis: shape.ofereceFreteGratis.removeDefault(),
    publicado: shape.publicado.removeDefault(),
    propagatePriceToChildren: shape.propagatePriceToChildren.removeDefault(),
    extraData: extraInput,
  })
  .partial();

// Patches are allowlists with default-free fields. Missing fields must never clear a sibling.
async function prepare(
  ctx: ToolContext,
  { categoriaId, extraData, ...values }: z.infer<typeof fields>,
  kit: boolean,
) {
  if (kit && (values.custo !== undefined || CAMPOS_DIMENSOES_KIT.some((k) => k in values)))
    throw new McpError('A composição do kit determina o custo, o peso e as dimensões.');
  if (extraData && !Object.keys(extraData).length)
    throw new McpError('Informe os dados complementares para editar.');
  const patch = produtoCollection.parseMerge({
    ...values,
    ...(categoriaId !== undefined
      ? { categoriaProdutoOuterRef: categoriaId ? 'documents/categorias/' + categoriaId : null }
      : {}),
  });
  let categoria = null;
  if (categoriaId) {
    if (!(ctx.bits & PERM.categoria.read))
      throw new McpError('É necessário acesso de leitura a categorias.');
    const snap = await ctx.tx.get(categoriaCollection.docRef(ctx.db, {}, categoriaId));
    if (!snap.exists) throw new McpError('Categoria não encontrada.');
    categoria = {
      id: categoriaId,
      versao: version(snap),
      nome: categoriaCollection.parseRead(snap.data()).nome,
    };
  }
  return { patch, categoria, extraData };
}

const newInput = fields.required({ nome: true }).extend({
  componentes: recipeInput.optional(),
  variacoes: variantSelection.optional(),
  listasDePrecoIds: z.array(catalogId).max(20).default([]),
  tabelaMedidas: productChart.optional(),
  ...newProductMedia,
});
const CONFIRM_PUBLICADO =
  'Confirmo a publicação ou despublicação do produto no ERP. Anúncios nos canais não mudam.';
const CONFIRM_PROPAGACAO =
  'Confirmo a mudança: com propagação, as variações usam os preços do pai; sem ela, os preços próprios de cada variação.';
const proporProduto = catalogTool(
  'Proponha um produto novo: produto simples (o ERP cria o membro único) ou até 50 combinações de variacoes. Sem SKU, o ERP gera um SKU único e o mostra na prévia. Para kits, envie componentes e confira a receita gerada por variação. Preços iniciais só por fórmula de lista ativa com custo revisado. Com tamanhos, inclua a tabela de medidas em tabelaMedidas. Nasce com publicado=false, salvo se informado. Inclua as fotos, vídeos e anexos já enviados (enviar_foto, enviar_arquivo) em fotos, videos e anexos: são aplicados junto com o produto. Consulte antes guia_cadastro e opcoes_catalogo.',
  newInput,
  'proposal',
  async (
    ctx,
    { componentes, variacoes, listasDePrecoIds, tabelaMedidas, fotos, videos, anexos, ...values },
  ) => {
    const id = ctx.id;
    const ref = productRef(ctx, id);
    const singleton = await readExtra(ctx, id);
    if (singleton.data || (await ctx.tx.get(ref)).exists || (await readChildren(ctx, id)).length)
      throw new McpError('Identificador já utilizado.');
    const warnings: string[] = [];
    if (values.sku === undefined) {
      // Seeded by the proposal id, so the approval's re-run picks the same value.
      const sku = await skuLivre(ctx, sorteioDaProposta(id));
      if (!sku)
        throw new McpError(
          'Não foi possível gerar um SKU livre. Informe o SKU ou tente com outro requestId.',
        );
      values.sku = sku;
      warnings.push('SKU gerado pelo ERP: ' + sku + '. Confira antes de aprovar.');
    }
    const { categoria, patch, extraData } = await prepare(ctx, values, !!componentes);
    const dependencies = await loadComponents(ctx, componentes?.map((row) => row.produtoId) ?? []);
    const recipe = componentes
      ? await recipePlan(id, [id], dependencies, componentes, null, false, !!variacoes)
      : null;
    const draft = produtoCollection.parse({ ...patch, ...recipe?.patch });
    if (listasDePrecoIds.length && !draft.custo)
      throw new McpError('Informe o custo para calcular os preços iniciais.');
    const prices = await initialPrices(
      ctx,
      id,
      draft,
      listasDePrecoIds,
      dependencies.resolved,
      dependencies.measurements,
    );
    const parent = { ...draft, precos: prices.precos };
    let children: ChildPlan[];
    let grupos: { grupoId: string; versao: string | null }[] = [];
    if (variacoes) {
      const result = await planVariants(ctx, id, parent, variacoes);
      children = result.plans;
      grupos = result.grupos;
      Object.assign(parent, result.patch);
      if (recipe) {
        const generated = await matchRecipes(
          ctx,
          dependencies,
          recipe.map,
          children.map((c) => ({ id: c.id, data: c.after })),
        );
        if (generated.errors.length) throw new McpError(generated.errors.join(' '));
        warnings.push(...generated.warnings);
        const familyIds = [id, ...children.map((c) => c.id)];
        for (const child of children) {
          const map = generated.porFilho[child.id];
          if (!map || Object.keys(map).length !== Object.keys(recipe.map).length)
            throw new McpError(
              'A combinação das receitas gerou um componente duplicado ou ausente.',
            );
          const childRecipe = await recipePlan(
            child.id,
            familyIds,
            dependencies,
            recipeView(map),
            null,
            false,
          );
          child.after = produtoCollection.parse({ ...child.after, ...childRecipe.patch });
          validateProduct(child.id, child.after, true);
        }
      }
    } else {
      const childId = id + '-un';
      const [child, pointer] = buildMembroUnicoWriteOps(id, childId, parent);
      if (child?.type !== 'set' || pointer?.type !== 'update')
        throw new McpError('Falha ao gerar a unidade de venda.');
      const after = produtoCollection.parse(child.data);
      Object.assign(parent, pointer.data);
      validateProduct(childId, after, parent.ehKit);
      children = [{ id: childId, before: null, after, patch: null }];
      await validateSkus(ctx, [
        { id, sku: parent.sku },
        { id: childId, sku: after.sku },
      ]);
    }
    // A kit's weight and box come from its components (#2358); the component reads
    // above are reused. Before any staged write: these are transaction reads.
    const dimensoes = await dimensoesDaPrevia(
      ctx,
      { id, antes: null, depois: parent },
      children,
      dependencies.measurements,
    );
    // The same field the product screen and propor_vinculo_tabela write, created with the product.
    if (tabelaMedidas && !(ctx.bits & PERM.integracao.read))
      throw new McpError('É necessário acesso de leitura a integrações para conferir a tabela.');
    const chart = tabelaMedidas
      ? await chartForNewProduct(
          ctx,
          tabelaMedidas,
          children.map((c) => ({ id: c.id, variacoesUid: c.after.variacoesUid })),
        )
      : null;
    if (chart) {
      parent.tabelaDeMedidasModaUid = chart.ref;
      warnings.push(...chart.warnings);
    }
    // Media lives on the parent only, as the product screen stores a family's gallery.
    const media = await planNewProductMedia(ctx, id, parent, { fotos, videos, anexos });
    if (media) warnings.push(...media.warnings);
    const details = extraData ? produtoExtraDataCollection.parse(extraData) : null;
    const complement = createAdminProdutoPort(ctx, { kind: 'extra', id });
    if (details) await saveProdutoExtraData(complement, id, details);
    produtoPageSchema.parse({ ...parent, ...media?.fields, id, extraData: details });
    return {
      preview: {
        produtoId: id,
        antes: null,
        depois: { ...productFields(parent, dimensoes.depois?.get(id)), extraData: details },
        categoria,
        grupos,
        variacoes: children.map(previewChild(dimensoes)),
        componentes: componentInfo(dependencies),
        precosIniciais: prices.detalhes,
        ...(chart ? { tabelaMedidas: chart.preview } : {}),
        ...media?.preview,
      },
      confirmations: [
        ...(parent.custo ? ['Conferi o custo do produto e os preços iniciais apresentados.'] : []),
        ...(parent.publicado ? [CONFIRM_PUBLICADO] : []),
        ...(chart?.confirmations ?? []),
      ],
      ...(chart?.blocked.length ? { blocked: chart.blocked } : {}),
      warnings,
      links: [productLink(id)],
      apply: () => {
        const now = Date.now();
        ctx.tx.create(
          ref,
          produtoCollection.parse({
            ...parent,
            ...media?.fields,
            timestamp: now,
            ultimaModificacao: now,
          }),
        );
        applyChildren(ctx, children, now);
        if (details) complement.apply();
      },
    };
  },
);

const proporAlteracaoProduto = catalogTool(
  'Edite campos do produto pai: dados gerais, publicado, dimensões, custo, propagação de preços e extraData (descrição, marca, Google Merchant). Envie só o que muda. Variações (propor_alteracao_variacoes), preços, composição, fotos e mídia têm propostas próprias.',
  z.strictObject({ produtoId: catalogId, alteracoes: fields }),
  'proposal',
  async (ctx, { produtoId, alteracoes }) => {
    const family = await readFamily(ctx, produtoId);
    guardFamily(family);
    const { parent, implicit } = family;
    const members = [parent, ...family.children];
    const dependencies = await loadComponents(
      ctx,
      members.flatMap((m) => Object.keys(m.data.componentesKit ?? {})),
    );
    validateStoredRecipes(members, dependencies);
    const { categoria, patch, extraData } = await prepare(ctx, alteracoes, parent.data.ehKit);
    const after = produtoSchema.parse({ ...parent.data, ...patch });
    const singleton = await readExtra(ctx, produtoId);
    const beforeExtra = singleton.data ? extraFields.parse(singleton.data) : null;
    // A nested map is replaced whole by an update, so merge the merchant fields first.
    if (extraData?.googleMerchantData)
      extraData.googleMerchantData = {
        ...beforeExtra?.googleMerchantData,
        ...extraData.googleMerchantData,
      };
    const afterExtra = extraData
      ? extraFields.parse({ ...beforeExtra, ...extraData })
      : beforeExtra;
    produtoPageSchema.parse({ ...after, id: produtoId, extraData: afterExtra });
    const changed = !isDeepStrictEqual(parent.data, after);
    const extraChanged = !isDeepStrictEqual(beforeExtra, afterExtra);
    const complement = createAdminProdutoPort(ctx, { kind: 'extra', id: produtoId });
    if (extraChanged && extraData) {
      if (singleton.data)
        await complement.commit([{ type: 'update', path: singleton.ref.path, data: extraData }]);
      else
        await saveProdutoExtraData(
          complement,
          produtoId,
          produtoExtraDataCollection.parse(extraData),
        );
    }
    if (!changed && !extraChanged) throw new McpError('Nenhuma alteração no cadastro.');
    if (after.sku !== parent.data.sku && !implicit)
      throw new McpError('Altere o SKU de famílias com variações pelo ERP.');
    const children = family.children.map((before) => {
      const patch =
        before === implicit
          ? planejarSincronizacaoDoMembroUnico(parent.data, after, before.data)
          : null;
      const next = produtoSchema.parse({ ...before.data, ...patch });
      validateProduct(before.id, next, after.ehKit);
      return { id: before.id, before, after: next, patch };
    });
    if (after.sku !== parent.data.sku)
      await validateSkus(ctx, [
        { id: produtoId, sku: after.sku },
        ...children.map((c) => ({ id: c.id, sku: c.after.sku })),
      ]);
    // A kit's weight and box come from its components (#2358), each side from its
    // own version; the component reads above are reused.
    const dimensoes = await dimensoesDaPrevia(
      ctx,
      { id: produtoId, antes: parent.data, depois: after },
      children,
      dependencies.measurements,
    );
    return {
      preview: {
        produtoId,
        versao: parent.versao,
        versaoExtra: singleton.versao,
        categoria,
        antes: {
          ...productFields(parent.data, dimensoes.antes?.get(produtoId)),
          extraData: beforeExtra,
        },
        depois: {
          ...productFields(after, dimensoes.depois?.get(produtoId)),
          extraData: afterExtra,
        },
        variacoes: children.map(previewChild(dimensoes)),
      },
      links: [productLink(produtoId)],
      confirmations: [
        ...(after.custo !== parent.data.custo ? ['Conferi o novo custo do produto.'] : []),
        ...(after.publicado !== parent.data.publicado ? [CONFIRM_PUBLICADO] : []),
        ...(after.propagatePriceToChildren !== parent.data.propagatePriceToChildren
          ? [CONFIRM_PROPAGACAO]
          : []),
      ],
      apply: () => {
        const now = Date.now();
        if (changed)
          ctx.tx.update(
            productRef(ctx, produtoId),
            produtoCollection.parseMerge({ ...patch, ultimaModificacao: now }),
          );
        applyChildren(ctx, children, now);
        if (extraChanged && extraData) complement.apply();
      },
    };
  },
);

export const catalogTools: Record<string, Tool> = {
  buscar_produtos: buscarProdutos,
  obter_produto: obterProduto,
  opcoes_catalogo: opcoesCatalogo,
  propor_produto: proporProduto,
  propor_alteracao_produto: proporAlteracaoProduto,
  simular_variacoes: simularVariacoes,
  propor_variacoes: proporVariacoes,
  propor_alteracao_variacoes: proporAlteracaoVariacoes,
  auditar_kit: auditarKit,
  propor_kit: proporKit,
  simular_precos: simularPrecos,
  propor_precos: proporPrecos,
};
