import { useEffect, useState } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { Tabs } from '@mantine/core';
import { MantineTestProvider } from '@/lib/testing/mantine';
import { useForm, type UseFormReturn } from 'react-hook-form';
import type { Firestore } from 'firebase/firestore';
import type { ItemDoPedido, Pedido } from '@delfrance/schemas';
import { DevolucaoTab } from './DevolucaoTab';
import type { PedidoFormState } from '../types';

// Regression guard for #473 (parent #227): the pedido Tabs use
// `keepMounted={false}`, so switching away unmounts DevolucaoTab and drops its
// local `rows` state. The tab survives this only because `rows` is seeded from
// the react-hook-form value on mount (`editRowsFromItensDevolvidos(getValues)`)
// and synced back to it — the seed-from-form-on-mount pattern (ref: the frete
// `MelhorEnvioFields` fix, PR #210 / 53cec77). These tests unmount the tab for
// real and assert the returns re-hydrate from the form, so a future edit that
// stops seeding `rows` from the form (reintroducing the state-loss bug class)
// fails in CI instead of shipping silently.

const live = vi.hoisted(() =>
  vi.fn<() => { data: unknown; fromCache: boolean }>(() => ({ data: undefined, fromCache: false })),
);
vi.mock('@delfrance/data/hooks', () => ({
  useDocSnapshot: (ref: unknown) => (ref ? live() : { data: undefined }),
}));
// What the SERVER holds, asked directly when a produto looks missing.
const servidor = vi.hoisted(() => ({ existe: false }));
vi.mock('firebase/firestore', async (importOriginal) => ({
  ...(await importOriginal<typeof import('firebase/firestore')>()),
  waitForPendingWrites: () => Promise.resolve(),
  runTransaction: (_db: unknown, fn: (tx: unknown) => Promise<unknown>) =>
    fn({ get: () => Promise.resolve({ exists: () => servidor.existe }) }),
}));
vi.mock('@/lib/data/produtoCollection', () => ({ produtoCollection: { docRef: () => ({}) } }));
vi.mock('../useEstoqueDisponivel', () => ({ useEstoqueDisponivel: () => 7 }));
vi.mock('@/components/ProdutoThumbnail', () => ({ ProdutoThumbnail: () => <span>Foto</span> }));
vi.mock('../ProdutoVariacaoLabel', () => ({ ProdutoVariacaoLabel: () => <span>Variação</span> }));
vi.mock('@/components/pickers/ProdutoPicker', () => ({
  ProdutoPicker: () => <span>Buscar produto avulso</span>,
}));
vi.mock('./OrigemPedidoPicker', () => ({
  OrigemPedidoPicker: () => null,
}));

function item(overrides: Partial<ItemDoPedido> = {}): ItemDoPedido {
  return {
    produtoUid: 'p1',
    ordem: 1,
    nomeDeVenda: 'Produto Teste',
    sku: 'SKU1',
    precoDeVenda: 10,
    descontoUnitario: 0,
    quantidade: 2,
    custo: 4,
    ...overrides,
  } as ItemDoPedido;
}

let formRef: UseFormReturn<PedidoFormState, unknown, Pedido>;

function Host({
  initialItensDevolvidos = null,
}: {
  initialItensDevolvidos?: PedidoFormState['itensDevolvidos'];
} = {}) {
  const form = useForm<PedidoFormState, unknown, Pedido>({
    defaultValues: { itensDevolvidos: initialItensDevolvidos },
  });
  // Expose the (stable) form to the test in an effect, not during render.
  useEffect(() => {
    formRef = form;
  }, [form]);
  const [tab, setTab] = useState<string | null>('devolucao');
  return (
    <MantineTestProvider>
      <Tabs value={tab} onChange={setTab} keepMounted={false}>
        <Tabs.List>
          <Tabs.Tab value="devolucao">Devolução</Tabs.Tab>
          <Tabs.Tab value="outra">Outra</Tabs.Tab>
        </Tabs.List>
        <Tabs.Panel value="devolucao" pt="md">
          <DevolucaoTab form={form} db={{} as Firestore} pedidoId="ped-1" />
        </Tabs.Panel>
        <Tabs.Panel value="outra" pt="md">
          Outra aba
        </Tabs.Panel>
      </Tabs>
    </MantineTestProvider>
  );
}

function switchTo(value: 'devolucao' | 'outra') {
  act(() => {
    fireEvent.click(screen.getByRole('tab', { name: value === 'outra' ? 'Outra' : 'Devolução' }));
  });
}

