/**
 * The Vitest env pin (`apps/nfe/vitest.config.ts`) — every test run of this app is
 * homologação by construction.
 *
 * `vitest.config.ts` hoists the repo-root `.env` / `.env.local` and the shell env
 * into the test env, so before the pin a developer's `.env.local` carrying
 * `NFE_AMBIENTE=producao` + `NFE_ALLOW_PRODUCAO=true` would have pointed the live
 * orchestrator suites at SEFAZ produção. The pin writes both keys AFTER those
 * spreads; this file proves it without stubbing either NF-e key — the ambient env
 * it reads is the one every other test in this app gets.
 *
 * The one stub is `NFE_CA_DIR`: the offline CI runner has no vendored TLS chain
 * (it is fetched only in the live lane), and the cert-free boot guard just needs
 * a file to read (same workaround as `runtime.test.ts`).
 * Boot reads only this one chain today — `svc()` / `an()` load theirs lazily (`runtime.ts`).
 * If boot ever reads another file, this suite fails offline FIRST, and that is the point:
 * review the boot change, don't widen the stub.
 */
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ViteUserConfig } from 'vitest/config';

import { __resetNFeRuntimeForTests, getNFeRuntime } from '@/lib/nfe/runtime';

let caDir: string;

beforeAll(() => {
  caDir = mkdtempSync(join(tmpdir(), 'nfe-ca-pin-'));
  const uf = (process.env.NFE_UF ?? 'SP').toLowerCase();
  writeFileSync(
    join(caDir, `sefaz-${uf}-homologacao.pem`),
    '-----BEGIN CERTIFICATE-----\nTEST\n-----END CERTIFICATE-----\n',
  );
});

afterAll(() => {
  rmSync(caDir, { recursive: true, force: true });
});

describe('vitest env pin — homologação only', () => {
  beforeEach(() => {
    vi.stubEnv('NFE_CA_DIR', caDir);
    __resetNFeRuntimeForTests();
  });
  afterEach(() => {
    __resetNFeRuntimeForTests();
    vi.unstubAllEnvs();
  });

  it('pins NFE_AMBIENTE to homologação over any .env.local / shell value', () => {
    expect(process.env.NFE_AMBIENTE).toBe('homologacao');
  });

  it('pins NFE_ALLOW_PRODUCAO to the empty string, so the transport guards cannot be opted out of', () => {
    // `''`, not merely "not 'true'": CI never sets the key, so an absent pin
    // (undefined) must fail here too.
    expect(process.env.NFE_ALLOW_PRODUCAO).toBe('');
  });

  it('boots the runtime from the ambient env as tpAmb 2 / homologação', () => {
    // No explicit env: this is the call the live orchestrator suite makes.
    const rt = getNFeRuntime();
    expect(rt.ambiente).toBe('homologacao');
    expect(rt.tpAmb).toBe('2');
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
    const caminho = '../../../vitest.live.config';
    const { default: live } = (await import(caminho)) as { default: ViteUserConfig };
    // Key by key, never the whole `env`: a failed diff would print a
    // developer's `.env.local` into the reporter.
    expect(live.test?.env?.NFE_AMBIENTE).toBe('homologacao');
    expect(live.test?.env?.NFE_ALLOW_PRODUCAO).toBe('');
    expect(live.test?.include).toEqual([
      '{test,functions}/**/*.homologacao.test.ts',
      '{test,functions}/**/*.staging.test.ts',
    ]);
  });
});
