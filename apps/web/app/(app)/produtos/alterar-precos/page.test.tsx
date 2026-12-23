import type { ReactNode } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { ProdutoPrecoRow } from '@delfrance/schemas';
import { MantineTestProvider } from '@/lib/testing/mantine';

const { useSnapshotMock, applyMock } = vi.hoisted(() => ({
  useSnapshotMock: vi.fn(),
  applyMock: vi.fn(),
}));

vi.mock('@/lib/auth', () => ({
  RequirePerm: ({ children }: { children: ReactNode }) => children,
}));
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
vi.mock('@/lib/produtos/bulkPreco/applyPrecoAlteracoes', () => ({
  applyPrecoAlteracoes: applyMock,
}));
// jsdom has no layout, so the real virtualizer measures 0 rows.
vi.mock('@/components/virtual-rows/useVirtualRows', () => ({
  useVirtualRows: (count: number) => ({
    rows: Array.from({ length: count }, (_, index) => ({ index, start: index * 48, size: 48 })),
    totalSize: count * 48,
  }),
}));
vi.mock('./_components/ProdutoPickerModal', () => ({
  ProdutoPickerModal: ({ onInclude }: { onInclude: (rows: ProdutoPrecoRow[]) => void }) => (
    <button type="button" onClick={() => onInclude(PRODUTOS)}>
      incluir
    </button>
  ),
}));

import AlterarPrecosPage from './page';

/** With custo 10, the default "Cálculo Detalhado" rule gives 132. */
function produto(id: string, precos: ProdutoPrecoRow['precos']): ProdutoPrecoRow {
  return {
    id,
    sku: id,
    nome: id,
    custo: 10,
    precos,
    categoriaId: null,
    pesoBrutoKg: null,
    pesoLiquidoKg: null,
    ehKit: false,
    componentesKit: null,
  };
}
const PRODUTOS = [produto('comPiso', { atacado: { valor: 150 } }), produto('semPiso', null)];

const lista = (id: string, nome: string) => ({
  id,
  path: `listaDePrecos/${id}`,
  data: { nome, ativo: true },
});

const campo = (name: string) => screen.getByRole('combobox', { name }) as HTMLInputElement;
const ALVO = 'Lista de preços';
const PISO = 'Tabela de piso (opcional)';

function escolher(name: string, option: string) {
  fireEvent.click(campo(name));
  fireEvent.click(screen.getByRole('option', { name: option }));
}

beforeEach(() => {
  vi.clearAllMocks();
  useSnapshotMock.mockReturnValue({
    data: [lista('varejo', 'Varejo'), lista('atacado', 'Atacado')],
    loading: false,
    fromCache: false,
  });
  applyMock.mockResolvedValue([]);
  render(
    <MantineTestProvider>
      <AlterarPrecosPage />
    </MantineTestProvider>,
  );
  escolher(ALVO, 'Varejo');
});

describe('AlterarPrecosPage — floor table', () => {
  it('does not offer the target as its own floor, and clears a floor that becomes the target', () => {
    fireEvent.click(campo(PISO));
    expect(screen.queryByRole('option', { name: 'Varejo' })).toBeNull();
    fireEvent.click(screen.getByRole('option', { name: 'Atacado' }));
    expect(campo(PISO).value).toBe('Atacado');
    escolher(ALVO, 'Atacado');
    expect(campo(PISO).value).toBe('');
  });

  it('marks the raised price and hands the floor table to the write step', async () => {
    escolher(PISO, 'Atacado');
    fireEvent.click(screen.getByRole('button', { name: 'incluir' }));
    // One badge: only `comPiso` has a price in the floor table.
    expect(await screen.findAllByText('piso')).toHaveLength(1);

    fireEvent.click(screen.getByRole('button', { name: 'Aplicar' }));
    const dialog = await screen.findByRole('dialog', { name: 'Aplicar alteração de preços' });
    expect(dialog.textContent).toContain('Com piso na tabela Atacado: 1 produto(s) ajustado(s).');
    const botoes = screen.getAllByRole('button', { name: 'Aplicar' });
    fireEvent.click(botoes.find((b) => dialog.contains(b))!);

    await waitFor(() => expect(applyMock).toHaveBeenCalledTimes(1));
    expect(applyMock.mock.calls[0]![1]).toMatchObject({
      targetListaId: 'varejo',
      pisoListaId: 'atacado',
      rows: [
        { produtoId: 'comPiso', novoValor: 150, precoCalculado: 132 },
        { produtoId: 'semPiso', novoValor: 132, precoCalculado: 132 },
      ],
    });
    await screen.findByText('Alteração de preços concluída');
  });

  it('explains a row the floor pushed above the maximum', async () => {
    escolher(PISO, 'Atacado');
    fireEvent.click(screen.getByRole('button', { name: 'incluir' }));
    fireEvent.change(screen.getByLabelText('Valor Máximo'), { target: { value: '140' } });
    await screen.findByText('Fora dos limites (piso acima do máximo)');
    expect(screen.queryByText('piso')).toBeNull();
  });
});
