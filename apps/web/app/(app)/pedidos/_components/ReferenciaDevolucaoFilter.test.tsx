import { expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { MantineTestProvider } from '@/lib/testing/mantine';
import { buscaReferenciaDevolucao } from './ReferenciaDevolucaoFilter';

it('validates the selected mode, restores the applied value and clears it', () => {
  const onChange = vi.fn();
  const control = (value: string) => (
    <MantineTestProvider>
      {buscaReferenciaDevolucao.renderControl({ value, onChange, loading: false })}
    </MantineTestProvider>
  );
  const { rerender } = render(control('pedido:VEN-42'));
  expect(screen.getByDisplayValue('VEN-42')).toBeTruthy();
  fireEvent.click(screen.getByText('NF-e'));
  const input = screen.getByLabelText('NF-e de origem');
  fireEvent.change(input, { target: { value: 'abc' } });
  fireEvent.click(screen.getByText('Buscar'));
  expect(screen.getByText(/44 dígitos/)).toBeTruthy();
  expect(onChange).not.toHaveBeenCalled();
  fireEvent.change(input, { target: { value: ' 123 ' } });
  fireEvent.submit(screen.getByRole('search'));
  expect(onChange).toHaveBeenCalledWith('nfe:123');
  rerender(control('nfe:123'));
  expect(screen.getByDisplayValue('123')).toBeTruthy();
  expect(buscaReferenciaDevolucao.formatChip('nfe:123')).toBe('NF-e de origem · 123');
  fireEvent.click(screen.getByText('Limpar'));
  expect(onChange).toHaveBeenLastCalledWith('');
  rerender(control(''));
  expect(screen.getByLabelText('Pedido de origem')).toBeTruthy();
});
