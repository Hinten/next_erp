import { expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { MantineTestProvider } from '@/lib/testing/mantine';
import { buscaRastreioPedido } from './RastreioPedidoFilter';

it('searches by tracking code only, and clears', () => {
  const onChange = vi.fn();
  const control = (value: string) => (
    <MantineTestProvider>
      {buscaRastreioPedido.renderControl({ value, onChange, loading: false })}
    </MantineTestProvider>
  );
  const { rerender } = render(control(''));
  const busca = screen.getByRole('search', { name: 'Rastreio do pedido' });
  expect(screen.queryByLabelText('Buscar por')).toBeNull();

  fireEvent.submit(busca);
  expect(onChange).not.toHaveBeenCalled();

  fireEvent.change(screen.getByRole('textbox', { name: 'Rastreio do pedido' }), {
    target: { value: ' AB123456789BR ' },
  });
  fireEvent.submit(busca);
  expect(onChange).toHaveBeenCalledWith('AB123456789BR');
  expect(buscaRastreioPedido.formatChip('AB123456789BR')).toBe('Rastreio · AB123456789BR');

  rerender(control('AB123456789BR'));
  fireEvent.click(screen.getByRole('button', { name: 'Limpar busca' }));
  expect(onChange).toHaveBeenLastCalledWith('');
});
