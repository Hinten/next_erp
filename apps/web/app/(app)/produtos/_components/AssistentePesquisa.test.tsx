import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { Activity } from 'react';
import { describe, expect, it, vi } from 'vitest';
import type { ProdutoAssistentePesquisaResponse } from '@delfrance/schemas';
import { MantineTestProvider } from '@/lib/testing/mantine';
import { AssistentePesquisa } from './AssistentePesquisa';

const h = vi.hoisted(() => ({
  call: vi.fn<
    (
      path: string,
      schema: unknown,
      init: RequestInit,
      token: string,
    ) => Promise<ProdutoAssistentePesquisaResponse>
  >(),
}));

vi.mock('@/lib/admin/users', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/admin/users')>()),
  call: h.call,
}));
vi.mock('@/lib/auth', () => ({
  useAuth: () => ({ user: { getIdToken: () => Promise.resolve('id-token') } }),
}));
vi.mock('@/components/collection-select/CollectionSelect', () => ({
  CollectionSelect: () => null,
}));
vi.mock('@/lib/data/produtoCollection', () => ({ produtoCollection: {} }));

function resposta(resposta: string): ProdutoAssistentePesquisaResponse {
  return {
    resposta,
    fontes: [{ titulo: 'Fonte', url: 'https://example.com/produto' }],
    sugestoesHtml: '<a href="https://www.google.com/search?q=produto">Buscar produto</a>',
  };
}

describe('AssistentePesquisa', () => {
  it('allows a new search after switching tabs and ignores the previous response', async () => {
    let concluirAnterior: (result: ProdutoAssistentePesquisaResponse) => void = () => {};
    let concluirAtual: (result: ProdutoAssistentePesquisaResponse) => void = () => {};
    h.call
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            concluirAnterior = resolve;
          }),
      )
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            concluirAtual = resolve;
          }),
      );

    // MantineTestProvider skips the tabs' Activity, so drive its lifecycle directly.
    const painel = (mode: 'visible' | 'hidden') => (
      <Activity mode={mode}>
        <AssistentePesquisa produtoId={null} />
      </Activity>
    );
    const { rerender } = render(painel('visible'), { wrapper: MantineTestProvider });

    const pesquisar = () =>
      screen.getByRole<HTMLButtonElement>('button', { name: 'Pesquisar na web' });
    fireEvent.click(screen.getByRole('tab', { name: 'Pesquisa pública' }));
    fireEvent.change(screen.getByRole('textbox', { name: 'Consulta pública' }), {
      target: { value: 'camiseta azul' },
    });
    fireEvent.click(pesquisar());
    await waitFor(() => expect(h.call).toHaveBeenCalledTimes(1));
    expect(pesquisar().disabled).toBe(true);

    rerender(painel('hidden'));
    expect(h.call.mock.calls[0]?.[2].signal?.aborted).toBe(true);
    rerender(painel('visible'));
    expect(pesquisar().disabled).toBe(false);
    fireEvent.click(pesquisar());
    await waitFor(() => expect(h.call).toHaveBeenCalledTimes(2));

    await act(async () => concluirAnterior(resposta('Resultado cancelado')));
    expect(screen.queryByText('Resultado cancelado')).toBeNull();
    expect(pesquisar().disabled).toBe(true);

    await act(async () => concluirAtual(resposta('Resultado atual')));
    expect(screen.getByText('Resultado atual')).toBeTruthy();
    expect(pesquisar().disabled).toBe(false);
  });
});
