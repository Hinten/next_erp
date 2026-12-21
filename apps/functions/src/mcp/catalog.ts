import { z } from 'zod';
import { PERM } from '@delfrance/auth';
import { produtoCollection, produtoExtraDataCollection } from '@delfrance/data/admin/collections';
import { buildMembroUnicoWriteOps, saveProdutoExtraData } from '@delfrance/data/produto';
import { createAdminProdutoPort } from './catalogPort';
import { produtoPageSchema, varianteFakePath, type Produto } from '@delfrance/schemas';
import {
  catalogId,
  catalogTool,
  guardFamily,
  productFields,
  productLink,
  productRef,
  readChildren,
  readExtra,
  readFamily,
  recipeView,
  validateProduct,
} from './catalogBase';
import {
  auditarKit,
  componentInfo,
  loadComponents,
  matchRecipes,
  proporKit,
  recipeInput,
  recipePlan,
} from './catalogKit';
import { proporEdicaoCompleta } from './catalogEdit';
import { newProductMedia, planNewProductMedia } from './catalogMedia';
import {
  CONFIRM_PUBLICADO,
  parentFields,
  planParentEdit,
  productPatch,
  readCategoria,
} from './catalogParent';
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
  validateSkus,
  variantDetails,
  variantSelection,
  type ChildPlan,
} from './catalogVariants';
import { chartForNewProduct, productChart } from './mlCharts';
import { skuLivre, sorteioDaProposta } from './catalogSku';
import { Problems } from './problems';
import { McpError, type Tool, type ToolContext } from './types';

const newInput = parentFields.required({ nome: true }).extend({
  componentes: recipeInput.optional(),
  variacoes: variantSelection.optional(),
  detalhesVariacoes: variantDetails.optional(),
  listasDePrecoIds: z.array(catalogId).max(20).default([]),
  tabelaMedidas: productChart.optional(),
  ...newProductMedia,
});
/**
 * The sellable members of a new product: one per combination, or the implicit
 * single member. Refusals of independent parts go to `problems`; one that stops
 * the family from being formed is thrown.
 */
