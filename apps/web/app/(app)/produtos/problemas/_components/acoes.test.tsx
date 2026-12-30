import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, renderHook, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import {
  CANAL_PROBLEMA_ANUNCIO,
  EFEITO_PROBLEMA_ANUNCIO,
  SITUACAO_PROBLEMA_ANUNCIO,
  assinaturaDoProblema,
  problemaAnuncioSchema,
  type ProblemaAnuncio,
} from '@delfrance/schemas';
import type { SnapshotRow } from '@delfrance/data/hooks';
import { MantineTestProvider } from '@/lib/testing/mantine';

const h = vi.hoisted(() => ({
  comandar: vi.fn(),
  ml: vi.fn(),
  shopee: vi.fn(),
  notificar: vi.fn(),
  permitido: true,
}));
vi.mock('@mantine/notifications', () => ({ notifications: { show: h.notificar } }));
vi.mock('@/lib/auth', () => ({ usePermission: () => ({ allowed: h.permitido, loading: false }) }));
vi.mock('@/lib/problemasAnuncio/client', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  comandarProblemasAnuncio: h.comandar,
}));
vi.mock('@/lib/mercado-livre/client', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  useMercadoLivreClient: () => ({ reverificarAnuncio: h.ml }),
}));
vi.mock('@/lib/shopee/client', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  useShopeeClient: () => ({ reverificarAnuncio: h.shopee }),
}));
import { AdminClientNetworkError } from '@/lib/firebase/callable';
import { ShopeeClientNetworkError } from '@/lib/shopee/client';
import { CHAVE_PRODUTOS_COM_PROBLEMA } from '@/lib/problemasAnuncio/filtroProdutos';
import { CHAVE_CONTAGEM_PROBLEMAS } from '@/lib/problemasAnuncio/useContagemProblemas';
import { CelulaMotivo } from './celulas';
import { useIgnorarProblemas } from './useIgnorarProblemas';
import { useReverificarProblemas } from './useReverificarProblemas';

function linha(id: string, extra: Partial<ProblemaAnuncio> = {}): SnapshotRow<ProblemaAnuncio> {
  return {
    id,
    path: `problemasAnuncio/${id}`,
    data: problemaAnuncioSchema.parse({
      canal: CANAL_PROBLEMA_ANUNCIO.mercadoLivre,
      contaId: 'conta-1',
      anuncioId: `MLB-${id}`,
      produtoId: `prod-${id}`,
      linkDocId: `link-${id}`,
      efeito: EFEITO_PROBLEMA_ANUNCIO.parado,
      codigos: ['foto'],
      situacao: SITUACAO_PROBLEMA_ANUNCIO.aberto,
      detectadoEm: 1,
      atualizadoEm: 1,
      ...extra,
    }),
  };
}

afterEach(() => {
  h.permitido = true;
  vi.resetAllMocks();
});

