import { z } from 'zod';
import { PERM } from '@delfrance/auth';
import {
  produtoCollection,
  estoqueCollection,
  depositoCollection,
  grupoDeVariacoesCollection,
} from '@delfrance/data/admin/collections';
import {
  resolveKitGuardInputs,
  kitStatusChangeDoSave,
  propagateKitStatusToChildren,
} from '@delfrance/data/produto';
import { createAdminProdutoPort } from './catalogPort';
import {
  type ComponentesKit,
  type Produto,
  type KitResolucao,
  camposDeKitDoMembroUnico,
  decidirComponente,
  unidadeVendavel,
  kitSchema,
  custoDoKit,
  estoqueNoDeposito,
  estoqueDisponivel,
  estoqueProdutoSchema,
  formasDoDeposito,
  kitEstoqueDisponivel,
  produtoPageIssues,
  resolveComponentCusto,
  produtoParaDimensoesArmazenado,
  projetarMedidas,
  FORMA_RAIZ_ERP,
  generateKitForVariacoes,
  parseFakePath,
  type ComVariacoesUid,
} from '@delfrance/schemas';
import {
  catalogId,
  catalogTool,
  readProducts,
  readFamily,
  readChildren,
  productFields,
  productLink,
  guardFamily,
  dimensoesNaTransacao,
  exigirComposicaoDaFamilia,
  novoMapaDimensoes,
  validateProduct,
  type Item,
  MAX_VARIANTS,
} from './catalogBase';
import { McpError, type ToolContext } from './types';

export const recipeInput = z
  .array(
    z.strictObject({
      produtoId: catalogId,
      quantidade: kitSchema.shape.quantidade.removeDefault().max(999),
    }),
  )
  .min(1)
  .max(50);
type Recipe = z.infer<typeof recipeInput>;

// Resolve once per family, including parent fallback costs and physical units of sale.
export async function loadComponents(ctx: ToolContext, ids: string[]) {
  const distinct = [...new Set(ids)];
  if (distinct.length > 200)
    throw new McpError('Há mais de 200 componentes diferentes. Separe a revisão.');
  const loaded = await readProducts(ctx, distinct);
  const dependencies = [...loaded.values()]
    .flatMap(({ data }) => [data.paiId, data.filhoUnicoId])
    .filter((id): id is string => !!id && !loaded.has(id));
  const products = new Map([...loaded, ...(await readProducts(ctx, dependencies))]);
  const resolved: KitResolucao = {
    custoByProdutoId: {},
    paiByProdutoId: {},
  };
  // What the kit reader (`dimensoesNaTransacao`) needs of each loaded produto —
  // its five values, `paiId`, and whether (and from what) it is a kit — so the
  // previews compute a kit's weight and box from these reads, never re-reading.
  const measurements = novoMapaDimensoes();
  const include = ({ id, data, versao }: Item) => {
    products.set(id, { id, data, versao });
    resolved.custoByProdutoId[id] = data.custo;
    resolved.paiByProdutoId[id] = data.paiId;
    measurements[id] = produtoParaDimensoesArmazenado(data);
  };
  products.forEach(include);
  const cache = new Map<string, Item[]>();
  async function members(id: string) {
    const hit = cache.get(id);
    if (hit) return hit;
    const rows = await readChildren(ctx, id);
    cache.set(id, rows);
    rows.forEach(include);
    if (products.size > 400)
      throw new McpError(
        'Separe a seleção em grupos menores para conferir as variações dos componentes.',
      );
    return rows;
  }
  // Whether a family has a choice to make. Two keys answer it: `members` reads every
  // sibling and refuses a family above `MAX_VARIANTS`, whose exact variations are fine.
  const escolhas = new Map<string, boolean>();
  async function temVarias(id: string) {
    const lida = cache.get(id);
    if (lida) return lida.length > 1;
    let varias = escolhas.get(id);
    if (varias === undefined) {
      const found = await ctx.tx.get(
        produtoCollection.ref(ctx.db, {}).where('paiId', '==', id).select().limit(2),
      );
      varias = found.size > 1;
      escolhas.set(id, varias);
    }
    return varias;
  }
  return {
    products,
    resolved,
    measurements,
    members,
    temVarias,
    port: createAdminProdutoPort(ctx, null, products),
  };
}
type Components = Awaited<ReturnType<typeof loadComponents>>;

