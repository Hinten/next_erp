import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import type { FieldRenderProps } from '@delfrance/ui';

import { MantineTestProvider } from '@/lib/testing/mantine';
import { DataCivilInput } from './DataCivilInput';

afterEach(cleanup);

function renderInput(value: unknown, onChange = vi.fn()) {
  const props: FieldRenderProps = {
    name: 'inicioAtividade',
    label: 'Início de atividade da empresa',
    value,
    onChange,
    onBlur: vi.fn(),
    descriptor: {} as FieldRenderProps['descriptor'],
  };
  render(
    <MantineTestProvider>
      <DataCivilInput {...props} />
    </MantineTestProvider>,
  );
  return onChange;
}

describe('DataCivilInput — a day, stored as YYYY-MM-DD', () => {
  it('shows a stored civil date in the Brazilian format', () => {
    renderInput('2015-03-10');
    expect(screen.getByText('10/03/2015')).toBeTruthy();
  });

  it('emits the civil text itself when a day is picked — never an ISO datetime', () => {
    const onChange = renderInput('2015-03-10');
    fireEvent.click(screen.getByText('10/03/2015'));
    fireEvent.click(screen.getByRole('button', { name: '20 March 2015' }));
    expect(onChange).toHaveBeenCalledWith('2015-03-20');
    // The generic date renderer's shape — the one dataCivilSchema rejects.
    expect(onChange).not.toHaveBeenCalledWith('2015-03-20T00:00:00.000Z');
  });

  it('clearing emits null, not an empty string', () => {
    const onChange = renderInput('2015-03-10');
    fireEvent.click(screen.getByRole('button', { name: 'Limpar data' }));
    expect(onChange).toHaveBeenCalledWith(null);
  });

  it('a stored value that is not a civil date shows as empty instead of a guessed day', () => {
    renderInput('2015-03-10T00:00:00.000Z');
    expect(screen.queryByText('10/03/2015')).toBeNull();
    expect(screen.getByText('Não informada')).toBeTruthy();
  });
});
