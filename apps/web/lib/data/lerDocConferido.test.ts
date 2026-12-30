import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FirebaseError } from 'firebase/app';
import type { DocumentReference } from 'firebase/firestore';
import { SERVER_ANSWER_TIMEOUT_MS } from '@delfrance/ui';

const h = vi.hoisted(() => ({ getDoc: vi.fn(), noServidor: vi.fn(), pendentes: vi.fn() }));
vi.mock('firebase/firestore', async (importOriginal) => ({
  ...(await importOriginal<typeof import('firebase/firestore')>()),
  getDoc: h.getDoc,
  waitForPendingWrites: h.pendentes,
  runTransaction: (_db: unknown, fn: (tx: unknown) => Promise<unknown>) =>
    fn({ get: async () => ({ exists: await h.noServidor() }) }),
}));

import { lerDocConferido } from './lerDocConferido';

const ref = { firestore: {} } as DocumentReference<{ a: number }>;
const offline = () => new FirebaseError('unavailable', 'the client is offline');

beforeEach(() => {
  h.getDoc.mockReset().mockResolvedValue({ exists: () => false, metadata: { fromCache: false } });
  h.noServidor.mockReset();
  h.pendentes.mockReset().mockResolvedValue(undefined);
});
afterEach(() => vi.useRealTimers());

describe('lerDocConferido', () => {
  it('a document that was found costs no second read', async () => {
    h.getDoc.mockResolvedValue({ exists: () => true, data: () => ({ a: 1 }) });
    await expect(lerDocConferido(ref)).resolves.toEqual({ a: 1 });
    expect(h.noServidor).not.toHaveBeenCalled();
  });

  it('null only when the server confirms the absence, asked once', async () => {
    h.noServidor.mockResolvedValue(() => false);
    await expect(lerDocConferido(ref)).resolves.toBeNull();
    expect(h.noServidor).toHaveBeenCalledOnce();
  });

  it('a miss from a damaged cache (fromCache: false) is not an absence', async () => {
    h.noServidor.mockResolvedValue(() => true);
    await expect(lerDocConferido(ref)).rejects.toMatchObject({
      name: 'RegistroNaoConferidoError',
      motivo: 'cache-danificado',
    });
  });

  it('offline, on either read, is "no answer"', async () => {
    h.noServidor.mockRejectedValue(offline());
    await expect(lerDocConferido(ref)).rejects.toMatchObject({ motivo: 'sem-resposta' });
    h.getDoc.mockRejectedValue(offline());
    await expect(lerDocConferido(ref)).rejects.toMatchObject({ motivo: 'sem-resposta' });
    expect(h.noServidor).toHaveBeenCalledOnce();
  });

  it('a check that never settles ends as "no answer"', async () => {
    vi.useFakeTimers();
    h.pendentes.mockReturnValue(new Promise(() => {}));
    const lido = expect(lerDocConferido(ref)).rejects.toMatchObject({ motivo: 'sem-resposta' });
    await vi.advanceTimersByTimeAsync(SERVER_ANSWER_TIMEOUT_MS);
    await lido;
  });

  it('NEAR-MISS: a refused read stays the refusal it is', async () => {
    const recusa = new FirebaseError('permission-denied', 'no');
    h.noServidor.mockRejectedValue(recusa);
    await expect(lerDocConferido(ref)).rejects.toBe(recusa);
  });
});
