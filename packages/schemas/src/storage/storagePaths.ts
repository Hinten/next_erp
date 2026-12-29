/**
 * Cloud Storage path conventions — pure string math, no Firebase imports.
 * Shared by the upload helpers (`@delfrance/storage`), the resize Cloud
 * Function (`apps/functions`) and the `storage.rules` reference.
 *
 * Product media is **product-scoped**: every file for a product lives under
 * `produtos/<produtoId>/…`, and product `Arquivo` doc ids are likewise scoped
 * (`<produtoId>_<hash>`). This isolates products — a delete/reorder on one can
 * never touch another — at the cost of not de-duping an identical image across
 * products (accepted tradeoff). The resize function watches **only** the
 * `originals` subdir, so derivatives (a different subdir, tagged with
 * `resized` metadata) never re-trigger it.
 */

export const STORAGE_ROOT = {
  produtos: 'produtos',
  tabMedi: 'tabMedi',
  media: 'media',
  whatsapp: 'whatsapp',
  chat: 'chat',
} as const;

export const PRODUTO_SUBDIR = {
  originals: 'originals',
  derivatives: 'derivatives',
  videos: 'videos',
  anexos: 'anexos',
} as const;

/**
 * A product-image derivative. Output is always JPEG to match the Flutter
 * `Foto` refs (`arquivo200px` / `arquivo400px` / `arquivojpeg`). `width: null`
 * means "do not resize" — re-encode at full size (the `arquivojpeg` variant).
 */
export interface VariantSpec {
  /** Stable key — also the storage suffix and the derivative-id suffix. */
  key: string;
  /** Target max width in px, or `null` for full-size (no downscale). */
  width: number | null;
}

export const PRODUCT_IMAGE_VARIANTS: readonly VariantSpec[] = [
  { key: '200', width: 200 },
  { key: '400', width: 400 },
  { key: 'jpeg', width: null },
] as const;

/** Storage extension for every product-image derivative. */
export const DERIVATIVE_EXT = 'jpeg';

function withExt(base: string, ext?: string | null): string {
  if (!ext) return base;
  const clean = ext.replace(/^\.+/, '').toLowerCase();
  return clean ? `${base}.${clean}` : base;
}

/** `produtos/<produtoId>/originals/<hash>[.<ext>]` — the watched prefix. */
export function productOriginalPath(produtoId: string, hash: string, ext?: string | null): string {
  return withExt(`${STORAGE_ROOT.produtos}/${produtoId}/${PRODUTO_SUBDIR.originals}/${hash}`, ext);
}

/**
 * `<produtos|tabMedi>/<ownerId>/derivatives/<hash>_<variantKey>.jpeg`.
 *
 * Owner-aware because the resize function now covers tabela-de-medidas photos
 * too: a size chart is a photo of a *table*, and the measurement agent reads
 * digits off it, which the full-size `jpeg` variant makes possible and the
 * original (HEIC, unrotated, tens of MB) does not.
 */
export function ownedDerivativePath(
  ownerCollection: MediaOwnerCollection,
  ownerId: string,
  hash: string,
  variantKey: string,
): string {
  return `${STORAGE_ROOT[ownerCollection]}/${ownerId}/${PRODUTO_SUBDIR.derivatives}/${hash}_${variantKey}.${DERIVATIVE_EXT}`;
}

/**
 * Produto-only view of {@link ownedDerivativePath}. Kept because most callers
 * and their tests are produto-scoped and must stay byte-identical — the same
 * shape `parseProductMediaDir` has over `parseOwnedMediaDir`.
 */
export function productDerivativePath(produtoId: string, hash: string, variantKey: string): string {
  return ownedDerivativePath('produtos', produtoId, hash, variantKey);
}

/** `produtos/<produtoId>/videos/<hash>[.<ext>]` — NOT watched, NOT resized. */
export function productVideoPath(produtoId: string, hash: string, ext?: string | null): string {
  return withExt(`${STORAGE_ROOT.produtos}/${produtoId}/${PRODUTO_SUBDIR.videos}/${hash}`, ext);
}

/**
 * `produtos/<produtoId>/anexos/<hash>[.<ext>]` — generic product attachments
 * (PDFs, datasheets, contracts…). Product-scoped like originals/videos so the
 * orphan sweep can reclaim them; NOT watched, NOT resized (any content type).
 */
