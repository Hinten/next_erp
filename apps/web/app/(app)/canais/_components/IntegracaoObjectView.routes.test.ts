// @vitest-environment node

import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const canais = fileURLToPath(new URL('../', import.meta.url));
const rotas = readdirSync(canais, { withFileTypes: true })
  .filter((entry) => entry.isDirectory())
  .flatMap(({ name }) => [join(name, 'novo', 'page.tsx'), join(name, '[id]', 'page.tsx')])
  .filter((rota) => existsSync(join(canais, rota)));

describe('channel account routes', () => {
  it.each(rotas)('%s uses the shared intermediary validation', (rota) => {
    const pagina = readFileSync(join(canais, rota), 'utf8');
    if (rota.startsWith('tiktok')) {
      expect(pagina).toContain('<TikTokAccountForm');
      const formulario = readFileSync(
        join(canais, 'tiktok/_components/TikTokAccountForm.tsx'),
        'utf8',
      );
      expect(formulario).toContain('<IntegracaoObjectView');
      return;
    }
    expect(pagina).toContain('<IntegracaoObjectView');
  });
});
