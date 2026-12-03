import type { NextConfig } from 'next';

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
};

export default config;
