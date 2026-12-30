/**
 * Admin-SDK "create-first" Arquivo uploader — the server-side mirror of the
 * client `@delfrance/storage` `putArquivo` (which is Firebase JS-SDK only and
 * can't run under the Admin SDK). Lives on the `@delfrance/storage/admin`
 * subpath so `firebase-admin` never leaks into the client `.` barrel. Originally
 * shipped as a local copy in `apps/mercado-livre` for the ML photo import (#439);
 * extracted here (#449) so client + server uploaders share one create-first core.
 *
 * Contract parity with the client uploader + the resize function
 * (`apps/functions/.../processOriginal.ts`):
 *  - content-addressed doc id → dedup: a complete existing anchor skips the
 *    upload and only `arrayUnion`s new `externalIds` (never clobbering the
 *    shared array); an incomplete anchor replays the idempotent upload;
 *  - create-first: the anchor doc is written (`uploadState: 'pending'`, `url: null`)
 *    BEFORE the bytes, so a crash mid-upload leaves a phantom the orphan sweep
 *    reaps rather than an orphaned object;
 *  - the object carries `customMetadata.arquivoId` (so `onObjectFinalized` maps
 *    object → doc + flips `uploadState`) and a self-minted download token (the
 *    Admin SDK can't mint `getDownloadURL` tokens);
 *  - a product original written with `resizeState: 'pending'` triggers the deployed
 *    `resizeProductImage` function to generate the 200/400/jpeg derivatives.
 */
import { randomUUID } from 'node:crypto';
import { FieldValue, type Firestore } from 'firebase-admin/firestore';
import type { Storage } from 'firebase-admin/storage';
import {
  type ExternalId,
  type Filetype,
  firebaseDownloadUrl,
  normalizeContentType,
  nowMicros,
} from '@delfrance/schemas';
import { arquivoCollection } from '@delfrance/data/admin/collections';

/** A firebase-admin Storage bucket handle (`getStorage(app).bucket(name)`). */
export type Bucket = ReturnType<Storage['bucket']>;

export interface PutArquivoAdminArgs {
  db: Firestore;
  bucket: Bucket;
  /** Content-addressed Arquivo doc id (`<produtoId>_<hash>`). */
  docId: string;
  /** Full Storage object path (directory + filename). */
  storagePath: string;
  bytes: Buffer | Uint8Array;
  contentType: string;
  filetype: Filetype;
  /** `'pending'` for product-image originals (triggers derivative generation). */
  resizeState?: 'pending' | 'done' | null;
  /** Marketplace cache entries stamped on the Arquivo (arrayUnion on a dedup hit). */
  externalIds?: readonly ExternalId[];
  /** The name the file had when it was sent, shown to operators. */
  originalFilename?: string | null;
}

export interface PutArquivoAdminResult {
  id: string;
  /** False when the doc already existed (content-addressed dedup hit). */
  created: boolean;
}

export async function putArquivoAdmin(args: PutArquivoAdminArgs): Promise<PutArquivoAdminResult> {
  const ref = arquivoCollection.docRef(args.db, {}, args.docId);
  const existing = await ref.get();
  const existingData = existing.exists
    ? ((existing.data() ?? {}) as Record<string, unknown>)
    : null;
  const alreadyUploaded =
    existingData != null && typeof existingData.url === 'string' && existingData.url.length > 0;

  // Healthy dedup hit: the object is already in Storage (the doc carries a `url`).
  // Never re-upload — just record any new externalIds (a re-import, or a
  // byte-identical picture from another listing/account).
  if (alreadyUploaded) {
    if (args.externalIds && args.externalIds.length > 0) {
      await ref.update({ externalIds: FieldValue.arrayUnion(...args.externalIds) });
    }
    return { id: args.docId, created: false };
  }

  // No doc, OR a STALE anchor a prior attempt left with `url: null` (create-first
  // wrote the doc but the upload then threw). HEAL it: create the anchor if missing,
  // (re-)upload the bytes, and patch the url — so a retry actually lands the object
  // instead of skipping forever (which would strand a broken foto on the produto
  // until the phantom-doc orphan sweep).
  const slash = args.storagePath.lastIndexOf('/');
  const filepath = slash >= 0 ? args.storagePath.slice(0, slash) : null;
  const filename = slash >= 0 ? args.storagePath.slice(slash + 1) : args.storagePath;

  if (existingData == null) {
    // Create-first anchor (`uploadState: 'pending'`; the onObjectFinalized trigger
    // flips it to 'finalized' once the object lands).
    await arquivoCollection.set(args.db, {}, args.docId, {
      filetype: args.filetype,
      filepath,
      filename,
      originalFilename: args.originalFilename ?? null,
      contentType: normalizeContentType(args.contentType),
      url: null,
      externalIds: [...(args.externalIds ?? [])],
      criadoEm: nowMicros(),
      resizeState: args.resizeState ?? null,
      uploadState: 'pending',
      markedForDeletionAt: null,
    });
  }

  // Upload the bytes, tagging the object with its owning doc id + a download token.
  const token = randomUUID();
  const buffer = Buffer.isBuffer(args.bytes) ? args.bytes : Buffer.from(args.bytes);
  await args.bucket.file(args.storagePath).save(buffer, {
    contentType: args.contentType,
    metadata: {
      metadata: { firebaseStorageDownloadTokens: token, arquivoId: args.docId },
    },
  });

  // Patch the public URL (the Admin SDK builds the tokened URL itself). When healing
  // a pre-existing anchor, also arrayUnion the externalIds (the create branch above
  // already seeded them for a fresh doc).
  const url = firebaseDownloadUrl(args.bucket.name, args.storagePath, token);
  const patch: Record<string, unknown> = { url };
  if (existingData != null && args.externalIds && args.externalIds.length > 0) {
    patch.externalIds = FieldValue.arrayUnion(...args.externalIds);
  }
  // An anchor an earlier attempt left may hold no name, or already hold one: keep it.
  if (existingData != null && args.originalFilename && !existingData.originalFilename) {
    patch.originalFilename = args.originalFilename;
  }
  await ref.update(patch);

  return { id: args.docId, created: existingData == null };
}
