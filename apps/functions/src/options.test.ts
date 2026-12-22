import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('firebase-functions/v2', () => ({ setGlobalOptions: vi.fn() }));

beforeEach(() => vi.resetModules());
afterEach(() => vi.unstubAllEnvs());

describe('options', () => {
  it('gives every function of the bundle 512 MiB, in the build-time region', async () => {
    vi.stubEnv('FUNCTIONS_REGION', 'us-central1');
    const { setGlobalOptions } = await import('firebase-functions/v2');

    await import('./options');

    expect(setGlobalOptions).toHaveBeenCalledExactlyOnceWith({
      region: 'us-central1',
      maxInstances: 10,
      memory: '512MiB',
    });
  });

  it('refuses to load without a region', async () => {
    vi.stubEnv('FUNCTIONS_REGION', undefined);

    await expect(import('./options')).rejects.toThrow(/FUNCTIONS_REGION/);
  });
});
