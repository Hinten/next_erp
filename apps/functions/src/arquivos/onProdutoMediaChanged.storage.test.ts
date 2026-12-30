import { randomUUID } from 'node:crypto';
import { getApps, initializeApp } from 'firebase-admin/app';
import { getFirestore } from 'firebase-admin/firestore';
import { describe, expect, it } from 'vitest';
import {
  mediaPath,
  nowMicros,
  productAnexoPath,
  productArquivoId,
  productOriginalPath,
  productVideoPath,
} from '@delfrance/schemas';

import { reconcileMediaMarks, reconcileProdutoMediaMarks } from './mediaMarks';

// Integration test — requires the firestore emulator. Drives the trigger CORE
// (reconcileMediaMarks) directly, not the onDocumentUpdated trigger.
const EMULATED = Boolean(process.env.FIRESTORE_EMULATOR_HOST);
const projectId = process.env.GCLOUD_PROJECT ?? 'demo-erp';
const bucketName = `${projectId}.appspot.com`;
const DAY_MICROS = 24 * 3600 * 1_000_000;

function getDb() {
  const app = getApps()[0] ?? initializeApp({ projectId, storageBucket: bucketName });
  return getFirestore(app, process.env.FIREBASE_DATABASE_ID ?? 'default');
}

const id = () => randomUUID().replace(/-/g, '');