async function stock(ctx: ToolContext, id: string, depositoId: string) {
  const rows = await ctx.tx.get(
    estoqueCollection
      .ref(ctx.db, { produtoId: id })
      .where('depositoOuterRef', 'in', formasDoDeposito(depositoId))
      .limit(10),
  );
  const result = estoqueNoDeposito({
    produtoId: id,
    depositoId,
    registros: rows.docs.map((s) => ({ caminho: s.ref.path, dados: s.data() })),
  });
  if (result.tipo === 'ambiguo' || rows.size === 10)
    return { disponivel: 0, avisos: ['Estoque ambíguo em ' + id + '.'] };
  if (result.tipo === 'nenhum')
    return { disponivel: 0, avisos: ['Sem registro de estoque em ' + id + '.'] };
  const parsed = estoqueProdutoSchema.safeParse({
    ...result.registro.dados,
    depositoOuterRef: formasDoDeposito(depositoId)[0],
  });
  if (!parsed.success) return { disponivel: 0, avisos: ['Estoque inválido em ' + id + '.'] };
  return {
    disponivel: estoqueDisponivel(parsed.data),
    avisos: produtoPageIssues({ estoques: [parsed.data] }).map((i) => id + ' — ' + i.message),
  };
}

export async function recipePlan(
  owner: string,
  familyIds: string[],
  components: Components,
  recipe: Recipe,
  previous: ComponentesKit | null,
  virtual: boolean,
  allowGroup = false,
) {
  const { products, resolved } = components;
  const map: ComponentesKit = {};
  for (const row of recipe) {
    const doc = products.get(row.produtoId)?.data;
    if (!doc) throw new McpError('Componente inexistente: ' + row.produtoId);
    const target = unidadeVendavel({ ...doc, id: row.produtoId });
    const unit = products.get(target)?.data;
    if (!unit || (target !== row.produtoId && unit.paiId !== row.produtoId))
      throw new McpError('Referência da unidade de venda inconsistente.');
    const decision = decidirComponente({
      id: row.produtoId,
      produtoId: owner,
      excludeIds: familyIds,
      componentes: Object.fromEntries(Object.keys(map).map((key) => [key, { _delete: false }])),
      doc,
      docAlvo: unit,
    });
    if (decision.tipo === 'recusar') throw new McpError(decision.motivo);
    if (unit.paiId) {
      const parent = products.get(unit.paiId)?.data;
      if (!parent || parent.ehKit || parent.componentesKit || familyIds.includes(unit.paiId))
        throw new McpError('O pai do componente está ausente ou pertence a um kit.');
    }
    if (!doc.paiId) {
      const members = await components.members(row.produtoId);
      if (
        doc.filhoUnicoId
          ? members.length !== 1 || members[0]?.id !== target
          : members.length === 1 || (!allowGroup && members.length > 1)
      )
        throw new McpError('Selecione a variação vendável de ' + row.produtoId + '.');
    }
    map[decision.alvo] = kitSchema.parse({
      ...previous?.[decision.alvo],
      quantidade: row.quantidade,
    });
  }
  const guards = await resolveKitGuardInputs(components.port, { componentesKit: map });
  const issues = produtoPageIssues({ id: owner, ehKit: true, componentesKit: map, ...guards });
  if (issues.length) throw new McpError(issues.map((i) => i.message).join(' '));
  const { custo, faltando } = custoDoKit(map, resolved.custoByProdutoId, resolved.paiByProdutoId);
  if (faltando.length || custo === null || custo <= 0)
    throw new McpError(
      'Custo não confirmado para o kit. Confira os componentes: ' + faltando.join(', '),
    );
  // ⛔ No weight or box: a kit's are computed from its components wherever they
  // are used (#2358), so the patch never writes them — a stored copy is one
  // nothing reads and nothing keeps current. The previews compute them through
  // `dimensoesNaTransacao`, and `catalogPort` refuses the five fields on a kit.
  const patch = {
    ...camposDeKitDoMembroUnico({ ehKit: true, ehKitVirtual: virtual, componentesKit: map }),
    custo,
  };
  return { patch, map };
}

