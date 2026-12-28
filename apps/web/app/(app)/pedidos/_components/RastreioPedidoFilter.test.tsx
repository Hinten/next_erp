import { expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { MantineTestProvider } from '@/lib/testing/mantine';
import { buscaPedidoSaida } from './RastreioPedidoFilter';

it('submits a scan once and clears the search', () => {
  const onChange = vi.fn();
  const control = (value: string) => (
    <MantineTestProvider>
      {buscaPedidoSaida.renderControl({ value, onChange, loading: false })}
    </MantineTestProvider>
  );
  const { rerender } = render(control(''));
  const busca = screen.getByRole('search', { name: 'Buscar pedidos' });
  expect(screen.queryByLabelText('Buscar por')).toBeNull();

  fireEvent.submit(busca);
  expect(onChange).not.toHaveBeenCalled();

  fireEvent.change(screen.getByRole('textbox', { name: 'Buscar pedidos' }), {
    target: { value: ' AB123456789BR ' },
  });
  fireEvent.submit(busca);
  expect(onChange).toHaveBeenCalledExactlyOnceWith('busca:AB123456789BR');
  expect(buscaPedidoSaida.formatChip('busca:AB123456789BR')).toBe('Busca · AB123456789BR');

  rerender(control('busca:AB123456789BR'));
  expect(screen.getByDisplayValue('AB123456789BR')).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'Limpar busca' }));
  expect(onChange).toHaveBeenLastCalledWith('');
});

it('restores an older tracking-only search without the smart search prefix', () => {
  render(
    <MantineTestProvider>
      {buscaPedidoSaida.renderControl({
        value: 'AB123456789BR',
        onChange: vi.fn(),
        loading: false,
      })}
    </MantineTestProvider>,
  );
  expect(screen.getByDisplayValue('AB123456789BR')).toBeTruthy();
  expect(buscaPedidoSaida.formatChip('AB123456789BR')).toBe('Rastreio · AB123456789BR');
});
