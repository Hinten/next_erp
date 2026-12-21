import { isDeepStrictEqual } from 'node:util';
import type { Firestore } from 'firebase-admin/firestore';
import { z } from 'zod';
import { produtoCollection } from '@delfrance/data/admin/collections';
import {
  deriveFotosArquivosIds,
  produtoPageSchema,
  produtoSchema,
  varianteFakePath,
} from '@delfrance/schemas';
import type { Principal } from './auth';
import {
  catalogId,
  catalogTool,
  guardFamily,
  productFields,
  productLink,
  productRef,
  readFamily,
  validateProduct,
  type Family,
} from './catalogBase';
import { parentFields, planParentEdit } from './catalogParent';
import { newProductMedia, promoteUploads } from './catalogMedia';
import {
  applyChildren,
  childEdits,
  childOrder,
  dimensoesDaPrevia,
  guardNewCombinations,
  planChildEdits,
  planVariants,
  previewChild,
  reuseConfirmation,
  skuInput,
  skuWarning,
  validateSkus,
  variantDetails,
  variantSelection,
  type ChildPlan,
} from './catalogVariants';
import { planMedia, videoWarning } from './media';
import { photoBits, planPhotos } from './photos';
import { Problems } from './problems';
import { McpError, type ToolContext } from './types';

const indices = z.array(z.number().int().nonnegative());
const fileChanges = z.strictObject({
  novos: newProductMedia.videos.unwrap().default([]),
  remover: indices.max(50).optional(),
  ordem: indices.max(50).optional(),
});
const media = {
  fotos: z
    .strictObject({
      novas: newProductMedia.fotos.unwrap().default([]),
      remover: indices.max(150).optional(),
      ordem: indices.max(150).optional(),
    })
    .optional(),
  videos: fileChanges.optional(),
  anexos: fileChanges.optional(),
};
const schema = z.strictObject({
  produtoId: catalogId,
  alteracoes: parentFields.optional(),
  variacoes: variantSelection.optional(),
  reaproveitarEmSku: skuInput.optional(),
  detalhesVariacoes: variantDetails.optional(),
  edicoesVariacoes: childEdits.min(1).optional(),
  ordemVariacoes: childOrder.optional(),
  ...media,
});
type Input = z.output<typeof schema>;

/** The uploads a `propor_edicao_completa` input promotes on approval, by kind. */
export function editUploads(input: Record<string, unknown>) {
  const { fotos, videos, anexos } = z.object(media).parse(input);
  return {
    fotos: [...new Set((fotos?.novas ?? []).map((f) => f.uploadId))],
    videos: (videos?.novos ?? []).map((v) => v.uploadId),
    anexos: (anexos?.novos ?? []).map((v) => v.uploadId),
  };
}
export async function promoteEdit(db: Firestore, actor: Principal, input: Record<string, unknown>) {
  await promoteUploads(db, actor, editUploads(input), catalogId.parse(input.produtoId));
}

/** `later` planned over `earlier`'s result: one plan, still diffed against what is stored. */
function merged(family: Family, earlier: readonly ChildPlan[], later: ChildPlan): ChildPlan {
  const stored = family.children.find((c) => c.id === later.id);
  if (!stored) return later;
  const patch = { ...earlier.find((c) => c.id === later.id)?.patch, ...later.patch };
  return { ...later, before: stored, patch: Object.keys(patch).length ? patch : null };
}

/**
 * The family's sellable members after the edit: edits of the existing ones
 * first, then the new combinations, which are planned over the edited family so
 * SKUs are checked once, against the final state.
 */
