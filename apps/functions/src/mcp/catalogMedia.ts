import type { Firestore } from 'firebase-admin/firestore';
import { z } from 'zod';
import { deriveFotosArquivosIds, varianteFakePath, type Produto } from '@delfrance/schemas';
import type { Principal } from './auth';
import { catalogId } from './catalogBase';
import { promoteMedia, stagedMedia, videoWarning } from './media';
import { PHOTOS_PER_CALL, photoBits, promote, stagedPhoto } from './photos';
import type { Problems } from './problems';
import { McpError, type ToolContext } from './types';

const staged = z.strictObject({ uploadId: z.uuid() });

/**
 * The media of a new product, sent inside `propor_produto` so one approval
 * creates the product with its gallery. Order is position. Limits: videos and
 * attachments as `organizar_midia`; photos above `organizar_fotos`, because one
 * proposal carries the gallery of the whole family.
 */
export const newProductMedia = {
  fotos: z
    .array(
      staged.extend({
        variacao: z.strictObject({ grupoId: catalogId, varianteId: catalogId }).optional(),
      }),
    )
    .max(20)
    .optional(),
  videos: z.array(staged).max(5).optional(),
  anexos: z.array(staged).max(5).optional(),
};
type Input = { [K in keyof typeof newProductMedia]: z.infer<(typeof newProductMedia)[K]> };

/** The uploads a `propor_produto` input promotes on approval, by kind. */
export function newProductUploads(input: Record<string, unknown>) {
  const media = z.object(newProductMedia).parse(input);
  return {
    fotos: [...new Set((media.fotos ?? []).map((f) => f.uploadId))],
    videos: (media.videos ?? []).map((v) => v.uploadId),
    anexos: (media.anexos ?? []).map((v) => v.uploadId),
  };
}

/**
 * Resolves the staged uploads into the parent's `fotos`, `videos` and
 * `anexos`, with the same checks `organizar_fotos` and `organizar_midia` run
 * (`stagedPhoto`, `stagedMedia`). A photo's `variacao` must be one of the
 * options this proposal selects (`parent.variacoesUid`, from `planVariants`).
 * Returns null without media, so a plain product proposal is unchanged. Every
 * file is checked: refusals go to `problems`, and the caller must stop on them.
 */
export async function planNewProductMedia(
  ctx: ToolContext,
  id: string,
  parent: Pick<Produto, 'variacoesUid'>,
  input: Input,
  problems: Problems,
) {
  const fotosIn = input.fotos ?? [],
    videosIn = input.videos ?? [],
    anexosIn = input.anexos ?? [];
  if (!fotosIn.length && !videosIn.length && !anexosIn.length) return null;
  if ((ctx.bits & photoBits) !== photoBits)
    throw new McpError('É necessário acesso de escrita a arquivos para incluir fotos e mídia.');
  const options = new Set(parent.variacoesUid ?? []);
  type Staged = Awaited<ReturnType<typeof stagedPhoto>>;
  const fotos: Staged['photo'][] = [];
  const fotosNovas: Staged['novo'][] = [];
  const seen = new Set<string>();
  for (const [i, row] of fotosIn.entries()) {
    const path = row.variacao
      ? varianteFakePath(row.variacao.grupoId, row.variacao.varianteId)
      : null;
    await problems.run(
      async () => {
        if (path !== null && !options.has(path))
          throw new McpError('A variação da foto precisa estar entre as variacoes desta proposta.');
        if (seen.has(row.uploadId + '|' + path))
          throw new McpError('Foto repetida para a mesma variação.');
        seen.add(row.uploadId + '|' + path);
        const { photo, novo } = await stagedPhoto(
          ctx,
          { owner: 'product', id },
          row.uploadId,
          path,
        );
        fotos.push(photo);
        fotosNovas.push(novo);
      },
      'fotos[' + String(i) + ']: ',
    );
  }
  const media = async (rows: { uploadId: string }[], tipo: 'video' | 'anexo') => {
    if (new Set(rows.map((r) => r.uploadId)).size !== rows.length)
      problems.add('Arquivo repetido em ' + (tipo === 'video' ? 'videos.' : 'anexos.'));
    const entries = [];
    const novos = [];
    for (const [i, row] of rows.entries()) {
      const found = await problems.run(
        () => stagedMedia(ctx, { id, tipo }, row.uploadId),
        tipo + 's[' + String(i) + ']: ',
      );
      if (!found) continue;
      entries.push(found.entry);
      novos.push(found.novo);
    }
    return { entries, novos };
  };
  const videos = await media(videosIn, 'video');
  const anexos = await media(anexosIn, 'anexo');
  return {
    fields: {
      fotos,
      fotosArquivosIds: deriveFotosArquivosIds(fotos),
      videos: videos.entries,
      anexos: anexos.entries,
    },
    // `fotos` has the shape the review console's photo order already renders.
    preview: {
      fotos: { before: [], after: fotos, fotosNovas, removidas: [] },
      videos: videos.novos,
      anexos: anexos.novos,
    },
    warnings: videosIn.length ? [videoWarning] : [],
  };
}

/**
 * Approval's copy of a proposal's staged media to its product, through the same
 * promoters as `organizar_fotos` and `organizar_midia`. Runs outside any
 * transaction, under the review's owner lock; the final transaction then
 * requires every arquivo `url`.
 */
export async function promoteUploads(
  db: Firestore,
  actor: Principal,
  { fotos, videos, anexos }: ReturnType<typeof newProductUploads>,
  id: string,
) {
  // `fotos` takes more uploads than one promote call; promote is per upload
  // and skips one already copied, so slices are independent and resumable.
  for (let i = 0; i < fotos.length; i += PHOTOS_PER_CALL)
    await promote(db, actor, {
      owner: 'product',
      id,
      uploadIds: fotos.slice(i, i + PHOTOS_PER_CALL),
    });
  if (videos.length) await promoteMedia(db, actor, { id, tipo: 'video', uploadIds: videos });
  if (anexos.length) await promoteMedia(db, actor, { id, tipo: 'anexo', uploadIds: anexos });
}
/** A new product's media lands under the product it creates, whose id is the proposal id. */
export const promoteNewProduct = (
  db: Firestore,
  actor: Principal,
  input: Record<string, unknown>,
  key: string,
) => promoteUploads(db, actor, newProductUploads(input), key);
