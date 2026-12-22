import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { getApps, initializeApp } from 'firebase-admin/app';
import { getFirestore } from 'firebase-admin/firestore';
import { getStorage } from 'firebase-admin/storage';
import sharp from 'sharp';
import { beforeAll, describe, expect, it } from 'vitest';
import {
  PRODUCT_IMAGE_VARIANTS,
  derivativeArquivoId,
  productArquivoId,
  productOriginalPath,
} from '@delfrance/schemas';

import { type ReconcileSummary, reconcilePendingOriginals } from './reconcileSweep';

// Integration test — requires the Firebase emulators. Skipped when run bare.
const EMULATED = Boolean(process.env.FIRESTORE_EMULATOR_HOST);

const projectId = process.env.GCLOUD_PROJECT ?? 'demo-erp';
const bucketName = `${projectId}.appspot.com`;

function app() {
  return getApps()[0] ?? initializeApp({ projectId, storageBucket: bucketName });
}
function getDb() {
  // The named `default` database the functions write to (src/lib/admin.ts).
  return getFirestore(app(), process.env.FIREBASE_DATABASE_ID ?? 'default');
}
function getBucket() {
  return getStorage(app()).bucket(bucketName);
}

interface Seeded {
  produtoId: string;
  hash: string;
  origId: string;
}

/**
 * Write a `pending` original doc and, when `bytes` is given, its object.
 *
 * ⚠️ The object carries `resized: 'true'`, the loop-guard marker, so the
 * `onObjectFinalized` trigger returns before doing anything: this suite is
 * about what the SWEEP does with a pending backlog, and a trigger run would
 * resolve the docs before the sweep ever saw them. The sweep itself never reads
 * object metadata.
 */
async function seedPending(
  prefix: string,
  ext: string,
  contentType: string,
  bytes: Buffer | null,
): Promise<Seeded> {
  // The prefix fixes the doc's KEY ORDER: an equality query with no `orderBy`
  // returns docs by `__name__`, so 'a…' is processed before 'b…'.
  const produtoId = `${prefix}${randomUUID().replace(/-/g, '')}`;
  const hash = randomUUID().replace(/-/g, '');
  const path = productOriginalPath(produtoId, hash, ext);
  const slash = path.lastIndexOf('/');
  const origId = productArquivoId(produtoId, hash);
  await getDb()
    .collection('arquivos')
    .doc(origId)
    .set({
      filetype: 'image',
      filepath: path.slice(0, slash),
      filename: path.slice(slash + 1),
      contentType,
      url: null,
      externalIds: [],
      resizeState: 'pending',
    });
  if (bytes) {
    await getBucket()
      .file(path)
      .save(bytes, { contentType, metadata: { metadata: { resized: 'true' } } });
  }
  return { produtoId, hash, origId };
}

async function resizeState(origId: string): Promise<unknown> {
  return (await getDb().collection('arquivos').doc(origId).get()).data()?.resizeState;
}

async function derivativeDocsExist(s: Seeded): Promise<boolean[]> {
  const db = getDb();
  return Promise.all(
    PRODUCT_IMAGE_VARIANTS.map(
      async (v) =>
        (
          await db
            .collection('arquivos')
            .doc(derivativeArquivoId(s.produtoId, s.hash, v.key))
            .get()
        ).exists,
    ),
  );
}

describe.skipIf(!EMULATED)('reconcilePendingOriginals (emulator)', () => {
  let undecodable: Seeded;
  let good: Seeded;
  let missingObject: Seeded;
  let summary: ReconcileSummary;

  beforeAll(async () => {
    const heic = readFileSync(new URL('./testdata/amostra.heic', import.meta.url));
    const png = await sharp({
      create: { width: 500, height: 300, channels: 3, background: { r: 90, g: 160, b: 40 } },
    })
      .png()
      .toBuffer();

    // A sorts FIRST. Before the fix, sharp's plain Error on A escaped the
    // sweep's gRPC-only catch and aborted the run, so B — behind it — was never
    // resized, on this run or any later one.
    undecodable = await seedPending('a', 'heic', 'image/heic', heic);
    good = await seedPending('b', 'png', 'image/png', png);
    missingObject = await seedPending('c', 'png', 'image/png', null);

    summary = await reconcilePendingOriginals(getDb(), getBucket());
  });

  it('resizes a good original that sits BEHIND an undecodable one', async () => {
    expect(await resizeState(good.origId)).toBe('done');
    expect(await derivativeDocsExist(good)).toEqual(PRODUCT_IMAGE_VARIANTS.map(() => true));
  });

  it("takes the undecodable original out of the queue as 'failed', with no derivative", async () => {
    expect(await resizeState(undecodable.origId)).toBe('failed');
    expect(await derivativeDocsExist(undecodable)).toEqual(PRODUCT_IMAGE_VARIANTS.map(() => false));
    expect(summary.undecodable).toBeGreaterThanOrEqual(1);
  });

  it("near-miss: a Storage failure (object gone) is NOT marked 'failed' — it stays retryable", async () => {
    // The download 404s with a numeric `code`, so the sweep isolates it per doc
    // and leaves it 'pending' for the next run. Only a decode verdict is final.
    expect(await resizeState(missingObject.origId)).toBe('pending');
    expect(summary.failed).toBeGreaterThanOrEqual(1);
  });
});
