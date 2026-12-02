import { describe, expect, it, vi, beforeEach } from 'vitest';
import { render } from '@testing-library/react';
import { MantineTestProvider } from '../testing/mantine';
import { z } from 'zod';
import type { CollectionHandle } from '@delfrance/data';

const { docState, guardSpy } = vi.hoisted(() => ({
  docState: {
    current: { data: null, loading: false, error: undefined } as {
      data: undefined | null | { id: string; data: unknown };
      loading: boolean;
      error: Error | undefined;
    },
  },
  guardSpy: vi.fn(),
}));

vi.mock('@delfrance/data/hooks', async () => {
  const actual =
    await vi.importActual<typeof import('@delfrance/data/hooks')>('@delfrance/data/hooks');
  return { ...actual, useDocSnapshot: () => docState.current };
});

vi.mock('next/navigation', () => ({ useSearchParams: () => new URLSearchParams() }));

// The guard's real behaviour (beforeunload + a document-level click listener)
// is covered by useUnsavedChangesGuard.test.tsx; here we only care that
// ObjectView ARMS it with the right value.
vi.mock('./useUnsavedChangesGuard', () => ({
  useUnsavedChangesGuard: (dirty: boolean) => guardSpy(dirty),
}));

import { ObjectView } from './ObjectView';

const schema = z.object({ nome: z.string().nullable().optional().describe('Nome') });

function fakeCollection(): CollectionHandle<typeof schema> {
  return {
    resolvePath: () => 'clientes',
    ref: () => ({}) as never,
    docRef: () => ({}) as never,
    converter: {} as never,
    merge: () => Promise.resolve(),
  };
}

function renderWith(extraDirty?: boolean) {
  render(
    <MantineTestProvider>
      <ObjectView
        schema={schema}
        collection={fakeCollection()}
        db={{} as never}
        currentUserUid="u1"
        recordId="EXISTING"
        {...(extraDirty === undefined ? {} : { extraDirty })}
      />
    </MantineTestProvider>,
  );
}

beforeEach(() => {
  guardSpy.mockReset();
  docState.current = {
    data: { id: 'EXISTING', data: { nome: 'Alice' } },
    loading: false,
    error: undefined,
  };
});

describe('ObjectView extraDirty', () => {
  it('leaves the guard disarmed when the form is pristine and nothing else is dirty', () => {
    renderWith();
    expect(guardSpy).toHaveBeenCalledWith(false);
    expect(guardSpy).not.toHaveBeenCalledWith(true);
  });

  it('arms the guard for a self-contained tab holding unsaved edits', () => {
    // The Mercado Livre tab owns its own document, so `form.formState.isDirty`
    // cannot see its pending edits — without this the page reports itself clean
    // and the operator loses them on navigation.
    renderWith(true);
    expect(guardSpy).toHaveBeenCalledWith(true);
  });

  it('treats an explicit false as not dirty', () => {
    renderWith(false);
    expect(guardSpy).not.toHaveBeenCalledWith(true);
  });
});

// `parseSoftRead` hands back the RAW doc when it fails the schema, so a field
// the doc never stored gets no Zod default and the form seeds it from
// `buildEmptyDefaults`. A legacy Flutter produto has no
// `propagatePriceToChildren` (`.default(true)`, read as `true` by every server
// reader); the editor used to seed it `false` and show price propagation OFF.
describe('ObjectView — a boolean the stored doc lacks', () => {
  const legacySchema = z.object({
    propaga: z.boolean().default(true).describe('Propagar'),
    usado: z.boolean().default(false).describe('Usado'),
  });

  it('seeds it from its declared default and leaves the form pristine', () => {
    docState.current = { data: { id: 'LEGADO', data: {} }, loading: false, error: undefined };
    const { getByRole } = render(
      <MantineTestProvider>
        <ObjectView
          schema={legacySchema}
          collection={fakeCollection() as never}
          db={{} as never}
          currentUserUid="u1"
          recordId="LEGADO"
        />
      </MantineTestProvider>,
    );
    expect((getByRole('switch', { name: 'Propagar' }) as HTMLInputElement).checked).toBe(true);
    // NEAR-MISS: a `.default(false)` field the doc also lacks stays off.
    expect((getByRole('switch', { name: 'Usado' }) as HTMLInputElement).checked).toBe(false);
    // Seeding from the default must not read as an operator edit.
    expect(guardSpy).toHaveBeenCalledWith(false);
    expect(guardSpy).not.toHaveBeenCalledWith(true);
  });
});
