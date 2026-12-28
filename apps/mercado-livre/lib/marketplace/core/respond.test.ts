import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  MercadoLivreHttpError,
  MercadoLivreNetworkError,
  MercadoLivrePathParamError,
  MercadoLivreReauthRequiredError,
  MercadoLivreValidationError,
} from '@delfrance/integrations-mercado-livre';

import {
  MercadoLivreConfigError,
  MercadoLivreContaNotConfiguredError,
  MercadoLivreNotImplementedError,
} from './mercadoLivre';
import {
  isMercadoLivreError,
  isMercadoLivreRequestError,
  mercadoLivreErrorResponse,
} from './respond';

let error: ReturnType<typeof vi.spyOn>;
let warn: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
  error = vi.spyOn(console, 'error').mockImplementation(() => {});
  warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('mercadoLivreErrorResponse — the status mapping', () => {
  it('maps each known error to its status', () => {
    expect(mercadoLivreErrorResponse(new MercadoLivreConfigError('sem credenciais')).status).toBe(
      500,
    );
    expect(
      mercadoLivreErrorResponse(new MercadoLivreContaNotConfiguredError('sem conta')).status,
    ).toBe(404);
    expect(
      mercadoLivreErrorResponse(new MercadoLivreReauthRequiredError('no_token', 'morto')).status,
    ).toBe(409);
    expect(mercadoLivreErrorResponse(new MercadoLivreValidationError('shape', [])).status).toBe(
      502,
    );
    expect(mercadoLivreErrorResponse(new MercadoLivreHttpError('nope', 404, {})).status).toBe(502);
    expect(mercadoLivreErrorResponse(new MercadoLivreNetworkError('offline')).status).toBe(503);
  });

  it('maps a refused path identifier to a 400 — the caller’s input, not an upstream failure', async () => {
    const res = mercadoLivreErrorResponse(new MercadoLivrePathParamError('chartId'));
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({
      error: 'Identificador inválido para o Mercado Livre: chartId.',
      code: 'ML_INVALID_ID',
    });
    // A caller-caused 4xx: a warning, never an error with a stack.
    expect(warn).toHaveBeenCalledTimes(1);
    expect(error).not.toHaveBeenCalled();
    // Near-miss: the sibling "refused before the request" class keeps the
    // generic mapping — only the path identifier is a 400.
    expect(mercadoLivreErrorResponse(new MercadoLivreValidationError('shape', [])).status).toBe(
      502,
    );
  });

  it('still answers with the reason in the body', async () => {
    const res = mercadoLivreErrorResponse(new MercadoLivreConfigError('sem credenciais'));
    expect((await res.json()) as { error: string }).toMatchObject({ error: 'sem credenciais' });
  });
});

