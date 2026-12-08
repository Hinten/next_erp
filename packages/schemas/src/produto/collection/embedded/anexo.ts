import { z } from 'zod';
import { outerRefSchema, toOuterRef } from '../../../shared/outerRef';

import { ARQUIVOS_COLLECTION } from '../../../storage/arquivo';

/**
 * One element of `produto.anexos` — a generic file attachment (manuals, certs,
 * datasheets…). Mirrors the Flutter `Anexo` model
 * (`packages/produtos/lib/src/models.dart:3899`): a single required
 * `arquivoOuterRef`, a canonical `documents/arquivos/<id>` **string** (the same
 * shape as `Foto.arquivoOuterRef`).
 *
 * `.passthrough()` keeps any extra fields the migrated corpus may carry.
 */
export const anexoSchema = z
  .object({
    arquivoOuterRef: outerRefSchema,
  })
  .passthrough();

export type Anexo = z.infer<typeof anexoSchema>;

/**
 * Build an `Anexo` from an uploaded arquivo doc id — the attachment counterpart
 * of `buildFotoRefs`. Centralizes the ref shape so callers (the AnexoManager)
 * never hand-build it.
 */
export function buildAnexo(arquivoId: string): Anexo {
  return { arquivoOuterRef: toOuterRef(`${ARQUIVOS_COLLECTION}/${arquivoId}`) };
}
