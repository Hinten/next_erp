import { useEffect } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { FormProvider, useForm } from 'react-hook-form';

import { OuterFormDirty } from './OuterFormDirty';

const montado = vi.fn();

function Editor({ sujo }: { sujo: boolean }) {
  useEffect(() => {
    montado();
  }, []);
  return <output>{sujo ? 'sujo' : 'limpo'}</output>;
}

const Aba = () => <OuterFormDirty>{(sujo) => <Editor sujo={sujo} />}</OuterFormDirty>;

/** The produto form around a tab. Nothing else in it reads `formState`. */
function Produto() {
  const form = useForm({ defaultValues: { nome: 'Camisa Exemplo' } });
  return (
    <FormProvider {...form}>
      <input aria-label="Nome" {...form.register('nome')} />
      <Aba />
    </FormProvider>
  );
}

describe('OuterFormDirty', () => {
  it('follows the produto form, dirty and clean again, without mounting the editor twice', () => {
    montado.mockClear();
    render(<Produto />);
    const vistos = [screen.getByRole('status').textContent];
    for (const value of ['Camisa Exemplo 2', 'Camisa Exemplo']) {
      fireEvent.change(screen.getByLabelText('Nome'), { target: { value } });
      vistos.push(screen.getByRole('status').textContent);
    }
    expect(vistos).toEqual(['limpo', 'sujo', 'limpo']);
    expect(montado).toHaveBeenCalledTimes(1);
  });

  it('outside a form ⇒ clean', () => {
    render(<Aba />);
    expect(screen.getByRole('status').textContent).toBe('limpo');
  });
});
