import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Firestore, Transaction } from 'firebase-admin/firestore';

// The cache captures the clock when it is built, so fake it before the import.
vi.useFakeTimers();
const { cachedActiveSuperUser, readActiveSuperUser } = await import('./superUser');
const { __resetAllReadCaches } = await import('../cache');

const superUser = { ativo: true, isSuperUser: true };
let stored: Record<string, unknown> | undefined;
const get = vi.fn(async () => ({ data: () => stored }));
const db = { collection: () => ({ doc: () => ({ get }) }) } as unknown as Firestore;

beforeEach(() => {
  __resetAllReadCaches();
  get.mockClear();
  stored = superUser;
});
afterAll(() => {
  vi.useRealTimers();
});

describe('readActiveSuperUser', () => {
  it.each([
    ['a missing profile', undefined],
    ['an employee with many roles', { ativo: true, colaborador: true, cargos: ['a', 'b', 'c'] }],
    ['an inactive superuser', { ...superUser, ativo: false }],
    ['an external contact', { ...superUser, externalId: 'cliente-1' }],
    ['a malformed option', { ...superUser, isSuperUser: 'true' }],
  ])('refuses %s', async (_name, profile) => {
    stored = profile;
    expect(await readActiveSuperUser(db, 'u')).toBe(false);
  });

  it('reads inside the transaction it is given', async () => {
    const tx = { get: vi.fn(async () => ({ data: () => superUser })) };
    expect(await readActiveSuperUser(db, 'u', tx as unknown as Transaction)).toBe(true);
    expect(tx.get).toHaveBeenCalledOnce();
    expect(get).not.toHaveBeenCalled();
  });
});

describe('cachedActiveSuperUser', () => {
  it('reads once a minute, so lost access is seen when the entry expires', async () => {
    expect(await cachedActiveSuperUser(db, 'u')).toBe(true);
    stored = { ...superUser, isSuperUser: false };
    vi.advanceTimersByTime(59_999);
    expect(await cachedActiveSuperUser(db, 'u')).toBe(true);
    expect(get).toHaveBeenCalledOnce();
    // The check that authorizes a write never waits for it.
    expect(await readActiveSuperUser(db, 'u')).toBe(false);
    vi.advanceTimersByTime(1);
    expect(await cachedActiveSuperUser(db, 'u')).toBe(false);
  });

  it('never keeps a refusal and never shares an answer between users', async () => {
    stored = undefined;
    expect(await cachedActiveSuperUser(db, 'u')).toBe(false);
    stored = superUser;
    expect(await cachedActiveSuperUser(db, 'u')).toBe(true);
    stored = undefined;
    expect(await cachedActiveSuperUser(db, 'other')).toBe(false);
  });
});