describe('Ignorar', () => {
  const linhas = [linha('a'), linha('b')];
  let concluido = false;

  function Tela() {
    const { ignorar, element } = useIgnorarProblemas();
    return (
      <>
        <button
          onClick={() => {
            concluido = false;
            void Promise.resolve(ignorar.run(linhas)).then(() => (concluido = true));
          }}
        >
          abrir
        </button>
        {element}
      </>
    );
  }

  function abrir(client = new QueryClient()) {
    render(
      <QueryClientProvider client={client}>
        <MantineTestProvider>
          <Tela />
        </MantineTestProvider>
      </QueryClientProvider>,
    );
    fireEvent.click(screen.getByText('abrir'));
  }

  it('asks for a reason and sends the problem ON SCREEN with every row', async () => {
    h.comandar.mockResolvedValue({
      resultados: linhas.map(({ id }) => ({ id, resultado: 'aplicado' })),
    });
    abrir();
    const botao = screen.getByRole('button', { name: 'Ignorar' });
    expect(botao).toHaveProperty('disabled', true);
    fireEvent.change(screen.getByLabelText(/Motivo/), { target: { value: ' fora de linha ' } });
    fireEvent.click(botao);
    await waitFor(() => expect(concluido).toBe(true));
    expect(h.comandar).toHaveBeenCalledExactlyOnceWith({
      acao: 'ignorar',
      motivo: 'fora de linha',
      itens: linhas.map(({ id, data }) => ({ id, assinatura: assinaturaDoProblema(data) })),
    });
  });

  it('refreshes the menu count and the products filter', async () => {
    h.comandar.mockResolvedValue({ resultados: [] });
    const client = new QueryClient();
    const chaves = [CHAVE_CONTAGEM_PROBLEMAS, [...CHAVE_PRODUTOS_COM_PROBLEMA, 'principais']];
    for (const chave of [...chaves, ['outra']]) client.setQueryData(chave, 1);
    abrir(client);
    fireEvent.change(screen.getByLabelText(/Motivo/), { target: { value: 'fora de linha' } });
    fireEvent.click(screen.getByRole('button', { name: 'Ignorar' }));
    await waitFor(() => expect(concluido).toBe(true));
    const vencida = (chave: readonly unknown[]) => client.getQueryState(chave)?.isInvalidated;
    expect(chaves.map(vencida)).toEqual([true, true]);
    expect(vencida(['outra'])).toBe(false);
  });

  it('keeps the dialog and the typed reason when the call fails', async () => {
    h.comandar.mockRejectedValue(new AdminClientNetworkError('sem resposta'));
    abrir();
    fireEvent.change(screen.getByLabelText(/Motivo/), { target: { value: 'fora de linha' } });
    fireEvent.click(screen.getByRole('button', { name: 'Ignorar' }));
    await waitFor(() =>
      expect(h.notificar).toHaveBeenCalledWith(expect.objectContaining({ color: 'red' })),
    );
    expect(screen.getByLabelText(/Motivo/)).toHaveProperty('value', 'fora de linha');
    expect(concluido).toBe(false);
  });
});

describe('Reverificar', () => {
  const acao = () => renderHook(() => useReverificarProblemas()).result.current;

  it('is absent without the permission both routes require', () => {
    h.permitido = false;
    expect(acao()).toBeNull();
  });

  it('refuses a row with no route to ask, and says why', () => {
    const motivo = (l: SnapshotRow<ProblemaAnuncio>) => acao()?.rowIneligibleReason?.(l);
    expect(motivo(linha('a'))).toBeNull();
    expect(motivo(linha('a', { canal: CANAL_PROBLEMA_ANUNCIO.amazon }))).toMatch(/Amazon/);
    expect(motivo(linha('a', { linkDocId: null }))).toMatch(/vínculo/);
  });

  it("asks each row's own channel, and one failure does not stop the next", async () => {
    h.shopee.mockRejectedValue(new ShopeeClientNetworkError('fora do ar'));
    h.ml.mockResolvedValue({});
    const reverificar = acao();
    await act(async () => {
      await reverificar?.run([linha('s', { canal: CANAL_PROBLEMA_ANUNCIO.shopee }), linha('m')]);
    });
    const alvo = (id: string) => ({
      integracaoId: 'conta-1',
      produtoId: `prod-${id}`,
      linkDocId: `link-${id}`,
    });
    expect(h.shopee).toHaveBeenCalledExactlyOnceWith(alvo('s'));
    expect(h.ml).toHaveBeenCalledExactlyOnceWith(alvo('m'));
    expect(h.notificar.mock.calls.map(([n]) => (n as { color: string }).color)).toEqual([
      'green',
      'red',
    ]);
  });
});

describe('CelulaMotivo', () => {
  it('says when nobody has read the reason, and offers a re-check only where one can help', () => {
    const { rerender } = render(<CelulaMotivo dados={linha('a', { motivoLido: false }).data} />, {
      wrapper: MantineTestProvider,
    });
    expect(screen.getByText(/Motivo não lido.*Reverificar/)).toBeTruthy();
    rerender(
      <CelulaMotivo
        dados={linha('a', { motivoLido: false, efeito: EFEITO_PROBLEMA_ANUNCIO.removido }).data}
      />,
    );
    expect(screen.getByText('Motivo não lido.')).toBeTruthy();
  });
});
