import { useEffect, useState } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { useForm, type UseFormReturn } from 'react-hook-form';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { Firestore } from 'firebase/firestore';
import {
  INTEGRACAO_FRETE,
  MODALIDADE_FRETE,
  seedFreteInicial,
  type Pedido,
} from '@delfrance/schemas';
import { MantineTestProvider } from '@/lib/testing/mantine';
import type { FreteInicialFormState, PedidoFormState } from '../types';
import type { CepCotado } from './frete/cepCotado';
import { FreteTab } from './FreteTab';

// Changing the delivery address after a quote keeps the service and the price
// and warns — also after the tab was unmounted by a switch.

const CEPS: Record<string, string> = { a: '01310100', b: '20040002' };
const enderecoRef = (id: string) => `documents/clientes/c1/enderecos/${id}`;

vi.mock('@/lib/mercado-livre/client', () => ({ useMercadoLivreClient: () => null }));
vi.mock('@/lib/auth/usePermission', () => ({
  usePermission: () => ({ allowed: true, loading: false }),
}));
vi.mock('./frete/MelhorEnvioFields', () => ({ MelhorEnvioFields: () => null }));
vi.mock('@/components/pickers/ClientePicker', () => ({ ClientePicker: () => null }));
vi.mock('./frete/IntegracaoFreteSelect', () => ({ IntegracaoFreteSelect: () => null }));
vi.mock('@/components/pickers/EnderecoPicker', () => ({
  EnderecoPicker: ({
    onChange,
    permitirSemCliente,
  }: {
    onChange: (ref: string | null) => void;
    permitirSemCliente?: boolean;
  }) => (
    <div data-testid="picker" data-sem-cliente={String(permitirSemCliente)}>
      <button type="button" onClick={() => onChange(enderecoRef('a'))}>
        Endereço A
      </button>
      <button type="button" onClick={() => onChange(enderecoRef('b'))}>
        Endereço B
      </button>
    </div>
  ),
  useEnderecoFromRef: (_db: unknown, ref: string | null) => ({
    endereco: ref ? { cep: CEPS[ref.split('/').pop()!] } : null,
  }),
}));
vi.mock('@delfrance/data/hooks', () => ({
  useDocSnapshot: (ref: unknown) => ({
    data: ref ? { id: 'me', data: { tipo: INTEGRACAO_FRETE.melhorEnvios, nome: 'ME' } } : undefined,
    loading: false,
    error: undefined,
  }),
}));
vi.mock('@/lib/data/dereferenceOuterRef', () => ({
  dereferenceOuterRef: (_db: unknown, ref: unknown) =>
    typeof ref === 'string' ? { id: ref.split('/').pop() } : null,
}));
vi.mock('@/lib/data/intFreteCollection', () => ({
  intFreteCollection: { docRef: (_db: unknown, _p: unknown, id: string) => ({ id }) },
}));

let formRef: UseFormReturn<PedidoFormState, unknown, Pedido>;

function Host({ disabled, opcao = '1' }: { disabled?: boolean; opcao?: string | null }) {
  const form = useForm<PedidoFormState, unknown, Pedido>({
    defaultValues: {
      ehSaida: true,
      _itensFlat: [],
      freteInicial: {
        ...(seedFreteInicial(MODALIDADE_FRETE.fob, true) as unknown as FreteInicialFormState),
        integracaoFreteOuterRef: 'documents/int_frete/me',
        enderecoFreteOuterReference: enderecoRef('a'),
        externalOptionId: opcao,
        externalOptionSelectionDate: opcao ? 100 : null,
        valorCobrado: 22.5,
      },
    } as unknown as PedidoFormState,
  });
  useEffect(() => {
    formRef = form;
  }, [form]);
  const [cepCotado, setCepCotado] = useState<CepCotado | null>(null);
  const [montada, setMontada] = useState(true);
  const [queryClient] = useState(() => new QueryClient());
  return (
    <MantineTestProvider>
      <QueryClientProvider client={queryClient}>
        <button type="button" onClick={() => setMontada((m) => !m)}>
          Trocar aba
        </button>
        {montada && (
          <FreteTab
            form={form}
            db={{} as Firestore}
            disabled={disabled}
            liberarEnderecoAteEtiqueta
            cepCotado={cepCotado}
            onCepCotadoChange={setCepCotado}
          />
        )}
      </QueryClientProvider>
    </MantineTestProvider>
  );
}

const alerta = () => screen.queryByText('CEP alterado depois da cotação');
const clicar = (nome: string) => fireEvent.click(screen.getByRole('button', { name: nome }));

beforeEach(() => {
  document.body.innerHTML = '';
});

describe('FreteTab — CEP changed after the quote', () => {
  it('lets the delivery address exist without a cliente', () => {
    render(<Host />);
    expect(screen.getByTestId('picker').dataset.semCliente).toBe('true');
  });

  it('warns, keeps the option and the price, and survives a tab switch', () => {
    render(<Host />);
    expect(alerta()).toBeNull();
    clicar('Endereço B');
    expect(alerta()).toBeTruthy();
    expect(screen.getByText(/mudou de 01310-100 para 20040-002/)).toBeTruthy();
    expect(screen.getByText(/Calcule o frete novamente/)).toBeTruthy();
    expect(formRef.getValues('freteInicial.externalOptionId')).toBe('1');
    expect(formRef.getValues('freteInicial.valorCobrado')).toBe(22.5);

    clicar('Trocar aba');
    expect(alerta()).toBeNull();
    clicar('Trocar aba');
    expect(alerta()).toBeTruthy();
  });

  it('clears on the original address and on a new quote', () => {
    render(<Host />);
    clicar('Endereço B');
    clicar('Endereço A');
    expect(alerta()).toBeNull();
    clicar('Endereço B');
    expect(alerta()).toBeTruthy();
    act(() => formRef.setValue('freteInicial.externalOptionSelectionDate', 200));
    expect(alerta()).toBeNull();
  });

  it('does not ask for a new quote where the freight fields are locked', () => {
    render(<Host disabled />);
    clicar('Endereço B');
    expect(screen.getByText(/Confira o serviço e o custo ao comprar a etiqueta/)).toBeTruthy();
    expect(screen.queryByText(/Calcule o frete novamente/)).toBeNull();
  });

  it('stays silent when nothing was quoted', () => {
    render(<Host opcao={null} />);
    clicar('Endereço B');
    expect(alerta()).toBeNull();
  });
});
