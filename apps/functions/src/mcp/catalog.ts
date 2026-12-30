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
  medidasPadraoOmitidas,
  planejarSincronizacaoDoMembroUnico,
  produtoExtraDataSchema,
  produtoPageSchema,
  produtoSchema,
  varianteFakePath,
  type CampoDimensoesKit,
  type Produto,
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
  avisosComponenteFixo,
  avisoDivergencia,
  componentInfo,
  conferirTamanhoFixo,
  kitTamanhoFixo,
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
  projetaFilhos,
  proporVariacoes,
  simularVariacoes,
  skuInput,
  validateSkus,
  variantDetails,
  variantSelection,
  type ChildPlan,
} from './catalogVariants';
import { chartForNewProduct, productChart } from './mlCharts';
import { listarMaisVendidos } from './salesRanking';
import { skuLivre, sorteioDaProposta } from './catalogSku';
import { Problems } from './problems';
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
export const fields = z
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
function productPatch({ categoriaId, extraData, ...values }: z.infer<typeof fields>, kit: boolean) {
  if (kit && (values.custo !== undefined || CAMPOS_DIMENSOES_KIT.some((k) => k in values)))
    throw new McpError('A composição do kit determina o custo, o peso e as dimensões.');
  if (extraData && !Object.keys(extraData).length)
    throw new McpError('Informe os dados complementares para editar.');
  return produtoCollection.parseMerge({
    ...values,
    ...(categoriaId !== undefined
      ? { categoriaProdutoOuterRef: categoriaId ? 'documents/categorias/' + categoriaId : null }
      : {}),
  });
}
async function readCategoria(ctx: ToolContext, categoriaId: string | null | undefined) {
  if (!categoriaId) return null;
  if (!(ctx.bits & PERM.categoria.read))
    throw new McpError('É necessário acesso de leitura a categorias.');
  const snap = await ctx.tx.get(categoriaCollection.docRef(ctx.db, {}, categoriaId));
  if (!snap.exists) throw new McpError('Categoria não encontrada.');
  return {
    id: categoriaId,
    versao: version(snap),
    nome: categoriaCollection.parseRead(snap.data()).nome,
  };
}

const ROTULO_MEDIDA: Record<CampoDimensoesKit, [rotulo: string, unidade: string]> = {
  pesoBrutoKg: ['peso bruto', 'kg'],
  pesoLiquidoKg: ['peso líquido', 'kg'],
  alturaCm: ['altura', 'cm'],
  larguraCm: ['largura', 'cm'],
  profundidadeCm: ['profundidade', 'cm'],
};
function avisoMedidasPadrao(padrao: ReturnType<typeof medidasPadraoOmitidas>) {
  const lista = CAMPOS_DIMENSOES_KIT.flatMap((campo) => {
    const valor = padrao[campo];
    const [rotulo, unidade] = ROTULO_MEDIDA[campo];
    return valor === undefined
      ? []
      : [rotulo + ' ' + new Intl.NumberFormat('pt-BR').format(valor) + ' ' + unidade];
  });
  return (
    'Valores padrão do ERP, não medidos: ' +
    lista.join(', ') +
    '. Confira com o produto real antes de aprovar, porque o frete usa esses valores.'
  );
}

/**
 * The notice for variations that cost more than the parent, or `null`. A family has one
 * price, made here from the parent's cost and copied to every variation, so one whose own
 * recipe costs more can start below its cost.
 */
function avisoCustoAcimaDoPai(parent: Produto, children: ChildPlan[]) {
  const custoPai = parent.custo ?? 0;
  const reais = (valor: number) =>
    'R$ ' + valor.toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const acima = children.filter(({ after }) => (after.custo ?? 0) > custoPai);
  return acima.length
    ? 'O preço inicial usa o custo do produto pai (' +
        reais(custoPai) +
        ') e é igual em todas as variações, mas estas custam mais: ' +
        acima
          .map(({ after }) => (after.sku || after.nome) + ' (' + reais(after.custo ?? 0) + ')')
          .join(', ') +
        '. Confira se o preço cobre o custo delas.'
    : null;
}

