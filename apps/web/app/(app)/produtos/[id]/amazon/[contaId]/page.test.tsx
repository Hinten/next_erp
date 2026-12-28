import { afterEach, describe, expect, it, vi } from 'vitest';
import { Suspense } from 'react';
import { act, cleanup, render, screen } from '@testing-library/react';

import { MantineTestProvider } from '@/lib/testing/mantine';
import FamiliaAmazonPage from './page';

/**
 * `/produtos/[id]/amazon/[contaId]`: the route hands both params to the family view, inside a
 * Suspense boundary. The view has its own suite, so it is a stub here.
 */

const h = vi.hoisted(() => ({ params: { id: 'raiz', contaId: 'conta-1' }, suspender: false }));

vi.mock('next/navigation', () => ({ useParams: () => h.params }));
// Shows the ids it was MOUNTED with, and suspends forever on demand.
vi.mock('../../../_components/amazon/familia/FamiliaAmazonView', async () => {
  const { use, useState } = await import('react');
  const nunca = new Promise<never>(() => undefined);
  const Suspende = () => use(nunca);
  return {
    FamiliaAmazonView: function Vista({ id, contaId }: { id: string; contaId: string }) {
      const [montada] = useState(`${id}|${contaId}`);
      return h.suspender ? <Suspende /> : <div data-testid="vista">{montada}</div>;
    },
  };
});

const pagina = () => (
  <MantineTestProvider>
    <FamiliaAmazonPage />
  </MantineTestProvider>
);

afterEach(() => {
  cleanup();
  h.params = { id: 'raiz', contaId: 'conta-1' };
  h.suspender = false;
});

describe('FamiliaAmazonPage', () => {
  it('hands the id and the conta id to the view, and starts it afresh on a param change', () => {
    const { rerender } = render(pagina());
    expect(screen.getByTestId('vista').textContent).toBe('raiz|conta-1');
    h.params = { id: 'f1', contaId: 'conta-2' };
    rerender(pagina());
    expect(screen.getByTestId('vista').textContent).toBe('f1|conta-2');
  });

  it("NEAR-MISS: while the view suspends, the page's own empty fallback renders and nothing throws", async () => {
    h.suspender = true;
    // An outer boundary shows only if the page had none of its own.
    await act(async () => {
      render(
        <MantineTestProvider>
          <Suspense fallback={<p>fora da página</p>}>
            <FamiliaAmazonPage />
          </Suspense>
        </MantineTestProvider>,
      );
      await Promise.resolve();
    });
    expect(screen.queryByTestId('vista')).toBeNull();
    expect(screen.queryByText('fora da página')).toBeNull();
  });
});