/** Reuse the editor's matcher, including linked sizes. Each output recipe still goes
 * through the sellable-unit, cycle, kit-of-kit and cost checks before any writes. */
export async function matchRecipes(
  ctx: ToolContext,
  components: Components,
  recipe: ComponentesKit,
  children: { id: string; data: Produto }[],
) {
  const componentVariacoesByComponentId: Record<string, ComVariacoesUid[]> = {};
  const selection = ({ id, data }: { id: string; data: Produto }) => ({
    id,
    variacoesUid: data.variacoesUid ?? [],
  });
  for (const key of Object.keys(recipe)) {
    if (!components.products.get(key)?.data.paiId) {
      componentVariacoesByComponentId[key] = (await components.members(key)).map(selection);
    }
  }
  const kitVariacoes = children.map(selection);
  const groups = [
    ...new Set(
      kitVariacoes.flatMap((child) =>
        child.variacoesUid
          .map((uid) => parseFakePath(uid)?.grupoId)
          .filter((id): id is string => !!id),
      ),
    ),
  ];
  if (groups.length > 8) throw new McpError('Há mais de oito grupos de variações. Revise no ERP.');
  const snapshots = groups.length
    ? await ctx.tx.getAll(
        ...groups.map((id) => grupoDeVariacoesCollection.docRef(ctx.db, {}, catalogId.parse(id))),
      )
    : [];
  return generateKitForVariacoes({
    componentes: Object.entries(recipe).map(([produtoId, c]) => ({ ...c, produtoId })),
    kitVariacoes,
    componentVariacoesByComponentId,
    grupos: snapshots
      .filter((s) => s.exists)
      .map((s) => ({ id: s.id, data: grupoDeVariacoesCollection.parse(s.data()) })),
  });
}

/** How a message names a produto: what the operator reads first, else its id. */
const rotulo = ({ id, data }: { id: string; data: Pick<Produto, 'sku' | 'nome'> }) =>
  data.sku || data.nome || id;

/**
 * The notice for recipes that differ from the generated suggestion, or `null`. The
 * matcher is a heuristic and the agent knows what the kit is, so a difference is
 * something for the operator to look at, never a refusal.
 */
export function avisoDivergencia(
  rows: { id: string; data: Produto; map: ComponentesKit }[],
  sugestao: Record<string, ComponentesKit>,
) {
  const diferentes = rows.filter((row) => !matches(sugestao[row.id], row.map));
  return diferentes.length
    ? 'Composição diferente da sugestão automática em: ' +
        diferentes.map(rotulo).join(', ') +
        '. Confira se é intencional.'
    : null;
}

export const kitTamanhoFixo = z.literal(true).optional();

/** The ones, by name, that belong to a family with several variations to choose from. */
async function comVariasOpcoes(components: Components, ids: string[]) {
  const nomes: string[] = [];
  for (const id of new Set(ids)) {
    const item = components.products.get(id);
    if (item && (await components.temVarias(item.data.paiId ?? id))) nomes.push(rotulo(item));
  }
  return nomes;
}

/**
 * The notices for a kit that repeats ONE variation of a component that has several: size M
 * of a shirt in every size of the kit. Read from the final recipes, whoever wrote them,
 * because a suggestion made from an exact variation repeats it too, so it cannot show the
 * mistake. A row filled in by the suggestion (`sugerida`) is named even when the other rows
 * differ. A fixed-size accessory is legitimate, hence a notice and not a refusal.
 */