const newInput = fields.required({ nome: true }).extend({
  componentes: recipeInput.optional(),
  variacoes: variantSelection.optional(),
  detalhesVariacoes: variantDetails.optional(),
  kitTamanhoFixo,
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
    // The matcher only suggests: a variation sent with its own recipe keeps it, and
    // the suggestion fills in the others. Asked for apart, so that a component the
    // matcher cannot place never blocks a variation that did not need it.
    const sugerir = (rows: ChildPlan[]) =>
      matchRecipes(
        ctx,
        dependencies,
        recipe.map,
        rows.map((c) => ({ id: c.id, data: c.after })),
      );
    const proprias = plans.filter((c) => c.componentes);
    const automaticas = plans.filter((c) => !c.componentes);
    const generated = await sugerir(automaticas);
    warnings.push(...generated.warnings);
    const nome = (c: ChildPlan) => c.after.sku || c.after.nome;
    const semSugestao = automaticas.filter(
      (c) => Object.keys(generated.porFilho[c.id] ?? {}).length !== Object.keys(recipe.map).length,
    );
    if (semSugestao.length)
      problems.add(
        [
          ...new Set(generated.errors),
          'O ERP não conseguiu gerar a composição de: ' +
            semSugestao.map(nome).join(', ') +
            '. Informe os componentes de cada uma em detalhesVariacoes[].componentes.',
        ].join('. '),
      );
    const familyIds = [id, ...plans.map((c) => c.id)];
    const planejadas: Parameters<typeof avisosComponenteFixo>[2] = [];
    for (const child of plans) {
      if (semSugestao.includes(child)) continue;
      await problems.run(
        async () => {
          const { map, patch: kitPatch } = await recipePlan(
            child.id,
            familyIds,
            dependencies,
            child.componentes ?? recipeView(generated.porFilho[child.id]!),
            null,
            false,
          );
          child.after = produtoCollection.parse({ ...child.after, ...kitPatch });
          validateProduct(child.id, child.after, true);
          planejadas.push({ id: child.id, data: child.after, map, sugerida: !child.componentes });
        },
        'Composição de ' + nome(child) + ': ',
      );
    }
    warnings.push(...(await avisosComponenteFixo(dependencies, recipe.map, planejadas)));
    const informadas = planejadas.filter((row) => !row.sugerida);
    if (informadas.length) {
      const aviso = avisoDivergencia(informadas, (await sugerir(proprias)).porFilho);
      if (aviso) warnings.push(aviso);
    }
  }
  return { parent: { ...parent, ...patch }, children: plans, grupos, warnings };
}

const CONFIRM_PUBLICADO =
  'Confirmo a publicação ou despublicação do produto no ERP. Anúncios nos canais não mudam.';
const CONFIRM_PROPAGACAO =
  'Confirmo a mudança: com propagação, as variações usam os preços do pai; sem ela, os preços próprios de cada variação.';
