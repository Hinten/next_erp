import { FirebaseError } from 'firebase/app';
import { getDoc, type DocumentReference } from 'firebase/firestore';
import { SERVER_ANSWER_TIMEOUT_MS, existsOnServer } from '@delfrance/ui';

/**
 * What the server said about a document that a one-shot read did not find:
 *
 * - `ausente` — there is no such document.
 * - `cache-danificado` — the document EXISTS; this browser's cache reports it as deleted.
 * - `sem-resposta` — the server did not answer, so nothing is known.
 */
export type Ausencia = 'ausente' | 'cache-danificado' | 'sem-resposta';

/**
 * The one-shot twin of `useRecordPresence`: call it only after a `getDoc` came back empty.
 * `getDoc` uses the same listener as `onSnapshot`, so its empty answer is not proof of
 * absence, `fromCache: false` included. Costs one document read.
 *
 * Gives up after `SERVER_ANSWER_TIMEOUT_MS`: offline with unsent writes, `existsOnServer`
 * does not settle.
 *
 * @throws FirebaseError any refusal other than `unavailable` (e.g. `permission-denied`)
 */
export async function conferirAusencia(ref: DocumentReference<unknown>): Promise<Ausencia> {
  let relogio: ReturnType<typeof setTimeout> | undefined;
  const limite = new Promise<'sem-resposta'>((resolve) => {
    relogio = setTimeout(() => resolve('sem-resposta'), SERVER_ANSWER_TIMEOUT_MS);
  });
  try {
    const resposta = await Promise.race([existsOnServer(ref), limite]);
    if (resposta === 'sem-resposta') return resposta;
    return resposta ? 'cache-danificado' : 'ausente';
  } catch (err) {
    if (err instanceof FirebaseError && err.code === 'unavailable') return 'sem-resposta';
    throw err;
  } finally {
    clearTimeout(relogio);
  }
}

/** A document was not found, but the server did not confirm that it is gone. */
export class RegistroNaoConferidoError extends Error {
  constructor(readonly motivo: Exclude<Ausencia, 'ausente'>) {
    super(
      motivo === 'cache-danificado'
        ? 'O registro existe, mas o cache deste navegador está desatualizado e o mostra como excluído. Use «Limpar cache» → «Limpeza completa», no menu lateral.'
        : 'Não foi possível conferir o registro no servidor. Isso não significa que ele foi excluído.',
    );
    this.name = 'RegistroNaoConferidoError';
  }
}

/**
 * After a read found nothing: returns only when the SERVER confirmed that the document does not
 * exist. Costs one document read.
 *
 * @throws RegistroNaoConferidoError when that could not be confirmed
 */
export async function exigirAusencia(ref: DocumentReference<unknown>): Promise<void> {
  const ausencia = await conferirAusencia(ref);
  if (ausencia !== 'ausente') throw new RegistroNaoConferidoError(ausencia);
}

/**
 * TanStack `retry` for a query built on {@link lerDocConferido}: up to `max` retries, but none for
 * a {@link RegistroNaoConferidoError} — it already waited for the server, or paid for its answer.
 */
export const retryConferido =
  (max: number) =>
  (falhas: number, err: Error): boolean =>
    !(err instanceof RegistroNaoConferidoError) && falhas < max;

/**
 * `getDoc` whose `null` means that the SERVER confirmed that the document does not exist.
 *
 * @throws RegistroNaoConferidoError when that could not be confirmed
 */
export async function lerDocConferido<T>(ref: DocumentReference<T>): Promise<T | null> {
  try {
    const snap = await getDoc(ref);
    if (snap.exists()) return snap.data();
  } catch (err) {
    // Offline, `getDoc` REJECTS a document that the cache does not hold.
    if (err instanceof FirebaseError && err.code === 'unavailable') {
      throw new RegistroNaoConferidoError('sem-resposta');
    }
    throw err;
  }
  await exigirAusencia(ref);
  return null;
}
