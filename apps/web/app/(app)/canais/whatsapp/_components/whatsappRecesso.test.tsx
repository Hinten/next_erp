import { zodResolver } from '@hookform/resolvers/zod';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { useForm } from 'react-hook-form';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { integracaoSchema } from '@delfrance/schemas';
import { FieldRenderer, extractFieldsFromSchema } from '@delfrance/ui';

import { MantineTestProvider } from '@/lib/testing/mantine';
import { whatsappFields } from './whatsappFieldOverrides';

afterEach(cleanup);

/** Only this field of the real schema, drawn by the real form renderer. */
const schema = z.object({ recesso: integracaoSchema.shape.recesso });
const RECESSO = { inicio: '2026-12-24', fim: '2027-01-04', mensagem: 'Voltamos dia 05/01.' };

function Formulario({ recesso, onSave }: { recesso: unknown; onSave: (v: unknown) => void }) {
  const form = useForm({
    defaultValues: { recesso } as never,
    resolver: zodResolver(schema) as never,
  });
  return (
    <MantineTestProvider>
      <form onSubmit={form.handleSubmit((valores) => onSave(valores))}>
        {extractFieldsFromSchema(schema).map((descriptor) => (
          <FieldRenderer
            key={descriptor.key}
            control={form.control as never}
            descriptor={descriptor}
            config={whatsappFields[descriptor.key]}
          />
        ))}
        <button type="submit">Salvar</button>
      </form>
    </MantineTestProvider>
  );
}

function abrir(recesso: unknown) {
  const onSave = vi.fn();
  render(<Formulario recesso={recesso} onSave={onSave} />);
  return { onSave, salvar: () => fireEvent.click(screen.getByRole('button', { name: 'Salvar' })) };
}

describe('Canais → WhatsApp: the holiday notice field', () => {
  it('is on the Atendimento tab and off by default', async () => {
    expect(whatsappFields.recesso?.section).toBe('Atendimento');
    const { onSave, salvar } = abrir(null);
    expect(screen.queryByLabelText('Mensagem do recesso')).toBeNull();
    salvar();
    await waitFor(() => expect(onSave).toHaveBeenCalledWith({ recesso: null }));
  });

  it('turned on, it refuses to save until it is filled in', async () => {
    const { onSave, salvar } = abrir(null);
    // The switch's hint is part of its accessible name.
    fireEvent.click(screen.getByRole('switch', { name: /^Recesso/ }));
    expect(screen.getByLabelText<HTMLTextAreaElement>('Mensagem do recesso').value).toBe('');
    salvar();
    expect(await screen.findByText('Escreva a mensagem do recesso.')).toBeTruthy();
    expect(onSave).not.toHaveBeenCalled();
  });

  it('shows the stored days, and an edit of the text keeps them', async () => {
    const { onSave, salvar } = abrir(RECESSO);
    expect(screen.getByText('24/12/2026')).toBeTruthy();
    expect(screen.getByText('04/01/2027')).toBeTruthy();
    fireEvent.change(screen.getByLabelText('Mensagem do recesso'), { target: { value: 'Novo' } });
    salvar();
    await waitFor(() =>
      expect(onSave).toHaveBeenCalledWith({ recesso: { ...RECESSO, mensagem: 'Novo' } }),
    );
  });

  it('a last day before the first is refused, with the reason on the field', async () => {
    const { onSave, salvar } = abrir({ ...RECESSO, fim: '2026-12-23' });
    salvar();
    expect(await screen.findByText('O último dia não pode ser antes do primeiro.')).toBeTruthy();
    expect(onSave).not.toHaveBeenCalled();
  });
});