const proporProduto = catalogTool(
  'Proponha um produto novo: produto simples (o ERP cria o membro único) ou até 50 combinações de variacoes, com nome, SKU, GTIN e código no fornecedor de cada uma em detalhesVariacoes. Sem SKU, o ERP gera um SKU único e o mostra na prévia. Para kits, envie componentes e pense na composição de cada variação: o ERP sugere uma receita por variação; onde ela não serve, envie a certa em detalhesVariacoes[].componentes. Preços iniciais só por fórmula de lista ativa com custo revisado. Com tamanhos, inclua a tabela de medidas em tabelaMedidas (basta o tabMediId, sem conta do Mercado Livre). Nasce com publicado=false, salvo se informado. Inclua as fotos, vídeos e anexos já enviados (preparar_envios) em fotos, videos e anexos: são aplicados junto com o produto. Uma recusa lista todos os problemas: corrija todos antes de repetir. Consulte antes guia_cadastro e opcoes_catalogo.',
  newInput,
  'proposal',
  async (
    ctx,
    {
      componentes,
      variacoes,
      detalhesVariacoes,
      kitTamanhoFixo: fixo,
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
    // The same starting weight and box as the ERP's "Novo produto" screen, so freight
    // quoting works; a kit's come from its components. The warning tells them apart
    // from real measures, for the operator and for the agent.
    const padrao = componentes ? {} : medidasPadraoOmitidas(values);
    if (Object.keys(padrao).length) {
      Object.assign(values, padrao);
      warnings.push(avisoMedidasPadrao(padrao));
    }
    // Independent checks are collected, so one refusal lists everything to fix. A
    // check that needs a failed one's result is skipped: it would only add noise.
    const problems = new Problems();
    const { extraData } = values;
    const patch = await problems.run(() => productPatch(values, !!componentes));
    const categoria = await problems.run(() => readCategoria(ctx, values.categoriaId));
    const dependencies = await problems.run(() =>
      loadComponents(
        ctx,
        componentes
          ? [...componentes, ...(detalhesVariacoes?.flatMap((v) => v.componentes ?? []) ?? [])].map(
              (row) => row.produtoId,
            )
          : [],
      ),
    );
    if (!componentes && detalhesVariacoes?.some((v) => v.componentes))
      problems.add(
        'detalhesVariacoes[].componentes exige também componentes, a composição do produto pai.',
      );
    if (fixo && (!componentes || variacoes))
      problems.add('kitTamanhoFixo vale só para um kit (componentes) sem variacoes.');
    // Before the parent's recipe, whose own refusal would only ask for ONE variation of
    // the component: the way an agent ends up with a kit made of a single size.
    const tamanhoFixo =
      componentes && !variacoes && dependencies
        ? await problems.run(() =>
            conferirTamanhoFixo(
              dependencies,
              componentes,
              fixo,
              'Envie variacoes para criar uma variação do kit para cada tamanho e use em componentes o produto pai de cada componente, não uma variação dele.',
            ),
          )
        : null;
    const recipe =
      componentes && dependencies && tamanhoFixo !== undefined
        ? await problems.run(() =>
            recipePlan(id, [id], dependencies, componentes, null, false, !!variacoes),
          )
        : componentes
          ? undefined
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
          if (tabelaMedidas.integracaoId && !(ctx.bits & PERM.integracao.read))
            throw new McpError(
              'É necessário acesso de leitura a integrações para usar tabelaMedidas.integracaoId. Omita-o para escolher a tabela só pelos dados do ERP.',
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
    if (tamanhoFixo) warnings.push(tamanhoFixo);
    const custoAcima = listasDePrecoIds.length ? avisoCustoAcimaDoPai(parent, children) : null;
    if (custoAcima) warnings.push(custoAcima);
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

export const proporAlteracaoProduto = catalogTool(
  'Edite campos do produto pai: dados gerais, publicado, dimensões, custo, propagação de preços e extraData (descrição, marca, Google Merchant). Envie só o que muda. Para mudar também variações, preços, composição, tabela de medidas, fotos ou mídia do mesmo produto, use propor_edicao_produto.',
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
    const { extraData } = alteracoes;
    const patch = productPatch(alteracoes, parent.data.ehKit);
    const categoria = await readCategoria(ctx, alteracoes.categoriaId);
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
      projeta: [...(changed ? [{ id: produtoId, data: patch }] : []), ...projetaFilhos(children)],
    };
  },
);

export const catalogTools: Record<string, Tool> = {
  buscar_produtos: buscarProdutos,
  obter_produto: obterProduto,
  opcoes_catalogo: opcoesCatalogo,
  listar_mais_vendidos: listarMaisVendidos,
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
