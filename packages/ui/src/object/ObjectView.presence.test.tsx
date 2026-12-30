/**
 * `ObjectView` may say that a record does not exist only when the SERVER said so.
 * The real `useDocSnapshot` runs here over a stubbed `onSnapshot`, so what is tested
 * is the sequence of emissions the Firestore SDK produces. The direct server read is
 * stubbed: `server.exists` is what it answers, or `null` while it cannot be reached.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { FirebaseError } from 'firebase/app';
import { z } from 'zod';
import type { CollectionHandle } from '@delfrance/data';
import { MantineTestProvider } from '../testing/mantine';

const { listeners, saveRecordMock, server } = vi.hoisted(() => ({
  server: { exists: false as boolean | null, reads: [] as string[] },
  listeners: new Map<string, (snap: unknown) => void>(),
  saveRecordMock: vi.fn(),
}));

vi.mock('firebase/firestore', async (importOriginal) => ({
  ...(await importOriginal<typeof import('firebase/firestore')>()),
  onSnapshot: (ref: { path: string }, _options: unknown, next: (snap: unknown) => void) => {
    listeners.set(ref.path, next);
    return () => listeners.delete(ref.path);
  },
}));
vi.mock('./existsOnServer', () => ({
  existsOnServer: (ref: { path: string }) => {
    server.reads.push(ref.path);
    return server.exists === null
      ? Promise.reject(new FirebaseError('unavailable', 'offline'))
      : Promise.resolve(server.exists);
  },
}));
vi.mock('next/navigation', () => ({ useSearchParams: () => new URLSearchParams() }));
vi.mock('./saveRecord', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./saveRecord')>()),
  saveRecord: (input: unknown) => saveRecordMock(input),
}));

import { ObjectView } from './ObjectView';
import { SERVER_ANSWER_TIMEOUT_MS } from './recordPresence';
import { RecordRecoveryContext } from './RecordAbsenceAlert';

const schema = z.object({ nome: z.string().nullable().optional().describe('Nome') });

const collection: CollectionHandle<typeof schema> = {
  resolvePath: () => 'clientes',
  ref: () => ({}) as never,
  docRef: (_db, _context, id) => ({ id, path: `clientes/${id}` }) as never,
  converter: {} as never,
  merge: () => Promise.resolve(),
};

function emit(id: string, data: Record<string, unknown> | undefined, fromCache: boolean) {
  const next = listeners.get(`clientes/${id}`);
  if (!next) throw new Error(`no listener on clientes/${id}`);
  act(() =>
    next({
      id,
      ref: { path: `clientes/${id}` },
      data: () => data,
      metadata: { fromCache, hasPendingWrites: false },
    }),
  );
}

function view(recordId?: string) {
  return (
    <MantineTestProvider>
      <RecordRecoveryContext.Provider value={<a href="/recuperar">Limpar</a>}>
        <ObjectView
          schema={schema}
          collection={collection}
          db={{} as never}
          currentUserUid="u1"
          recordId={recordId}
        />
      </RecordRecoveryContext.Provider>
    </MantineTestProvider>
  );
}

const advance = (ms: number) =>
  act(() => {
    vi.advanceTimersByTime(ms);
  });
const missing = () => screen.queryByText('Registro não encontrado.');
const outdated = () =>
  screen.queryByText('Este registro existe, mas este navegador não consegue abri-lo');
const unanswered = () => screen.queryByText('Não foi possível conferir este registro no servidor');
const save = () => screen.queryByRole('button', { name: 'Salvar' });
const nome = () => screen.queryByRole<HTMLInputElement>('textbox', { name: 'Nome' });
/** Let the direct server read settle. */
const settle = () => act(() => vi.advanceTimersByTimeAsync(0));
const skeletons = () => document.querySelectorAll('.mantine-Skeleton-root').length;

beforeEach(() => {
  vi.useFakeTimers();
  listeners.clear();
  saveRecordMock.mockReset();
  server.exists = false;
  server.reads = [];
});
afterEach(() => vi.useRealTimers());

