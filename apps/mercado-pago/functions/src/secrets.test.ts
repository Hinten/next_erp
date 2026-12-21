import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

import {
  SEGREDOS_API,
  SEGREDOS_MERCADO_PAGO,
  SEGREDOS_WEBHOOK,
  vincularSegredos,
  type VinculoSegredo,
} from './secrets';

/**
 * The functions bind the App Hosting backend's OWN secrets rather than copies,
 * so the property that matters is that the two surfaces agree: the env var a
 * function reads must be filled from the very secret `apphosting.yaml` fills it
 * from. A drift either way is silent until production — a function bound to a
 * secret that does not exist fails the whole codebase's deploy, and one bound to
 * a DIFFERENT existing secret deploys fine and signs or authenticates with the
 * wrong value.
 */

/** `apphosting.yaml`'s `env:` pairs: `variable` → `secret` (plain vars have no secret). */
function segredosDoAppHosting(): Map<string, string> {
  const yaml = readFileSync(
    fileURLToPath(new URL('../../apphosting.yaml', import.meta.url)),
    'utf8',
  );
  const pares = new Map<string, string>();
  let variavel: string | null = null;
  for (const linha of yaml.split(/\r?\n/)) {
    const v = /^\s*-\s*variable:\s*(\S+)\s*$/.exec(linha);
    if (v) {
      variavel = v[1]!;
      continue;
    }
    const s = /^\s+secret:\s*(\S+)\s*$/.exec(linha);
    if (s && variavel) pares.set(variavel, s[1]!);
  }
  return pares;
}

describe('the functions bind the same secrets App Hosting reads', () => {
  const appHosting = segredosDoAppHosting();
  const vinculos: readonly VinculoSegredo[] = [
    ...SEGREDOS_MERCADO_PAGO,
    ...SEGREDOS_WEBHOOK,
    ...SEGREDOS_API,
  ];

  it('the parser actually reads apphosting.yaml (four secret-backed vars)', () => {
    // Anchor: an empty map would make every check below pass vacuously.
    expect([...appHosting.keys()].sort()).toEqual([
      'MERCADO_PAGO_CLIENT_ID',
      'MERCADO_PAGO_CLIENT_SECRET',
      'MERCADO_PAGO_STATE_SECRET',
      'MERCADO_PAGO_WEBHOOK_SECRET',
    ]);
  });

  it.each(vinculos.map((v) => [v.key, v.secret] as const))(
    '%s is filled from %s on both surfaces',
    (key, secret) => {
      expect(appHosting.get(key)).toBe(secret);
    },
  );

  it('together they bind every secret App Hosting reads, so none is orphaned', () => {
    // When the App Hosting backend is retired these four must already be bound
    // by some function — otherwise a secret only App Hosting read would lose its
    // last consumer (and its access grant) with the backend.
    expect([...new Set(vinculos.map((v) => v.key))].sort()).toEqual([...appHosting.keys()].sort());
  });
});

describe('vincularSegredos', () => {
  const fn = () =>
    ({ __endpoint: { platform: 'gcfv2' as const } }) as Parameters<typeof vincularSegredos>[0];

  it('writes key AND secret into the manifest entry the deploy reads', () => {
    const f = vincularSegredos(fn(), [{ key: 'A_B', secret: 'a-b' }]);
    expect(f.__endpoint.secretEnvironmentVariables).toEqual([{ key: 'A_B', secret: 'a-b' }]);
  });

  it('replaces what the SDK option set instead of appending to it', () => {
    const f = fn();
    f.__endpoint.secretEnvironmentVariables = [{ key: 'A_B' }];
    vincularSegredos(f, [{ key: 'A_B', secret: 'a-b' }]);
    expect(f.__endpoint.secretEnvironmentVariables).toEqual([{ key: 'A_B', secret: 'a-b' }]);
  });

  it('returns the same function, so the export stays the deployed one', () => {
    const f = fn();
    expect(vincularSegredos(f, [])).toBe(f);
  });
});
