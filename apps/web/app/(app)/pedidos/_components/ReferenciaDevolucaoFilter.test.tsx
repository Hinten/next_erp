import { expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { MantineTestProvider } from '@/lib/testing/mantine';
import { buscaReferenciaDevolucao } from './ReferenciaDevolucaoFilter';

const onChange = vi.fn();
const control = (value: string) => (
  <MantineTestProvider>
    {buscaReferenciaDevolucao.renderControl({ value, onChange, loading: false })}
  </MantineTestProvider>
);
const tipo = () => screen.getByLabelText<HTMLSelectElement>('Buscar por');

it('validates the selected type, restores the applied value and clears it', () => {
  onChange.mockReset();
  const { rerender } = render(control('pedido:VEN-42'));
  expect(screen.getByDisplayValue('VEN-42')).toBeTruthy();

  // Picking the wrong type first must not cost the operator the typed text.
  fireEvent.change(tipo(), { target: { value: 'nfe' } });
  const input = screen.getByLabelText<HTMLInputElement>('NF-e de origem');
  expect(input.value).toBe('VEN-42');
  fireEvent.click(screen.getByRole('button', { name: 'Buscar' }));
  expect(screen.getByText(/ou a chave de 44 dígitos/)).toBeTruthy();
  expect(onChange).not.toHaveBeenCalled();

  fireEvent.change(input, { target: { value: ' 123 ' } });
  expect(screen.queryByText(/ou a chave de 44 dígitos/)).toBeNull();
  fireEvent.submit(screen.getByRole('search', { name: 'Referência da devolução' }));
  expect(onChange).toHaveBeenCalledWith('nfe:123');
  rerender(control('nfe:123'));
  // Same element, so a second search needs no click back into the field.
  expect(screen.getByLabelText('NF-e de origem')).toBe(input);
  expect(input.value).toBe('123');

  fireEvent.click(screen.getByRole('button', { name: 'Limpar busca' }));
  expect(onChange).toHaveBeenLastCalledWith('');
  rerender(control(''));
  expect(tipo().value).toBe('nfe');
  expect(screen.queryByRole('button', { name: 'Limpar busca' })).toBeNull();
});

it('keeps the stored value of the tracking type, which saved links carry', () => {
  onChange.mockReset();
  render(control(''));
  fireEvent.change(tipo(), { target: { value: 'transporte' } });
  expect(tipo().selectedOptions[0]?.textContent).toBe('Rastreio');
  fireEvent.change(screen.getByLabelText('Rastreio da venda ou da devolução'), {
    target: { value: 'AB123456789BR' },
  });
  fireEvent.submit(screen.getByRole('search'));
  expect(onChange).toHaveBeenCalledWith('transporte:AB123456789BR');
});

it('adopts a search applied or removed outside the field', () => {
  const { rerender } = render(control('pedido:VEN-42'));
  rerender(control('transporte:XYZ'));
  expect(tipo().value).toBe('transporte');
  expect(screen.getByDisplayValue('XYZ')).toBeTruthy();
  rerender(control(''));
  expect(screen.queryByDisplayValue('XYZ')).toBeNull();
});

it('names the applied search in its chip', () => {
  expect(buscaReferenciaDevolucao.formatChip('nfe:123')).toBe('NF-e de origem · 123');
  expect(buscaReferenciaDevolucao.formatChip('transporte:XYZ')).toBe('Rastreio · XYZ');
});
