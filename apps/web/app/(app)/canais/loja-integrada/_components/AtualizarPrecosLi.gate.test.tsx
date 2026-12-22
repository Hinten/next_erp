/**
 * "Atualizar preços na loja" under the REAL caps and the REAL price registry:
 * shown, its note too, for an operator who HAS the permission — through the
 * price-only release (`PRECO_LIBERADO_ANTES_DO_FLIP` in
 * `lib/marketplace/preco/registry.ts`, the owner's decision of 2026-12-21), while
 * the channel's caps row still says `implementado: false`.
 *
 * ⚠️ Red the day the release is removed WITHOUT the step-22 caps flip: the
 * operator's click is the only way a Loja Integrada price reaches the store.
 */
import { expect, it, vi } from 'vitest';
import { render } from '@testing-library/react';
import { INTEGRACAO_TIPO, marketplaceCapsOrNull } from '@delfrance/schemas';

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

it('the caps row still says the channel is not built — the release is what opens it', () => {
  expect(marketplaceCapsOrNull(INTEGRACAO_TIPO.lojaIntegrada)?.implementado).toBe(false);
});

it.each([
  ['the button', <AtualizarPrecosLi key="acao" integracaoId="conta-falsa" />],
  ['the note', <NotaRecalculoPrecosLi key="nota" />],
])('⭐ the price-only release lets %s render', (_caso, elemento) => {
  const { container } = render(
    <MantineTestProvider>
      <div data-testid="lugar">{elemento}</div>
    </MantineTestProvider>,
  );
  expect(container.querySelector('[data-testid="lugar"]')?.childElementCount).toBeGreaterThan(0);
});
