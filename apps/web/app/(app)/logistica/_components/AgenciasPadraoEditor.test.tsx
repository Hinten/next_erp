import { useState } from 'react';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { FormProvider, useForm } from 'react-hook-form';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { FieldRenderProps } from '@delfrance/ui';
import { stripThenNullIfEmpty } from '@/lib/freight/stripThenNullIfEmpty';
import { MantineTestProvider } from '@/lib/testing/mantine';
import { AgenciasPadraoEditor } from './AgenciasPadraoEditor';

const client = vi.hoisted(() => ({ servicos: vi.fn(), agencias: vi.fn() }));
vi.mock('@/lib/freight/client', () => ({ useFreightClient: () => client }));

const SALVA = {
  companyId: 2,
  companyNome: 'Jadlog',
  agenciaId: 12,
  agenciaNome: 'Agência B — Rua B, 2',
  uf: 'SP',
  cidade: 'São Paulo',
};
let valor: unknown;
const onBlur = vi.fn();

function Harness({ initial, id }: { initial: unknown; id: string | null }) {
  const [value, setValue] = useState<unknown>(initial);
  const form = useForm({
    defaultValues: { enderecoDeOrigem: { estado: 'SP', cidade: 'São Paulo' } },
  });
  return (
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { gcTime: 0 } } })}>
      <MantineTestProvider>
        <FormProvider {...form}>
          <AgenciasPadraoEditor
            name="agenciasPadrao"
            label="Agências de postagem"
            value={value}
            onChange={(v) => {
              valor = v;
              setValue(v);
            }}
            onBlur={onBlur}
            descriptor={{} as FieldRenderProps['descriptor']}
            intFreteId={id}
          />
        </FormProvider>
      </MantineTestProvider>
    </QueryClientProvider>
  );
}
const input = (nome: string) =>
  screen.findByLabelText<HTMLInputElement>(nome, { selector: 'input' });

beforeEach(() => {
  vi.resetAllMocks();
  valor = undefined;
  client.servicos.mockResolvedValue({
    servicos: [
      { id: 1, name: 'PAC', company: { id: 1, name: 'Correios' } },
      { id: 3, name: '.Package', company: { id: 2, name: 'Jadlog' } },
      { id: 4, name: '.Com', company: { id: 2, name: 'Jadlog' } },
    ],
  });
  client.agencias.mockResolvedValue({
    agencies: [{ id: 12, name: 'Agência B', address: { address: 'Rua B', number: '2' } }],
  });
});
afterEach(cleanup);

describe('AgenciasPadraoEditor', () => {
  it('adds a carrier once per company, starting from the origin address', async () => {
    render(<Harness initial={null} id="me" />);
    fireEvent.click(screen.getByRole('button', { name: 'Adicionar agência' }));
    expect((await input('Cidade 1')).value).toBe('São Paulo');
    await waitFor(() => expect(client.servicos).toHaveBeenCalled());
    fireEvent.click(await input('Transportadora 1'));
    expect(await screen.findAllByRole('option', { name: 'Jadlog' })).toHaveLength(1);
    fireEvent.click(screen.getByRole('option', { name: 'Jadlog' }));
    await waitFor(() =>
      expect(client.agencias).toHaveBeenCalledWith('me', {
        service: 3,
        state: 'SP',
        city: 'São Paulo',
      }),
    );
    fireEvent.click(await input('Agência 1'));
    fireEvent.click(await screen.findByRole('option', { name: 'Agência B — Rua B, 2' }));
    expect(stripThenNullIfEmpty(valor)).toEqual([SALVA]);
  });

  it('shows a saved row without asking Melhor Envio', async () => {
    render(<Harness initial={[SALVA]} id="me" />);
    expect((await input('Transportadora 1')).value).toBe('Jadlog');
    expect((await input('Agência 1')).value).toBe('Agência B — Rua B, 2');
    expect(client.servicos).not.toHaveBeenCalled();
    expect(client.agencias).not.toHaveBeenCalled();
  });

  it('another city drops the agency: it belonged to the old one', async () => {
    render(<Harness initial={[SALVA]} id="me" />);
    fireEvent.change(await input('Cidade 1'), { target: { value: 'Osasco' } });
    expect(valor).toMatchObject([{ cidade: 'Osasco', agenciaId: null, agenciaNome: null }]);
  });

  it('leaving an input does not validate the unfinished row', async () => {
    render(<Harness initial={[{ ...SALVA, agenciaId: null, agenciaNome: null }]} id="me" />);
    for (const nome of ['Transportadora 1', 'UF 1', 'Cidade 1', 'Agência 1']) {
      const campo = await input(nome);
      fireEvent.focus(campo);
      fireEvent.blur(campo);
    }
    expect(onBlur).not.toHaveBeenCalled();
  });

  it('marks a row for deletion with an undo; saving stores null', async () => {
    render(<Harness initial={[SALVA]} id="me" />);
    fireEvent.click(await screen.findByRole('button', { name: 'Excluir agência 1' }));
    expect(screen.getByText('Será excluída')).toBeDefined();
    expect(stripThenNullIfEmpty(valor)).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Desfazer exclusão da agência 1' }));
    expect(stripThenNullIfEmpty(valor)).toEqual([SALVA]);
  });

  it('on the create screen asks to connect the account first', () => {
    render(<Harness initial={null} id={null} />);
    expect(screen.getByText(/Salve e conecte a conta Melhor Envio/)).toBeDefined();
    expect(screen.queryByRole('button', { name: 'Adicionar agência' })).toBeNull();
  });
});
