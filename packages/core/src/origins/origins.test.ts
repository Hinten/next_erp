import { describe, expect, it, vi } from 'vitest';
import { ORIGEM_DEV_WEB, adminOrigins } from './index';

describe('adminOrigins', () => {
  it('fails closed when unset or blank', () => {
    const aoDescartar = vi.fn();
    expect(adminOrigins({}, aoDescartar)).toEqual([]);
    expect(adminOrigins({ ALLOWED_ADMIN_ORIGINS: ' , ' }, aoDescartar)).toEqual([]);
    expect(aoDescartar).not.toHaveBeenCalled();
  });

  it('reads the CSV trimmed, empties dropped', () => {
    expect(
      adminOrigins({ ALLOWED_ADMIN_ORIGINS: ' https://a.example , ,https://b.example:8443 ' }),
    ).toEqual(['https://a.example', 'https://b.example:8443']);
  });

  it('drops, and reports, every entry that is not one exact origin', () => {
    const inexatas = [
      '*',
      'null',
      'https://a.example/',
      'https://a.example/admin',
      'HTTPS://A.EXAMPLE',
      'https://*.example',
      'a.example',
    ];
    const aoDescartar = vi.fn();
    expect(
      adminOrigins(
        { ALLOWED_ADMIN_ORIGINS: [...inexatas, 'http://localhost:3001'].join(',') },
        aoDescartar,
      ),
    ).toEqual(['http://localhost:3001']);
    expect(aoDescartar.mock.calls).toEqual(inexatas.map((origin) => [origin]));
  });

  it('adds the web dev origin under the functions emulator only, once', () => {
    expect(adminOrigins({ FUNCTIONS_EMULATOR: 'true' })).toEqual([ORIGEM_DEV_WEB]);
    expect(
      adminOrigins({
        FUNCTIONS_EMULATOR: 'true',
        ALLOWED_ADMIN_ORIGINS: `https://a.example,${ORIGEM_DEV_WEB}`,
      }),
    ).toEqual(['https://a.example', ORIGEM_DEV_WEB]);
  });

  it('never adds it in a deployed function, whatever NODE_ENV says', () => {
    // The App Hosting `proxy.ts` copies keyed this on NODE_ENV; a function has no
    // guaranteed NODE_ENV, so that key would have opened production to localhost.
    for (const env of [
      { NODE_ENV: 'development', ALLOWED_ADMIN_ORIGINS: 'https://a.example' },
      { NODE_ENV: 'development' },
      { FUNCTIONS_EMULATOR: 'false' },
      { FUNCTIONS_EMULATOR: '1' },
    ]) {
      expect(adminOrigins(env)).not.toContain(ORIGEM_DEV_WEB);
    }
  });
});
