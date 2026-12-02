import { describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import type { ReactNode } from 'react';
import { ESTADO_ENVI_NFE_MSG } from '@delfrance/schemas';
import { MantineTestProvider } from '@/lib/testing/mantine';

/** The rows the mocked history renders — one per estado. */
const LINHAS = [
  { id: 'a', estado: ESTADO_ENVI_NFE_MSG.concluido, cStat: '135' },
  { id: 'b', estado: ESTADO_ENVI_NFE_MSG.aguardandoVinculo, cStat: '136' },
  { id: 'c', estado: ESTADO_ENVI_NFE_MSG.aguardandoEnvio, cStat: null },
  { id: 'd', estado: ESTADO_ENVI_NFE_MSG.aguardandoEnvio, cStat: '573' },
  { id: 'e', estado: ESTADO_ENVI_NFE_MSG.error, cStat: '240' },
];

// Render each row's badge through the screen's own `renderBadge`.
vi.mock('@/components/EventRoundtripHistory', () => ({
  EventRoundtripHistory: ({ renderBadge }: { renderBadge: (m: unknown) => ReactNode }) => (
    <div>
      {LINHAS.map((m) => (
        <div key={m.id} data-testid={`linha-${m.id}`}>
          {renderBadge(m)}
        </div>
      ))}
    </div>
  ),
}));
vi.mock('@/lib/firebase/client', () => ({ getFirebaseFirestore: () => ({}) }));
vi.mock('@/lib/data/cartaCorrecaoCollection', () => ({
  cartaCorrecaoCollection: { ref: () => ({}) },
}));
vi.mock('@/lib/nfe/client', () => ({ useNFeClient: () => null }));

import { CartaCorrecaoHistory } from './CartaCorrecaoHistory';

describe('CartaCorrecaoHistory — badges', () => {
  it('a reservation in flight (#1676) reads "em envio", never "erro" — with its 573 when being verified', () => {
    render(
      <MantineTestProvider>
        <CartaCorrecaoHistory pedidoId="PED-1" nfeId="s1" />
      </MantineTestProvider>,
    );
    expect(screen.getByTestId('linha-a').textContent).toBe('registrada 135');
    expect(screen.getByTestId('linha-b').textContent).toBe('aguardando vínculo 136');
    expect(screen.getByTestId('linha-c').textContent).toBe('em envio');
    expect(screen.getByTestId('linha-d').textContent).toBe('em envio 573');
    expect(screen.getByTestId('linha-e').textContent).toBe('erro 240');
  });
});
