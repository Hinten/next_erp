import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import { MantineTestProvider } from '@/lib/testing/mantine';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

const ler = vi.hoisted(() => vi.fn());
vi.mock('@/lib/firebase/client', () => ({ getFirebaseFirestore: () => ({}) }));
vi.mock('@/lib/problemasAnuncio/filtroProdutos', async (original) => ({
  ...(await original<typeof import('@/lib/problemasAnuncio/filtroProdutos')>()),
  lerProblemasAbertos: ler,
}));

import { filtroDeProblemas } from './ProblemasFilter';

const publish = vi.fn();
function montar(value: string | undefined) {
  render(
    <QueryClientProvider
      client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
    >
      <MantineTestProvider>
        {filtroDeProblemas.renderControl({ value, onChange: vi.fn(), publish })}
      </MantineTestProvider>
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  ler.mockReset();
  publish.mockReset();
});
afterEach(cleanup);

describe('filtroDeProblemas', () => {
  it('reads nothing while it is off', () => {
    montar(undefined);
    expect(ler).not.toHaveBeenCalled();
    expect(publish).toHaveBeenLastCalledWith(null);
  });

  it('publishes the products of the chosen channel', async () => {
    ler.mockResolvedValue([
      { produtoId: 'a', canal: 'amazon', efeito: 'erro' },
      { produtoId: 'b', canal: 'shopee', efeito: 'erro' },
    ]);
    montar('erro:shopee');
    await waitFor(() =>
      expect(publish).toHaveBeenLastCalledWith(
        expect.objectContaining({ value: 'erro:shopee', ids: ['b'] }),
      ),
    );
  });

  it('a failed read and a refused value show no product, and say why', async () => {
    ler.mockRejectedValue(new Error('sem permissão'));
    montar('erro');
    expect(await screen.findByText('sem permissão')).toBeTruthy();
    expect(publish).toHaveBeenLastCalledWith({ value: 'erro', ids: [], columns: [] });
    cleanup();

    ler.mockClear();
    montar('antigo');
    expect(screen.getByText(/Filtro de problemas inválido/)).toBeTruthy();
    expect(publish).toHaveBeenLastCalledWith({ value: 'antigo', ids: [], columns: [] });
    expect(ler).not.toHaveBeenCalled();
  });
});