describe.skipIf(!EMULATED)('onProdutoMediaChanged — reconcileMediaMarks (emulator)', () => {
  /** Seed a finalized arquivo doc; `marked` stamps an existing past mark. */
  const seedArquivo = async (
    db: ReturnType<typeof getDb>,
    storagePath: string,
    docId: string,
    filetype: 'image' | 'video' | 'document',
    marked = false,
  ) => {
    const slash = storagePath.lastIndexOf('/');
    await db
      .collection('arquivos')
      .doc(docId)
      .set({
        filetype,
        filepath: storagePath.slice(0, slash),
        filename: storagePath.slice(slash + 1),
        contentType:
          filetype === 'video'
            ? 'video/mp4'
            : filetype === 'document'
              ? 'application/pdf'
              : 'image/png',
        url: null,
        externalIds: [],
        uploadState: 'finalized',
        criadoEm: nowMicros(),
        markedForDeletionAt: marked ? nowMicros() - DAY_MICROS : null,
      });
  };

  it('marks a removed photo and leaves a kept video untouched', async () => {
    const db = getDb();
    const produtoId = `p${id()}`;
    const fotoHash = id();
    const vidHash = id();
    const fotoId = productArquivoId(produtoId, fotoHash);
    const vidId = productArquivoId(produtoId, vidHash);
    await seedArquivo(db, productOriginalPath(produtoId, fotoHash, 'png'), fotoId, 'image');
    await seedArquivo(db, productVideoPath(produtoId, vidHash, 'mp4'), vidId, 'video');

    const before = {
      fotos: [{ arquivoOuterRef: `arquivos/${fotoId}` }],
      videos: [{ arquivoOuterRef: `arquivos/${vidId}` }],
    };
    const after = { fotos: [], videos: [{ arquivoOuterRef: `arquivos/${vidId}` }] };

    const res = await reconcileMediaMarks(db, before, after);
    expect(res).toEqual({ marked: 1, unmarked: 0 });

    expect(
      typeof (await db.collection('arquivos').doc(fotoId).get()).data()?.markedForDeletionAt,
    ).toBe('number');
    expect(
      (await db.collection('arquivos').doc(vidId).get()).data()?.markedForDeletionAt,
    ).toBeNull();
  });

  it('marks a removed anexo (product-scoped) just like a photo/video', async () => {
    const db = getDb();
    const produtoId = `p${id()}`;
    const anxHash = id();
    const anxId = productArquivoId(produtoId, anxHash);
    await seedArquivo(db, productAnexoPath(produtoId, anxHash, 'pdf'), anxId, 'document');

    const before = { anexos: [{ arquivoOuterRef: `arquivos/${anxId}` }] };
    const after = { anexos: [] };

    const res = await reconcileMediaMarks(db, before, after);
    expect(res).toEqual({ marked: 1, unmarked: 0 });
    expect(
      typeof (await db.collection('arquivos').doc(anxId).get()).data()?.markedForDeletionAt,
    ).toBe('number');
  });

  it('clears the mark when a previously-removed photo is re-added', async () => {
    const db = getDb();
    const produtoId = `p${id()}`;
    const fotoHash = id();
    const fotoId = productArquivoId(produtoId, fotoHash);
    await seedArquivo(db, productOriginalPath(produtoId, fotoHash, 'png'), fotoId, 'image', true);

    const before = { fotos: [], videos: [] };
    const after = { fotos: [{ arquivoOuterRef: `arquivos/${fotoId}` }], videos: [] };

    const res = await reconcileMediaMarks(db, before, after);
    expect(res).toEqual({ marked: 0, unmarked: 1 });
    expect(
      (await db.collection('arquivos').doc(fotoId).get()).data()?.markedForDeletionAt,
    ).toBeNull();
  });

  it('is a no-op when the media set is unchanged', async () => {
    const db = getDb();
    const same = { fotos: [{ arquivoOuterRef: `arquivos/${id()}` }], videos: [] };
    expect(await reconcileMediaMarks(db, same, same)).toEqual({ marked: 0, unmarked: 0 });
  });

  it('tolerates a removed ref whose arquivo doc no longer exists', async () => {
    const db = getDb();
    const missing = productArquivoId(`p${id()}`, id());
    const before = { fotos: [{ arquivoOuterRef: `arquivos/${missing}` }], videos: [] };
    const after = { fotos: [], videos: [] };
    // Doc never existed → nothing to mark, no NOT_FOUND, no resurrected phantom.
    expect(await reconcileMediaMarks(db, before, after)).toEqual({ marked: 0, unmarked: 0 });
    expect((await db.collection('arquivos').doc(missing).get()).exists).toBe(false);
  });

  it('does NOT mark a fotos ref that points at a non-product-media arquivo', async () => {
    const db = getDb();
    // A `fotos` entry whose arquivo lives in generic `media/` (not under
    // produtos/<id>/originals|videos) — the sweep can't owner-verify it, so the
    // trigger must not mark it.
    const docId = `media-${id()}`;
    await seedArquivo(db, mediaPath(id(), 'png'), docId, 'image');
    const before = { fotos: [{ arquivoOuterRef: `arquivos/${docId}` }], videos: [] };
    const after = { fotos: [], videos: [] };

    expect(await reconcileMediaMarks(db, before, after)).toEqual({ marked: 0, unmarked: 0 });
    expect(
      (await db.collection('arquivos').doc(docId).get()).data()?.markedForDeletionAt,
    ).toBeNull();
  });

  it('does not write a no-op unmark when a brand-new photo is added', async () => {
    const db = getDb();
    const produtoId = `p${id()}`;
    const fotoHash = id();
    const fotoId = productArquivoId(produtoId, fotoHash);
    await seedArquivo(db, productOriginalPath(produtoId, fotoHash, 'png'), fotoId, 'image'); // unmarked

    const before = { fotos: [], videos: [] };
    const after = { fotos: [{ arquivoOuterRef: `arquivos/${fotoId}` }], videos: [] };

    // Already null → no write, counts stay 0 (not an inflated unmarked: 1).
    expect(await reconcileMediaMarks(db, before, after)).toEqual({ marked: 0, unmarked: 0 });
  });

  // ---- The two stored ref forms name ONE arquivo (diff by id, not string) ----

  it('marks a removed photo stored in the canonical `documents/arquivos/<id>` form', async () => {
    const db = getDb();
    const produtoId = `p${id()}`;
    const fotoHash = id();
    const fotoId = productArquivoId(produtoId, fotoHash);
    await seedArquivo(db, productOriginalPath(produtoId, fotoHash, 'png'), fotoId, 'image');

    const before = { fotos: [{ arquivoOuterRef: `documents/arquivos/${fotoId}` }] };
    const after = { fotos: [] };

    expect(await reconcileMediaMarks(db, before, after)).toEqual({ marked: 1, unmarked: 0 });
    expect(
      typeof (await db.collection('arquivos').doc(fotoId).get()).data()?.markedForDeletionAt,
    ).toBe('number');
  });

  it('⚠️ EQUAL pair: rewriting a kept photo from `arquivos/<id>` to `documents/arquivos/<id>` marks NOTHING', async () => {
    const db = getDb();
    const produtoId = `p${id()}`;
    const fotoHash = id();
    const fotoId = productArquivoId(produtoId, fotoHash);
    await seedArquivo(db, productOriginalPath(produtoId, fotoHash, 'png'), fotoId, 'image');

    const bare = { fotos: [{ arquivoOuterRef: `arquivos/${fotoId}` }] };
    const canonical = { fotos: [{ arquivoOuterRef: `documents/arquivos/${fotoId}` }] };

    // Both directions: the same arquivo is still referenced, so it stays unmarked.
    expect(await reconcileMediaMarks(db, bare, canonical)).toEqual({ marked: 0, unmarked: 0 });
    expect(await reconcileMediaMarks(db, canonical, bare)).toEqual({ marked: 0, unmarked: 0 });
    expect(
      (await db.collection('arquivos').doc(fotoId).get()).data()?.markedForDeletionAt,
    ).toBeNull();
  });

  it('clears the mark when a photo is re-added in the canonical form', async () => {
    const db = getDb();
    const produtoId = `p${id()}`;
    const fotoHash = id();
    const fotoId = productArquivoId(produtoId, fotoHash);
    await seedArquivo(db, productOriginalPath(produtoId, fotoHash, 'png'), fotoId, 'image', true);

    const before = { fotos: [] };
    const after = { fotos: [{ arquivoOuterRef: `documents/arquivos/${fotoId}` }] };

    expect(await reconcileMediaMarks(db, before, after)).toEqual({ marked: 0, unmarked: 1 });
    expect(
      (await db.collection('arquivos').doc(fotoId).get()).data()?.markedForDeletionAt,
    ).toBeNull();
  });

  it('⚠️ NEAR-MISS: swapping to a DIFFERENT arquivo in the canonical form still marks the old one', async () => {
    const db = getDb();
    const produtoId = `p${id()}`;
    const oldHash = id();
    const newHash = id();
    const oldId = productArquivoId(produtoId, oldHash);
    const newId = productArquivoId(produtoId, newHash);
    await seedArquivo(db, productOriginalPath(produtoId, oldHash, 'png'), oldId, 'image');
    await seedArquivo(db, productOriginalPath(produtoId, newHash, 'png'), newId, 'image', true);

    const before = { fotos: [{ arquivoOuterRef: `arquivos/${oldId}` }] };
    const after = { fotos: [{ arquivoOuterRef: `documents/arquivos/${newId}` }] };

    expect(await reconcileMediaMarks(db, before, after)).toEqual({ marked: 1, unmarked: 1 });
    expect(
      typeof (await db.collection('arquivos').doc(oldId).get()).data()?.markedForDeletionAt,
    ).toBe('number');
    expect(
      (await db.collection('arquivos').doc(newId).get()).data()?.markedForDeletionAt,
    ).toBeNull();
  });
});

