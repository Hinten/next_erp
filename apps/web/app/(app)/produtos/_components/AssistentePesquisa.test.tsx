import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { Activity } from 'react';
import { describe, expect, it, vi } from 'vitest';
import type { ProdutoAssistentePesquisaResponse } from '@delfrance/schemas';
import { AdminClientHttpError } from '@/lib/firebase/callable';
import { MantineTestProvider } from '@/lib/testing/mantine';
import { AssistentePesquisa } from './AssistentePesquisa';

const h = vi.hoisted(() => ({
  pesquisar: vi.fn<(dados: { consulta: string }) => Promise<ProdutoAssistentePesquisaResponse>>(),
}));

vi.mock('@/lib/produtos/assistente/client', () => ({ pesquisarProdutoPublico: h.pesquisar }));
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
  it('⭐ keeps a search across a tab switch and shows its answer, never starting a second one', async () => {
    let concluir: (result: ProdutoAssistentePesquisaResponse) => void = () => {};
    h.pesquisar.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          concluir = resolve;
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
    await waitFor(() => expect(h.pesquisar).toHaveBeenCalledTimes(1));
    expect(h.pesquisar).toHaveBeenCalledWith({ consulta: 'camiseta azul' });
    expect(pesquisar().disabled).toBe(true);

    // A callable cannot be cancelled: the server finishes the search and holds the
    // operator's search slot meanwhile. Hiding the panel (Activity runs the effect
    // cleanups) must therefore NOT free the button for a second search the server
    // would refuse with AI_JA_EM_ANDAMENTO.
    rerender(painel('hidden'));
    rerender(painel('visible'));
    expect(pesquisar().disabled).toBe(true);
    fireEvent.click(pesquisar());
    expect(h.pesquisar).toHaveBeenCalledTimes(1);

    // The answer that arrives while the panel is hidden is there when it returns.
    rerender(painel('hidden'));
    await act(async () => concluir(resposta('Resultado da pesquisa')));
    rerender(painel('visible'));
    expect(screen.getByText('Resultado da pesquisa')).toBeTruthy();
    expect(pesquisar().disabled).toBe(false);
  });

  it('shows the server’s refusal and frees the button for another search', async () => {
    h.pesquisar
      .mockRejectedValueOnce(
        new AdminClientHttpError('A pesquisa não encontrou resultados.', 502, 'X'),
      )
      .mockResolvedValueOnce(resposta('Segunda pesquisa'));
    render(<AssistentePesquisa produtoId={null} />, { wrapper: MantineTestProvider });
    fireEvent.click(screen.getByRole('tab', { name: 'Pesquisa pública' }));
    fireEvent.change(screen.getByRole('textbox', { name: 'Consulta pública' }), {
      target: { value: 'camiseta azul' },
    });
    const pesquisar = () =>
      screen.getByRole<HTMLButtonElement>('button', { name: 'Pesquisar na web' });
    fireEvent.click(pesquisar());
    expect((await screen.findByRole('alert')).textContent).toContain(
      'A pesquisa não encontrou resultados.',
    );
    await waitFor(() => expect(pesquisar().disabled).toBe(false));
    fireEvent.click(pesquisar());
    expect(await screen.findByText('Segunda pesquisa')).toBeTruthy();
    expect(screen.queryByRole('alert')).toBeNull();
  });
});
