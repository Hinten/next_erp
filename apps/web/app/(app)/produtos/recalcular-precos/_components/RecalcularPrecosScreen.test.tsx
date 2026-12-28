import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { ProdutoPrecoRow } from '@delfrance/schemas';
import { MantineTestProvider } from '@/lib/testing/mantine';

const { useSnapshotMock, pageMock, kitMock, applyMock, params } = vi.hoisted(() => ({
  params: { value: '' },
  useSnapshotMock: vi.fn(),
  pageMock: vi.fn(),
  kitMock: vi.fn(),
  applyMock: vi.fn(),
}));

vi.mock('next/navigation', () => ({ useSearchParams: () => new URLSearchParams(params.value) }));
vi.mock('@/lib/firebase/client', () => ({ getFirebaseFirestore: () => ({}) }));
vi.mock('@/lib/data/listaDePrecosCollection', () => ({
  listaDePrecosCollection: { ref: () => ({}) },
}));
vi.mock('@delfrance/data', () => ({
  buildQuery: () => ({}),
  whereEqual: () => ({}),
  orderByField: () => ({}),
  limit: () => ({}),
}));
vi.mock('@delfrance/data/hooks', () => ({ useSnapshot: useSnapshotMock }));
vi.mock('@/lib/nfe/saveBlob', () => ({ saveBlob: vi.fn() }));
vi.mock('@/lib/produtos/bulkPreco/loadCatalogo', () => ({
  countParentProdutos: async () => 2,
  pageParentProdutos: pageMock,
  loadKitResolucao: kitMock,
}));
vi.mock('@/lib/produtos/bulkPreco/applyPrecoAlteracoes', () => ({
  applyPrecoAlteracoes: applyMock,
}));

import { RecalcularPrecosScreen } from './RecalcularPrecosScreen';

const SEM_KITS = { custoByProdutoId: {}, paiByProdutoId: {}, dimensoesByProdutoId: {} };

/** `C` × 1: the calculated price is the custo itself. */
const formula = {
  limiar: 9999,
  formula: 'C',
  taxaFixa: 0,
  custoFixo: 0,
  margemDeLucro: 0,
  comissaoMarketplace: 0,
  imposto: 0,
  frete: 0,
  marketing: 0,
};
const lista = (id: string, nome: string) => ({
  id,
  path: `listaDePrecos/${id}`,
  data: { nome, ativo: true, formulasCalculoPreco: [formula], formulasPorCategoria: null },
});
const VAREJO = lista('varejo', 'Varejo');
const ATACADO = lista('atacado', 'Atacado');

function produto(id: string, precos: ProdutoPrecoRow['precos']): ProdutoPrecoRow {
  return {
    id,
    sku: id,
    nome: id,
    custo: 25,
    precos,
    categoriaId: null,
    pesoBrutoKg: null,
    pesoLiquidoKg: null,
    ehKit: false,
    componentesKit: null,
  };
}

function comListas(listas: Array<typeof VAREJO>, fromCache = false) {
  useSnapshotMock.mockReturnValue({ data: listas, loading: false, fromCache });
}

const tela = (
  <MantineTestProvider>
    <RecalcularPrecosScreen />
  </MantineTestProvider>
);

const campo = (name: string) => screen.getByRole('combobox', { name }) as HTMLInputElement;
const ALVO = 'Lista de preços';
const PISO = 'Tabela de piso (opcional)';

function escolher(name: string, option: string) {
  fireEvent.click(campo(name));
  fireEvent.click(screen.getByRole('option', { name: option }));
}

beforeEach(() => {
  vi.clearAllMocks();
  params.value = '';
  comListas([VAREJO, ATACADO]);
  pageMock.mockImplementation(async function* () {
    yield [produto('comPiso', { atacado: { valor: 30 } }), produto('semPiso', null)];
  });
  kitMock.mockResolvedValue(SEM_KITS);
  applyMock.mockResolvedValue([]);
});