export async function avisosComponenteFixo(
  components: Components,
  recipe: ComponentesKit,
  rows: { id: string; data: Produto; map: ComponentesKit; sugerida?: boolean }[],
) {
  const porVariacoes = new Map<string, string[]>();
  for (const id of new Set(rows.flatMap((row) => Object.keys(row.map)))) {
    const donos = rows.filter((row) => row.map[id]);
    const emTodas = rows.length > 1 && donos.length === rows.length;
    const exata = !!recipe[id] && !!components.products.get(id)?.data.paiId;
    const nomear = emTodas ? donos : exata ? donos.filter((row) => row.sugerida) : [];
    if (!nomear.length) continue;
    const chave = nomear.map(rotulo).join(', ');
    porVariacoes.set(chave, [...(porVariacoes.get(chave) ?? []), id]);
  }
  const avisos: string[] = [];
  for (const [variacoes, ids] of porVariacoes) {
    const nomes = await comVariasOpcoes(components, ids);
    if (nomes.length)
      avisos.push(
        'A composição repete a mesma variação do componente (' +
          nomes.join(', ') +
          ') em: ' +
          variacoes +
          '. Se o componente deve acompanhar o tamanho ou a cor do kit, use em componentes o produto pai dele e, em cada variação, a variação correspondente.',
      );
  }
  return avisos;
}

/**
 * A kit without variations whose components come in several: either the kit is
 * missing its variations (an agent once picked size M for the whole kit), or its
 * sizes are fixed on purpose. Only the agent can tell, so it has to say it. Returns
 * the notice for the operator, or `null` when no component has a choice.
 */
export async function conferirTamanhoFixo(
  components: Components,
  recipe: Recipe,
  fixo: true | undefined,
  comoCriarVariacoes: string,
) {
  const comEscolha = await comVariasOpcoes(
    components,
    recipe.map((row) => row.produtoId),
  );
  if (!comEscolha.length) return null;
  const nomes = comEscolha.join(', ');
  if (!fixo)
    throw new McpError(
      'Estes componentes têm variações: ' +
        nomes +
        '. ' +
        comoCriarVariacoes +
        ' Só se o kit tem mesmo tamanhos fixos de propósito, envie kitTamanhoFixo: true com a variação exata de cada componente.',
    );
  return (
    'Kit sem variações, com tamanhos fixos informados pelo agente: ' +
    nomes +
    '. Confira se o kit não precisa de uma variação por tamanho.'
  );
}

function matches(expected: ComponentesKit | undefined, actual: ComponentesKit | null) {
  return (
    !!expected &&
    !!actual &&
    Object.keys(expected).length === Object.keys(actual).length &&
    Object.entries(expected).every(([id, entry]) => actual[id]?.quantidade === entry.quantidade)
  );
}

// A generic name, category or price edit must not bypass the aggregate's
// validation of kit flags just because the composition isn't in the patch.
export function validateStoredRecipes(items: Item[], inputs: Components) {
  exigirComposicaoDaFamilia({ parent: items[0]!, children: items.slice(1) });
  for (const { id, data } of items) {
    const keys = Object.keys(data.componentesKit ?? {});
    if (!data.ehKit && keys.length)
      throw new McpError('O produto possui uma composição sem a marcação de kit.');
    const componentKitIds = keys.filter((key) => {
      const row = inputs.products.get(key)?.data;
      if (!row) throw new McpError('Componente não encontrado: ' + key);
      if (items.some((i) => i.id === key || i.id === row.paiId))
        throw new McpError('Referência circular de componente.');
      return row.ehKit || row.componentesKit;
    });
    const issues = produtoPageIssues({
      ...data,
      id,
      componentKitIds,
      parentIsKit: !!data.paiId && items[0]!.data.ehKit,
    });
    if (issues.length) throw new McpError(issues.map((i) => i.message).join(' '));
  }
}

