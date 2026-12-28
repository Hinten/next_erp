import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

/**
 * Repo invariant: no value is interpolated into a Mercado Livre request PATH
 * without going through the segment check or `encodeURIComponent`.
 *
 * `packages/integrations/mercado-livre/src/api.ts` builds every URL with
 * `new URL(path, baseUrl)`, which RESOLVES the path. An identifier is therefore
 * only a path segment while it holds nothing the parser reads as structure, and
 * `segmento()` in that file is the one place that decides it. Free text (a SKU,
 * a file name, a message id) is encoded instead.
 *
 * ## Why this is a test and not a comment
 *
 * A new method written as `` request('GET', `/things/${thingId}`, schema) ``
 * typechecks, lints, builds and passes every suite: the fixtures only ever
 * carry well-formed ids. The package's own
 * `test/api.pathParams.test.ts` proves the check on every method that exists
 * TODAY, from a hand-written table, so it cannot see the method added tomorrow.
 * This reads the source and can.
 *
 * It lives here because that package has no `@types/node` (the precedent is
 * `removed-plugin-contracts.test.js`).
 *
 * ⚠️ The scan keys on `/${` — an interpolation that directly follows a slash.
 * Every path parameter has that shape, and nothing else in the file does. An
 * interpolation that is NOT preceded by a slash (`` `&limit=${…}` ``, an error
 * message) is deliberately out of scope: it is not a path segment.
 */

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(here, '../../..');
const API = 'packages/integrations/mercado-livre/src/api.ts';

/** What may follow `/${` in a path template. */
const PERMITIDAS = [
  // The segment check — every identifier.
  'segmento(',
  // Free text: encoded, never refused.
  'encodeURIComponent(',
  // A module constant, not an input.
  'STOCK_LOCATION_TYPE.',
];

/** Every `/${…` in `source`, as `{ line, text, allowed }`. */
function interpolacoesDeCaminho(source) {
  const found = [];
  for (const [index, text] of source.split('\n').entries()) {
    let at = text.indexOf('/${');
    while (at !== -1) {
      const rest = text.slice(at + 3);
      found.push({
        line: index + 1,
        text: text.trim(),
        allowed: PERMITIDAS.some((prefix) => rest.startsWith(prefix)),
      });
      at = text.indexOf('/${', at + 3);
    }
  }
  return found;
}

describe('Mercado Livre client — path parameters are validated or encoded', () => {
  const found = interpolacoesDeCaminho(readFileSync(resolve(repoRoot, API), 'utf8'));

  it('every interpolation that follows a slash goes through the check or is encoded', () => {
    const bare = found.filter((f) => !f.allowed).map((f) => `${API}:${String(f.line)}: ${f.text}`);
    expect(bare).toEqual([]);
  });

  it('is looking at the real path templates (not vacuous)', () => {
    expect(found.length).toBeGreaterThan(60);
  });

  it('defines the check it relies on', () => {
    const source = readFileSync(resolve(repoRoot, API), 'utf8');
    expect(source).toMatch(
      /^function segmento\(valor: string \| number, nome: string\): string \{$/m,
    );
    expect(source).toContain('const SEGMENTO_DE_CAMINHO = /^[A-Za-z0-9_:-]+$/;');
  });

  it('sees a bare interpolation — the case it exists to catch', () => {
    const [bare] = interpolacoesDeCaminho("request('GET', `/items/${itemId}`, itemSchema)");
    expect(bare).toMatchObject({ allowed: false });
  });

  it('accepts the three allowed forms, and only as the START of the expression', () => {
    const ok = interpolacoesDeCaminho(
      [
        "`/items/${segmento(id, 'itemId')}`",
        '`/messages/${encodeURIComponent(messageId)}`',
        '`/stock/type/${STOCK_LOCATION_TYPE.sellerWarehouse}`',
      ].join('\n'),
    );
    expect(ok.map((f) => f.allowed)).toEqual([true, true, true]);
    // Near-miss: the helper named somewhere inside the expression is not enough.
    const [wrapped] = interpolacoesDeCaminho("`/items/${id ?? segmento(outro, 'itemId')}`");
    expect(wrapped).toMatchObject({ allowed: false });
  });
});
