import { useState } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { useForm } from 'react-hook-form';
import type { Firestore } from 'firebase/firestore';
import {
  FreightNotFoundError,
  type CalculateOption,
} from '@delfrance/integrations-freight-br/http-client';
import {
  INTEGRACAO_FRETE,
  MODALIDADE_FRETE,
  seedFreteInicial,
  type IntFrete,
  type Pedido,
} from '@delfrance/schemas';
import { MantineTestProvider } from '@/lib/testing/mantine';
import type { FreteInicialFormState, PedidoFormState } from '../../types';

/**
 * The "Opção de frete" select of a pedido on a Melhor Envio account. A Loja Integrada pedido
 * routed by its conta's Mapeamento do Frete stores the CUSTOMER'S store method in
 * `externalOptionData` and the linked Melhor Envio service id in `externalOptionId`: the select
 * must name that service (read from the account's service list), never seed the store method as
 * a quote — which showed an empty select — while a real stored quote behaves as before.
 */

const h = vi.hoisted(() => ({ servicos: vi.fn(), calculate: vi.fn() }));

vi.mock('@/lib/freight/client', () => ({
  useFreightClient: () => ({ servicos: h.servicos, calculate: h.calculate }),
}));
// The volumes are `VolumesEditor.test.tsx`'s; here only the quote select.
vi.mock('./VolumesEditor', () => ({ VolumesEditor: () => null }));

const { MelhorEnvioFields } = await import('./MelhorEnvioFields');

const db = {} as Firestore;
const INTEGRACAO = {
  tipo: INTEGRACAO_FRETE.melhorEnvios,
  nome: 'Conta ME Teste',
  enderecoDeOrigem: null,
} as unknown as IntFrete;

/** A Loja Integrada `forma_envio` as the importer stores it. Neutral values only. */
const FORMA_LI = { id: 1001, code: 'Servico-7', nome: 'Gateway Teste', tipo: 'Servico Teste' };

const LISTA = {
  servicos: [
    { id: 1, name: 'Servico Um', company: { id: 9, name: 'Transportadora Teste' } },
    { id: 7, name: 'Servico Sete', company: { id: 9, name: 'Transportadora Teste' } },
  ],
};

function frete(over: Partial<FreteInicialFormState>): FreteInicialFormState {
  return {
    ...(seedFreteInicial(MODALIDADE_FRETE.cif, true) as unknown as FreteInicialFormState),
    ...over,
  };
}

function Host({ inicial, disabled }: { inicial: FreteInicialFormState; disabled?: boolean }) {
  const form = useForm<PedidoFormState, unknown, Pedido>({
    defaultValues: { freteInicial: inicial, _itensFlat: [] } as unknown as PedidoFormState,
  });
  const [qc] = useState(() => new QueryClient({ defaultOptions: { queries: { retry: false } } }));
  return (
    <MantineTestProvider>
      <QueryClientProvider client={qc}>
        <MelhorEnvioFields
          form={form}
          db={db}
          disabled={disabled}
          integracao={INTEGRACAO}
          cepDestino={null}
          intFreteId="me-conta"
        />
      </QueryClientProvider>
    </MantineTestProvider>
  );
}

const selectOpcao = () =>
  screen.queryAllByLabelText('Opção de frete')[0] as HTMLInputElement | undefined;
const dica = () => screen.queryByText(/Serviço vinculado à forma de envio da Loja Integrada/);

beforeEach(() => {
  document.body.innerHTML = '';
  h.servicos.mockReset();
  h.calculate.mockReset();
});

describe('MelhorEnvioFields — the stored freight option', () => {
  it('⭐ a Loja Integrada pedido: names the LINKED service from the account’s list', async () => {
    h.servicos.mockResolvedValue(LISTA);
    render(
      <Host inicial={frete({ externalOptionId: '7', externalOptionData: FORMA_LI })} disabled />,
    );

    await waitFor(() => expect(selectOpcao()?.value).toBe('Transportadora Teste — Servico Sete'));
    expect(h.servicos).toHaveBeenCalledWith('me-conta');
    expect(dica()).not.toBeNull();
  });

  it('⚠️ the store method is never offered as a quote — the linked service is the only option', async () => {
    h.servicos.mockResolvedValue(LISTA);
    render(<Host inicial={frete({ externalOptionId: '7', externalOptionData: FORMA_LI })} />);

    await waitFor(() => expect(selectOpcao()?.value).toBe('Transportadora Teste — Servico Sete'));
    fireEvent.click(selectOpcao()!);
    const opcoes = await screen.findAllByRole('option');
    expect(opcoes.map((o) => o.textContent)).toEqual(['Transportadora Teste — Servico Sete']);
  });

  it('the list cannot be read (404) ⇒ the bare service id, never an empty select', async () => {
    h.servicos.mockRejectedValue(new FreightNotFoundError('Not Found', null));
    render(
      <Host inicial={frete({ externalOptionId: '7', externalOptionData: FORMA_LI })} disabled />,
    );

    await waitFor(() => expect(h.servicos).toHaveBeenCalled());
    expect(selectOpcao()?.value).toBe('Serviço Melhor Envio 7');
  });

  it('⚠️ NEAR-MISS: a stored Melhor Envio QUOTE is its own option ⇒ no service read, no hint', async () => {
    const cotacao = {
      id: 7,
      name: 'Servico Sete',
      price: '18.83',
      delivery_time: 5,
      company: { id: 9, name: 'Transportadora Teste' },
    } as unknown as CalculateOption;
    render(
      <Host
        inicial={frete({
          externalOptionId: '7',
          externalOptionData: cotacao as unknown as Record<string, unknown>,
        })}
      />,
    );

    await waitFor(() => expect(selectOpcao()?.value).toMatch(/^Transportadora Teste Servico Sete/));
    expect(h.servicos).not.toHaveBeenCalled();
    expect(dica()).toBeNull();
  });

  it('⭐ a DUPLICATE keeps the service without its quote ⇒ named from the list, never offered as "R$ ?"', async () => {
    // What `buildDuplicarPedidoSeed` leaves of a quote. Seeded as one, picking it
    // would write R$ 0 over the freight charge the copy kept.
    h.servicos.mockResolvedValue(LISTA);
    render(
      <Host
        inicial={frete({
          externalOptionId: '7',
          externalOptionIntegracao: INTEGRACAO_FRETE.melhorEnvios,
          externalOptionData: {
            id: 7,
            name: 'Servico Sete',
            company: { id: 9, name: 'Transportadora Teste' },
          },
        })}
      />,
    );

    await waitFor(() => expect(selectOpcao()?.value).toBe('Transportadora Teste — Servico Sete'));
    fireEvent.click(selectOpcao()!);
    const opcoes = await screen.findAllByRole('option');
    expect(opcoes.map((o) => o.textContent)).toEqual(['Transportadora Teste — Servico Sete']);
    // Not a Loja Integrada method, so the mapeamento hint does not apply.
    expect(dica()).toBeNull();
  });

  it('nothing stored ⇒ no select until a quote is calculated, and no service read', () => {
    render(<Host inicial={frete({})} />);
    expect(selectOpcao()).toBeUndefined();
    expect(h.servicos).not.toHaveBeenCalled();
  });
});