async function planMembers(
  ctx: ToolContext,
  family: Family,
  parent: Awaited<ReturnType<typeof planParentEdit>>,
  input: Input,
  problems: Problems,
) {
  const { edicoesVariacoes, ordemVariacoes, variacoes } = input;
  const { produtoId: id, reaproveitarEmSku, detalhesVariacoes } = input;
  const { after } = parent;
  let children = parent.children;
  if (edicoesVariacoes || ordemVariacoes)
    children = planChildEdits(family, after.ehKit, edicoesVariacoes ?? [], ordemVariacoes);
  if (!variacoes) {
    if (detalhesVariacoes || reaproveitarEmSku)
      problems.add('detalhesVariacoes e reaproveitarEmSku exigem variacoes na mesma proposta.');
    const changed =
      after.sku !== family.parent.data.sku ||
      children.some((c) => c.after.sku !== c.before?.data.sku);
    // Legacy children may have no SKU; only filled SKUs can collide.
    if (changed)
      await validateSkus(
        ctx,
        [{ id, sku: after.sku }, ...children.map((c) => ({ id: c.id, sku: c.after.sku }))].filter(
          (r) => r.sku,
        ),
      );
    return { children, patch: {}, grupos: undefined };
  }
  guardNewCombinations(family);
  const edited = new Map(children.map((c) => [c.id, c.after]));
  const overlay = family.children.map((c) => ({ ...c, data: edited.get(c.id) ?? c.data }));
  const { plans, patch, grupos } = await planVariants(
    ctx,
    id,
    after,
    variacoes,
    {
      ...family,
      children: overlay,
      implicit: overlay.find((c) => c.id === family.implicit?.id) ?? null,
    },
    reaproveitarEmSku,
    detalhesVariacoes,
    problems,
  );
  const members = plans.map((plan) => merged(family, children, plan));
  // An explicit order names the existing variations; the new ones follow them.
  if (ordemVariacoes)
    for (const [i, plan] of members.filter((c) => !c.before).entries())
      plan.after = { ...plan.after, ordem: ordemVariacoes.length + i };
  return { children: members, patch, grupos };
}

/** The gallery, videos and attachments after the edit; null for each one not sent. */
async function planGallery(
  ctx: ToolContext,
  family: Family,
  options: readonly string[],
  { produtoId: id, fotos, videos, anexos }: Input,
  problems: Problems,
) {
  if (!fotos && !videos && !anexos) return null;
  if ((ctx.bits & photoBits) !== photoBits)
    throw new McpError('É necessário acesso de escrita a arquivos para alterar fotos e mídia.');
  const current = family.parent.data;
  const files = (tipo: 'video' | 'anexo', change: Input['videos']) =>
    change
      ? problems.run(() =>
          planMedia(
            ctx,
            { id, tipo },
            current,
            { ...change, uploadIds: change.novos.map((v) => v.uploadId), order: change.ordem },
            problems,
            tipo + 's',
          ),
        )
      : undefined;
  return {
    fotos: fotos
      ? await problems.run(() =>
          planPhotos(
            ctx,
            { owner: 'product', id },
            current.fotos ?? [],
            {
              novas: fotos.novas.map(({ uploadId, variacao: v }) => ({
                uploadId,
                variantePath: v ? varianteFakePath(v.grupoId, v.varianteId) : null,
              })),
              remover: fotos.remover,
              order: fotos.ordem,
            },
            options,
            problems,
            'fotos',
          ),
        )
      : undefined,
    videos: await files('video', videos),
    anexos: await files('anexo', anexos),
  };
}

/**
 * Every reviewable change to one existing product in a single proposal. Each
 * part is planned by the function its own tool uses, over the result of the
 * part before it (parent, variations, media), so a photo may point to an option
 * added here. Each document gets one write, derived from this transaction's
 * reads (rule 7): a concurrent change makes approval stop as a conflict.
 */