describe('ObjectView — is the record really missing?', () => {
  it('an empty CACHED snapshot is loading, and the server data then loads the record', () => {
    render(view('r1'));
    emit('r1', undefined, true);
    expect(missing()).toBeNull();
    expect(unanswered()).toBeNull();
    expect(skeletons()).toBeGreaterThan(0);
    // Nothing to save onto: `tx.update` on an unconfirmed document would throw.
    expect(save()).toBeNull();
    expect(nome()).toBeNull();

    emit('r1', { nome: 'Alice' }, false);
    expect(missing()).toBeNull();
    expect(skeletons()).toBe(0);
    expect(nome()?.value).toBe('Alice');
    expect(save()).not.toBeNull();
  });

  it('absence confirmed by the server still says so, with the way out beside it', async () => {
    render(view('r1'));
    emit('r1', undefined, true);
    expect(server.reads).toEqual([]);
    emit('r1', undefined, false);
    // The listener's word alone is not enough.
    expect(missing()).toBeNull();
    expect(skeletons()).toBeGreaterThan(0);
    await settle();
    expect(missing()).not.toBeNull();
    expect(screen.getByRole('link', { name: 'Limpar' })).toBeTruthy();
    expect(skeletons()).toBe(0);
    expect(save()).toBeNull();
    advance(SERVER_ANSWER_TIMEOUT_MS * 2);
    expect(missing()).not.toBeNull();
    expect(unanswered()).toBeNull();
    expect(server.reads).toEqual(['clientes/r1']);
  });

  it('a damaged cache reports absence as confirmed: the server has the last word', async () => {
    server.exists = true;
    render(view('r1'));
    emit('r1', undefined, false);
    await settle();
    expect(missing()).toBeNull();
    expect(outdated()).not.toBeNull();
    expect(skeletons()).toBe(0);
    expect(save()).toBeNull();
    expect(nome()).toBeNull();
    expect(screen.getByRole('link', { name: 'Limpar' })).toBeTruthy();

    // Healed, e.g. by an edit on the server.
    emit('r1', { nome: 'Alice' }, false);
    expect(outdated()).toBeNull();
    expect(nome()?.value).toBe('Alice');
  });

  it('a direct read that fails is not absence, and is tried again', async () => {
    server.exists = null;
    render(view('r1'));
    emit('r1', undefined, false);
    await settle();
    expect(missing()).toBeNull();
    server.exists = false;
    await act(() => vi.advanceTimersByTimeAsync(SERVER_ANSWER_TIMEOUT_MS - 1));
    expect(server.reads).toHaveLength(1);
    await act(() => vi.advanceTimersByTimeAsync(1));
    expect(server.reads).toHaveLength(2);
    expect(missing()).not.toBeNull();
  });

  it('a record that opens normally costs no extra read', async () => {
    render(view('r1'));
    emit('r1', { nome: 'Alice' }, true);
    emit('r1', { nome: 'Alice' }, false);
    await settle();
    expect(server.reads).toEqual([]);
  });

  it('the answer about one record is not used for the next one', async () => {
    const { rerender } = render(view('r1'));
    emit('r1', undefined, false);
    await settle();
    expect(missing()).not.toBeNull();

    server.exists = true;
    rerender(view('r2'));
    expect(missing()).toBeNull();
    emit('r2', undefined, false);
    expect(missing()).toBeNull();
    await settle();
    expect(outdated()).not.toBeNull();
    expect(server.reads).toEqual(['clientes/r1', 'clientes/r2']);
  });

  it('no server answer: says the record could not be checked, and recovers by itself', () => {
    render(view('r1'));
    emit('r1', undefined, true);
    advance(SERVER_ANSWER_TIMEOUT_MS - 1);
    expect(unanswered()).toBeNull();
    advance(1);
    expect(unanswered()).not.toBeNull();
    expect(missing()).toBeNull();
    expect(skeletons()).toBe(0);
    expect(save()).toBeNull();
    expect(screen.getByRole('button', { name: 'Recarregar a página' })).toBeTruthy();
    // The way out that belongs to the host app.
    expect(screen.getByRole('link', { name: 'Limpar' })).toBeTruthy();

    emit('r1', { nome: 'Alice' }, false);
    expect(unanswered()).toBeNull();
    expect(nome()?.value).toBe('Alice');
  });

  it('no snapshot at all ends in the same message, not in an endless skeleton', () => {
    render(view('r1'));
    expect(skeletons()).toBeGreaterThan(0);
    advance(SERVER_ANSWER_TIMEOUT_MS);
    expect(unanswered()).not.toBeNull();
    expect(skeletons()).toBe(0);
    expect(save()).toBeNull();
  });

  it('moving to another record starts a new wait', () => {
    const { rerender } = render(view('r1'));
    emit('r1', undefined, true);
    advance(SERVER_ANSWER_TIMEOUT_MS);
    expect(unanswered()).not.toBeNull();

    rerender(view('r2'));
    expect(unanswered()).toBeNull();
    emit('r2', undefined, true);
    advance(SERVER_ANSWER_TIMEOUT_MS - 1);
    expect(unanswered()).toBeNull();
    expect(missing()).toBeNull();
  });

  it('a record that is open keeps its form when the connection drops', () => {
    render(view('r1'));
    emit('r1', { nome: 'Alice' }, false);
    emit('r1', { nome: 'Alice' }, true);
    advance(SERVER_ANSWER_TIMEOUT_MS * 2);
    expect(unanswered()).toBeNull();
    expect(nome()?.value).toBe('Alice');
  });

  it('a record just created here keeps its form through an empty snapshot', async () => {
    saveRecordMock.mockResolvedValue({ id: 'novo', patch: { nome: 'Alice' }, before: null });
    render(view());
    await act(async () => {
      fireEvent.change(screen.getByRole('textbox', { name: 'Nome' }), {
        target: { value: 'Alice' },
      });
    });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Salvar e continuar' }));
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(saveRecordMock).toHaveBeenCalledTimes(1);

    for (const fromCache of [true, false]) {
      emit('novo', undefined, fromCache);
      advance(SERVER_ANSWER_TIMEOUT_MS);
      expect(missing()).toBeNull();
      expect(unanswered()).toBeNull();
      expect(nome()?.value).toBe('Alice');
      expect(save()).not.toBeNull();
    }
  });
});
