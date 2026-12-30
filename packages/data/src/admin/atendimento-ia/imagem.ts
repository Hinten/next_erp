import { arquivoIdDaRefDeMidia, type Foto } from '@delfrance/schemas';
import { arquivoCollection } from '../collections';
import type { LeituraCatalogo } from '../catalogo';
import type { MemoriaDoTurno } from './contexto';

const MAX_FOTOS = 3;

/**
 * The first photo that can be sent. Only the JPEG copies: WhatsApp refuses other
 * formats, and the original is whatever the operator uploaded.
 */
export async function imagemParaEnviar(
  ctx: LeituraCatalogo,
  fotos: readonly Foto[] | null | undefined,
): Promise<MemoriaDoTurno['imagem']> {
  const ids = (fotos ?? [])
    .slice(0, MAX_FOTOS)
    .flatMap((f) => [f.arquivoJpegOuterRef, f.arquivo400pxOuterRef])
    .map(arquivoIdDaRefDeMidia)
    .filter((id) => id !== null);
  if (ids.length === 0) return null;
  const snaps = await ctx.tx.getAll(...ids.map((id) => arquivoCollection.docRef(ctx.db, {}, id)));
  for (const snap of snaps) {
    if (!snap.exists) continue;
    const { url, markedForDeletionAt } = arquivoCollection.parseRead(snap.data(), snap.ref.path);
    if (typeof url === 'string' && url !== '' && markedForDeletionAt == null)
      return { arquivoId: snap.id, url };
  }
  return null;
}

/** Keeps the picture for the answer, and what to tell the model about it. */
export function anexarImagem(memoria: MemoriaDoTurno, imagem: MemoriaDoTurno['imagem']) {
  if (!imagem) return 'nao_ha';
  // The model was already told the first one goes, so it cannot be replaced.
  memoria.imagem ??= imagem;
  return memoria.imagem.arquivoId === imagem.arquivoId
    ? 'vai_com_a_resposta'
    : 'nao_vai_so_uma_por_resposta';
}
