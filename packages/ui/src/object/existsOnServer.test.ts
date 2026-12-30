import { beforeEach, expect, it, vi } from 'vitest';
import type { DocumentReference } from 'firebase/firestore';

const h = vi.hoisted(() => ({ calls: [] as string[], exists: true, committed: false }));

vi.mock('firebase/firestore', () => ({
  waitForPendingWrites: () => {
    h.calls.push('pending writes');
    return Promise.resolve();
  },
  // As the SDK: the callback's rejection is passed on as is, and only a callback
  // that RESOLVES is followed by a commit.
  runTransaction: async (_db: unknown, fn: (tx: unknown) => Promise<unknown>) => {
    const result = await fn({
      get: () => {
        h.calls.push('server read');
        return Promise.resolve({ exists: () => h.exists });
      },
    });
    h.committed = true;
    return result;
  },
}));

import { existsOnServer } from './existsOnServer';

const ref = { firestore: {} } as DocumentReference<unknown>;

beforeEach(() => {
  h.calls = [];
  h.committed = false;
});

it.each([true, false])('answers what the server said (%s), without a commit', async (exists) => {
  h.exists = exists;
  await expect(existsOnServer(ref)).resolves.toBe(exists);
  expect(h.committed).toBe(false);
});

it('waits for this browser’s own writes, or a delete on its way would read as a record', async () => {
  await existsOnServer(ref);
  expect(h.calls).toEqual(['pending writes', 'server read']);
});
