import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { ProdutoPrecoRow } from '@delfrance/schemas';
import { MantineTestProvider } from '@/lib/testing/mantine';

const { useSnapshotMock, pageMock, applyMock, params } = vi.hoisted(() => ({
  params: { value: '' },
  useSnapshotMock: vi.fn(),
  pageMock: vi.fn(),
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
  loadKitResolucao: async () => ({
    custoByProdutoId: {},
    paiByProdutoId: {},
    dimensoesByProdutoId: {},
  }),
}));
vi.mock('@/lib/produtos/bulkPreco/applyPrecoAlteracoes', () => ({
  applyPrecoAlteracoes: applyMock,
}));

import { RecalcularPrecosScreen } from './RecalcularPrecosScreen';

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
  applyMock.mockResolvedValue([]);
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