export function componentInfo({ products, resolved }: Components) {
  return [...products.values()]
    .map(({ id, data, versao }) => ({
      produtoId: id,
      versao,
      nome: data.nome,
      sku: data.sku,
      custo: resolveComponentCusto(id, resolved.custoByProdutoId, resolved.paiByProdutoId),
    }))
    .sort((a, b) => a.produtoId.localeCompare(b.produtoId));
}

export const auditarKit = catalogTool(
  'Confira o kit e as variações, os componentes, o custo, o peso e as dimensões calculados pelos componentes e a disponibilidade no depósito indicado. Não altera estoque.',
  z.strictObject({ produtoId: catalogId, depositoId: catalogId }),
  'read',
  async (ctx, { produtoId, depositoId }) => {
    const family = await readFamily(ctx, produtoId);
    const depot = await ctx.tx.get(depositoCollection.docRef(ctx.db, {}, depositoId));
    if (!depot.exists) throw new McpError('Depósito não encontrado.');
    const rows = [family.parent, ...family.children];
    const ids = [...new Set(rows.flatMap((p) => Object.keys(p.data.componentesKit ?? {})))].sort();
    const inputs = await loadComponents(ctx, ids);
    const { products, resolved, measurements } = inputs;
    // Each version's weight and box computed from its OWN recipe (#2358) — the
    // stored copy is never compared, since nothing reads or maintains it. The
    // component reads above are reused.
    const calculadas = await dimensoesNaTransacao(ctx, rows, measurements);
    const warnings: string[] = [];
    if (
      family.forma === FORMA_RAIZ_ERP.formaIlegivel ||
      family.forma === FORMA_RAIZ_ERP.raizSimples
    )
      warnings.push('A família está incompleta ou contém um vínculo de variação inconsistente.');
    const expected = await matchRecipes(
      ctx,
      inputs,
      family.parent.data.componentesKit ?? {},
      family.children,
    );
    const available: Record<string, number> = {};
    for (const id of ids) {
      const status = await stock(ctx, id, depositoId);
      available[id] = status.disponivel;
      warnings.push(...status.avisos);
    }
    const results = rows.map(({ id, data }) => {
      const recipe = data.componentesKit;
      const errors: string[] = [];
      if (!data.ehKit) errors.push('Cadastro sem a marcação de kit.');
      errors.push(
        ...produtoPageIssues({
          id,
          ehKit: data.ehKit,
          componentesKit: recipe,
          parentIsKit: !!data.paiId && family.parent.data.ehKit,
        }).map((i) => i.message),
      );
      const keys = Object.keys(recipe ?? {}).sort();
      if (JSON.stringify(keys) !== JSON.stringify([...(data.componentesKitKeys ?? [])].sort()))
        errors.push('Índice dos componentes divergente.');
      const components = keys.map((key) => {
        const p = products.get(key)?.data;
        if (!p) errors.push('Componente não encontrado: ' + key);
        else {
          if (p.ehKit || p.componentesKit || rows.some((r) => r.id === key || r.id === p.paiId))
            errors.push('Componente circular ou aninhado: ' + key);
          if (p.paiId) {
            const parent = products.get(p.paiId)?.data;
            if (!parent || parent.ehKit || parent.componentesKit)
              errors.push('Pai de componente ausente ou aninhado: ' + key);
          }
          if (unidadeVendavel({ ...p, id: key }) !== key)
            errors.push('Referência ao pai em vez da unidade vendável: ' + key);
        }
        const custo = resolveComponentCusto(
          key,
          resolved.custoByProdutoId,
          resolved.paiByProdutoId,
        );
        if (!custo) errors.push('Custo do componente ausente ou nulo: ' + key);
        return {
          produtoId: key,
          sku: p?.sku ?? null,
          quantidade: recipe![key]!.quantidade,
          disponivel: available[key],
          custo,
          medidas: p ? projetarMedidas(p) : null,
        };
      });
      const cost = custoDoKit(recipe, resolved.custoByProdutoId, resolved.paiByProdutoId);
      if (cost.custo === null || cost.custo <= 0)
        errors.push('Custo incompleto: ' + cost.faltando.join(', '));
      else if (data.custo !== cost.custo && !data.paiId)
        errors.push('Custo salvo diverge da composição.');
      const efetivas = calculadas.get(id);
      const dimensions = efetivas?.origem === 'kit' ? efetivas.dimensoes : null;
      if (efetivas?.origem === 'recusado')
        errors.push(
          'Peso e dimensões não calculados (' +
            efetivas.motivo +
            (efetivas.ids.length ? ': ' + efetivas.ids.join(', ') : '') +
            ').',
        );
      else if (
        dimensions &&
        (dimensions.alturaCm === null ||
          dimensions.larguraCm === null ||
          dimensions.profundidadeCm === null)
      )
        errors.push('Nenhum componente tem as três medidas: o envio aos canais é recusado.');
      warnings.push(...errors.map((e) => id + ' — ' + e));
      const disponivelPorComponentes = kitEstoqueDisponivel(recipe, available);
      return {
        produtoId: id,
        componentes: components,
        custoAtual: data.custo,
        custoCalculado: cost.custo,
        dimensoesCalculadas: dimensions,
        disponivelPorComponentes,
        kitsInteiros: Math.max(0, Math.floor(disponivelPorComponentes ?? 0)),
        problemas: errors,
        // The matcher only suggests: a different recipe is worth a look, not a problem.
        observacoes:
          data.paiId && !matches(expected.porFilho[id], recipe)
            ? ['Composição diferente da sugestão automática. Confira se é intencional.']
            : [],
      };
    });
    return {
      preview: {
        produtoId,
        depositoId,
        forma: family.forma,
        kits: results,
        conferido: warnings.length === 0,
      },
      warnings,
      links: [productLink(produtoId)],
    };
  },
  PERM.estoque.read,
);

