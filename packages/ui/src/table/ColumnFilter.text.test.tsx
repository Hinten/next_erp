import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { MantineTestProvider } from '../testing/mantine';
import { ColumnFilter } from './ColumnFilter';
import type { FilterableField, TextColumnFilterOptions } from '../schema/types';

const numero: FilterableField = { key: 'numero', kind: 'string', label: 'Número' };

const text: TextColumnFilterOptions = {
  smart: (input) => {
    const value = input.trim().toUpperCase();
    return { op: 'between', value, valueTo: value + '\uf8ff' };
  },
  containsLabel: 'Contém (lento)',
  description: '',
  isValid: (value) => value.trim().length > 0,
};

function open(onChange = vi.fn()) {
  render(
    <MantineTestProvider>
      <ColumnFilter descriptor={numero} value={undefined} onChange={onChange} text={text} />
    </MantineTestProvider>,
  );
  fireEvent.click(screen.getByRole('button', { name: 'Filtrar Número' }));
  return onChange;
}

describe('ColumnFilter text modes', () => {
  it('applies a smart range answer as one smart filter, bounds included', () => {
    const onChange = open();
    fireEvent.change(screen.getByLabelText('Número busca inteligente'), {
      target: { value: ' ven-0004 ' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Aplicar' }));
    expect(onChange).toHaveBeenCalledWith({
      op: 'between',
      value: 'VEN-0004',
      valueTo: 'VEN-0004\uf8ff',
      smart: true,
    });
  });

  it('labels the substring mode with the column’s own warning', () => {
    open();
    // The label names both the input and its listbox; open the input.
    const modo = screen.getAllByLabelText('Modo de busca').find((el) => el.tagName === 'INPUT');
    fireEvent.click(modo!);
    expect(screen.getByRole('option', { name: 'Contém (lento)' })).toBeTruthy();
    expect(screen.queryByRole('option', { name: 'Contém' })).toBeNull();
  });
});
