import { isDeepStrictEqual } from 'node:util';
import { z } from 'zod';
import { PERM } from '@delfrance/auth';
import { produtoCollection, grupoDeVariacoesCollection } from '@delfrance/data/admin/collections';
import {
  PRODUTO_SUBCOLLECTION_NAMES,
  cartesianVariations,
  derivarFilhoUnico,
  findDuplicateSkus,
  normalizeVariacoesUid,
  produtoSchema,
  resolveAssistantVariationOptions,
  sameCombo,
  sortGrupoUids,
  type Produto,
} from '@delfrance/schemas';
import {
  catalogId,
  catalogTool,
  guardFamily,
  productRef,
  readFamily,
  productLink,
  productFields,
  validateProduct,
  version,
  type Family,
  type Item,
} from './catalogBase';
import { McpError, type ToolContext, type ToolResult } from './types';
import { createAdminProdutoPort } from './catalogPort';

export const variantSelection = z
  .array(z.strictObject({ grupoId: catalogId, varianteId: catalogId }))
  .min(1)
  .max(100);
export const skuInput = z
  .string()
  .trim()
  .min(1)
  .max(255)
  .refine((value) => !/[\p{Cf}\p{Cc}]/u.test(value), 'SKU contém caracteres invisíveis.');

export async function validateSkus(ctx: ToolContext, rows: { id: string; sku: string | null }[]) {
  const keys = rows.map((r) => ({ key: r.id, sku: r.sku ?? '', deleteMark: false }));
  if (findDuplicateSkus(keys).size > 0) throw new McpError('Um SKU se repete na família.');
  const bySku = new Map(rows.map((r) => [skuInput.parse(r.sku), r.id]));
  const skus = [...bySku.keys()];
  for (let i = 0; i < skus.length; i += 30) {
    const list = skus.slice(i, i + 30);
    const found = await ctx.tx.get(
      produtoCollection
        .ref(ctx.db, {})
        .where('sku', 'in', list)
        .select('sku')
        .limit(list.length + 1),
    );
    for (const hit of found.docs) {
      if (bySku.get(hit.get('sku')) !== hit.id)
        throw new McpError('Já existe outro produto com o SKU ' + String(hit.get('sku')) + '.');
    }
  }
}

export type ChildPlan = {
  id: string;
  before: Item | null;
  after: Produto;
  patch: Record<string, unknown> | null;
};
export function previewChild({ id, before, after }: ChildPlan) {
  return {
    produtoId: id,
    versao: before?.versao ?? null,
    antes: before ? productFields(before.data) : null,
    depois: productFields(after),
  };
}

export function applyChildren(ctx: ToolContext, children: ChildPlan[], now: number) {
  for (const row of children) {
    const ref = productRef(ctx, row.id);
    if (!row.before)
      ctx.tx.create(
        ref,
        produtoCollection.parse({ ...row.after, timestamp: now, ultimaModificacao: now }),
      );
    else if (row.patch)
      ctx.tx.update(ref, produtoCollection.parseMerge({ ...row.patch, ultimaModificacao: now }));
  }
}

