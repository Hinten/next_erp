import { afterEach, describe, expect, it, vi } from 'vitest';
import { resolverBackend } from './backendUrl';

const PADRAO = 'http://localhost:3999';

describe('resolverBackend — an https page never gets a plain-http backend', () => {
  it('refuses a plain-http URL from an https page', () => {
    expect(resolverBackend('https:', 'http://backend.test', PADRAO)).toEqual({
      ok: false,
      motivo: 'inseguro',
    });
  });

  it.each([
    ['unset', undefined],
    ['empty', ''],
    ['blank', '  \t '],
  ])('refuses the localhost fallback from an https page when the variable is %s', (_caso, v) => {
    expect(resolverBackend('https:', v, PADRAO)).toEqual({ ok: false, motivo: 'inseguro' });
  });

  it('accepts an https URL from an https page', () => {
    expect(resolverBackend('https:', 'https://backend.test', PADRAO)).toEqual({
      ok: true,
      baseUrl: 'https://backend.test',
    });
  });

  it('trims the configured value', () => {
    expect(resolverBackend('https:', '  https://backend.test/  ', PADRAO)).toEqual({
      ok: true,
      baseUrl: 'https://backend.test/',
    });
  });
});

// The near-miss: the SAME inputs from an http page are all allowed. Local
// development and CI's e2e build serve the app over http with nothing set.
describe('resolverBackend — an http page keeps reaching localhost', () => {
  it.each([
    ['unset', undefined],
    ['empty', ''],
    ['blank', '   '],
  ])('falls back to the default when the variable is %s', (_caso, v) => {
    expect(resolverBackend('http:', v, PADRAO)).toEqual({ ok: true, baseUrl: PADRAO });
  });

  it('accepts a plain-http URL', () => {
    expect(resolverBackend('http:', 'http://backend.test', PADRAO)).toEqual({
      ok: true,
      baseUrl: 'http://backend.test',
    });
  });

  it('accepts an https URL', () => {
    expect(resolverBackend('http:', 'https://backend.test', PADRAO)).toEqual({
      ok: true,
      baseUrl: 'https://backend.test',
    });
  });
});

describe('resolverBackend — a value that is not an http(s) URL', () => {
  it.each([
    ['unparseable', 'not a url'],
    ['a path', '/api'],
    ['another scheme', 'ftp://backend.test'],
    ['a script scheme', 'javascript:void(0)'],
  ])('refuses %s from either kind of page', (_caso, v) => {
    expect(resolverBackend('http:', v, PADRAO)).toEqual({ ok: false, motivo: 'url-invalida' });
    expect(resolverBackend('https:', v, PADRAO)).toEqual({ ok: false, motivo: 'url-invalida' });
  });

  it('does not fall back to the default for a value that is set but invalid', () => {
    const resolved = resolverBackend('http:', 'backend.test', PADRAO);
    expect(resolved.ok).toBe(false);
  });
});

describe('baseUrlDoBackend — the same rule for the page it runs on', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  /** A fresh module per case: the "already reported" memory is module state. */
  async function carregar(protocol: string) {
    vi.resetModules();
    vi.stubGlobal('window', { location: { protocol } });
    return (await import('./backendUrl')).baseUrlDoBackend;
  }

  it('answers null on an https page with the variable missing, and says which variable', async () => {
    const erro = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const baseUrlDoBackend = await carregar('https:');

    expect(baseUrlDoBackend('NEXT_PUBLIC_X_URL', undefined, PADRAO)).toBeNull();

    expect(erro).toHaveBeenCalledTimes(1);
    expect(String(erro.mock.calls[0]?.[0])).toContain('NEXT_PUBLIC_X_URL');
  });

  it('reports one variable once, however many components ask', async () => {
    const erro = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const baseUrlDoBackend = await carregar('https:');

    baseUrlDoBackend('NEXT_PUBLIC_X_URL', undefined, PADRAO);
    baseUrlDoBackend('NEXT_PUBLIC_X_URL', undefined, PADRAO);
    baseUrlDoBackend('NEXT_PUBLIC_Y_URL', 'nope', PADRAO);

    expect(erro).toHaveBeenCalledTimes(2);
  });

  it('answers the localhost default on an http page with the variable missing, silently', async () => {
    const erro = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const baseUrlDoBackend = await carregar('http:');

    expect(baseUrlDoBackend('NEXT_PUBLIC_X_URL', undefined, PADRAO)).toBe(PADRAO);
    expect(erro).not.toHaveBeenCalled();
  });

  it('answers the configured https URL on an https page', async () => {
    const baseUrlDoBackend = await carregar('https:');

    expect(baseUrlDoBackend('NEXT_PUBLIC_X_URL', 'https://backend.test', PADRAO)).toBe(
      'https://backend.test',
    );
  });
});
