import { beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { z } from 'zod';
import type { CollectionHandle } from '@delfrance/data';
import { MantineTestProvider } from '../testing/mantine';

const { saveRecordMock } = vi.hoisted(() => ({ saveRecordMock: vi.fn() }));

vi.mock('@delfrance/data/hooks', async () => {
  const actual =
    await vi.importActual<typeof import('@delfrance/data/hooks')>('@delfrance/data/hooks');
  return {
    ...actual,
    useDocSnapshot: () => ({ data: null, loading: false, error: undefined }),
  };
});

vi.mock('next/navigation', () => ({ useSearchParams: () => new URLSearchParams() }));

vi.mock('./saveRecord', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./saveRecord')>()),
  saveRecord: (input: unknown) => saveRecordMock(input),
}));

import { ObjectView } from './ObjectView';

const schema = z.object({
  nome: z.string().nullable().default(null).describe('Nome'),
  email: z.string().nullable().default(null).describe('Email'),
  extra: z.string().nullable().default(null).describe('Extra'),
});

const collection: CollectionHandle<typeof schema> = {
  resolvePath: () => 'clientes',
  ref: () => ({}) as never,
  docRef: () => ({}) as never,
  converter: {} as never,
  merge: () => Promise.resolve(),
};

beforeEach(() => saveRecordMock.mockReset());

function mount(props: Partial<React.ComponentProps<typeof ObjectView<typeof schema>>> = {}) {
  return render(
    <MantineTestProvider>
      <ObjectView
        schema={schema}
        collection={collection}
        db={{} as never}
        currentUserUid="u1"
        defaultValues={{ nome: 'Camiseta', email: 'a@example.com', extra: 'x' }}
        transientFields={['extra']}
        sections={['Geral', 'Contato']}
        fields={{
          nome: { label: 'Nome', section: 'Geral' },
          email: { label: 'Email', section: 'Contato' },
          extra: { label: 'Extra', section: 'Contato' },
        }}
        saveLabel="Gerar nova prévia"
        showSaveAndContinue={false}
        {...props}
      />
    </MantineTestProvider>,
  );
}

describe('ObjectView proposal mode', () => {
  it('hands the prepared values, transient ones included, to onSubmitValues and never writes', async () => {
    const onSubmitValues = vi.fn().mockResolvedValue(undefined);
    const onDirtyChange = vi.fn();
    mount({ onSubmitValues, onDirtyChange });
    fireEvent.change(screen.getByLabelText('Nome'), { target: { value: 'Camiseta azul' } });
    await waitFor(() => expect(onDirtyChange).toHaveBeenLastCalledWith(true));
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Gerar nova prévia' }));
    });
    await waitFor(() => expect(onSubmitValues).toHaveBeenCalledTimes(1));
    expect(onSubmitValues.mock.calls[0]![0]).toMatchObject({
      nome: 'Camiseta azul',
      email: 'a@example.com',
      extra: 'x',
    });
    expect(saveRecordMock).not.toHaveBeenCalled();
    await waitFor(() => expect(onDirtyChange).toHaveBeenLastCalledWith(false));
  });

  it('shows the message onSubmitValues resolves with and keeps the edit', async () => {
    const onSubmitValues = vi.fn().mockResolvedValue('Esta revisão não está mais disponível.');
    const onDirtyChange = vi.fn();
    mount({ onSubmitValues, onDirtyChange });
    fireEvent.change(screen.getByLabelText('Nome'), { target: { value: 'Outro' } });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Gerar nova prévia' }));
    });
    expect(await screen.findByText('Esta revisão não está mais disponível.')).toBeTruthy();
    expect(onDirtyChange).toHaveBeenLastCalledWith(true);
    expect(saveRecordMock).not.toHaveBeenCalled();
  });

  it('marks changed fields with their hint and counts them on the tab', () => {
    mount({
      assistantFields: new Set(['email', 'extra']),
      assistantHints: new Map([['email', 'Valor atual: b@example.com']]),
      assistantCounts: new Map([['extra', 3]]),
    });
    expect(screen.getByRole('img', { name: '4 campos alterados pela IA' })).toBeTruthy();
    const marks = screen.getAllByText('Alterado pela IA');
    expect(marks).toHaveLength(2);
    // Only the hinted mark is focusable; focusing it opens the tooltip.
    const hinted = marks.find((m) => m.getAttribute('tabindex') === '0')!;
    fireEvent.focus(hinted);
    expect(screen.getByText('Valor atual: b@example.com')).toBeTruthy();
    expect(screen.getByRole('tab', { name: /Geral/ }).getAttribute('data-assistant-section')).toBe(
      null,
    );
  });

  it('keeps the plain tab icon when the caller asks for no counts', () => {
    mount({ assistantFields: new Set(['email', 'extra']) });
    expect(screen.getByRole('img', { name: 'Alterado pela IA' })).toBeTruthy();
    expect(screen.queryByRole('img', { name: /campos? alterados? pela IA/ })).toBeNull();
  });
});