export function productAnexoPath(produtoId: string, hash: string, ext?: string | null): string {
  return withExt(`${STORAGE_ROOT.produtos}/${produtoId}/${PRODUTO_SUBDIR.anexos}/${hash}`, ext);
}

/** `media/<hash>[.<ext>]` — generic, non-product files. */
export function mediaPath(hash: string, ext?: string | null): string {
  return withExt(`${STORAGE_ROOT.media}/${hash}`, ext);
}

// ── Mensagem media (globally referenced by chat/*/mensagem) ────────────────

/** Deterministic Arquivo id for media downloaded from Meta. */
export function whatsappArquivoId(mediaId: string): string {
  return `wa_${mediaId}`;
}

/** `whatsapp/<contaId>/<mediaId>` — inbound WhatsApp media. */
export function whatsappMediaPath(contaId: string, mediaId: string): string {
  return `${STORAGE_ROOT.whatsapp}/${contaId}/${mediaId}`;
}

/** Chat-scoped Arquivo id for a content hash, isolated from generic uploads. */
export function chatArquivoId(hash: string): string {
  return `chat_${hash}`;
}

/** `chat/<hash>[.<ext>]` — an attachment uploaded from the inbox composer. */
export function chatMediaPath(hash: string, ext?: string | null): string {
  return withExt(`${STORAGE_ROOT.chat}/${hash}`, ext);
}

export type MensagemMediaKind = 'whatsapp' | 'chat';

export type ParsedMensagemMediaDir = { kind: 'whatsapp'; contaId: string } | { kind: 'chat' };

/**
 * Parse an `Arquivo.filepath` governed by mensagem references.
 *
 * Inbound media stores the directory `whatsapp/<contaId>`; outbound composer
 * attachments store `chat`. Unlike owner media, neither path identifies one
 * owning document: the same arquivo may be referenced by messages in different
 * conversas, so deletion requires a global `mensagem` reference check.
 */
export function parseMensagemMediaDir(
  filepath: string | null | undefined,
): ParsedMensagemMediaDir | null {
  if (typeof filepath !== 'string') return null;
  if (filepath === STORAGE_ROOT.chat) return { kind: 'chat' };
  const parts = filepath.split('/');
  if (parts.length !== 2 || parts[0] !== STORAGE_ROOT.whatsapp || !parts[1]) return null;
  return { kind: 'whatsapp', contaId: parts[1] };
}

// ── Tabela de medidas media (owner-scoped like produtos, and resized alike) ──

/**
 * `tabMedi/<tabMediId>/originals/<hash>[.<ext>]` — a tabela-de-medidas photo.
 *
 * Owner-scoped like product originals **and watched by the same resize
 * function**: `isWatchedOriginal` matches both roots, so this prefix gets the
 * 200/400/jpeg derivatives too. It did not used to — the size-chart AI agent
 * needs the full-size `jpeg` variant to read measurements off a supplier's
 * table, and a 400 px thumbnail cannot resolve the digits.
 *
 * ⚠️ Photos uploaded BEFORE that change carry no `resizeState` and no
 * derivative refs; readers must keep tolerating null derivative refs until the
 * backfill runs.
 */
export function tabMediOriginalPath(tabMediId: string, hash: string, ext?: string | null): string {
  return withExt(`${STORAGE_ROOT.tabMedi}/${tabMediId}/${PRODUTO_SUBDIR.originals}/${hash}`, ext);
}

/**
 * Owner-scoped `Arquivo` doc id for an original — `<ownerId>_<hash>`.
 *
 * The id shape carries no owner *collection*, only the owner id, which is why
 * produtos and tabelas de medidas can share one derivative-id scheme. The
 * collection is recovered from the storage path, not from the id.
 */
export function ownedArquivoId(ownerId: string, hash: string): string {
  return `${ownerId}_${hash}`;
}

/** Owner-scoped `Arquivo` doc id for a tabela-de-medidas original. */
export function tabMediArquivoId(tabMediId: string, hash: string): string {
  return ownedArquivoId(tabMediId, hash);
}

