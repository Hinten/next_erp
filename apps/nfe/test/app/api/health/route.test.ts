/**
 * Route tests for the PUBLIC GET /api/health. It needs no Bearer, so the
 * contract under test is what it must NOT say:
 *   - 200 carries status + ambiente + uf, and nothing about the env certificate
 *     (subject CN, expiry) or the TLS chain's location — even when an env cert
 *     is loaded
 *   - a runtime misconfiguration answers 503 with a fixed code; the message
 *     (file paths, raw env values) goes to the server log, not the body
 *   - any other boot failure is a bug and rethrows (a 500)
 */
import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('@/lib/nfe/runtime', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/nfe/runtime')>();
  return { ...actual, getNFeRuntime: vi.fn() };
});

import { getNFeRuntime, NFeRuntimeConfigError, type NFeBaseRuntime } from '@/lib/nfe/runtime';

import { GET } from '../../../../app/api/health/route';

const CN = 'ACME LTDA:99999999000191';
const CHAIN = '/srv/app/packages/integrations/nfe/ca/sefaz-sp-producao.pem';

function base(withEnvCert: boolean): NFeBaseRuntime {
  return {
    ambiente: 'producao',
    uf: 'SP',
    envRuntime: () =>
      withEnvCert
        ? ({
            diagnostics: {
              subjectCommonName: CN,
              notAfter: '2027-01-01T00:00:00.000Z',
              chainSource: CHAIN,
            },
          } as never)
        : null,
  } as unknown as NFeBaseRuntime;
}

afterEach(() => {
  vi.clearAllMocks();
  vi.restoreAllMocks();
});

describe('GET /api/health', () => {
  it('answers liveness + ambiente + uf only, even with an env cert loaded', async () => {
    vi.mocked(getNFeRuntime).mockReturnValue(base(true));
    const res = GET();
    expect(res.status).toBe(200);
    const body = (await res.json()) as Record<string, unknown>;
    expect(Object.keys(body).sort()).toEqual(['ambiente', 'service', 'status', 'timestamp', 'uf']);
    expect(body).toMatchObject({ status: 'ok', service: 'nfe', ambiente: 'producao', uf: 'SP' });
    const text = JSON.stringify(body);
    expect(text).not.toContain('ACME');
    expect(text).not.toContain('99999999000191');
    expect(text).not.toContain('sefaz-sp-producao.pem');
  });

  it('answers the same shape without an env cert', async () => {
    vi.mocked(getNFeRuntime).mockReturnValue(base(false));
    const body = (await GET().json()) as Record<string, unknown>;
    expect(Object.keys(body).sort()).toEqual(['ambiente', 'service', 'status', 'timestamp', 'uf']);
  });

  it('answers 503 with a fixed code and logs the misconfiguration message', async () => {
    const message = `Could not read the SEFAZ TLS chain at ${CHAIN}: ENOENT`;
    vi.mocked(getNFeRuntime).mockImplementation(() => {
      throw new NFeRuntimeConfigError(message);
    });
    const log = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const res = GET();
    expect(res.status).toBe(503);
    const body = (await res.json()) as Record<string, unknown>;
    expect(body).toMatchObject({
      status: 'error',
      service: 'nfe',
      error: 'nfe-runtime-misconfigured',
    });
    expect(JSON.stringify(body)).not.toContain(CHAIN);
    expect(log).toHaveBeenCalledWith(expect.stringContaining(message));
  });

  it('rethrows a failure that is not a runtime misconfiguration', () => {
    vi.mocked(getNFeRuntime).mockImplementation(() => {
      throw new TypeError('boom');
    });
    expect(() => GET()).toThrow('boom');
  });
});
