// @vitest-environment node
import { afterEach, describe, expect, it, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import * as governanca from './governanca/page';
import * as politicaPrivacidade from './politica-privacidade/page';
import * as termosDeUso from './termos-de-uso/page';
import nextConfig from '@/next.config';

afterEach(() => {
  vi.unstubAllEnvs();
});

const DOCUMENT_PAGES = [
  { route: '/termos-de-uso', Page: termosDeUso.default },
  { route: '/politica-privacidade', Page: politicaPrivacidade.default },
];

/**
 * `next build` prerenders these pages: whatever `process.env` holds while a page
 * renders is what the static HTML carries. So each test sets the environment,
 * renders, and reads the markup — the build in miniature.
 */
function stubIdentity(nodeEnv: string, values: Record<string, string | undefined>) {
  vi.stubEnv('NODE_ENV', nodeEnv);
  for (const key of ['LEGAL_CONTROLLER_NAME', 'LEGAL_CONTROLLER_CNPJ', 'LEGAL_PRIVACY_EMAIL']) {
    vi.stubEnv(key, values[key]);
  }
}

describe('public legal pages, prerendered at build', () => {
  it.each(DOCUMENT_PAGES)('$route renders the identity in its render environment', ({ Page }) => {
    stubIdentity('production', {
      LEGAL_CONTROLLER_NAME: 'Empresa Exemplo',
      LEGAL_CONTROLLER_CNPJ: '00.000.000/0001-00',
      LEGAL_PRIVACY_EMAIL: 'privacidade@example.com',
    });
    const html = renderToStaticMarkup(<Page />);
    expect(html).toContain('Empresa Exemplo');
    expect(html).toContain('00.000.000/0001-00');
    expect(html).toContain('href="mailto:privacidade@example.com"');
    expect(html).not.toContain('Configuração de desenvolvimento');
  });

  it.each(DOCUMENT_PAGES)(
    '$route omits blank values in production, and the whole block when all are blank',
    ({ Page }) => {
      stubIdentity('production', {
        LEGAL_CONTROLLER_NAME: 'Empresa Exemplo',
        LEGAL_CONTROLLER_CNPJ: ' \t ',
        LEGAL_PRIVACY_EMAIL: undefined,
      });
      const partial = renderToStaticMarkup(<Page />);
      expect(partial).toContain('<dt>Controlador</dt>');
      expect(partial).not.toContain('<dt>CNPJ</dt>');
      expect(partial).not.toContain('<dt>Contato para privacidade</dt>');
      expect(partial).not.toContain('LEGAL_');

      stubIdentity('production', { LEGAL_CONTROLLER_NAME: '', LEGAL_CONTROLLER_CNPJ: ' ' });
      const empty = renderToStaticMarkup(<Page />);
      expect(empty).not.toContain('Responsável e contato');
      expect(empty).not.toContain('LEGAL_');
    },
  );

  it.each(DOCUMENT_PAGES)('$route names each missing variable in development', ({ Page }) => {
    stubIdentity('development', { LEGAL_CONTROLLER_NAME: 'Empresa Exemplo' });
    const html = renderToStaticMarkup(<Page />);
    expect(html).toContain('Empresa Exemplo');
    expect(html).toContain('Configuração de desenvolvimento');
    expect(html).toContain('LEGAL_CONTROLLER_CNPJ');
    expect(html).toContain('LEGAL_PRIVACY_EMAIL');
    expect(html).not.toContain('LEGAL_CONTROLLER_NAME');
  });

  // `dynamic = 'error'` is what keeps them static: a dynamic API (`cookies()`,
  // `headers()`, `connection()`, …) then fails `next build` instead of quietly
  // making the page per-request, which would stop it matching the build-time
  // identity contract above.
  it.each([
    { route: '/governanca', module: governanca },
    { route: '/termos-de-uso', module: termosDeUso },
    { route: '/politica-privacidade', module: politicaPrivacidade },
  ])('$route refuses to become dynamic', ({ module }) => {
    expect(module.dynamic).toBe('error');
  });

  it('keeps each document title under the group template', () => {
    expect(termosDeUso.metadata.title).toBe('Termos de Uso');
    expect(politicaPrivacidade.metadata.title).toBe('Política de Privacidade');
  });

  it('redirects every legacy document path to its canonical public route', async () => {
    expect(await nextConfig.redirects?.()).toEqual([
      { source: '/termosdeuso', destination: '/termos-de-uso', permanent: true },
      { source: '/termo-de-uso', destination: '/termos-de-uso', permanent: true },
      { source: '/politicadeprivacidade', destination: '/politica-privacidade', permanent: true },
    ]);
  });
});
