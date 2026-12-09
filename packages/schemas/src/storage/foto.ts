import { z } from 'zod';
import { outerRefSchema, toOuterRef } from '../shared/outerRef';
import { ARQUIVOS_COLLECTION } from './arquivo';
import { arquivoIdDaRefDeMidia } from './refDeMidia';
import { derivativeArquivoId, productArquivoId } from './storagePaths';

/**
 * The `Foto`-compatible reference fields for a product photo. Each value is a
 * canonical `documents/arquivos/<id>` string — the form the migrated corpus
 * stores. Derivative ids are deterministic, so these can be written
 * **optimistically** at upload time; the resize Cloud Function later creates the
 * derivative `Arquivo` docs at those ids.
 *
 * This lives in `@delfrance/schemas` (next to the Produto schema) because it is
 * a Produto wire-shape concern, not an upload concern.
 */
export interface FotoRefs {
  arquivoOuterRef: string;
  // Nullable: an owner whose photos are not resized has no derivatives — see
  // `buildOriginalFotoRef`. Both resized owners get non-null strings.
  arquivo200pxOuterRef: string | null;
  arquivo400pxOuterRef: string | null;
  arquivoJpegOuterRef: string | null;
}

/** The stored ref of an `arquivos` document. */
const refDoArquivo = (id: string) => toOuterRef(`${ARQUIVOS_COLLECTION}/${id}`);

/**
 * Build the optimistic `Foto` refs from the ORIGINAL's full `arquivos` doc id
 * (`<ownerId>_<hash>`) — the value every upload helper returns.
 *
 * Owner-agnostic, because a derivative id is just the original's id plus the
 * variant suffix. That is what lets tabela-de-medidas photos reuse the produto
 * derivative pipeline wholesale rather than growing a parallel one.
 */
export function buildFotoRefsFromArquivoId(arquivoId: string): FotoRefs {
  return {
    arquivoOuterRef: refDoArquivo(arquivoId),
    arquivo200pxOuterRef: refDoArquivo(`${arquivoId}_200`),
    arquivo400pxOuterRef: refDoArquivo(`${arquivoId}_400`),
    arquivoJpegOuterRef: refDoArquivo(`${arquivoId}_jpeg`),
  };
}

/** Build the optimistic `Foto` ref strings for a product's original `hash`. */
export function buildFotoRefs(produtoId: string, hash: string): FotoRefs {
  return {
    arquivoOuterRef: refDoArquivo(productArquivoId(produtoId, hash)),
    arquivo200pxOuterRef: refDoArquivo(derivativeArquivoId(produtoId, hash, '200')),
    arquivo400pxOuterRef: refDoArquivo(derivativeArquivoId(produtoId, hash, '400')),
    arquivoJpegOuterRef: refDoArquivo(derivativeArquivoId(produtoId, hash, 'jpeg')),
  };
}

/**
 * Build `Foto` refs for an original whose derivatives are NOT generated. Only
 * `arquivoOuterRef` points at a real doc; the derivative refs are `null`, so a
 * gallery thumbnail falls back to the original.
 *
 * ⚠️ No owner uses this on the write path any more — tabela de medidas was the
 * last one, and it moved to {@link buildFotoRefsFromArquivoId} when the resize
 * function started watching its prefix. It stays because **stored** fotos
 * written before that change still carry null derivative refs, and readers must
 * keep tolerating them until the backfill runs.
 */
export function buildOriginalFotoRef(arquivoId: string): FotoRefs {
  return {
    arquivoOuterRef: refDoArquivo(arquivoId),
    arquivo200pxOuterRef: null,
    arquivo400pxOuterRef: null,
    arquivoJpegOuterRef: null,
  };
}

/**
 * A product photo, embedded as an element of `Produto.fotos`. Mirrors the
 * Flutter `Foto2` wire shape (`packages/produtos/lib/src/models.dart` ->
 * `_$Foto2ToJson`): every `*OuterRef` is a canonical `documents/<col>/<id>`
 * **string**, and there is **no `ordem`** field — display order is the array position.
 *
 * `arquivoOuterRef` (the uploaded original) is required; the resize-derived
 * refs are nullable because the resize Cloud Function fills them in
 * asynchronously after the upload finalizes. `grupoDeVariacoesOuterRef` /
 * `variantePath` scope a photo to a specific variation (per-variant galleries).
 * `.passthrough()` keeps any extra fields the migrated corpus carries. Build the
 * refs with `buildFotoRefs`.
 */
export const fotoSchema = z
  .object({
    arquivoOuterRef: outerRefSchema,
    arquivo200pxOuterRef: outerRefSchema.nullable().default(null),
    arquivo400pxOuterRef: outerRefSchema.nullable().default(null),
    arquivoJpegOuterRef: outerRefSchema.nullable().default(null),
    grupoDeVariacoesOuterRef: outerRefSchema.nullable().default(null),
    variantePath: z.string().nullable().default(null),
  })
  .passthrough();

export type Foto = z.infer<typeof fotoSchema>;

/**
 * Collect the bare `<id>` of every arquivo a produto's photos own, for
 * the `produto.fotosArquivosIds` denorm — mirror of the Flutter `Produto.save()`
 * derivation (`models.dart:2022-2026`): the original + the 200px/400px
 * derivative refs, deduped, each reduced to the bare id.
 *
 * This denorm is a cache for the legacy Flutter deletion guard. ⚠️ That guard
 * never runs against this database (no dual run; root `CLAUDE.md` rule 8), yet
 * the field is still derived on every produto save — see the ⚠️ on the produto
 * create/edit pages. The new arquivo-orphan architecture tracks references via
 * each foto's
 * `arquivoOuterRef` directly (plus the `onArquivoDeleted` derivative cascade), so
 * it does not read this field. The jpeg derivative is intentionally **excluded**
 * to match the legacy wire shape — the cascade frees it via the original anyway.
 *
 * Each ref is read through {@link arquivoIdDaRefDeMidia}, so the bare
 * `arquivos/<id>` and the canonical `documents/arquivos/<id>` yield the same id
 * (and dedupe), while a ref naming no single arquivo — another collection, a
 * nested path, a bare `arquivos/` — contributes nothing.
 */
export function deriveFotosArquivosIds(fotos: readonly Foto[] | null | undefined): string[] {
  const ids = new Set<string>();
  for (const foto of fotos ?? []) {
    for (const ref of [
      foto.arquivoOuterRef,
      foto.arquivo200pxOuterRef,
      foto.arquivo400pxOuterRef,
    ]) {
      const id = arquivoIdDaRefDeMidia(ref);
      if (id !== null) ids.add(id);
    }
  }
  return [...ids];
}
