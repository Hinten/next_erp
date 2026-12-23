import { beforeEach, describe, expect, it, vi } from 'vitest';

const steps = vi.hoisted(() => ({
  log: [] as string[],
  signOut: vi.fn(),
  clearFirestoreLocalCache: vi.fn(),
  clearAllDrafts: vi.fn(),
}));

vi.mock('firebase/auth', () => ({ signOut: steps.signOut }));
vi.mock('@/lib/firebase/client', () => ({
  getFirebaseAuth: () => ({ name: 'auth' }),
  clearFirestoreLocalCache: steps.clearFirestoreLocalCache,
}));
vi.mock('@/lib/chat/draft', () => ({ clearAllDrafts: steps.clearAllDrafts }));

import { SIGNED_OUT_PATH, signOutAndClearLocalData } from './signOut';

beforeEach(() => {
  steps.log.length = 0;
  steps.signOut.mockReset().mockImplementation(() => {
    steps.log.push('signOut');
    return Promise.resolve();
  });
  steps.clearFirestoreLocalCache.mockReset().mockImplementation(() => {
    steps.log.push('clearCache');
    return Promise.resolve(true);
  });
  steps.clearAllDrafts.mockReset().mockImplementation(() => {
    steps.log.push('clearDrafts');
  });
});

function navigator() {
  return vi.fn((path: string) => {
    steps.log.push(`navigate:${path}`);
  });
}

describe('signOutAndClearLocalData', () => {
  it('ends the session, removes the local data, then loads the login page', async () => {
    const navigate = navigator();

    await signOutAndClearLocalData(navigate);

    expect(steps.log).toEqual([
      'signOut',
      'clearCache',
      'clearDrafts',
      `navigate:${SIGNED_OUT_PATH}`,
    ]);
    expect(SIGNED_OUT_PATH).toBe('/login');
  });

  it('still loads the login page when the cache could not be confirmed cleared', async () => {
    steps.clearFirestoreLocalCache.mockResolvedValue(false);
    const navigate = navigator();

    await signOutAndClearLocalData(navigate);

    expect(steps.clearAllDrafts).toHaveBeenCalledTimes(1);
    expect(navigate).toHaveBeenCalledWith('/login');
  });

  it('still loads the login page when tidying up throws, and lets the failure surface', async () => {
    steps.clearFirestoreLocalCache.mockRejectedValue(new TypeError('unexpected'));
    const navigate = navigator();

    await expect(signOutAndClearLocalData(navigate)).rejects.toBeInstanceOf(TypeError);

    expect(navigate).toHaveBeenCalledWith('/login');
  });

  // The near-miss: a sign-out that did NOT happen must leave everything alone.
  // Clearing the cache or leaving the page here would act on a live session.
  it('touches nothing and stays on the page when the sign-out itself fails', async () => {
    steps.signOut.mockRejectedValue(new Error('network'));
    const navigate = navigator();

    await expect(signOutAndClearLocalData(navigate)).rejects.toThrow('network');

    expect(steps.clearFirestoreLocalCache).not.toHaveBeenCalled();
    expect(steps.clearAllDrafts).not.toHaveBeenCalled();
    expect(navigate).not.toHaveBeenCalled();
  });
});