export const proporEdicaoCompleta = catalogTool(
  'Edite um produto existente em uma única proposta: dados do pai (alteracoes), combinações novas (variacoes com detalhesVariacoes), dados e ordem das variações existentes, e fotos, vídeos e anexos. Prefira esta ferramenta quando houver mais de um tipo de mudança. Envie só o que muda e leia antes obter_produto. Em variacoes, inclua também as opções atuais. Uma foto nova pode citar uma opção incluída aqui. Uma recusa lista todos os problemas: corrija todos antes de repetir. Aumentos de preço, composição de kit, tabela de medidas e anúncios têm propostas próprias.',
  schema,
  'proposal',
  async (ctx, input) => {
    const { produtoId: id } = input;
    const family = await readFamily(ctx, id);
    guardFamily(family);
    const stored = family.parent.data;
    const problems = new Problems();
    const parent = await problems.run(() => planParentEdit(ctx, family, input.alteracoes ?? {}));
    const members = parent
      ? await problems.run(() => planMembers(ctx, family, parent, input, problems))
      : undefined;
    // While the variations are refused, a photo is checked against what was asked for.
    const options = members
      ? (produtoSchema.parse({ ...parent?.after, ...members.patch }).variacoesUid ?? [])
      : [
          ...(stored.variacoesUid ?? []),
          ...(input.variacoes ?? []).map((v) => varianteFakePath(v.grupoId, v.varianteId)),
        ];
    const gallery = await problems.run(() => planGallery(ctx, family, options, input, problems));
    problems.done();
    if (!parent || !members) throw new Error('A step failed without reporting a problem.');

    const files = {
      ...(gallery?.fotos
        ? {
            fotos: gallery.fotos.after,
            fotosArquivosIds: deriveFotosArquivosIds(gallery.fotos.after),
          }
        : {}),
      ...(gallery?.videos ? { videos: gallery.videos.after } : {}),
      ...(gallery?.anexos ? { anexos: gallery.anexos.after } : {}),
    };
    const patch = produtoCollection.parseMerge({ ...parent.patch, ...members.patch, ...files });
    const after = produtoSchema.parse({ ...stored, ...patch });
    produtoPageSchema.parse({ ...after, id, extraData: parent.extra.after });
    const children = [...members.children].sort(
      (a, b) => (a.after.ordem ?? 0) - (b.after.ordem ?? 0) || a.id.localeCompare(b.id),
    );
    for (const child of children) validateProduct(child.id, child.after, after.ehKit);
    const changed = !isDeepStrictEqual(stored, after);
    if (!changed && !parent.extra.changed && !children.some((c) => !c.before || c.patch))
      throw new McpError('Nenhuma alteração no produto.');
    const dimensoes = await dimensoesDaPrevia(
      ctx,
      { id, antes: stored, depois: after },
      children,
      parent.measurements,
    );
    return {
      preview: {
        produtoId: id,
        versao: family.parent.versao,
        versaoExtra: parent.extra.versao,
        categoria: parent.categoria,
        antes: {
          ...productFields(stored, dimensoes.antes?.get(id)),
          extraData: parent.extra.before,
        },
        depois: {
          ...productFields(after, dimensoes.depois?.get(id)),
          extraData: parent.extra.after,
        },
        variacoes: children.map(previewChild(dimensoes)),
        ...(members.grupos ? { grupos: members.grupos } : {}),
        ...(gallery?.fotos ? { fotos: gallery.fotos.preview } : {}),
        ...(gallery?.videos ? { videos: gallery.videos.preview } : {}),
        ...(gallery?.anexos ? { anexos: gallery.anexos.preview } : {}),
      },
      links: [productLink(id)],
      confirmations: [
        ...parent.confirmations,
        ...(input.variacoes && input.reaproveitarEmSku
          ? reuseConfirmation(family, input.reaproveitarEmSku)
          : []),
      ],
      warnings: [
        ...skuWarning(children.filter((c) => c.before && c.before !== family.implicit)),
        ...(input.videos?.novos.length ? [videoWarning] : []),
      ],
      apply: () => {
        const now = Date.now();
        if (changed)
          ctx.tx.update(
            productRef(ctx, id),
            produtoCollection.parseMerge({ ...patch, ultimaModificacao: now }),
          );
        applyChildren(ctx, children, now);
        parent.extra.apply();
      },
    };
  },
);