describe('RecalcularPrecosScreen — progress of the calculation', () => {
  /** Two products, one of them a kit, and a component read the test finishes. */
  function comLeituraDeKitPendente() {
    pageMock.mockImplementation(async function* () {
      yield [produto('simples', null), { ...produto('kit', null), ehKit: true }];
    });
    let terminar!: () => void;
    kitMock.mockReturnValue(
      new Promise((resolve) => {
        terminar = () => resolve(SEM_KITS);
      }),
    );
    return () => terminar();
  }

  it('says it is reading the kit components once the products are loaded', async () => {
    const terminar = comLeituraDeKitPendente();
    render(tela);
    escolher(ALVO, 'Varejo');
    fireEvent.click(screen.getByRole('button', { name: 'Calcular' }));

    await waitFor(() =>
      expect(screen.getByRole('status').textContent).toMatch(/Lendo os componentes de 1 kit\(s\)/),
    );
    expect(screen.queryByText(/produto\(s\) carregado\(s\)/)).toBeNull();

    terminar();
    await screen.findByRole('button', { name: 'Aplicar' });
    expect(screen.queryByRole('status')).toBeNull();
  });

  it('cancels at once while the kit components are being read', async () => {
    const terminar = comLeituraDeKitPendente();
    render(tela);
    escolher(ALVO, 'Varejo');
    fireEvent.click(screen.getByRole('button', { name: 'Calcular' }));
    await screen.findByText(/Lendo os componentes/);

    fireEvent.click(screen.getByRole('button', { name: 'Cancelar' }));
    await screen.findByRole('button', { name: 'Calcular' });

    // The late answer must not bring the results of the cancelled run back.
    terminar();
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(screen.queryByRole('button', { name: 'Aplicar' })).toBeNull();
  });

  it('does not mention kits when the catalogue has none', async () => {
    let terminar!: () => void;
    kitMock.mockReturnValue(
      new Promise((resolve) => {
        terminar = () => resolve(SEM_KITS);
      }),
    );
    render(tela);
    escolher(ALVO, 'Varejo');
    fireEvent.click(screen.getByRole('button', { name: 'Calcular' }));
    await waitFor(() => expect(kitMock).toHaveBeenCalled());
    expect(screen.getByRole('status').textContent).toBe('2 / 2 produto(s) carregado(s)…');
    terminar();
    await screen.findByRole('button', { name: 'Aplicar' });
  });
});

