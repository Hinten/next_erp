import { randomUUID } from 'node:crypto';
import { getApps, initializeApp } from 'firebase-admin/app';
import { getFirestore } from 'firebase-admin/firestore';
import { getStorage } from 'firebase-admin/storage';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import {
  buildFotoRefsFromArquivoId,
  nowMicros,
  productArquivoId,
  productOriginalPath,
  tabMediArquivoId,
  tabMediOriginalPath,
} from '@delfrance/schemas';

import {
  reconcileOwnerArquivoCandidate,
  sweepMarkedForDeletion,
  sweepUnreferencedArquivos,
} from './arquivoOrphanSweep';
import { reconcileMediaMarks } from './mediaMarks';
import { markDeletedFotoReferencia } from './onFotoReferenciaDeleted';

const EMULATED = Boolean(process.env.FIRESTORE_EMULATOR_HOST);
const projectId = process.env.GCLOUD_PROJECT ?? 'demo-erp';
const bucketName = `${projectId}.appspot.com`;
const app = () => getApps()[0] ?? initializeApp({ projectId, storageBucket: bucketName });
const getDb = () => getFirestore(app(), process.env.FIREBASE_DATABASE_ID ?? 'default');
const getBucket = () => getStorage(app()).bucket(bucketName);
const uid = () => randomUUID().replace(/-/g, '');
const PAST = () => nowMicros() - 10 * 24 * 3600 * 1_000_000;

async function seed(id: string, path: string, marked = false) {
  const slash = path.lastIndexOf('/');
  const ref = getDb().collection('arquivos').doc(id);
  await ref.set({
    filetype: 'image',
    filepath: path.slice(0, slash),
    filename: path.slice(slash + 1),
    contentType: 'image/png',
    url: 'https://example.invalid/file',
    externalIds: [],
    uploadState: 'finalized',
    criadoEm: PAST(),
    markedForDeletionAt: marked ? PAST() : null,
  });
  return ref;
}
const seedFoto = (produtoId: string, marked = false, hash = uid()) =>
  seed(productArquivoId(produtoId, hash), productOriginalPath(produtoId, hash, 'png'), marked);
const referencia = (produtoId: string, arquivoId: string) =>
  getDb().doc(`produtos/${produtoId}/fotosReferencia/${arquivoId}`);
const archive = (produtoId: string, arquivoId: string) =>
  referencia(produtoId, arquivoId).set({
    ...buildFotoRefsFromArquivoId(arquivoId),
    arquivadaEm: nowMicros(),
    origem: 'mcp',
    propostaId: null,
  });
const page = (...refs: Awaited<ReturnType<typeof seed>>[]) =>
  Promise.all(
    refs.map(async (ref) => ({
      ref,
      id: ref.id,
      filepath: (await ref.get()).get('filepath') as string,
      criadoEm: PAST(),
    })),
  );

describe.skipIf(!EMULATED)('fotosReferencia keeps archived photos (emulator)', () => {
  const previous = {
    ARQUIVO_ORPHAN_GRACE_HOURS: process.env.ARQUIVO_ORPHAN_GRACE_HOURS,
    ARQUIVO_MARKED_GRACE_HOURS: process.env.ARQUIVO_MARKED_GRACE_HOURS,
  };
  beforeAll(() => {
    for (const key of Object.keys(previous)) process.env[key] = '0';
  });
  afterAll(() => {
    for (const [key, value] of Object.entries(previous))
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
  });

  it('both sweeps keep an archived photo and still delete its unarchived neighbour', async () => {
    const db = getDb();
    const produtoId = `p${uid()}`;
    await db.collection('produtos').doc(produtoId).set({ fotos: [] });

    const kept = await seedFoto(produtoId, true);
    const dropped = await seedFoto(produtoId, true);
    await archive(produtoId, kept.id);
    await sweepMarkedForDeletion(db);
    expect((await kept.get()).get('markedForDeletionAt')).toBeNull();
    expect((await dropped.get()).exists).toBe(false);

    const orphan = await seedFoto(produtoId);
    const rows = await page(kept, orphan);
    const transaction = vi.spyOn(db, 'runTransaction');
    try {
      await sweepUnreferencedArquivos(db, getBucket(), async () => rows);
      // The orphan's recheck only: a reference must not cost one on every cycle.
      expect(transaction).toHaveBeenCalledTimes(1);
    } finally {
      transaction.mockRestore();
    }
    expect((await kept.get()).exists).toBe(true);
    expect((await orphan.get()).exists).toBe(false);
  });

  it("⚠️ near-miss: another produto's reference, or a different id, protects nothing", async () => {
    const db = getDb();
    const produtoId = `p${uid()}`;
    await db.collection('produtos').doc(produtoId).set({ fotos: [] });
    const foto = await seedFoto(produtoId);
    await archive(`p${uid()}`, foto.id);
    await archive(produtoId, `${foto.id}_200`);
    expect(await reconcileOwnerArquivoCandidate(db, foto)).toBe('deleted');
  });

  it('a size chart has no references: its removed photo is still deleted', async () => {
    const db = getDb();
    const id = `t${uid()}`;
    const hash = uid();
    await db.collection('tabMedi').doc(id).set({ fotos: [] });
    const foto = await seed(tabMediArquivoId(id, hash), tabMediOriginalPath(id, hash, 'png'));
    expect(await reconcileOwnerArquivoCandidate(db, foto)).toBe('deleted');
  });

  it('keeps a photo archived, or restored, after the cheap lookups', async () => {
    const db = getDb();
    const produtoId = `p${uid()}`;
    const produto = db.collection('produtos').doc(produtoId);
    await produto.set({ fotos: [] });
    const archived = await seedFoto(produtoId);
    const restored = await seedFoto(produtoId);
    const rows = await page(archived, restored);

    await sweepUnreferencedArquivos(
      db,
      getBucket(),
      async () => rows,
      undefined,
      async () => {
        // The mensagem lookup runs after the gallery and reference ones: this is
        // the window between them and the delete.
        await archive(produtoId, archived.id);
        await produto.update({ fotos: [buildFotoRefsFromArquivoId(restored.id)] });
        return new Set();
      },
    );
    expect((await archived.get()).exists).toBe(true);
    expect((await restored.get()).exists).toBe(true);
  });

  it('frees the file once the reference is deleted, unless the photo is in the gallery', async () => {
    const db = getDb();
    const produtoId = `p${uid()}`;
    const foto = await seedFoto(produtoId);
    const inGallery = await seedFoto(produtoId);
    const produto = db.collection('produtos').doc(produtoId);
    const gallery = { fotos: [buildFotoRefsFromArquivoId(inGallery.id)] };
    await produto.set(gallery);

    // Archiving marks the file (the gallery lost it); the reference keeps it.
    await archive(produtoId, foto.id);
    await reconcileMediaMarks(db, { fotos: [buildFotoRefsFromArquivoId(foto.id)] }, gallery);
    await sweepMarkedForDeletion(db);
    expect((await foto.get()).exists).toBe(true);

    await referencia(produtoId, foto.id).delete();
    // Never a file of another produto.
    expect(await markDeletedFotoReferencia(db, `p${uid()}`, foto.id)).toBe(false);
    expect(await markDeletedFotoReferencia(db, produtoId, foto.id)).toBe(true);
    expect(await markDeletedFotoReferencia(db, produtoId, inGallery.id)).toBe(true);
    await sweepMarkedForDeletion(db);
    expect((await foto.get()).exists).toBe(false);
    expect((await inGallery.get()).get('markedForDeletionAt')).toBeNull();
  });
});
