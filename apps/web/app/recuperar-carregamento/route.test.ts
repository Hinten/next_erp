// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { RECOVERY_PATH, recoveryHref } from '../_recovery/recovery-url';
import { GET, POST } from './route';

const ORIGIN = 'https://erp.example.test';
const RETURN_TO = '/pedidos/123/editar?aba=frete&visao=lista#etiqueta';

function request(path: string, secFetchSite?: string): Request {
  return new Request(new URL(path, ORIGIN), {
    method: 'POST',
    headers: secFetchSite ? { 'Sec-Fetch-Site': secFetchSite } : undefined,
  });
}

describe('load recovery', () => {
  it('asks for confirmation and offers cancellation without clearing anything', async () => {
    const response = GET(new Request(new URL(recoveryHref(RETURN_TO), ORIGIN)));
    const html = await response.text();

    expect(response.headers.get('Clear-Site-Data')).toBeNull();
    expect(response.headers.get('Cache-Control')).toBe('private, no-store');
    expect(html).toContain('method="post"');
    expect(html).toContain(
      'href="/pedidos/123/editar?aba=frete&amp;visao=lista#etiqueta">Cancelar',
    );
    expect(html).not.toContain('<script>');
  });

  it('refreshes browser resources without clearing persistent or session storage', async () => {
    const response = POST(request(recoveryHref(RETURN_TO, 'cache'), 'same-origin'));
    expect(response.headers.get('Clear-Site-Data')).toBe('"cache"');
    const html = await response.text();
    expect(html).not.toContain('sessionStorage');
    expect(html).toContain('window.location.replace');
    expect(html).toContain(
      'id="continuar" href="/pedidos/123/editar?aba=frete&amp;visao=lista#etiqueta"',
    );
  });

  it.each([undefined, 'completo'] as const)(
    'requests cache and storage cleanup for mode %s',
    async (mode) => {
      const response = POST(request(recoveryHref(RETURN_TO, mode), 'same-origin'));

      expect(response.status).toBe(200);
      expect(response.headers.get('Clear-Site-Data')).toBe('"cache", "storage"');
      expect(response.headers.get('Cache-Control')).toBe('private, no-store');
      const html = await response.text();
      expect(html).toContain('sessionStorage.clear()');
      expect(html).toContain(
        'id="continuar" href="/pedidos/123/editar?aba=frete&amp;visao=lista#etiqueta"',
      );
    },
  );

  it.each([undefined, 'none', 'same-site', 'cross-site'])(
    'rejects a POST with Sec-Fetch-Site %s',
    (secFetchSite) => {
      const response = POST(request(recoveryHref(RETURN_TO), secFetchSite));

      expect(response.status).toBe(403);
      expect(response.headers.get('Clear-Site-Data')).toBeNull();
    },
  );

  it.each([
    RECOVERY_PATH,
    recoveryHref('https://other.example.test'),
    recoveryHref('//other.example.test'),
    recoveryHref('/\\other.example.test'),
    recoveryHref('/pedidos/..//other.example.test'),
    recoveryHref(`${RECOVERY_PATH}/`),
  ])('uses the ERP homepage for an unsafe or missing return target (%s)', async (path) => {
    expect(await POST(request(path, 'same-origin')).text()).toContain('id="continuar" href="/"');
  });
});