/** Product-scoped `Arquivo` doc id for an original. */
export function productArquivoId(produtoId: string, hash: string): string {
  return ownedArquivoId(produtoId, hash);
}

/**
 * `Arquivo` doc id for a derivative — `<ownerId>_<hash>_<variantKey>`.
 *
 * Owner-agnostic: pass a produto id or a tabela-de-medidas id. It reads
 * "product-scoped" historically because produtos were the only owner with
 * derivatives; the arithmetic never depended on that.
 */
export function derivativeArquivoId(ownerId: string, hash: string, variantKey: string): string {
  return `${ownedArquivoId(ownerId, hash)}_${variantKey}`;
}

export interface ParsedOwnedOriginalPath {
  ownerCollection: MediaOwnerCollection;
  ownerId: string;
  hash: string;
  /** Lowercased extension without the dot, or `null` when absent. */
  ext: string | null;
}

/**
 * Parse a watched-original object name into its owning collection, owner id and
 * hash — `<produtos|tabMedi>/<ownerId>/originals/<file>` — or `null` when the
 * name is not one. The resize function uses it to recover where to write the
 * derivatives back to.
 *
 * ⚠️ **Both roots are watched.** `tabMedi` joined when the measurement agent
 * needed to read digits off a supplier's size table: 400 px cannot resolve them,
 * so the agent wants the full-size `jpeg` variant, and nothing was producing it.
 * Widening the predicate is what makes the trigger fire on those uploads at all.
 */
export function parseOwnedOriginalPath(name: string): ParsedOwnedOriginalPath | null {
  const parts = name.split('/');
  if (parts.length !== 4 || parts[2] !== PRODUTO_SUBDIR.originals) return null;
  const [root, ownerId, , file] = parts;
  const ownerCollection: MediaOwnerCollection | null =
    root === STORAGE_ROOT.produtos ? 'produtos' : root === STORAGE_ROOT.tabMedi ? 'tabMedi' : null;
  if (!ownerCollection || !ownerId || !file) return null;
  const dot = file.lastIndexOf('.');
  const hash = dot > 0 ? file.slice(0, dot) : file;
  const ext = dot > 0 ? file.slice(dot + 1).toLowerCase() : null;
  if (!hash) return null;
  return { ownerCollection, ownerId, hash, ext };
}

/**
 * True when `name` is a watched original of ANY media owner — i.e. a resize
 * candidate. This is the predicate `shouldResize` gates on, so widening it is
 * what brings a new owner's photos into the resize pipeline.
 */
export function isWatchedOriginal(name: string): boolean {
  return parseOwnedOriginalPath(name) !== null;
}

/** A product-media subdir the orphan sweep is allowed to reclaim. */
export type ProductMediaKind = 'originals' | 'videos' | 'anexos';

export interface ParsedProductMediaDir {
  produtoId: string;
  kind: ProductMediaKind;
}

/** A media-owning collection whose files live at `<collection>/<id>/<kind>`. */
export type MediaOwnerCollection = 'produtos' | 'tabMedi';

export interface ParsedOwnedMediaDir {
  ownerCollection: MediaOwnerCollection;
  ownerId: string;
  kind: ProductMediaKind;
}

/**
 * Parse an owner-media **directory** (`Arquivo.filepath`, no filename) into its
 * owning collection, owner id and kind — `<produtos|tabMedi>/<ownerId>/<originals
 * |videos|anexos>`. Returns `null` for derivatives, generic `media/`, an unknown
 * root, wrong depth, or empty id.
 *
 * The generalized core of {@link parseProductMediaDir}: the arquivo orphan-sweep
 * and the media reaper use it to scope candidates AND recover the right owner
 * collection, so they verify references against the correct owning doc
 * (`produtos` vs `tabMedi`) — never deleting a tabMedi photo as a phantom produto.
 */