describe('RecalcularPrecosScreen — the apply step stops moving', () => {
  const AVISO = 'A aplicação parou de avançar';
  type Progresso = { done: number; total: number; sucesso: number; erro: number };

  afterEach(() => {
    vi.useRealTimers();
  });

  /** Starts an apply that never moves by itself; the test drives its progress. */
  async function aplicarPendente() {
    let terminar!: () => void;
    applyMock.mockReturnValue(
      new Promise((resolve) => {
        terminar = () => resolve([]);
      }),
    );
    render(tela);
    escolher(ALVO, 'Varejo');
    fireEvent.click(screen.getByRole('button', { name: 'Calcular' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Aplicar' }));
    const confirmar = await screen.findByRole('button', { name: 'Confirmar' });
    // Only now: the steps above wait on real timers.
    vi.useFakeTimers();
    fireEvent.click(confirmar);
    expect(applyMock).toHaveBeenCalledTimes(1);
    const { onProgress } = applyMock.mock.calls[0]![1] as { onProgress: (p: Progresso) => void };
    return {
      avancar: (done: number) => act(() => onProgress({ done, total: 2, sucesso: done, erro: 0 })),
      terminar: () => act(async () => terminar()),
    };
  }
  const passar = (ms: number) =>
    act(() => {
      vi.advanceTimersByTime(ms);
    });

  it('warns after 30 seconds without progress, and stops once it moves again', async () => {
    const { avancar, terminar } = await aplicarPendente();
    passar(29_999);
    expect(screen.queryByText(AVISO)).toBeNull();
    passar(1);
    expect(screen.queryByText(AVISO)).not.toBeNull();

    avancar(1);
    expect(screen.queryByText(AVISO)).toBeNull();
    // Stuck again, on a later product: it warns again.
    passar(30_000);
    expect(screen.queryByText(AVISO)).not.toBeNull();

    await terminar();
    expect(screen.queryByText('Recálculo concluído')).not.toBeNull();
    expect(screen.queryByText(AVISO)).toBeNull();
  });

  it('does not warn while the apply keeps moving', async () => {
    const { avancar } = await aplicarPendente();
    passar(20_000);
    avancar(1);
    passar(20_000);
    expect(screen.queryByText(AVISO)).toBeNull();
    avancar(2);
    passar(20_000);
    expect(screen.queryByText(AVISO)).toBeNull();
  });
});

describe('RecalcularPrecosScreen — floor table', () => {
  it('does not offer the target table as its own floor', () => {
    render(tela);
    escolher(ALVO, 'Varejo');
    fireEvent.click(campo(PISO));
    expect(screen.queryByRole('option', { name: 'Atacado' })).not.toBeNull();
    expect(screen.queryByRole('option', { name: 'Varejo' })).toBeNull();
  });

  it('clears the floor when the target changes to that same table', () => {
    render(tela);
    escolher(ALVO, 'Varejo');
    escolher(PISO, 'Atacado');
    expect(campo(PISO).value).toBe('Atacado');
    escolher(ALVO, 'Atacado');
    expect(campo(PISO).value).toBe('');
  });

  it('clears a floor picked before the deep link preselects that same table', () => {
    params.value = 'listaId=varejo';
    comListas([VAREJO, ATACADO], true); // cached snapshot: no preselect yet
    const { rerender } = render(tela);
    escolher(PISO, 'Varejo');

    comListas([VAREJO, ATACADO]);
    rerender(
      <MantineTestProvider>
        <RecalcularPrecosScreen />
      </MantineTestProvider>,
    );
    expect(campo(ALVO).value).toBe('Varejo');
    // Moving the target away must not bring the old floor back.
    escolher(ALVO, 'Atacado');
    expect(campo(PISO).value).toBe('');
  });

  it('blocks Calcular while the chosen floor table is no longer active', () => {
    const { rerender } = render(tela);
    escolher(ALVO, 'Varejo');
    escolher(PISO, 'Atacado');
    const calcular = () => screen.getByRole('button', { name: 'Calcular' }) as HTMLButtonElement;
    expect(calcular().disabled).toBe(false);

    comListas([VAREJO]);
    rerender(
      <MantineTestProvider>
        <RecalcularPrecosScreen />
      </MantineTestProvider>,
    );
    expect(calcular().disabled).toBe(true);
    expect(screen.queryByText(/não está mais ativa/)).not.toBeNull();
  });

  it('applies the floored prices and hands the floor table to the write step', async () => {
    render(tela);
    escolher(ALVO, 'Varejo');
    escolher(PISO, 'Atacado');
    fireEvent.click(screen.getByRole('button', { name: 'Calcular' }));

    await screen.findByText('1 ajustado(s) pelo piso');
    expect(screen.queryByText('1 sem preço no piso')).not.toBeNull();

    fireEvent.click(screen.getByRole('button', { name: 'Aplicar' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Confirmar' }));

    await waitFor(() => expect(applyMock).toHaveBeenCalledTimes(1));
    expect(applyMock.mock.calls[0]![1]).toMatchObject({
      targetListaId: 'varejo',
      pisoListaId: 'atacado',
      rows: [
        { produtoId: 'comPiso', novoValor: 30, precoCalculado: 25 },
        { produtoId: 'semPiso', novoValor: 25, precoCalculado: 25 },
      ],
    });
    await screen.findByText('Recálculo concluído');
  });

  it('applies the calculated prices when no floor table is chosen', async () => {
    render(tela);
    escolher(ALVO, 'Varejo');
    fireEvent.click(screen.getByRole('button', { name: 'Calcular' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Aplicar' }));
    expect(screen.queryByText(/pelo piso/)).toBeNull();
    fireEvent.click(await screen.findByRole('button', { name: 'Confirmar' }));

    await waitFor(() => expect(applyMock).toHaveBeenCalledTimes(1));
    const args = applyMock.mock.calls[0]![1] as {
      pisoListaId: string | null;
      rows: Array<{ novoValor: number }>;
    };
    expect(args.pisoListaId).toBeNull();
    expect(args.rows.map((r) => r.novoValor)).toEqual([25, 25]);
    await screen.findByText('Recálculo concluído');
  });
});
