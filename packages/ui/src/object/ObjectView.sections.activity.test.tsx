import { describe, expect, it, vi } from 'vitest';
import { render, screen, fireEvent, act } from '@testing-library/react';
import { MantineProvider } from '@mantine/core';
import { useFormContext } from 'react-hook-form';
import { z } from 'zod';
import type { CollectionHandle } from '@delfrance/data';

/**
 * ⚠️ These tests deliberately render WITHOUT `env="test"`, for the same reason
 * `SectionTabs.persistence.test.tsx` does: under `MantineProvider env="test"`
 * Mantine — and therefore `SectionTabs` — skips `<Activity>` entirely, and
 * `<Activity>` is the whole subject here.
 *
 * ## What this pins (#660)
 *
 * `<Activity mode="hidden">` suspends the inactive panel's effects, including
 * the RHF controller subscription. When a widget changes a field on another
 * tab, the field must show its current form value as soon as the tab appears.
 * The restore flow in #660 exposed a stale value when the write came first.
 * Cover both orders so this regression stays visible.
 */

vi.mock('@delfrance/data/hooks', async () => {
  const actual =
    await vi.importActual<typeof import('@delfrance/data/hooks')>('@delfrance/data/hooks');
  return {
    ...actual,
    useDocSnapshot: () => ({
      data: { id: 'EXISTING', data: { nome: 'editado', atalho: null } },
      loading: false,
      error: undefined,
      fromCache: false,
    }),
  };
});

vi.mock('next/navigation', () => ({ useSearchParams: () => new URLSearchParams() }));

const { saveRecordMock } = vi.hoisted(() => ({ saveRecordMock: vi.fn() }));

// PARTIAL mock — `RecordConflictError` must stay the real class, or the
// `instanceof` in ObjectView's catch would never match.
vi.mock('./saveRecord', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./saveRecord')>()),
  saveRecord: (input: unknown) => saveRecordMock(input),
}));

import { ObjectView } from './ObjectView';
import { useObjectViewSections } from './ObjectViewSectionsContext';
import { RecordConflictError } from './saveRecord';

const schema = z.object({
  nome: z.string().nullable().optional().describe('Nome'),
  atalho: z.string().nullable().optional().describe('Atalho'),
});

function fakeCollection(): CollectionHandle<typeof schema> {
  return {
    resolvePath: () => 'clientes',
    ref: () => ({}) as never,
    docRef: () => ({}) as never,
    converter: {} as never,
    merge: () => Promise.resolve(),
  };
}

/** A self-contained tab that stages a value into the field on the OTHER tab. */
function Stager() {
  const form = useFormContext();
  const sections = useObjectViewSections();

  function stage(jumpFirst: boolean) {
    const section = sections?.sectionOfField('nome');
    if (jumpFirst && section) sections?.goToSection(section);
    form?.setValue('nome', 'restaurado', { shouldDirty: true });
    if (!jumpFirst && section) sections?.goToSection(section);
  }

  return (
    <>
      <button type="button" onClick={() => stage(false)}>
        Escrever e depois pular
      </button>
      <button type="button" onClick={() => stage(true)}>
        Pular e depois escrever
      </button>
    </>
  );
}

function view(assistantFields?: ReadonlySet<string>) {
  return (
    <MantineProvider>
      <ObjectView
        schema={schema}
        collection={fakeCollection()}
        db={{} as never}
        currentUserUid="u1"
        recordId="EXISTING"
        assistantFields={assistantFields}
        sections={['Dados', 'Ferramentas']}
        // The Ferramentas tab is first-rendered inactive; start there so the
        // field being written is the one sitting in a hidden panel.
        fields={{
          nome: { section: 'Dados' },
          atalho: { section: 'Ferramentas', renderInput: () => <Stager /> },
        }}
      />
    </MantineProvider>
  );
}

function renderView() {
  return render(view());
}

function nomeInput(): HTMLInputElement {
  return screen.getByLabelText('Nome') as HTMLInputElement;
}

describe('staging a value into another tab', () => {
  it('shows a value written while the panel was hidden when the panel appears', async () => {
    renderView();
    await act(async () => {
      fireEvent.click(screen.getByRole('tab', { name: 'Ferramentas' }));
    });

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Escrever e depois pular' }));
    });

    expect(nomeInput().value).toBe('restaurado');
  });

  it('shows a value written after switching to its tab', async () => {
    renderView();
    await act(async () => {
      fireEvent.click(screen.getByRole('tab', { name: 'Ferramentas' }));
    });

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Pular e depois escrever' }));
    });

    expect(nomeInput().value).toBe('restaurado');
  });

  it('marks the changed field and tab without remounting the staged input or saving', async () => {
    saveRecordMock.mockReset();
    const { rerender } = render(view(new Set()));
    await act(async () => {
      fireEvent.click(screen.getByRole('tab', { name: 'Ferramentas' }));
    });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Pular e depois escrever' }));
    });
    const staged = nomeInput();

    rerender(view(new Set(['nome'])));

    expect(screen.getByRole('img', { name: 'Alterado pela IA' })).toBeDefined();
    expect(screen.getByText('Alterado pela IA')).toBeDefined();
    expect(nomeInput()).toBe(staged);
    expect(staged.value).toBe('restaurado');
    expect(saveRecordMock).not.toHaveBeenCalled();
  });
});

/*
 * When a field merges on a conflict (`rebaseOnConflict`), "Salvar mesmo assim"
 * takes the operator to that field's tab and shows the merged value.
 */
describe('a collided merge on a field in a HIDDEN tab', () => {
  function renderComMescla() {
    return render(
      <MantineProvider>
        <ObjectView
          schema={schema}
          collection={fakeCollection()}
          db={{} as never}
          currentUserUid="u1"
          recordId="EXISTING"
          sections={['Dados', 'Ferramentas']}
          fields={{
            nome: {
              section: 'Dados',
              rebaseOnConflict: {
                label: 'mescla',
                merge: ({ server }) => ({ value: server, collided: true }),
              },
            },
            atalho: { section: 'Ferramentas' },
          }}
        />
      </MantineProvider>,
    );
  }

  it('lands on the field’s tab SHOWING the merged value, and saves nothing', async () => {
    saveRecordMock.mockReset();
    saveRecordMock.mockRejectedValueOnce(
      new RecordConflictError({ nome: 'do outro', atalho: null }, ['nome']),
    );
    renderComMescla();
    await act(async () => {
      fireEvent.change(nomeInput(), { target: { value: 'meu' } });
    });
    // Saved from the OTHER tab: the field's panel is hidden when the merge lands.
    await act(async () => {
      fireEvent.click(screen.getByRole('tab', { name: 'Ferramentas' }));
    });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Salvar' }));
    });
    const forcar = await screen.findByRole('button', { name: 'Salvar mesmo assim' });
    await act(async () => {
      fireEvent.click(forcar);
    });

    expect(screen.getByRole('tab', { name: 'Dados' }).getAttribute('aria-selected')).toBe('true');
    expect(nomeInput().value).toBe('do outro');
    expect(saveRecordMock).toHaveBeenCalledOnce();
  });
});
