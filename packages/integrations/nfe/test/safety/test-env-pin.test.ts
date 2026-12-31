/**
 * The Vitest env pin (`packages/integrations/nfe/vitest.config.ts`, inherited by
 * `vitest.live.config.ts`).
 *
 * The config hoists the repo-root `.env` / `.env.local` and the shell env into the
 * test env; the pin then writes `NFE_AMBIENTE` and `NFE_ALLOW_PRODUCAO` AFTER those
 * spreads. The first describe deliberately uses NO `vi.stubEnv` — it asserts the
 * ambient env every other test in this package runs under, so a `.env.local` carrying
 * `NFE_ALLOW_PRODUCAO=true` cannot open a produção socket from any Vitest run here.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ViteUserConfig } from 'vitest/config';

import {
  assertSafeEndpointForTransport,
  assertSafeTpAmbForTransport,
  NFeProductionGuardError,
} from '../../src/safety/index';
import { getEndpoints } from '../../src/endpoints/index';

describe('vitest env pin — homologação only', () => {
  it('pins NFE_AMBIENTE to homologação and NFE_ALLOW_PRODUCAO to the empty string', () => {
    expect(process.env.NFE_AMBIENTE).toBe('homologacao');
    // `''`, not merely "not 'true'": CI never sets the key, so an absent pin
    // (undefined) must fail here too.
    expect(process.env.NFE_ALLOW_PRODUCAO).toBe('');
  });

  it("the label guard refuses tpAmb='1' under the ambient env", () => {
    expect(() => assertSafeTpAmbForTransport('1')).toThrow(NFeProductionGuardError);
    expect(() => assertSafeTpAmbForTransport('1')).toThrow(/NFE_ALLOW_PRODUCAO/);
  });

  it('the endpoint guard refuses a produção URL under the ambient env, whatever the label', () => {
    const url = getEndpoints('SP', 'producao').NfeAutorizacao;
    expect(() => assertSafeEndpointForTransport(url, '1')).toThrow(NFeProductionGuardError);
    expect(() => assertSafeEndpointForTransport(url, '2')).toThrow(NFeProductionGuardError);
  });
});

describe('vitest.live.config.ts — the config the SEFAZ suites actually run under', () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it('pins both keys over a hostile env, and collects only the live suffixes', async () => {
    // Stubbed to the produção opt-in first: read under the ambient env this
    // process already carries the pin, so an unpinned live config would pass.
    vi.stubEnv('NFE_AMBIENTE', 'producao');
    vi.stubEnv('NFE_ALLOW_PRODUCAO', 'true');
    vi.resetModules();
    // By path, not a typed import: the config pulls in the untyped
    // `@delfrance/config-vitest/env`, which only a vitest config may import.
    const caminho = '../../vitest.live.config';
    const { default: live } = (await import(caminho)) as { default: ViteUserConfig };
    // Key by key, never the whole `env`: a failed diff would print a
    // developer's `.env.local` into the reporter.
    expect(live.test?.env?.NFE_AMBIENTE).toBe('homologacao');
    expect(live.test?.env?.NFE_ALLOW_PRODUCAO).toBe('');
    expect(live.test?.include).toEqual([
      'test/**/*.homologacao.test.ts',
      'test/**/*.staging.test.ts',
    ]);
  });
});
