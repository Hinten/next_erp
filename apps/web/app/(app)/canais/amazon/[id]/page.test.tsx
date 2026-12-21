import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, within } from '@testing-library/react';

import { MantineTestProvider } from '@/lib/testing/mantine';
import ContaAmazonPage from './page';

/**
 * `/canais/amazon/[id]`: which sections the page mounts, in which order, and for
 * which conta. Each section has its own suite, so all of them are stubs here.
 * The price run is NOT one of them any more — it moved to the action rail of the
 * conta list — and the pointer that replaced it is asserted here.
 */

const h = vi.hoisted(() => ({ id: '', podeEscrever: true }));

const { secao } = vi.hoisted(() => ({
  secao: (nome: string) => (p: { integracaoId?: string; recordId?: string }) => (
    <div data-testid="secao">{`${nome}:${p.integracaoId ?? p.recordId ?? ''}`}</div>
  ),
}));

vi.mock('next/navigation', () => ({
  useParams: () => ({ id: h.id }),
  useRouter: () => ({ replace: vi.fn() }),
}));
vi.mock('@/lib/auth', () => ({
  useAuth: () => ({ user: { uid: 'u1' } }),
  usePermission: () => ({ allowed: h.podeEscrever }),
}));
vi.mock('@/lib/firebase/client', () => ({ getFirebaseFirestore: () => ({}) }));
vi.mock('@delfrance/ui', async (importActual) => ({
  ...(await importActual<typeof import('@delfrance/ui')>()),
  ObjectView: secao('form'),
}));
vi.mock('../../_components/RecalcularPrecosCanalAction', () => ({
  RecalcularPrecosCanalAction: () => null,
}));
vi.mock('../_components/ContaAmazonPanel', () => ({ ContaAmazonPanel: secao('conexao') }));
// Shows the conta it was MOUNTED for: unless the page remounts it, a SKU searched
// on one conta would be linked on the next.
vi.mock('../_components/VinculoSkuAmazon', async () => {
  const { useState } = await import('react');
  return {
    VinculoSkuAmazon: function Vinculo({ integracaoId }: { integracaoId: string }) {
      const [conta] = useState(integracaoId);
      return <div data-testid="secao">{`vinculo:${conta}`}</div>;
    },
  };
});

const secoes = () => screen.getAllByTestId('secao').map((s) => s.textContent);

beforeEach(() => {
  h.id = 'conta-1';
  h.podeEscrever = true;
});

const pagina = () => (
  <MantineTestProvider>
    <ContaAmazonPage />
  </MantineTestProvider>
);

describe('ContaAmazonPage', () => {
  it('⭐ mounts the connection, the SKU link and the form, for the conta of the route', () => {
    const { rerender } = render(pagina());
    expect(secoes()).toEqual(['conexao:conta-1', 'vinculo:conta-1', 'form:conta-1']);

    // Next reuses the page across a param change: every section follows it.
    h.id = 'conta-2';
    rerender(pagina());
    expect(secoes()).toEqual(['conexao:conta-2', 'vinculo:conta-2', 'form:conta-2']);
  });

  it('⭐ points to the conta list for the price update, where the price avisos send the operator', () => {
    render(pagina());
    // Not the run's region: the pointer reads and polls nothing.
    expect(screen.queryByRole('region', { name: /Atualização de preços na Amazon/ })).toBeNull();
    const texto = screen.getByText(/fica na lista de contas: selecione esta conta/);
    const cartao = texto.closest('.mantine-Card-root');
    expect(cartao).not.toBeNull();
    expect(
      within(cartao as HTMLElement).getByText('Atualização de preços na Amazon'),
    ).toBeDefined();
    expect(
      within(cartao as HTMLElement)
        .getByRole('link', { name: 'Ir para a lista de contas' })
        .getAttribute('href'),
    ).toBe('/canais/amazon');
  });

  it('⚠️ NEAR MISS — without the integrações write bit there is no pointer', () => {
    h.podeEscrever = false;
    render(pagina());
    expect(screen.queryByText(/fica na lista de contas/)).toBeNull();
    expect(screen.queryByRole('link', { name: 'Ir para a lista de contas' })).toBeNull();
  });
});
