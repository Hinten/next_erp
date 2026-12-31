import type { NextConfig } from 'next';

const config: NextConfig = {
  reactStrictMode: true,
  // No client-side React tree here, but Next still wants this for the
  // build pipeline. Workspace packages need transpilation.
  transpilePackages: [
    '@delfrance/ai',
    '@delfrance/auth',
    '@delfrance/data',
    '@delfrance/schemas',
    '@delfrance/integrations-whatsapp-cloud-api',
  ],
};

export default config;
