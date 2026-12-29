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
  fireEvent.submit(screen.getByRole('search', { name: 'Buscar entradas' }));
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

it('accepts a scan or prefix in the default field', () => {
  onChange.mockReset();
  render(control(''));
  expect(tipo().value).toBe('busca');
  fireEvent.change(screen.getByRole('textbox', { name: 'Buscar entradas' }), {
    target: { value: 'VEN-0004' },
  });
  fireEvent.submit(screen.getByRole('search'));
  expect(onChange).toHaveBeenCalledExactlyOnceWith('busca:VEN-0004');
});

it('adopts a search applied or removed outside the field', () => {
  const { rerender } = render(control('pedido:VEN-42'));
  rerender(control('transporte:XYZ'));
  expect(tipo().value).toBe('busca');
  expect(screen.getByDisplayValue('XYZ')).toBeTruthy();
  rerender(control(''));
  expect(screen.queryByDisplayValue('XYZ')).toBeNull();
});

it('names the applied search in its chip', () => {
  expect(buscaReferenciaDevolucao.formatChip('nfe:123')).toBe('NF-e de origem · 123');
  expect(buscaReferenciaDevolucao.formatChip('transporte:XYZ')).toBe('Rastreio · XYZ');
  expect(buscaReferenciaDevolucao.formatChip('busca:VEN-42')).toBe('Busca · VEN-42');
});
