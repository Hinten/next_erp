import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import { useForm } from 'react-hook-form';
import type { Firestore } from 'firebase/firestore';
import { INTEGRACAO_TIPO, type IntegracaoTipo, type Pedido } from '@delfrance/schemas';
import { MantineTestProvider } from '@/lib/testing/mantine';
import type { PedidoFormState } from '../types';

// The Cliente of a pedido saved without one stays editable past the estado lock,
// but never on a marketplace channel — nor while the channel is unknown.

let integracao: { data: { tipo: IntegracaoTipo; depositoOuterRef: null } } | null | undefined;

vi.mock('@delfrance/data/hooks', () => ({
  useDocSnapshot: (ref: { integracao?: boolean } | null) => ({
    data: ref?.integracao ? integracao : undefined,
    loading: false,
    error: undefined,
  }),
}));
vi.mock('@/lib/data/dereferenceOuterRef', () => ({
  dereferenceOuterRef: (_db: unknown, ref: unknown) => (ref ? { id: 'int-1' } : null),
}));
vi.mock('@/lib/data/integracaoCollection', () => ({
  integracaoCollection: { docRef: () => ({ integracao: true }) },
}));
vi.mock('../VendedorField', () => ({ VendedorField: () => null }));
vi.mock('@/components/pickers/ClientePicker', () => ({
  ClientePicker: ({ disabled }: { disabled?: boolean }) => (
    <span data-testid="cliente">{String(!!disabled)}</span>
  ),
}));
vi.mock('@/components/pickers/OperacaoPicker', () => ({
  OperacaoPicker: ({ disabled }: { disabled?: boolean }) => (
    <span data-testid="operacao">{String(!!disabled)}</span>
  ),
}));
vi.mock('@/components/pickers/IntegracaoPicker', () => ({ IntegracaoPicker: () => null }));
vi.mock('@/components/pickers/ListaDePrecosPicker', () => ({ ListaDePrecosPicker: () => null }));

import { PrincipalTab } from './PrincipalTab';

function Host({
  disabled = true,
  tardio = true,
  integracaoRef = 'documents/integracao/int-1',
}: {
  disabled?: boolean;
  tardio?: boolean;
  integracaoRef?: string | null;
}) {
  const form = useForm<PedidoFormState, unknown, Pedido>({
    defaultValues: {
      ehSaida: true,
      _itensFlat: [],
      integracaoPedidoOuterRef: integracaoRef,
    } as unknown as PedidoFormState,
  });
  return (
    <MantineTestProvider>
      <PrincipalTab
        form={form}
        db={{} as Firestore}
        disabled={disabled}
        podeIncluirClienteTardio={tardio}
      />
    </MantineTestProvider>
  );
}

const canal = (tipo: IntegracaoTipo) => ({ data: { tipo, depositoOuterRef: null } });
const travado = () => screen.getByTestId('cliente').textContent;
const aviso = () => screen.queryByText(/Cliente liberado/);

beforeEach(() => {
  integracao = canal(INTEGRACAO_TIPO.balcao);
});

describe('PrincipalTab — late cliente', () => {
  it('unlocks ONLY the cliente of a locked pedido', () => {
    render(<Host />);
    expect(travado()).toBe('false');
    expect(aviso()).toBeTruthy();
    expect(screen.getByTestId('operacao').textContent).toBe('true');
  });

  it('unlocks a pedido that has no integração', () => {
    render(<Host integracaoRef={null} />);
    expect(travado()).toBe('false');
  });

  it.each([
    ['a marketplace', () => canal(INTEGRACAO_TIPO.mercadoLivre)],
    ['a store channel that imports its orders', () => canal(INTEGRACAO_TIPO.lojaIntegrada)],
    ['a missing integração doc', () => null],
    ['an integração still loading', () => undefined],
  ])('stays locked for %s', (_nome, valor) => {
    integracao = valor();
    render(<Host />);
    expect(travado()).toBe('true');
    expect(aviso()).toBeNull();
  });

  it('stays locked when the form does not allow it', () => {
    render(<Host tardio={false} />);
    expect(travado()).toBe('true');
  });

  it('says nothing on a pedido that is not locked', () => {
    render(<Host disabled={false} />);
    expect(travado()).toBe('false');
    expect(aviso()).toBeNull();
  });
});
