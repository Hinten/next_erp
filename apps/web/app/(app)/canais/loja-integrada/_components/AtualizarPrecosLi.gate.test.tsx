/**
 * "Atualizar preços na loja" under the REAL caps and the REAL price registry:
 * hidden, its note too, for an operator who HAS the permission.
 *
 * ⚠️ Red on purpose the day the channel's caps allow a price push (master plan
 * step 22): delete this file with that flip. `AtualizarPrecosLi.test.tsx` covers
 * the action as it is afterwards.
 */
import { expect, it, vi } from 'vitest';
import { render } from '@testing-library/react';

import { lojaIntegradaClientFalso } from '@/lib/testing/lojaIntegradaClientFalso';
import { MantineTestProvider } from '@/lib/testing/mantine';

vi.mock('@/lib/auth', async (importActual) => ({
  ...(await importActual<typeof import('@/lib/auth')>()),
  usePermission: () => ({ allowed: true, loading: false }),
}));
vi.mock('@/lib/loja-integrada/client', async (importActual) => ({
  ...(await importActual<typeof import('@/lib/loja-integrada/client')>()),
  useBackendLojaIntegrada: () => ({ client: lojaIntegradaClientFalso(), indisponivel: null }),
}));

const { AtualizarPrecosLi, NotaRecalculoPrecosLi } = await import('./AtualizarPrecosLi');

it.each([
  ['the button', <AtualizarPrecosLi key="acao" integracaoId="conta-falsa" />],
  ['the note', <NotaRecalculoPrecosLi key="nota" />],
])('⭐ the caps do not allow a price push yet: %s does not render', (_caso, elemento) => {
  const { container } = render(
    <MantineTestProvider>
      <div data-testid="lugar">{elemento}</div>
    </MantineTestProvider>,
  );
  expect(container.querySelector('[data-testid="lugar"]')?.childElementCount).toBe(0);
});
