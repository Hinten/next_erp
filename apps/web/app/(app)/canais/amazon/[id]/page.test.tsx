import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';

import { MantineTestProvider } from '@/lib/testing/mantine';
import ContaAmazonPage from './page';

/**
 * `/canais/amazon/[id]`: which sections the page mounts, in which order, and for
 * which conta. Each section has its own suite, so all of them are stubs here.
 */

const h = vi.hoisted(() => ({ id: '' }));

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
  usePermission: () => ({ allowed: true }),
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
vi.mock('../_components/AtualizacaoPrecosAmazon', () => ({
  AtualizacaoPrecosAmazon: secao('precos'),
}));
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
});

describe('ContaAmazonPage', () => {
  it('⭐ mounts the SKU link between the price run and the form, for the conta of the route', () => {
    const pagina = () => (
      <MantineTestProvider>
        <ContaAmazonPage />
      </MantineTestProvider>
    );
    const { rerender } = render(pagina());
    expect(secoes()).toEqual([
      'conexao:conta-1',
      'precos:conta-1',
      'vinculo:conta-1',
      'form:conta-1',
    ]);

    // Next reuses the page across a param change: every section follows it.
    h.id = 'conta-2';
    rerender(pagina());
    expect(secoes()).toEqual([
      'conexao:conta-2',
      'precos:conta-2',
      'vinculo:conta-2',
      'form:conta-2',
    ]);
  });
});
