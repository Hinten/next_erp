// @vitest-environment node
import { describe, expect, it } from 'vitest';
import nextConfig from '@/next.config';

/**
 * `next.config.ts` is the only place these headers are declared, and nothing
 * else fails when one of them goes missing: the app renders the same with or
 * without them. This reads the config the way Next does.
 */
async function headerRules() {
  return (await nextConfig.headers?.()) ?? [];
}

/**
 * Which rules a path gets. Next compiles `source` with path-to-regexp; the two
 * sources used here are a literal path and a plain regular-expression group, so
 * the same answer can be computed directly — and is checked against the served
 * responses by hand whenever a source changes (see the PR that added this).
 */
function matches(source: string, path: string): boolean {
  if (!source.includes('(')) return source === path;
  return new RegExp(`^${source}$`).test(path);
}

async function headersFor(path: string): Promise<Record<string, string>> {
  const sent: Record<string, string> = {};
  for (const rule of await headerRules()) {
    if (!matches(rule.source, path)) continue;
    for (const { key, value } of rule.headers) sent[key] = value;
  }
  return sent;
}

const APP_WIDE = {
  'Content-Security-Policy':
    "frame-ancestors 'none'; base-uri 'self'; object-src 'none'; form-action 'self'",
  'X-Frame-Options': 'DENY',
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'strict-origin-when-cross-origin',
  'Strict-Transport-Security': 'max-age=31536000; includeSubDomains',
};

describe('response headers declared in next.config.ts', () => {
  it.each([
    '/',
    '/login',
    '/inicio',
    '/pedidos/abc123',
    '/termos-de-uso',
    '/politica-privacidade',
    '/governanca',
    '/_next/static/chunks/main.js',
    '/favicon.ico',
  ])('sends the five headers, with their exact values, on %s', async (path) => {
    expect(await headersFor(path)).toEqual(APP_WIDE);
  });

  // A header declared here REPLACES the one a route handler sets. The recovery
  // route sends a stricter policy of its own (script hashes, `no-referrer`), so
  // it must receive neither of those two from this file.
  it('leaves the recovery route its own policy and referrer policy', async () => {
    const sent = await headersFor('/recuperar-carregamento');
    expect(sent).toEqual({
      'X-Frame-Options': 'DENY',
      'X-Content-Type-Options': 'nosniff',
      'Strict-Transport-Security': 'max-age=31536000; includeSubDomains',
    });
  });

  // The near-miss: only that exact route is left out. A path that merely starts
  // with its name is an ordinary path and gets everything.
  it.each(['/recuperar-carregamento-x', '/recuperar', '/x/recuperar-carregamento'])(
    'still sends all five on %s',
    async (path) => {
      expect(await headersFor(path)).toEqual(APP_WIDE);
    },
  );

  // The other near-miss: this policy must stay out of what the app loads and
  // calls. A fetch or script directive here would be enforced on every screen
  // at once, against a client that talks to Firebase and eight channel backends.
  it('declares no directive that governs scripts, styles or connections', async () => {
    const csp = (await headersFor('/inicio'))['Content-Security-Policy'] ?? '';
    const directives = csp.split(';').map((d) => d.trim().split(/\s+/)[0]);
    expect(directives).toEqual(['frame-ancestors', 'base-uri', 'object-src', 'form-action']);
  });
});