// Existing combinations are preserved. The only permitted identity change is
// the explicit promotion of an unlinked implicit member to a chosen SKU.
export async function planVariants(
  ctx: ToolContext,
  id: string,
  parent: Produto,
  options: z.infer<typeof variantSelection>,
  existing?: Family,
  reuseSku?: string,
) {
  const groupIds = [...new Set(options.map((o) => o.grupoId))];
  if (groupIds.length > 8) throw new McpError('Selecione até oito grupos de variações.');
  const snapshots = await ctx.tx.getAll(
    ...groupIds.map((key) => grupoDeVariacoesCollection.docRef(ctx.db, {}, key)),
  );
  const groups = snapshots.map((s) => ({
    id: s.id,
    data: grupoDeVariacoesCollection.parse(s.data()),
  }));
  const selected = resolveAssistantVariationOptions(options, groups);
  if (!selected) throw new McpError('Opções repetidas, inexistentes ou mais de 50 combinações.');
  const variationIds = normalizeVariacoesUid(selected.uids, groups);
  const orderedGroups = sortGrupoUids(selected.groups, groups);
  const combos = cartesianVariations({
    parentNome: parent.nome,
    parentSku: parent.sku,
    grupos: groups,
    selectedUids: variationIds,
  });
  if (!combos.length || combos.length > 50) throw new McpError('Gere entre 1 e 50 combinações.');
  const implicit = existing?.implicit;
  if (implicit) {
    if (!reuseSku || !combos.some((c) => c.sku === reuseSku))
      throw new McpError(
        'Indique em reaproveitarEmSku qual combinação receberá o estoque da unidade atual.',
      );
    if (!(ctx.bits & PERM.integracao.read))
      throw new McpError('É necessário acesso de leitura a integrações para conferir os vínculos.');
    // A missing anchor is not proof of an unused identity. Legacy and pending
    // links can still hold this member's stock, order or listing identity.
    const port = createAdminProdutoPort(ctx);
    const checks = await Promise.all(
      [id, implicit.id].flatMap((produtoId) => [
        port.getKitReferences(produtoId, 1).then((rows) => rows.length > 0),
        ...PRODUTO_SUBCOLLECTION_NAMES.map((name) => port.subcollectionHasDocs(produtoId, name)),
      ]),
    );
    if (
      checks.some(Boolean) ||
      parent.integracoesComProduto.length ||
      implicit.data.integracoesComProduto.length
    )
      throw new McpError('Uma unidade vinculada a kit ou canal exige conversão no ERP.');
  } else if (reuseSku)
    throw new McpError('Só é possível reaproveitar a unidade de um produto simples.');
  const plans: ChildPlan[] = [];
  for (const [ordem, combo] of combos.entries()) {
    const previous = implicit
      ? reuseSku === combo.sku
        ? implicit
        : null
      : (existing?.children.find((c) => sameCombo(c.data.variacoesUid ?? [], combo.variacoesUid)) ??
        null);
    const childId = previous?.id ?? ctx.id + '-v' + String(ordem + 1);
    const identity = {
      nome: combo.nome,
      sku: combo.sku,
      paiId: id,
      ordem,
      variacoesUid: combo.variacoesUid,
      grupoDeVariacoesUid: orderedGroups,
    };
    const patch = previous && implicit ? { ...identity, gtin: null } : null;
    const after = previous
      ? produtoCollection.parse({ ...previous.data, ...patch })
      : produtoCollection.parse({
          ...identity,
          codPai: parent.codPai,
          precos: parent.precos,
          pesoBrutoKg: parent.pesoBrutoKg,
          pesoLiquidoKg: parent.pesoLiquidoKg,
          larguraCm: parent.larguraCm,
          alturaCm: parent.alturaCm,
          profundidadeCm: parent.profundidadeCm,
        });
    validateProduct(childId, after);
    plans.push({ id: childId, before: previous, after, patch });
  }
  if (
    existing?.children.some((child) => !plans.some((c) => c.id === child.id)) ||
    new Set(plans.map((c) => c.id)).size !== plans.length
  )
    throw new McpError(
      'Inclua todas as variações existentes uma única vez. O MCP não remove ou substitui variações.',
    );
  await validateSkus(ctx, [
    { id, sku: parent.sku },
    ...plans.map((c) => ({ id: c.id, sku: c.after.sku })),
  ]);
  const patch = {
    filhoUnicoId: derivarFilhoUnico(plans),
    grupoDeVariacoesUid: orderedGroups,
    variacoesUid: variationIds,
  };
  return { plans, patch, grupos: snapshots.map((s) => ({ grupoId: s.id, versao: version(s) })) };
}

const variationSchema = z.strictObject({
  produtoId: catalogId,
  variacoes: variantSelection,
  reaproveitarEmSku: skuInput.optional(),
});
async function propose(
  ctx: ToolContext,
  request: z.infer<typeof variationSchema>,
  write: boolean,
): Promise<ToolResult> {
  const { produtoId, variacoes, reaproveitarEmSku } = request;
  const family = await readFamily(ctx, produtoId);
  guardFamily(family);
  const { parent } = family;
  if (parent.data.ehKit || family.children.some((c) => c.data.ehKit || c.data.componentesKit))
    throw new McpError('A alteração de grupos de um kit exige revisar as receitas no ERP.');
  const { plans, patch, grupos } = await planVariants(
    ctx,
    produtoId,
    parent.data,
    variacoes,
    family,
    reaproveitarEmSku,
  );
  if (!plans.some((c) => !c.before || c.patch)) throw new McpError('Nenhuma variação nova.');
  const updated = produtoSchema.parse({ ...parent.data, ...patch });
  validateProduct(produtoId, updated);
  return {
    preview: {
      produtoId,
      versao: parent.versao,
      antes: productFields(parent.data),
      depois: productFields(updated),
      variacoes: plans.map(previewChild),
      grupos,
    },
    links: [productLink(produtoId)],
    confirmations: family.implicit
      ? [
          'Confirmo o reaproveitamento do cadastro, dos vínculos de estoque e do histórico em ' +
            reaproveitarEmSku +
            ', com a remoção do GTIN herdado.',
        ]
      : [],
    ...(write
      ? {
          apply: () => {
            const now = Date.now();
            ctx.tx.update(
              productRef(ctx, produtoId),
              produtoCollection.parseMerge({ ...patch, ultimaModificacao: now }),
            );
            applyChildren(ctx, plans, now);
          },
        }
      : {}),
  };
}