// The produto entry point, as `onProdutoChanged` calls it: the event says WHICH
// arquivos a write touched, the STORED produto decides what to do with each.
describe.skipIf(!EMULATED)('reconcileProdutoMediaMarks (emulator)', () => {
  const seed = async (produtoId: string, hash: string, marked = false) => {
    const db = getDb();
    const arquivoId = productArquivoId(produtoId, hash);
    await db
      .collection('arquivos')
      .doc(arquivoId)
      .set({
        filetype: 'image',
        filepath: productOriginalPath(produtoId, hash, 'png').split('/').slice(0, -1).join('/'),
        filename: `${hash}.png`,
        contentType: 'image/png',
        url: null,
        externalIds: [],
        uploadState: 'finalized',
        criadoEm: nowMicros(),
        markedForDeletionAt: marked ? nowMicros() - DAY_MICROS : null,
      });
    return arquivoId;
  };
  const marca = async (arquivoId: string) =>
    (await getDb().collection('arquivos').doc(arquivoId).get()).data()?.markedForDeletionAt;
  const foto = (arquivoId: string) => ({ arquivoOuterRef: `arquivos/${arquivoId}` });

  it('marks a photo this write removed and the stored produto still lacks', async () => {
    const db = getDb();
    const produtoId = `p${id()}`;
    const fica = await seed(produtoId, id());
    const sai = await seed(produtoId, id());
    await db
      .collection('produtos')
      .doc(produtoId)
      .set({ nome: 'mock', fotos: [foto(fica)], videos: [], anexos: [] });

    expect(
      await reconcileProdutoMediaMarks(
        db,
        produtoId,
        { fotos: [foto(fica), foto(sai)] },
        { fotos: [foto(fica)] },
      ),
    ).toEqual({ marked: 1, unmarked: 0 });
    expect(typeof (await marca(sai))).toBe('number');
    expect(await marca(fica)).toBeNull();
  });

  it('⚠️ NEAR MISS: a late removal marks nothing when the stored produto has the photo back, in either ref form', async () => {
    const db = getDb();
    const produtoId = `p${id()}`;
    const voltou = await seed(produtoId, id());
    await db
      .collection('produtos')
      .doc(produtoId)
      .set({ nome: 'mock', fotos: [{ arquivoOuterRef: `documents/arquivos/${voltou}` }] });

    expect(
      await reconcileProdutoMediaMarks(db, produtoId, { fotos: [foto(voltou)] }, { fotos: [] }),
    ).toEqual({ marked: 0, unmarked: 0 });
    expect(await marca(voltou)).toBeNull();
  });

  it('⚠️ NEAR MISS: a late add does not clear the mark of a photo that is gone again', async () => {
    const db = getDb();
    const produtoId = `p${id()}`;
    const saiuDeNovo = await seed(produtoId, id(), true);
    await db.collection('produtos').doc(produtoId).set({ nome: 'mock', fotos: [] });

    expect(
      await reconcileProdutoMediaMarks(db, produtoId, { fotos: [] }, { fotos: [foto(saiuDeNovo)] }),
    ).toEqual({ marked: 0, unmarked: 0 });
    expect(typeof (await marca(saiuDeNovo))).toBe('number');
  });

  it('clears the mark of a photo this write re-added and the stored produto still has', async () => {
    const db = getDb();
    const produtoId = `p${id()}`;
    const voltou = await seed(produtoId, id(), true);
    await db
      .collection('produtos')
      .doc(produtoId)
      .set({ nome: 'mock', fotos: [foto(voltou)] });

    expect(
      await reconcileProdutoMediaMarks(db, produtoId, { fotos: [] }, { fotos: [foto(voltou)] }),
    ).toEqual({ marked: 0, unmarked: 1 });
    expect(await marca(voltou)).toBeNull();
  });

  it('a produto that no longer exists reads as no media: the removed photo is marked', async () => {
    const db = getDb();
    const produtoId = `p${id()}`;
    const sai = await seed(produtoId, id());

    expect(
      await reconcileProdutoMediaMarks(db, produtoId, { fotos: [foto(sai)] }, { fotos: [] }),
    ).toEqual({ marked: 1, unmarked: 0 });
    expect(typeof (await marca(sai))).toBe('number');
  });
});
