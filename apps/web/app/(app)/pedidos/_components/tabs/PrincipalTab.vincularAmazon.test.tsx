/**
 * Where the item row offers "Vincular anúncio Amazon": on an Amazon pedido's
 * line with no produto, whatever the form's lock says. The button itself is
 * stubbed (`VincularItemAmazon.test.tsx` covers it, its permissions included).
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { useForm } from 'react-hook-form';
import type { Firestore } from 'firebase/firestore';
import { INTEGRACAO_TIPO, type IntegracaoTipo, type Pedido } from '@delfrance/schemas';
import { MantineTestProvider } from '@/lib/testing/mantine';
import type { FlatItem, PedidoFormState } from '../types';

const h = vi.hoisted(() => ({ tipo: undefined as IntegracaoTipo | undefined }));

// Each ref says which collection it is of, so the one snapshot stub can answer
// the integração and leave everything else unloaded.
vi.mock('@/lib/data/integracaoCollection', () => ({
  integracaoCollection: { docRef: () => ({ integracao: true }) },
}));
vi.mock('@/lib/data/produtoCollection', () => ({ produtoCollection: { docRef: () => ({}) } }));
vi.mock('@/lib/data/listaDePrecosCollection', () => ({
  listaDePrecosCollection: { docRef: () => ({}) },
}));
vi.mock('@/lib/data/dereferenceOuterRef', () => ({
  dereferenceOuterRef: (_db: unknown, ref: unknown) => (ref ? { id: 'ref-falsa' } : null),
}));
vi.mock('@delfrance/data/hooks', () => ({
  useDocSnapshot: (ref: { integracao?: boolean } | null) => ({
    data:
      ref?.integracao && h.tipo !== undefined ? { id: 'int-1', data: { tipo: h.tipo } } : undefined,
    loading: false,
    error: undefined,
  }),
}));
vi.mock('../useEstoqueDisponivel', () => ({ useEstoqueDisponivel: () => null }));
vi.mock('@/components/ProdutoThumbnail', () => ({ ProdutoThumbnail: () => null }));
vi.mock('../ProdutoVariacaoLabel', () => ({ ProdutoVariacaoLabel: () => null }));
vi.mock('../VendedorField', () => ({ VendedorField: () => null }));
vi.mock('@/components/pickers/ClientePicker', () => ({ ClientePicker: () => null }));
vi.mock('@/components/pickers/OperacaoPicker', () => ({ OperacaoPicker: () => null }));
vi.mock('@/components/pickers/IntegracaoPicker', () => ({ IntegracaoPicker: () => null }));
vi.mock('@/components/pickers/ListaDePrecosPicker', () => ({ ListaDePrecosPicker: () => null }));
vi.mock('@/components/pickers/ProdutoPicker', () => ({ ProdutoPicker: () => null }));
vi.mock('../VincularItemAmazon', () => ({
  VincularItemAmazon: (p: { pedidoId: string; orderItemId: string; sku: string }) => (
    <div data-testid="vincular-amazon">
      {JSON.stringify({ pedidoId: p.pedidoId, orderItemId: p.orderItemId, sku: p.sku })}
    </div>
  ),
}));

// Import AFTER the mocks are registered.
import { PrincipalTab } from './PrincipalTab';

const LINHA = {
  _rowId: 'row-1',
  produtoUid: null,
  ordem: 1,
  mktplaceId: '123',
  sku: ' Sku-1 ',
  gtin: null,
  nomeDeVenda: 'Item sem produto',
  precoDeVenda: 10,
  descontoUnitario: 0,
  quantidade: 1,
} as FlatItem;

interface Cenario {
  readonly item?: Partial<FlatItem>;
  readonly pedidoId?: string;
  readonly disabled?: boolean;
}

function Host({ item, pedidoId, disabled }: Cenario) {
  const form = useForm<PedidoFormState, unknown, Pedido>({
    defaultValues: {
      ehSaida: true,
      _itensFlat: [{ ...LINHA, ...item }],
      observacoesInternas: null,
      vendedorPedidoOuterRef: null,
      clientePedidoOuterRef: null,
      operacaoPedidoOuterRef: null,
      integracaoPedidoOuterRef: 'documents/integracao/int-1',
      listaDePrecosOuterRef: null,
    },
  });
  return (
    <MantineTestProvider>
      <PrincipalTab form={form} db={{} as Firestore} pedidoId={pedidoId} disabled={disabled} />
    </MantineTestProvider>
  );
}

function montar(tipo: IntegracaoTipo | undefined, cenario: Cenario = {}) {
  h.tipo = tipo;
  return render(<Host pedidoId="ped-1" {...cenario} />);
}

const botoes = () => screen.queryAllByTestId('vincular-amazon').map((el) => el.textContent);

beforeEach(() => {
  h.tipo = undefined;
});

describe('PrincipalTab — "Vincular anúncio Amazon" on the item row', () => {
  it.each([false, true])(
    '⭐ shown for an unbound Amazon line, its SKU untouched (form disabled: %s)',
    (disabled) => {
      montar(INTEGRACAO_TIPO.amazon, { disabled });
      expect(botoes()).toEqual([
        JSON.stringify({ pedidoId: 'ped-1', orderItemId: '123', sku: ' Sku-1 ' }),
      ]);
    },
  );

  it.each([
    ['a Shopee pedido', INTEGRACAO_TIPO.shopee, {}],
    ['a Mercado Livre pedido', INTEGRACAO_TIPO.mercadoLivre, {}],
    ['an integração still loading', undefined, {}],
    ['a line with no SKU', INTEGRACAO_TIPO.amazon, { item: { sku: null } }],
    ['a line with no mktplaceId', INTEGRACAO_TIPO.amazon, { item: { mktplaceId: null } }],
    ['an unsaved pedido', INTEGRACAO_TIPO.amazon, { pedidoId: undefined }],
  ] satisfies [string, IntegracaoTipo | undefined, Cenario][])(
    'near miss: hidden for %s',
    (_nome, tipo, cenario) => {
      montar(tipo, cenario);
      // The same unbound row, without the button.
      expect(screen.getByText('Não cadastrado')).toBeTruthy();
      expect(botoes()).toEqual([]);
    },
  );

  it('near miss: hidden for a line that already has its produto', () => {
    montar(INTEGRACAO_TIPO.amazon, { item: { produtoUid: 'prod-1' } });
    expect(screen.getByText('Item sem produto')).toBeTruthy();
    expect(botoes()).toEqual([]);
  });

  it('goes away while the line is marked for deletion', () => {
    montar(INTEGRACAO_TIPO.amazon);
    fireEvent.click(screen.getByRole('button', { name: 'Remover item' }));
    expect(botoes()).toEqual([]);
    fireEvent.click(screen.getByRole('button', { name: 'Desfazer remoção' }));
    expect(botoes()).toHaveLength(1);
  });
});