export const proporVariacoes = catalogTool(
  'Adicione combinações a um produto existente. Inclua todas as opções. Para um produto simples, escolha o SKU que herdará a unidade e seu estoque.',
  variationSchema,
  'proposal',
  (ctx, input) => propose(ctx, input, true),
);
export const simularVariacoes = catalogTool(
  'Simule até 50 combinações de grupos existentes por nome e SKU ou pelo ID de um produto já cadastrado.',
  variationSchema
    .partial({ produtoId: true })
    .extend({ nome: z.string().trim().min(1).max(100).optional(), sku: skuInput.optional() }),
  'read',
  async (ctx, { produtoId, nome, sku, variacoes, reaproveitarEmSku }) => {
    if (produtoId) {
      if (nome || sku) throw new McpError('Informe um produto existente ou um nome e SKU.');
      if (reaproveitarEmSku)
        return propose(ctx, { produtoId, variacoes, reaproveitarEmSku }, false);
      const family = await readFamily(ctx, produtoId);
      if (!family.implicit) return propose(ctx, { produtoId, variacoes }, false);
      nome = family.parent.data.nome;
      sku = family.parent.data.sku ?? undefined;
    }
    if (!nome || !sku) throw new McpError('Informe nome e SKU.');
    const result = await planVariants(
      ctx,
      produtoId ?? ctx.id,
      produtoSchema.parse({ nome, sku }),
      variacoes,
    );
    return {
      preview: {
        produtoId: produtoId ?? null,
        variacoes: result.plans.map(previewChild),
        grupos: result.grupos,
      },
    };
  },
);

const childEdit = z.strictObject({
  produtoId: catalogId,
  nome: produtoSchema.shape.nome.trim().min(1).max(255).optional(),
  sku: skuInput.optional(),
  gtin: produtoSchema.shape.gtin.removeDefault().optional(),
  codFornecedor: produtoSchema.shape.codFornecedor.removeDefault().optional(),
});
const childEditSchema = z.strictObject({
  produtoId: catalogId,
  variacoes: z.array(childEdit).max(50).default([]),
  ordem: z.array(catalogId).min(1).max(50).optional(),
});

// Edits identity fields of existing variation children and their order. It never
// adds, removes or regroups a child, and never touches stock, price or media.
export const proporAlteracaoVariacoes = catalogTool(
  'Edite nome, SKU, GTIN ou código no fornecedor de variações existentes e a ordem delas. Leia os IDs das variações em obter_produto. ordem lista todos os IDs das variações na nova ordem. Não cria, remove nem troca opções de variação; para combinações novas use propor_variacoes.',
  childEditSchema,
  'proposal',
  async (ctx, { produtoId, variacoes, ordem }) => {
    const family = await readFamily(ctx, produtoId);
    guardFamily(family);
    const { parent, children } = family;
    if (family.implicit)
      throw new McpError(
        'Este produto não tem variações. Edite o produto pai com propor_alteracao_produto.',
      );
    if (!variacoes.length && !ordem) throw new McpError('Nenhuma alteração nas variações.');
    const byId = new Map(children.map((c) => [c.id, c]));
    const edits = new Map<string, z.infer<typeof childEdit>>();
    for (const row of variacoes) {
      if (!byId.has(row.produtoId)) throw new McpError('Variação fora desta família.');
      if (edits.has(row.produtoId)) throw new McpError('Variação repetida na proposta.');
      edits.set(row.produtoId, row);
    }
    if (
      ordem &&
      (ordem.length !== children.length ||
        new Set(ordem).size !== ordem.length ||
        ordem.some((id) => !byId.has(id)))
    )
      throw new McpError('A ordem precisa listar cada variação da família uma única vez.');
    const plans: ChildPlan[] = children.map((before) => {
      const { produtoId: _id, ...values } = edits.get(before.id) ?? { produtoId: before.id };
      const position = ordem?.indexOf(before.id);
      const raw = {
        ...values,
        ...(position !== undefined && position !== before.data.ordem ? { ordem: position } : {}),
      };
      const after = produtoSchema.parse({ ...before.data, ...raw });
      validateProduct(before.id, after, parent.data.ehKit);
      const changed = !isDeepStrictEqual(before.data, after);
      return {
        id: before.id,
        before,
        after,
        patch: changed ? produtoCollection.parseMerge(raw) : null,
      };
    });
    const changed = plans.filter((p) => p.patch);
    if (!changed.length) throw new McpError('Nenhuma alteração nas variações.');
    if (changed.some((p) => p.after.sku !== p.before?.data.sku))
      // Legacy children may have no SKU; only filled SKUs can collide.
      await validateSkus(
        ctx,
        [
          { id: produtoId, sku: parent.data.sku },
          ...plans.map((c) => ({ id: c.id, sku: c.after.sku })),
        ].filter((r) => r.sku),
      );
    return {
      preview: {
        produtoId,
        nome: parent.data.nome,
        versao: parent.versao,
        variacoes: changed.map(previewChild),
        ...(ordem
          ? {
              ordemAntes: children.map((c) => c.data.sku ?? c.id),
              ordemDepois: ordem.map((id) => byId.get(id)!.data.sku ?? id),
            }
          : {}),
      },
      links: [productLink(produtoId)],
      warnings: changed.some((p) => p.after.sku !== p.before?.data.sku)
        ? ['Anúncios vinculados pelo SKU podem precisar de revisão nos canais.']
        : [],
      apply: () => applyChildren(ctx, changed, Date.now()),
    };
  },
);
