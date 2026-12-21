import { randomUUID } from 'node:crypto';
import type { Firestore } from 'firebase-admin/firestore';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Principal } from './auth';

const promote = vi.hoisted(() => vi.fn());
const promoteMedia = vi.hoisted(() => vi.fn());
vi.mock('./photos', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./photos')>()),
  promote,
}));
vi.mock('./media', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./media')>()),
  promoteMedia,
}));

const { promoteNewProduct } = await import('./catalogMedia');
const { PHOTOS_PER_CALL } = await import('./photos');

const db = {} as Firestore;
const actor = { uid: 'u1' } as Principal;

describe('promoteNewProduct', () => {
  beforeEach(() => {
    promote.mockReset();
    promoteMedia.mockReset();
  });

  it('copies more photos than one promote call takes, in slices it accepts', async () => {
    const ids = Array.from({ length: 19 }, () => randomUUID());
    expect(ids.length).toBeGreaterThan(PHOTOS_PER_CALL);
    // The 20th entry repeats an upload for another option: it is copied once.
    const fotos = [
      ...ids.map((uploadId) => ({ uploadId })),
      { uploadId: ids[0], variacao: { grupoId: 'cor', varianteId: 'azul' } },
    ];

    await promoteNewProduct(db, actor, { fotos }, 'novo');

    const calls = promote.mock.calls.map(([, , input]) => input as { uploadIds: string[] });
    for (const input of calls) expect(input.uploadIds.length).toBeLessThanOrEqual(PHOTOS_PER_CALL);
    expect(calls.flatMap((c) => c.uploadIds)).toEqual(ids);
    expect(calls.every((c) => Object.keys(c).sort().join() === 'id,owner,uploadIds')).toBe(true);
    expect(calls).toHaveLength(2);
    expect(promote.mock.calls.every(([d, a]) => d === db && a === actor)).toBe(true);
    expect(calls[0]).toMatchObject({ owner: 'product', id: 'novo' });
    expect(promoteMedia).not.toHaveBeenCalled();
  });

  it('copies videos and attachments once each, under the product id', async () => {
    const [video, anexo] = [randomUUID(), randomUUID()];
    await promoteNewProduct(
      db,
      actor,
      { videos: [{ uploadId: video }], anexos: [{ uploadId: anexo }] },
      'novo',
    );
    expect(promote).not.toHaveBeenCalled();
    expect(promoteMedia.mock.calls.map(([, , input]) => input)).toEqual([
      { id: 'novo', tipo: 'video', uploadIds: [video] },
      { id: 'novo', tipo: 'anexo', uploadIds: [anexo] },
    ]);
  });
});