describe('the log line', () => {
  // ⚠️ The whole point. Before this, a missing MERCADO_LIVRE_CLIENT_SECRET
  // turned EVERY marketplace route into a `GET … 500` with no cause anywhere in
  // the server terminal — the reason existed only in a response body nobody was
  // watching. A silent 500 is indistinguishable from a crash.
  it('logs the reason for a server-side failure at error level', () => {
    mercadoLivreErrorResponse(
      new MercadoLivreConfigError(
        'MERCADO_LIVRE_CLIENT_ID / MERCADO_LIVRE_CLIENT_SECRET ausentes.',
      ),
    );
    expect(error).toHaveBeenCalledTimes(1);
    const [line] = error.mock.calls[0] as [string];
    expect(line).toContain('[mercado-livre/api]');
    expect(line).toContain('MercadoLivreConfigError');
    expect(line).toContain('HTTP 500');
    expect(line).toContain('MERCADO_LIVRE_CLIENT_SECRET');
  });

  it('passes the error object along so the stack survives on a 5xx', () => {
    const err = new MercadoLivreNetworkError('offline');
    mercadoLivreErrorResponse(err);
    expect(error.mock.calls[0]?.[1]).toBe(err);
  });

  it('keeps a caller-caused 4xx at warn level, not error', () => {
    // A dead grant is the operator's problem to fix by reconnecting, not an
    // incident — logging it as an error would train people to ignore errors.
    mercadoLivreErrorResponse(new MercadoLivreReauthRequiredError('refresh_failed', 'grant morto'));
    expect(error).not.toHaveBeenCalled();
    expect(warn).toHaveBeenCalledTimes(1);
    expect((warn.mock.calls[0] as [string])[0]).toContain('HTTP 409');
  });

  it("includes ML's own upstream status and body, where ML explains itself", () => {
    mercadoLivreErrorResponse(
      new MercadoLivreHttpError('recusado', 400, { message: 'invalid_category_id' }),
    );
    const [line] = error.mock.calls[0] as [string];
    expect(line).toContain('upstream=400');
    expect(line).toContain('invalid_category_id');
  });

  /**
   * #1347. ML answers every unmatched route with the SAME generic body, so
   * `upstream=404 body={"error":"resource not found"}` is byte-identical
   * whichever endpoint produced it. Three such 404s on `/importar` reached
   * Cloud Logging over three days and none could be attributed to a call site.
   */
  it('names the failed Mercado Livre call, ahead of the status', () => {
    mercadoLivreErrorResponse(
      new MercadoLivreHttpError('nao encontrado', 404, { error: 'resource not found' }, null, {
        method: 'GET',
        url: 'https://api.mercadolibre.com/items/MLB5146021467?include_attributes=all',
      }),
    );
    const [line] = error.mock.calls[0] as [string];
    expect(line).toContain('req=GET /items/MLB5146021467');
    // Ahead of the status, because it is the field you scan for first.
    expect(line.indexOf('req=')).toBeLessThan(line.indexOf('upstream='));
  });

  it('⚠️ CONTROL — logs the SANITISED path, never the raw URL', () => {
    // No call in this package puts a credential in the query — the Bearer header
    // carries the token — and this asserts it at the boundary that actually
    // writes to Cloud Logging. #1015 is the worked example of a token reaching
    // the log stream through an error field.
    mercadoLivreErrorResponse(
      new MercadoLivreHttpError('nope', 404, {}, null, {
        method: 'GET',
        url: 'https://api.mercadolibre.com/items/MLB1?access_token=APP_USR-secret&item_id=MLB1',
      }),
    );
    const [line] = error.mock.calls[0] as [string];
    expect(line).toContain('req=GET /items/MLB1?item_id=MLB1');
    expect(line).not.toContain('APP_USR-secret');
    expect(line).not.toContain('access_token');
  });

  it('⚠️ CONTROL — omits req= entirely when the error carries no endpoint', () => {
    // Every direct `new MercadoLivreHttpError` in a test double lands here, as
    // does any error raised before the request was identified. The line must
    // stay clean rather than growing a `req=null`.
    mercadoLivreErrorResponse(new MercadoLivreHttpError('recusado', 400, { message: 'x' }));
    const [line] = error.mock.calls[0] as [string];
    expect(line).not.toContain('req=');
    expect(line).toContain('upstream=400');
  });

  it('includes the validation issues, which name the field that changed', () => {
    mercadoLivreErrorResponse(
      new MercadoLivreValidationError('shape', [{ path: ['path_from_root'] }]),
    );
    const [line] = error.mock.calls[0] as [string];
    expect(line).toContain('path_from_root');
  });

  it('truncates a huge body instead of flooding the log', () => {
    mercadoLivreErrorResponse(new MercadoLivreHttpError('grande', 500, { blob: 'x'.repeat(5000) }));
    const [line] = error.mock.calls[0] as [string];
    expect(line).toContain('…');
    expect(line.length).toBeLessThan(1000);
  });

  it('survives a circular body rather than throwing inside the logger', () => {
    const circular: Record<string, unknown> = {};
    circular.self = circular;
    expect(() =>
      mercadoLivreErrorResponse(new MercadoLivreHttpError('ciclo', 500, circular)),
    ).not.toThrow();
    expect((error.mock.calls[0] as [string])[0]).toContain('[unserializable]');
  });
});

describe('isMercadoLivreError', () => {
  it('rejects an unrelated error so the route rethrows it', () => {
    expect(isMercadoLivreError(new TypeError('bug nosso'))).toBe(false);
    expect(isMercadoLivreError(new MercadoLivreConfigError('x'))).toBe(true);
  });
});

describe('isMercadoLivreRequestError', () => {
  it('accepts the three failures that belong to one request', () => {
    expect(isMercadoLivreRequestError(new MercadoLivreHttpError('nope', 404, {}))).toBe(true);
    expect(isMercadoLivreRequestError(new MercadoLivreNetworkError('offline'))).toBe(true);
    expect(isMercadoLivreRequestError(new MercadoLivreValidationError('shape', []))).toBe(true);
  });

  // ⚠️ THE reason this predicate exists, and the one case worth breaking a build
  // over. `api.ts` maps a 401 onto MercadoLivreReauthRequiredError, so a revoked
  // token arrives looking like an ordinary failure of whichever call ran first.
  // A caller that degrades on `isMercadoLivreError` would swallow it and never
  // return the 409 that tells the operator to reconnect.
  it('REJECTS a dead grant, which must never be degraded away', () => {
    expect(
      isMercadoLivreRequestError(new MercadoLivreReauthRequiredError('refresh_failed', 'morto')),
    ).toBe(false);
    // …and the broader guard would have accepted it, which is the trap.
    expect(
      isMercadoLivreError(new MercadoLivreReauthRequiredError('refresh_failed', 'morto')),
    ).toBe(true);
  });

  it('rejects the account/config errors, which hit every call identically', () => {
    expect(isMercadoLivreRequestError(new MercadoLivreConfigError('sem credenciais'))).toBe(false);
    expect(isMercadoLivreRequestError(new MercadoLivreContaNotConfiguredError('sem conta'))).toBe(
      false,
    );
    expect(isMercadoLivreRequestError(new MercadoLivreNotImplementedError('nao feito'))).toBe(
      false,
    );
  });

  it('rejects a refused path identifier — it will fail the same way on every retry', () => {
    expect(isMercadoLivreRequestError(new MercadoLivrePathParamError('itemId'))).toBe(false);
    expect(isMercadoLivreError(new MercadoLivrePathParamError('itemId'))).toBe(true);
  });

  it('rejects an unrelated error, so a bug of ours is never swallowed', () => {
    expect(isMercadoLivreRequestError(new TypeError('bug nosso'))).toBe(false);
    expect(isMercadoLivreRequestError(null)).toBe(false);
  });
});