describe('DevolucaoTab — state survives a tab switch (#473)', () => {
  it('shows the catalog identity without changing the sale snapshot', () => {
    live.mockReturnValue({ data: { data: { nome: 'Atual', sku: 'Novo' } }, fromCache: false });
    try {
      render(<Host initialItensDevolvidos={{ origin1: { p1: [item()] } }} />);
      expect(screen.getByText('Foto')).toBeTruthy();
      expect(screen.getByText('Variação')).toBeTruthy();
      expect(screen.getByText('7 em estoque')).toBeTruthy();
      expect(screen.getByRole('link', { name: 'SKU: Novo' }).getAttribute('href')).toBe(
        '/produtos/p1/editar',
      );
      expect(screen.getByLabelText('Quantidade devolvida de Atual')).toBeTruthy();
      expect(formRef.getValues('itensDevolvidos')?.origin1?.p1?.[0]).toMatchObject({
        sku: 'SKU1',
        nomeDeVenda: 'Produto Teste',
      });
    } finally {
      live.mockReset();
    }
  });
  it('distinguishes offline misses and a damaged cache from server-confirmed deletions', async () => {
    live.mockReturnValue({ data: null, fromCache: true });
    try {
      render(<Host initialItensDevolvidos={{ origin1: { p1: [item()] } }} />);
      expect(screen.queryByText('Produto removido')).toBeNull();
      switchTo('outra');
      live.mockReturnValue({ data: null, fromCache: false });
      servidor.existe = true;
      switchTo('devolucao');
      await act(async () => {});
      expect(screen.queryByText('Produto removido')).toBeNull();
      switchTo('outra');
      servidor.existe = false;
      switchTo('devolucao');
      await act(async () => {});
      expect(screen.getByText('Produto removido')).toBeTruthy();
      expect(screen.getByText('SKU: SKU1')).toBeTruthy();
      expect(screen.queryByRole('link')).toBeNull();
    } finally {
      live.mockReset();
    }
  });
  it('keeps unlinked origin details and allows a standalone product', () => {
    render(<Host initialItensDevolvidos={{ origin1: { NONE: [item({ produtoUid: null })] } }} />);
    expect(screen.getByText('Não cadastrado')).toBeTruthy();
    expect(screen.getByText('SKU: SKU1')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: /Produto avulso/ }));
    expect(screen.getByText('Buscar produto avulso')).toBeTruthy();
  });
  it('re-hydrates seeded returns after a real unmount/remount', () => {
    render(<Host initialItensDevolvidos={{ origin1: { p1: [item()] } }} />);

    // The seeded return renders (group label + product + subtotal 10 × 2).
    expect(screen.getByText('Pedido origin1')).toBeTruthy();
    expect(screen.getByText('Produto Teste')).toBeTruthy();
    expect(screen.getAllByText(/R\$\s*20,00/).length).toBeGreaterThan(0);

    // Switch away → the panel really unmounts (keepMounted={false}).
    switchTo('outra');
    expect(screen.getByText('Outra aba')).toBeTruthy();
    expect(screen.queryByText('Produto Teste')).toBeNull();

    // Switch back → rows re-seed from the form value, not from an empty init.
    switchTo('devolucao');
    expect(screen.getByText('Produto Teste')).toBeTruthy();
    expect(screen.getAllByText(/R\$\s*20,00/).length).toBeGreaterThan(0);
  });

  it('reflects a form write made while the tab is unmounted', () => {
    render(<Host />);
    // Starts with no returns.
    expect(screen.getByText(/Nenhuma devolução/)).toBeTruthy();

    // Leave the tab (unmount), then write returns straight to the form — as the
    // save/reconcile paths do — while DevolucaoTab is not mounted.
    switchTo('outra');
    act(() => {
      formRef.setValue('itensDevolvidos', {
        origin1: { p1: [item({ nomeDeVenda: 'Produto Recarregado' })] },
      });
    });

    // Coming back seeds `rows` from the current form value.
    switchTo('devolucao');
    expect(screen.getByText('Produto Recarregado')).toBeTruthy();
  });

  // The row's visible cell and its three inputs must name the line the SAME way.
  // `row.nome` is persisted data and is deliberately blank on a line the origin
  // never named, so labelling the inputs from it collapses every such row in the
  // table onto one accessible name and disagrees with what the cell shows.
  it('labels a nameless row from the resolved name, not a shared placeholder', () => {
    render(
      <Host
        initialItensDevolvidos={{
          origin1: {
            p1: [item({ nomeDeVenda: null, sku: 'SKU-A' })],
            p2: [item({ produtoUid: 'p2', nomeDeVenda: null, sku: null })],
          },
        }}
      />,
    );

    // Falls to the sku, then to the raw id — distinct labels, matching the cells.
    expect(screen.getByLabelText('Quantidade devolvida de SKU-A')).toBeTruthy();
    expect(screen.getByLabelText('Quantidade devolvida de p2')).toBeTruthy();
    expect(screen.getByLabelText('Preço de SKU-A')).toBeTruthy();
    expect(screen.getByLabelText('Desconto de p2')).toBeTruthy();
    expect(screen.queryByLabelText(/de item$/)).toBeNull();
  });

  it('persists an in-tab quantity edit across a tab switch', () => {
    render(<Host initialItensDevolvidos={{ origin1: { p1: [item({ quantidade: 2 })] } }} />);
    expect(screen.getAllByText(/R\$\s*20,00/).length).toBeGreaterThan(0);

    // Edit the quantity in the UI (2 → 1): the row subtotal drops to 10 × 1.
    const qtyInput = screen.getByLabelText('Quantidade devolvida de Produto Teste');
    act(() => {
      fireEvent.change(qtyInput, { target: { value: '1' } });
    });
    expect(screen.getAllByText(/R\$\s*10,00/).length).toBeGreaterThan(0);

    // Switch away and back — the edit is held by the form, so it survives.
    switchTo('outra');
    switchTo('devolucao');
    expect(screen.getAllByText(/R\$\s*10,00/).length).toBeGreaterThan(0);
    expect(screen.queryAllByText(/R\$\s*20,00/).length).toBe(0);
  });
});
