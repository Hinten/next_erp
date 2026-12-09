/**
 * Which channel's caps "Atualizar preços na loja" asks: Loja Integrada's, for the
 * button and for its note. The other two suites answer the same for every channel
 * (one always yes, one the real table, where Amazon says no today as well), so
 * neither can see a gate that asks about another one.
 */
import { afterEach, expect, it, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import { INTEGRACAO_TIPO, type IntegracaoTipo } from '@delfrance/schemas';

import { lojaIntegradaClientFalso } from '@/lib/testing/lojaIntegradaClientFalso';
import { MantineTestProvider } from '@/lib/testing/mantine';

const h = vi.hoisted(() => ({ suporta: (_tipo: number): boolean => false }));

vi.mock('@/lib/auth', async (importActual) => ({
  ...(await importActual<typeof import('@/lib/auth')>()),
  usePermission: () => ({ allowed: true, loading: false }),
}));
vi.mock('@/lib/loja-integrada/client', async (importActual) => ({
  ...(await importActual<typeof import('@/lib/loja-integrada/client')>()),
  useBackendLojaIntegrada: () => ({ client: lojaIntegradaClientFalso(), indisponivel: null }),
}));
vi.mock('@/lib/marketplace/preco/registry', async (importActual) => ({
  ...(await importActual<typeof import('@/lib/marketplace/preco/registry')>()),
  suportePrecoDoCanal: (tipo: IntegracaoTipo) =>
    h.suporta(tipo) ? { suportado: true } : { suportado: false, motivo: 'canal-nao-implementado' },
}));

const { AtualizarPrecosLi, NotaRecalculoPrecosLi } = await import('./AtualizarPrecosLi');

afterEach(cleanup);

it.each([
  ['Loja Integrada alone', true],
  ['every channel BUT Loja Integrada', false],
] as const)('the caps clear %s: the button and the note render ⇔ %s', (_caso, aparece) => {
  h.suporta = (tipo) => (tipo === INTEGRACAO_TIPO.lojaIntegrada) === aparece;
  render(
    <MantineTestProvider>
      <AtualizarPrecosLi integracaoId="conta-falsa" />
      <NotaRecalculoPrecosLi />
    </MantineTestProvider>,
  );
  expect(screen.queryByRole('button') !== null).toBe(aparece);
  expect(screen.queryByText(/^Ao recalcular preços, /) !== null).toBe(aparece);
});