export function parseOwnedMediaDir(
  filepath: string | null | undefined,
): ParsedOwnedMediaDir | null {
  if (typeof filepath !== 'string') return null;
  const parts = filepath.split('/');
  if (parts.length !== 3) return null;
  const [root, ownerId, sub] = parts;
  if (!ownerId) return null;
  const ownerCollection: MediaOwnerCollection | null =
    root === STORAGE_ROOT.produtos ? 'produtos' : root === STORAGE_ROOT.tabMedi ? 'tabMedi' : null;
  if (!ownerCollection) return null;
  if (sub === PRODUTO_SUBDIR.originals) return { ownerCollection, ownerId, kind: 'originals' };
  if (sub === PRODUTO_SUBDIR.videos) return { ownerCollection, ownerId, kind: 'videos' };
  if (sub === PRODUTO_SUBDIR.anexos) return { ownerCollection, ownerId, kind: 'anexos' };
  return null;
}

/**
 * Produto-only view of {@link parseOwnedMediaDir} — `produtos/<produtoId>/<kind>`
 * → `{produtoId, kind}`, else `null` (including for any `tabMedi/…` path). Kept
 * for the produto-scoped callers (the resize cascade and the produto media
 * reaper/sweep) and their existing tests, which must stay byte-identical.
 */
export function parseProductMediaDir(
  filepath: string | null | undefined,
): ParsedProductMediaDir | null {
  const parsed = parseOwnedMediaDir(filepath);
  return parsed && parsed.ownerCollection === 'produtos'
    ? { produtoId: parsed.ownerId, kind: parsed.kind }
    : null;
}

/**
 * Defense-in-depth guard: true when the file name carries a derivative suffix
 * (`<hash>_200`, `_400`, `_jpeg`). A real original is content-hashed (hex, no
 * such suffix), so this only matches our own outputs.
 */
export function isDerivativeName(name: string): boolean {
  const file = name.split('/').pop() ?? name;
  const base = file.includes('.') ? file.slice(0, file.lastIndexOf('.')) : file;
  return PRODUCT_IMAGE_VARIANTS.some((v) => base.endsWith(`_${v.key}`));
}

/**
 * Build a Firebase Storage public download URL carrying a download token. The
 * Admin SDK does not mint tokened URLs the way the client `getDownloadURL`
 * does, so the resize function writes a `firebaseStorageDownloadTokens`
 * custom-metadata value and constructs the matching URL with this helper.
 */
export function firebaseDownloadUrl(bucketName: string, objectPath: string, token: string): string {
  return (
    `https://firebasestorage.googleapis.com/v0/b/${bucketName}` +
    `/o/${encodeURIComponent(objectPath)}?alt=media&token=${token}`
  );
}

/**
 * The Storage object an `arquivos` doc names, or `null` without a filename.
 *
 * Normally `filepath` + `/` + `filename` (just `filename` at the bucket root).
 * ⚠️ The migrated corpus is the exception: those objects live under a `media/`
 * folder that the two fields never mention, and only the stored `url` tells. So
 * the join alone is a 404 for every photo that came from the legacy ERP.
 *
 * The `url` only CHOOSES between those two names, it never supplies one: clients
 * may update `url` but not `filepath`/`filename` (`rules-gen` write guards), so
 * reading the object name out of it would let an edited doc point a server
 * download at any file in the bucket.
 */
export function arquivoObjectName(arquivo: {
  filepath?: string | null | undefined;
  filename?: string | null | undefined;
  url?: string | null | undefined;
}): string | null {
  const { filepath, filename, url } = arquivo;
  if (!filename?.trim()) return null;
  const name = filepath?.trim() ? `${filepath}/${filename}` : filename;
  const migrated = `${STORAGE_ROOT.media}/${name}`;
  return url &&
    URL.canParse(url) &&
    new URL(url).pathname.endsWith(`/o/${encodeURIComponent(migrated)}`)
    ? migrated
    : name;
}

/**
 * Sanitize a human filename for use as a storage name. Lowercases, replaces
 * each non-alphanumeric character with `_` (so runs become multiple `_`), and
 * preserves a trailing extension. Ported from the Flutter `Arquivo.normalize`.
 */
export function normalizeName(name: string): string {
  const dot = name.lastIndexOf('.');
  if (dot > 0) {
    const stem = name
      .slice(0, dot)
      .toLowerCase()
      .replace(/[^a-z0-9]/g, '_');
    const ext = name
      .slice(dot + 1)
      .toLowerCase()
      .replace(/[^a-z0-9]/g, '_');
    return `${stem}.${ext}`;
  }
  return name.toLowerCase().replace(/[^a-z0-9]/g, '_');
}
