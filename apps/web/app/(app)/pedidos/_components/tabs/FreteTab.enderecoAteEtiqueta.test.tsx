import { useState } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import { MantineTestProvider } from '@/lib/testing/mantine';
import { useForm } from 'react-hook-form';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { Firestore } from 'firebase/firestore';
import type { IntegracaoFrete, Pedido } from '@delfrance/schemas';
import {
  ESTADO_FRETE,
  INTEGRACAO_FRETE,
  MODALIDADE_FRETE,
  seedFreteInicial,
} from '@delfrance/schemas';
import type { FreteInicialFormState, PedidoFormState } from '../types';

import { FreteTab } from './FreteTab';

// A pago pedido whose label purchase was refused over the address (pedido 50946,
// Melhor Envio "to.postal_code inválido") must keep its delivery address editable
// past the estado lock until a label exists — and ONLY the address.

interface IntFreteDocFixture {
  readonly id: string;
  readonly data: { readonly tipo: IntegracaoFrete; readonly nome: string };
}

const mockIntFrete: { doc: IntFreteDocFixture | null; loading: boolean } = {
  doc: null,
  loading: false,
};

vi.mock('@/lib/mercado-livre/client', () => ({ useMercadoLivreClient: () => null }));
vi.mock('@/lib/auth/usePermission', () => ({
  usePermission: () => ({ allowed: true, loading: false }),
}));
vi.mock('@/lib/freight/client', () => ({ useFreightClient: () => null }));
vi.mock('./frete/EtiquetaMelhorEnvioPanel', () => ({ EtiquetaMelhorEnvioPanel: () => null }));
vi.mock('./frete/MelhorEnvioFields', () => ({ MelhorEnvioFields: () => null }));
vi.mock('@/components/pickers/ClientePicker', () => ({
  ClientePicker: ({ disabled }: { disabled?: boolean }) => (
    <div data-testid="cliente-recebedor-picker" data-disabled={String(!!disabled)} />
  ),
}));
vi.mock('@/components/pickers/EnderecoPicker', () => ({
  EnderecoPicker: ({ disabled }: { disabled?: boolean }) => (
    <div data-testid="endereco-frete-picker" data-disabled={String(!!disabled)} />
  ),
  useEnderecoFromRef: () => ({ endereco: null }),
}));
vi.mock('./frete/IntegracaoFreteSelect', () => ({
  IntegracaoFreteSelect: ({ disabled }: { disabled?: boolean }) => (
    <div data-testid="integracao-frete-select" data-disabled={String(!!disabled)} />
  ),
}));
vi.mock('@delfrance/data/hooks', () => ({
  useDocSnapshot: (ref: unknown) => ({
    data:
      ref != null && (ref as { id: string }).id === mockIntFrete.doc?.id
        ? mockIntFrete.doc
        : undefined,
    loading: ref != null && mockIntFrete.loading,
    error: undefined,
  }),
}));
vi.mock('@/lib/data/dereferenceOuterRef', () => ({
  dereferenceOuterRef: (_db: unknown, outerRef: unknown) =>
    typeof outerRef === 'string' ? { id: outerRef.split('/').filter(Boolean).pop() } : null,
}));
vi.mock('@/lib/data/intFreteCollection', () => ({
  intFreteCollection: { docRef: (_db: unknown, _parents: unknown, id: string) => ({ id }) },
}));

const db = {} as Firestore;
const DOC_ME: IntFreteDocFixture = {
  id: 'me-1',
  data: { tipo: INTEGRACAO_FRETE.melhorEnvios, nome: 'Melhor Envio de teste' },
};
const DOC_SHOPEE: IntFreteDocFixture = {
  id: 'shopee-1',
  data: { tipo: INTEGRACAO_FRETE.shopee, nome: 'Conta Shopee de teste' },
};
const HINT = 'Endereço de entrega liberado até a compra da etiqueta.';

function freteWith(over: Partial<FreteInicialFormState>): FreteInicialFormState {
  return {
    ...(seedFreteInicial(MODALIDADE_FRETE.fob, true) as unknown as FreteInicialFormState),
    integracaoFreteOuterRef: `documents/int_frete/${DOC_ME.id}`,
    estado: ESTADO_FRETE.despachoAutorizado,
    ...over,
  };
}

function Host({ frete, liberar }: { frete: FreteInicialFormState; liberar: boolean | undefined }) {
  const form = useForm<PedidoFormState, unknown, Pedido>({
    defaultValues: {
      freteInicial: frete,
      ehSaida: true,
      _itensFlat: [],
    } as unknown as PedidoFormState,
  });
  const [queryClient] = useState(
    () => new QueryClient({ defaultOptions: { queries: { retry: false } } }),
  );
  return (
    <MantineTestProvider>
      <QueryClientProvider client={queryClient}>
        {/* `disabled` = the estado lock of a pago pedido. */}
        <FreteTab
          form={form}
          db={db}
          disabled
          pedidoId="ped-1"
          liberarEnderecoAteEtiqueta={liberar}
        />
      </QueryClientProvider>
    </MantineTestProvider>
  );
}

const pickerDisabled = (testId: string) => screen.getByTestId(testId).dataset.disabled;

beforeEach(() => {
  document.body.innerHTML = '';
  mockIntFrete.doc = DOC_ME;
  mockIntFrete.loading = false;
});

describe('FreteTab — delivery address editable until the label is bought', () => {
  it('unlocks ONLY the address picker on a locked pedido with no label', () => {
    render(<Host frete={freteWith({})} liberar />);
    expect(pickerDisabled('endereco-frete-picker')).toBe('false');
    expect(screen.getByText(HINT)).toBeTruthy();
    // The rest of the header keeps the estado lock.
    expect(pickerDisabled('cliente-recebedor-picker')).toBe('true');
    expect(pickerDisabled('integracao-frete-select')).toBe('true');
  });

  it('stays locked once a label is anchored (printLabelId)', () => {
    render(<Host frete={freteWith({ printLabelId: 'me-order-1' })} liberar />);
    expect(pickerDisabled('endereco-frete-picker')).toBe('true');
    expect(screen.queryByText(HINT)).toBeNull();
  });

  it('stays locked once a tracking code exists', () => {
    render(<Host frete={freteWith({ codRastreio: 'AA123BR' })} liberar />);
    expect(pickerDisabled('endereco-frete-picker')).toBe('true');
  });

  it('stays locked from aguardandoPostagem on', () => {
    render(<Host frete={freteWith({ estado: ESTADO_FRETE.aguardandoPostagem })} liberar />);
    expect(pickerDisabled('endereco-frete-picker')).toBe('true');
  });

  it('stays locked for a marketplace-owned block', () => {
    mockIntFrete.doc = DOC_SHOPEE;
    render(
      <Host
        frete={freteWith({ integracaoFreteOuterRef: `documents/int_frete/${DOC_SHOPEE.id}` })}
        liberar
      />,
    );
    expect(pickerDisabled('endereco-frete-picker')).toBe('true');
  });

  it('stays locked while the integração is still resolving', () => {
    mockIntFrete.loading = true;
    render(<Host frete={freteWith({})} liberar />);
    expect(pickerDisabled('endereco-frete-picker')).toBe('true');
  });

  it('stays locked for a caller without write permission', () => {
    render(<Host frete={freteWith({})} liberar={false} />);
    expect(pickerDisabled('endereco-frete-picker')).toBe('true');
    render(<Host frete={freteWith({})} liberar={undefined} />);
    expect(screen.getAllByTestId('endereco-frete-picker')[1]!.dataset.disabled).toBe('true');
  });
});
