import { describe, expect, it } from 'vitest';

import {
  SEGREDOS_API,
  SEGREDOS_DO_CODEBASE,
  SEGREDOS_MERCADO_PAGO,
  SEGREDOS_WEBHOOK,
  vincularSegredos,
  type VinculoSegredo,
} from './secrets';

/**
 * The functions bind the secrets the retired App Hosting backend read, the same
 * ones rather than copies, so the property that matters is that every binding
 * agrees with the ONE committed table: the env var a function reads must be
 * filled from the very secret every other function fills it from. A drift is
 * silent until production — a function bound to a secret that does not exist
 * fails the whole codebase's deploy, and one bound to a DIFFERENT existing secret
 * deploys fine and signs or authenticates with the wrong value.
 */

describe('every function binds a pair from SEGREDOS_DO_CODEBASE', () => {
  const tabela = new Map(SEGREDOS_DO_CODEBASE.map((v) => [v.key, v.secret]));
  const vinculos: readonly VinculoSegredo[] = [
    ...SEGREDOS_MERCADO_PAGO,
    ...SEGREDOS_WEBHOOK,
    ...SEGREDOS_API,
  ];

  it('the table is the four secrets the App Hosting backend wired, one row per variable', () => {
    // Anchor: an empty table would make every check below pass vacuously, and a
    // renamed secret here must be a deliberate edit, not a typo.
    expect(SEGREDOS_DO_CODEBASE).toEqual([
      { key: 'MERCADO_PAGO_CLIENT_ID', secret: 'mercado-pago-client-id' },
      { key: 'MERCADO_PAGO_CLIENT_SECRET', secret: 'mercado-pago-client-secret' },
      { key: 'MERCADO_PAGO_STATE_SECRET', secret: 'mercado-pago-state-secret' },
      { key: 'MERCADO_PAGO_WEBHOOK_SECRET', secret: 'mercado-pago-webhook-secret' },
    ]);
    expect(tabela.size).toBe(SEGREDOS_DO_CODEBASE.length);
  });

  it.each(vinculos.map((v) => [v.key, v.secret] as const))(
    '%s is filled from %s, as the table says',
    (key, secret) => {
      expect(tabela.get(key)).toBe(secret);
    },
  );

  it('together they bind every row of the table, so no secret is orphaned', () => {
    // A secret no function binds loses its last consumer — and, at the next
    // deploy, the runtime service account's access grant.
    expect([...new Set(vinculos.map((v) => v.key))].sort()).toEqual([...tabela.keys()].sort());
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
