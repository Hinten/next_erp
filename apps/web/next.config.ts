import type { NextConfig } from 'next';

/** The one route that sends its own policy — see {@link RESPONSE_HEADER_RULES}. */
const RECOVERY_ROUTE = '/recuperar-carregamento';

/** Headers that say nothing a route's own policy could disagree with. */
const TRANSPORT_HEADERS = [
  { key: 'X-Frame-Options', value: 'DENY' },
  { key: 'X-Content-Type-Options', value: 'nosniff' },
  { key: 'Strict-Transport-Security', value: 'max-age=31536000; includeSubDomains' },
];

/**
 * Response headers for every response of this app — pages, static assets and
 * the public legal pages alike.
 *
 * The policy is deliberately narrow: it says who may frame the app (nobody),
 * where a `<base>` may point and a form may post (this origin), and that no
 * plugin content loads. It carries NO `script-src`/`style-src`/`connect-src`,
 * so it changes nothing about what the app itself loads or calls.
 *
 * ⚠️ Two rules, not one, because a header declared here REPLACES the same header
 * set by a route handler — it does not combine with it (measured on Next 16:
 * with a single `/:path*` rule the recovery page answered with this policy and
 * lost its own). `app/recuperar-carregamento/route.ts` sends a stricter policy,
 * with script hashes, and `Referrer-Policy: no-referrer`; so that route is left
 * out of the first rule and gets only the headers it does not set itself.
 *
 * `Strict-Transport-Security` is ignored by browsers over plain http, so local
 * development and the e2e lanes (both http) are unaffected.
 */
const RESPONSE_HEADER_RULES = [
  {
    // Everything except the recovery route (and nothing below it).
    source: `/((?!${RECOVERY_ROUTE.slice(1)}(?:/|$)).*)`,
    headers: [
      {
        key: 'Content-Security-Policy',
        value: "frame-ancestors 'none'; base-uri 'self'; object-src 'none'; form-action 'self'",
      },
      { key: 'Referrer-Policy', value: 'strict-origin-when-cross-origin' },
      ...TRANSPORT_HEADERS,
    ],
  },
  { source: RECOVERY_ROUTE, headers: TRANSPORT_HEADERS },
];

const config: NextConfig = {
  reactStrictMode: true,
  // Type-check `<Link href>` / `router.push` against the real route tree.
  typedRoutes: true,
  // Emit client source maps only when the e2e CI workflows ask for them
  // (E2E_SOURCEMAPS=true), so Playwright traces of the production build show
  // readable app-side stack traces. Real App Hosting deploys leave it unset.
  productionBrowserSourceMaps: process.env.E2E_SOURCEMAPS === 'true',
  // apps/web is client-first; transpile workspace packages.
  transpilePackages: [
    '@delfrance/auth',
    '@delfrance/core',
    '@delfrance/data',
    '@delfrance/schemas',
    '@delfrance/ui',
  ],
  experimental: {
    // Mantine v9 + Next 16: tree-shake @mantine/* on the bits we do render
    // server-side (root layout shell only).
    optimizePackageImports: ['@mantine/core', '@mantine/hooks', '@mantine/dates'],
  },
  // Legacy public paths of the legal documents, kept from the retired
  // apps/legal (#2264) — the pages are now web's `app/(legal)/` group.
  redirects() {
    return Promise.resolve([
      { source: '/termosdeuso', destination: '/termos-de-uso', permanent: true },
      { source: '/termo-de-uso', destination: '/termos-de-uso', permanent: true },
      { source: '/politicadeprivacidade', destination: '/politica-privacidade', permanent: true },
    ]);
  },
  headers: () => Promise.resolve(RESPONSE_HEADER_RULES),
};

export default config;