async function newMembers(
  ctx: ToolContext,
  parent: Produto,
  {
    variacoes,
    detalhesVariacoes,
  }: Pick<z.infer<typeof newInput>, 'variacoes' | 'detalhesVariacoes'>,
  kit: {
    dependencies: Awaited<ReturnType<typeof loadComponents>>;
    recipe: Awaited<ReturnType<typeof recipePlan>>;
  } | null,
  problems: Problems,
) {
  const { id } = ctx;
  if (!variacoes) {
    const childId = id + '-un';
    const [child, pointer] = buildMembroUnicoWriteOps(id, childId, parent);
    if (child?.type !== 'set' || pointer?.type !== 'update')
      throw new McpError('Falha ao gerar a unidade de venda.');
    const after = produtoCollection.parse(child.data);
    validateProduct(childId, after, parent.ehKit);
    await validateSkus(ctx, [
      { id, sku: parent.sku },
      { id: childId, sku: after.sku },
    ]);
    const children: ChildPlan[] = [{ id: childId, before: null, after, patch: null }];
    return { parent: { ...parent, ...pointer.data }, children, grupos: [], warnings: [] };
  }
  const { plans, patch, grupos } = await planVariants(
    ctx,
    id,
    parent,
    variacoes,
    undefined,
    undefined,
    detalhesVariacoes,
    problems,
  );
  const warnings: string[] = [];
  if (kit) {
    const { dependencies, recipe } = kit;
    const generated = await matchRecipes(
      ctx,
      dependencies,
      recipe.map,
      plans.map((c) => ({ id: c.id, data: c.after })),
    );
    if (generated.errors.length) throw new McpError(generated.errors.join(' '));
    warnings.push(...generated.warnings);
    const familyIds = [id, ...plans.map((c) => c.id)];
    for (const child of plans) {
      const map = generated.porFilho[child.id];
      if (!map || Object.keys(map).length !== Object.keys(recipe.map).length)
        throw new McpError('A combinação das receitas gerou um componente duplicado ou ausente.');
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
  return { parent: { ...parent, ...patch }, children: plans, grupos, warnings };
}

const proporProduto = catalogTool(
  'Proponha um produto novo: produto simples (o ERP cria o membro único) ou até 50 combinações de variacoes, com nome, SKU, GTIN e código no fornecedor de cada uma em detalhesVariacoes. Sem SKU, o ERP gera um SKU único e o mostra na prévia. Para kits, envie componentes e confira a receita gerada por variação. Preços iniciais só por fórmula de lista ativa com custo revisado. Com tamanhos, inclua a tabela de medidas em tabelaMedidas. Nasce com publicado=false, salvo se informado. Inclua as fotos, vídeos e anexos já enviados (preparar_envios) em fotos, videos e anexos: são aplicados junto com o produto. Uma recusa lista todos os problemas: corrija todos antes de repetir. Consulte antes guia_cadastro e opcoes_catalogo.',
  newInput,
  'proposal',
  async (
    ctx,
    {
      componentes,
      variacoes,
      detalhesVariacoes,
      listasDePrecoIds,
      tabelaMedidas,
      fotos,
      videos,
      anexos,
      ...values
    },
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
    // Independent checks are collected, so one refusal lists everything to fix. A
    // check that needs a failed one's result is skipped: it would only add noise.
    const problems = new Problems();
    const { extraData } = values;
    const patch = await problems.run(() => productPatch(values, !!componentes));
    const categoria = await problems.run(() => readCategoria(ctx, values.categoriaId));
    const dependencies = await problems.run(() =>
      loadComponents(ctx, componentes?.map((row) => row.produtoId) ?? []),
    );
    const recipe =
      componentes && dependencies
        ? await problems.run(() =>
            recipePlan(id, [id], dependencies, componentes, null, false, !!variacoes),
          )
        : null;
    const draft =
      patch && recipe !== undefined
        ? await problems.run(() => produtoCollection.parse({ ...patch, ...recipe?.patch }))
        : undefined;
    const prices =
      draft && dependencies
        ? await problems.run(() => {
            if (listasDePrecoIds.length && !draft.custo)
              throw new McpError('Informe o custo para calcular os preços iniciais.');
            return initialPrices(
              ctx,
              id,
              draft,
              listasDePrecoIds,
              dependencies.resolved,
              dependencies.measurements,
            );
          })
        : undefined;
    if (detalhesVariacoes && !variacoes)
      problems.add('detalhesVariacoes exige variacoes na mesma proposta.');
    const members = draft
      ? await problems.run(() =>
          newMembers(
            ctx,
            { ...draft, precos: prices?.precos ?? null },
            { variacoes, detalhesVariacoes },
            dependencies && recipe ? { dependencies, recipe } : null,
            problems,
          ),
        )
      : undefined;
    // The same field the product screen and propor_vinculo_tabela write, created with the product.
    const chart = tabelaMedidas
      ? await problems.run(() => {
          if (!(ctx.bits & PERM.integracao.read))
            throw new McpError(
              'É necessário acesso de leitura a integrações para conferir a tabela.',
            );
          return chartForNewProduct(
            ctx,
            tabelaMedidas,
            (members?.children ?? []).map((c) => ({
              id: c.id,
              variacoesUid: c.after.variacoesUid,
            })),
          );
        })
      : null;
    // Media lives on the parent only, as the product screen stores a family's gallery. While the
    // combinations are refused, photos are still checked against the options the agent sent.
    const media = await problems.run(() =>
      planNewProductMedia(
        ctx,
        id,
        members?.parent ?? {
          variacoesUid: (variacoes ?? []).map((v) => varianteFakePath(v.grupoId, v.varianteId)),
        },
        { fotos, videos, anexos },
        problems,
      ),
    );
    const details = await problems.run(() =>
      extraData ? produtoExtraDataCollection.parse(extraData) : null,
    );
    problems.done();
    if (!members || !prices || !dependencies || details === undefined || media === undefined)
      throw new Error('A step failed without reporting a problem.');
    const { parent, children, grupos } = members;
    warnings.push(...members.warnings);
    if (chart) {
      parent.tabelaDeMedidasModaUid = chart.ref;
      warnings.push(...chart.warnings);
    }
    if (media) warnings.push(...media.warnings);
    // A kit's weight and box come from its components (#2358); the component reads
    // above are reused. Before any staged write: these are transaction reads.
    const dimensoes = await dimensoesDaPrevia(
      ctx,
      { id, antes: null, depois: parent },
      children,
      dependencies.measurements,
    );
    const complement = createAdminProdutoPort(ctx, { kind: 'extra', id });
    if (details) await saveProdutoExtraData(complement, id, details);
    produtoPageSchema.parse({ ...parent, ...media?.fields, id, extraData: details });
    return {
      preview: {
        produtoId: id,
        antes: null,
        depois: { ...productFields(parent, dimensoes.depois?.get(id)), extraData: details },
        categoria: categoria ?? null,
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
  'Edite campos do produto pai: dados gerais, publicado, dimensões, custo, propagação de preços e extraData (descrição, marca, Google Merchant). Envie só o que muda. Para mudar também variações, fotos ou mídia, use propor_edicao_completa. Preços e composição têm propostas próprias.',
  z.strictObject({ produtoId: catalogId, alteracoes: parentFields }),
  'proposal',
  async (ctx, { produtoId, alteracoes }) => {
    const family = await readFamily(ctx, produtoId);
    guardFamily(family);
    const stored = family.parent.data;
    const { after, patch, changed, children, extra, ...parent } = await planParentEdit(
      ctx,
      family,
      alteracoes,
    );
    if (!changed && !extra.changed) throw new McpError('Nenhuma alteração no cadastro.');
    if (after.sku !== stored.sku)
      await validateSkus(ctx, [
        { id: produtoId, sku: after.sku },
        ...children.map((c) => ({ id: c.id, sku: c.after.sku })),
      ]);
    // A kit's weight and box come from its components (#2358), each side from its
    // own version; the component reads above are reused.
    const dimensoes = await dimensoesDaPrevia(
      ctx,
      { id: produtoId, antes: stored, depois: after },
      children,
      parent.measurements,
    );
    return {
      preview: {
        produtoId,
        versao: family.parent.versao,
        versaoExtra: extra.versao,
        categoria: parent.categoria,
        antes: {
          ...productFields(stored, dimensoes.antes?.get(produtoId)),
          extraData: extra.before,
        },
        depois: {
          ...productFields(after, dimensoes.depois?.get(produtoId)),
          extraData: extra.after,
        },
        variacoes: children.map(previewChild(dimensoes)),
      },
      links: [productLink(produtoId)],
      confirmations: parent.confirmations,
      apply: () => {
        const now = Date.now();
        if (changed)
          ctx.tx.update(
            productRef(ctx, produtoId),
            produtoCollection.parseMerge({ ...patch, ultimaModificacao: now }),
          );
        applyChildren(ctx, children, now);
        extra.apply();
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
  propor_edicao_completa: proporEdicaoCompleta,
  simular_variacoes: simularVariacoes,
  propor_variacoes: proporVariacoes,
  propor_alteracao_variacoes: proporAlteracaoVariacoes,
  auditar_kit: auditarKit,
  propor_kit: proporKit,
  simular_precos: simularPrecos,
  propor_precos: proporPrecos,
};