export const kitInput = z.strictObject({
  produtoId: catalogId,
  componentes: recipeInput,
  variacoes: z
    .array(
      z.strictObject({
        produtoId: catalogId,
        componentes: recipeInput,
      }),
    )
    .max(MAX_VARIANTS)
    .default([]),
  kitTamanhoFixo,
});
export const proporKit = catalogTool(
  'Proponha a composição completa de um produto existente. Para um kit com variações, informe uma receita por variação, pensada para ela. Para criar um kit novo use propor_produto.',
  kitInput,
  'proposal',
  async (ctx, { produtoId, componentes, variacoes, kitTamanhoFixo: fixo }) => {
    const f = await readFamily(ctx, produtoId);
    guardFamily(f);
    const port = createAdminProdutoPort(ctx, { kind: 'kit', family: f });
    const ids = [produtoId, ...f.children.map((p) => p.id)];
    const recipes = new Map(variacoes.map((row) => [row.produtoId, row.componentes]));
    if (f.implicit) {
      if (variacoes.length)
        throw new McpError(
          'Este produto não tem variações: informe só componentes, sem variacoes.',
        );
    } else {
      const reais = new Set(f.children.map((c) => c.id));
      const faltando = f.children.filter((c) => !recipes.has(c.id));
      const estranhas = [...recipes.keys()].filter((id) => !reais.has(id));
      const erros = [
        ...(faltando.length
          ? [
              'Envie em variacoes a composição de cada variação do kit. Faltam: ' +
                faltando.map((c) => rotulo(c) + ' (' + c.id + ')').join(', ') +
                '.',
            ]
          : []),
        ...(estranhas.length
          ? ['Estas variações não são deste produto: ' + estranhas.join(', ') + '.']
          : []),
        ...(recipes.size !== variacoes.length ? ['Há variações repetidas em variacoes.'] : []),
        ...(fixo ? ['kitTamanhoFixo vale só para um kit sem variações.'] : []),
      ];
      if (erros.length) throw new McpError(erros.join(' '));
    }
    for (const row of [f.parent, ...f.children]) {
      if (row.data.ehKit) continue;
      if ((await port.getKitReferences(row.id, 1)).length)
        throw new McpError('O produto já é componente de outro kit.');
    }
    const components = await loadComponents(
      ctx,
      [...componentes, ...variacoes.flatMap((v) => v.componentes)].map((c) => c.produtoId),
    );
    const avisoFixo = f.implicit
      ? await conferirTamanhoFixo(
          components,
          componentes,
          fixo,
          // `propor_variacoes` refuses a produto that is already a kit.
          f.parent.data.ehKit
            ? 'Para um kit com variações, peça ao operador para criá-las no ERP e depois envie uma composição por variação.'
            : 'Crie as variações e envie uma composição por variação na mesma proposta: use propor_edicao_produto com novasVariacoes e kit.',
        )
      : null;
    const planned: {
      item: Item;
      next: Produto;
      patch: Record<string, unknown>;
      map: ComponentesKit;
    }[] = [];
    const parentPlan = await recipePlan(
      produtoId,
      ids,
      components,
      componentes,
      f.parent.data.componentesKit,
      f.parent.data.ehKitVirtual,
      !f.implicit,
    );
    const expected = await matchRecipes(ctx, components, parentPlan.map, f.children);
    for (const item of [f.parent, ...f.children]) {
      const plan =
        item === f.parent || f.implicit
          ? parentPlan
          : await recipePlan(
              item.id,
              ids,
              components,
              recipes.get(item.id)!,
              item.data.componentesKit,
              f.parent.data.ehKitVirtual,
            );
      const next = produtoCollection.parse({ ...item.data, ...plan.patch });
      validateProduct(item.id, next, item !== f.parent);
      planned.push({ item, next, patch: plan.patch, map: plan.map });
    }
    const divergencia = f.implicit
      ? null
      : avisoDivergencia(
          planned.slice(1).map(({ item, next, map }) => ({ id: item.id, data: next, map })),
          expected.porFilho,
        );
    const repetidos = f.implicit
      ? []
      : await avisosComponenteFixo(
          components,
          parentPlan.map,
          planned.slice(1).map(({ item, next, map }) => ({ id: item.id, data: next, map })),
        );
    // Weight and box are computed from each version's OWN recipe (#2358), never
    // the kit's stored copy; the component reads above are reused.
    const antes = await dimensoesNaTransacao(
      ctx,
      planned.map(({ item }) => item),
      components.measurements,
    );
    const depois = await dimensoesNaTransacao(
      ctx,
      planned.map(({ item, next }) => ({ id: item.id, data: next })),
      components.measurements,
    );
    const changes = planned.map(({ item, next }) => ({
      produtoId: item.id,
      versao: item.versao,
      antes: productFields(item.data, antes.get(item.id)),
      depois: productFields(next, depois.get(item.id)),
    }));
    await port.commit(
      planned.map(({ item, patch }) => ({
        type: 'update',
        path: produtoCollection.docPath({}, item.id),
        data: patch,
      })),
    );
    await propagateKitStatusToChildren(
      port,
      produtoId,
      kitStatusChangeDoSave(f.parent.data, parentPlan.patch),
    );
    return {
      preview: {
        ...changes[0],
        variacoes: changes.slice(1),
        componentes: componentInfo(components),
      },
      links: [productLink(produtoId)],
      warnings: [
        ...expected.warnings,
        ...(divergencia ? [divergencia] : []),
        ...repetidos,
        ...(avisoFixo ? [avisoFixo] : []),
        'Alterações na composição afetam a disponibilidade e os pedidos futuros.',
      ],
      apply: port.apply,
      projeta: planned.map(({ item, patch }) => ({ id: item.id, data: patch })),
    };
  },
);
