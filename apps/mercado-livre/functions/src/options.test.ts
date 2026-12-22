import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * `setGlobalOptions` runs as a SIDE EFFECT of importing `options.ts`, and no
 * per-function endpoint shows what it registered, so this drives the import.
 */
vi.mock('firebase-functions/v2', () => ({ setGlobalOptions: vi.fn() }));

beforeEach(() => {
  vi.resetModules();
  // The mocked module survives `resetModules`: clear its call log.
  vi.clearAllMocks();
  vi.stubEnv('FUNCTIONS_REGION', 'xx-regiao1');
  vi.stubEnv('MERCADO_LIVRE_TASKS_REGION', 'xx-regiao2');
});

afterEach(() => vi.unstubAllEnvs());

describe('options.ts', () => {
  it('gives every function the inlined region, the instance cap and the 512-MiB stop-gap (#2194)', async () => {
    const { setGlobalOptions } = await import('firebase-functions/v2');

    await import('./options');

    expect(setGlobalOptions).toHaveBeenCalledExactlyOnceWith({
      region: 'xx-regiao1',
      maxInstances: 10,
      memory: '512MiB',
    });
  });

  it.each(['FUNCTIONS_REGION', 'MERCADO_LIVRE_TASKS_REGION'])(
    'refuses to load without %s — there is no default',
    async (nome) => {
      vi.stubEnv(nome, '');

      await expect(import('./options')).rejects.toThrow(new RegExp(`${nome} was not inlined`));
    },
  );
});
