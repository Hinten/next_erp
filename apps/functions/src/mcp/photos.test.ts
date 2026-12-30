import { createHash, randomUUID } from 'node:crypto';
import type { Firestore } from 'firebase-admin/firestore';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Principal } from './auth';

const putArquivoAdmin = vi.hoisted(() => vi.fn());
vi.mock('@delfrance/storage/admin', () => ({ putArquivoAdmin }));
vi.mock('firebase-admin/storage', () => ({ getStorage: () => ({ bucket: () => ({}) }) }));
vi.mock('../lib/admin', () => ({ getAdminApp: () => ({}), getDb: () => ({}) }));
vi.mock('./auth', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./auth')>()),
  authorize: vi.fn(),
}));

const { organize, PHOTOS_PER_CALL, promote } = await import('./photos');
const { editInput } = await import('./catalogEdit');
const { newProductMedia } = await import('./catalogMedia');

const person = { uid: 'u1' } as Principal;
const uuids = (length: number) => Array.from({ length }, () => randomUUID());
const pause = () => new Promise((resolve) => setTimeout(resolve, 2));

/** Staged photos by upload id, one chunk each, behind the reads `load` makes. */
function staged(photos: Record<string, string>) {
  const docs = new Map<string, Record<string, unknown>>();
  for (const [id, content] of Object.entries(photos)) {
    const bytes = Buffer.from(content);
    const hash = createHash('sha512').update(bytes).digest('hex');
    docs.set(id, { uid: person.uid, expiresAt: Date.now() + 60_000, hash, count: 1 });
    docs.set(id + '-0', { uid: person.uid, bytes });
  }
  const snap = (ref: { id: string }) => ({
    data: () => docs.get(ref.id),
    get: (field: string) => docs.get(ref.id)?.[field],
  });
  const collection = () => ({
    withConverter: collection,
    doc: (id: string) => ({ id, withConverter: () => ({ id }) }),
  });
  const tx = {
    get: async (ref: { id: string }) => snap(ref),
    getAll: async (...refs: { id: string }[]) => refs.map(snap),
  };
  return {
    collection,
    doc: (path: string) => ({ id: path.split('/').at(-1)! }),
    runTransaction: (run: (t: typeof tx) => unknown) => run(tx),
  } as unknown as Firestore;
}

describe('photos per proposal', () => {
  it('takes the gallery of a whole family, and one photo more is refused', () => {
    expect(PHOTOS_PER_CALL).toBeGreaterThanOrEqual(54); // Six colours, nine photos each.
    const accepts = (n: number) => {
      const uploadIds = uuids(n);
      const variations = uploadIds.map(() => null);
      return [
        organize.safeParse({ owner: 'product', id: 'p', uploadIds, variations }).success,
        editInput.safeParse({ produtoId: 'p', fotos: { uploadIds, variations } }).success,
        newProductMedia.fotos.safeParse(uploadIds.map((uploadId) => ({ uploadId }))).success,
      ];
    };
    expect(accepts(PHOTOS_PER_CALL)).toEqual([true, true, true]);
    expect(accepts(PHOTOS_PER_CALL + 1)).toEqual([false, false, false]);
  });
});

describe('promote', () => {
  beforeEach(() => putArquivoAdmin.mockReset());

  it('copies every photo, a few at a time', async () => {
    const ids = uuids(PHOTOS_PER_CALL);
    let running = 0;
    let peak = 0;
    putArquivoAdmin.mockImplementation(async () => {
      peak = Math.max(peak, ++running);
      await pause();
      running--;
    });
    const db = staged(Object.fromEntries(ids.map((id) => [id, 'photo ' + id])));
    await promote(db, person, { owner: 'product', id: 'p', uploadIds: ids });
    const written = putArquivoAdmin.mock.calls.map(([a]) => (a as { bytes: Buffer }).bytes);
    expect(written.map(String)).toEqual(ids.map((id) => 'photo ' + id));
    expect(peak).toBe(4);
  });

  it('writes a file once when an upload is repeated or two uploads hold the same photo', async () => {
    const [a, b, c] = uuids(3) as [string, string, string];
    const db = staged({ [a]: 'same', [b]: 'same', [c]: 'other' });
    await promote(db, person, { owner: 'product', id: 'p', uploadIds: [a, a, b, c] });
    const written = putArquivoAdmin.mock.calls.map(([x]) => (x as { bytes: Buffer }).bytes);
    expect(written.map(String)).toEqual(['same', 'other']);
  });

  it('fails only after the copies already running have finished, and starts no other', async () => {
    const ids = uuids(8);
    let finished = 0;
    putArquivoAdmin.mockRejectedValueOnce(new Error('storage')).mockImplementation(async () => {
      await pause();
      finished++;
    });
    const db = staged(Object.fromEntries(ids.map((id) => [id, id])));
    await expect(
      promote(db, person, { owner: 'product', id: 'p', uploadIds: ids }),
    ).rejects.toThrow('storage');
    expect(finished).toBe(3);
    expect(putArquivoAdmin).toHaveBeenCalledTimes(4);
  });
});
