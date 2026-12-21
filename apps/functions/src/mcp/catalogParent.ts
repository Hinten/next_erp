import { isDeepStrictEqual } from 'node:util';
import { z } from 'zod';
import { PERM } from '@delfrance/auth';
import {
  categoriaCollection,
  produtoCollection,
  produtoExtraDataCollection,
} from '@delfrance/data/admin/collections';
import { saveProdutoExtraData } from '@delfrance/data/produto';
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
  extraFields,
  readExtra,
  validateProduct,
  version,
  type Family,
} from './catalogBase';
import { loadComponents, validateStoredRecipes } from './catalogKit';
import { createAdminProdutoPort } from './catalogPort';
import { skuInput, type ChildPlan } from './catalogVariants';
import { McpError, type ToolContext } from './types';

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
/** The parent fields `propor_produto` and the edit tools accept, all optional and default-free. */
export const parentFields = z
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
export function productPatch(
  { categoriaId, extraData, ...values }: z.infer<typeof parentFields>,
  kit: boolean,
) {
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
export async function readCategoria(ctx: ToolContext, categoriaId: string | null | undefined) {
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

export const CONFIRM_PUBLICADO =
  'Confirmo a publicação ou despublicação do produto no ERP. Anúncios nos canais não mudam.';
const CONFIRM_PROPAGACAO =
  'Confirmo a mudança: com propagação, as variações usam os preços do pai; sem ela, os preços próprios de cada variação.';

/**
 * An edit of the parent's own fields and complement, with the sync an implicit
 * single member needs. Shared by `propor_alteracao_produto` and
 * `propor_edicao_completa`. It only reads and plans: the caller checks SKUs
 * against the final family and decides whether anything changed.
 */
export async function planParentEdit(
  ctx: ToolContext,
  family: Family,
  alteracoes: z.infer<typeof parentFields>,
) {
  const { parent, implicit } = family;
  const { id } = parent;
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
  const singleton = await readExtra(ctx, id);
  const beforeExtra = singleton.data ? extraFields.parse(singleton.data) : null;
  // A nested map is replaced whole by an update, so merge the merchant fields first.
  if (extraData?.googleMerchantData)
    extraData.googleMerchantData = {
      ...beforeExtra?.googleMerchantData,
      ...extraData.googleMerchantData,
    };
  const afterExtra = extraData ? extraFields.parse({ ...beforeExtra, ...extraData }) : beforeExtra;
  produtoPageSchema.parse({ ...after, id, extraData: afterExtra });
  const extraChanged = !isDeepStrictEqual(beforeExtra, afterExtra);
  const complement = createAdminProdutoPort(ctx, { kind: 'extra', id });
  if (extraChanged && extraData) {
    if (singleton.data)
      await complement.commit([{ type: 'update', path: singleton.ref.path, data: extraData }]);
    else await saveProdutoExtraData(complement, id, produtoExtraDataCollection.parse(extraData));
  }
  if (after.sku !== parent.data.sku && !implicit)
    throw new McpError('Altere o SKU de famílias com variações pelo ERP.');
  const children: ChildPlan[] = family.children.map((before) => {
    const sync =
      before === implicit
        ? planejarSincronizacaoDoMembroUnico(parent.data, after, before.data)
        : null;
    const next = produtoSchema.parse({ ...before.data, ...sync });
    validateProduct(before.id, next, after.ehKit);
    return { id: before.id, before, after: next, patch: sync };
  });
  return {
    after,
    patch,
    changed: !isDeepStrictEqual(parent.data, after),
    children,
    categoria,
    measurements: dependencies.measurements,
    extra: {
      before: beforeExtra,
      after: afterExtra,
      versao: singleton.versao,
      changed: extraChanged,
      apply: () => {
        if (extraChanged && extraData) complement.apply();
      },
    },
    confirmations: [
      ...(after.custo !== parent.data.custo ? ['Conferi o novo custo do produto.'] : []),
      ...(after.publicado !== parent.data.publicado ? [CONFIRM_PUBLICADO] : []),
      ...(after.propagatePriceToChildren !== parent.data.propagatePriceToChildren
        ? [CONFIRM_PROPAGACAO]
        : []),
    ],
  };
}
