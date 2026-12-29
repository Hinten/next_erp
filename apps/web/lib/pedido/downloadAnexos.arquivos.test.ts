import { afterEach, describe, expect, it, vi } from 'vitest';
import { FirebaseError } from 'firebase/app';
import type { Firestore } from 'firebase/firestore';
import { FILETYPE, type Arquivo, type Pedido, type Produto } from '@delfrance/schemas';

import { createMemoryArquivoCache } from '@/lib/arquivos/localArquivoCache';

/**
 * The DEFAULT arquivo loader of "Download Anexos" — the path `downloadAnexos`
 * takes when no `loadArquivos` seam is injected, which is the one the app runs.
 *
 * It reads every arquivo with its own `getDoc`, so a record the user may not
 * read costs that file and the rest still downloads. The sibling
 * `downloadAnexos.test.ts` covers the orchestration through the seams and is
 * unchanged; this file mocks the SDK instead, because the seam cannot show
 * which read the default makes.
 */
const { getDoc, getDocsByIds } = vi.hoisted(() => ({ getDoc: vi.fn(), getDocsByIds: vi.fn() }));

vi.mock('firebase/firestore', async () => {
  const actual = await vi.importActual<typeof import('firebase/firestore')>('firebase/firestore');
  return { ...actual, getDoc };
});
vi.mock('@delfrance/storage', () => ({
  arquivoCollection: { docRef: (_db: unknown, _ctx: unknown, id: string) => ({ id }) },
}));
vi.mock('@/lib/data/getDocsByIds', () => ({ getDocsByIds }));

// Import AFTER the mocks are registered.
import { pedidoCollection } from '@/lib/data/pedidoCollection';
import { produtoCollection } from '@/lib/data/produtoCollection';
import { ARQUIVO_READ_CONCURRENCY, downloadAnexos, loadArquivosById } from './downloadAnexos';

const db = {} as Firestore;

function arquivo(id: string): Arquivo {
  return {
    filename: `${id}.pdf`,
    originalFilename: `${id}.pdf`,
    contentType: 'application/pdf',
    url: `https://files.example/${id}`,
    filetype: FILETYPE.document,
    filepath: null,
    externalIds: [],
    criadoEm: 0,
    resizeState: null,
    uploadState: 'finalized',
    markedForDeletionAt: null,
  } as Arquivo;
}

const denied = () => new FirebaseError('permission-denied', 'Missing or insufficient permissions.');

/**
 * `getDoc` answers from `stored`; an id in `failures` rejects instead. An id in
 * neither is a document that does not exist.
 */
function installArquivos(
  stored: readonly string[],
  failures: Readonly<Record<string, Error>> = {},
): void {
  getDoc.mockImplementation(async (ref: { id: string }) => {
    const failure = failures[ref.id];
    if (failure) throw failure;
    const exists = stored.includes(ref.id);
    return { exists: () => exists, data: () => (exists ? arquivo(ref.id) : undefined) };
  });
}

/** One pedido with one produto that carries these attachments, read through `getDocsByIds`. */
function installPedido(anexoIds: readonly string[]): void {
  const pedido = {
    itens: { p1: [{ produtoUid: 'p1', quantidade: 1, ordem: 0, precoDeVenda: 1 }] },
  } as unknown as Pedido;
  const produto = {
    nome: 'p',
    paiId: null,
    anexos: anexoIds.map((id) => ({ arquivoOuterRef: `arquivos/${id}` })),
  } as Produto;
  getDocsByIds.mockImplementation(async (_db: unknown, handle: unknown) => {
    if (handle === pedidoCollection) return new Map([['ped-1', pedido]]);
    if (handle === produtoCollection) return new Map([['p1', produto]]);
    throw new Error('arquivos must be read one document at a time, never listed');
  });
}

function download(save = vi.fn()) {
  return downloadAnexos(db, ['ped-1'], {
    cache: createMemoryArquivoCache(),
    save,
    delayMs: 0,
    fetchImpl: async () => new Response(new Uint8Array([1]).buffer, { status: 200 }),
  });
}

const readIds = () => getDoc.mock.calls.map(([ref]) => (ref as { id: string }).id);

afterEach(() => {
  getDoc.mockReset();
  getDocsByIds.mockReset();
});

describe('downloadAnexos — the default arquivo loader', () => {
  it('reads each arquivo with its own getDoc and downloads them all', async () => {
    installPedido(['a1', 'a2', 'a3']);
    installArquivos(['a1', 'a2', 'a3']);
    const save = vi.fn();

    const result = await download(save);

    expect(result).toEqual({
      downloaded: 3,
      fromCache: 0,
      skipped: 0,
      errors: [],
      noneFound: false,
    });
    expect(save).toHaveBeenCalledTimes(3);
    // One point read per distinct attachment — no more than the query returned.
    expect(readIds().sort()).toEqual(['a1', 'a2', 'a3']);
    // Pedidos and produtos still load in bulk; arquivos are never listed.
    expect(getDocsByIds.mock.calls.map(([, handle]) => handle)).toEqual([
      pedidoCollection,
      produtoCollection,
    ]);
  });

  it('reports a record that may not be read and still downloads the rest', async () => {
    installPedido(['a1', 'refused', 'a3']);
    installArquivos(['a1', 'a3'], { refused: denied() });
    const save = vi.fn();

    const result = await download(save);

    expect(result.downloaded).toBe(2);
    expect(result.skipped).toBe(1);
    expect(result.noneFound).toBe(false);
    expect(result.errors).toEqual(['Arquivo refused sem permissão de leitura']);
    expect(save).toHaveBeenCalledTimes(2);
  });

  // The near-miss on the message: a document that does not exist is not a refusal.
  it('keeps reporting a missing record as not found', async () => {
    installPedido(['a1', 'gone']);
    installArquivos(['a1']);

    const result = await download();

    expect(result.downloaded).toBe(1);
    expect(result.errors).toEqual(['Arquivo gone não encontrado']);
  });

  it('is a failure, not "none found", when every record is refused', async () => {
    installPedido(['r1', 'r2']);
    installArquivos([], { r1: denied(), r2: denied() });
    const save = vi.fn();

    const result = await download(save);

    expect(result).toEqual({
      downloaded: 0,
      fromCache: 0,
      skipped: 2,
      errors: ['Arquivo r1 sem permissão de leitura', 'Arquivo r2 sem permissão de leitura'],
      noneFound: false,
    });
    expect(save).not.toHaveBeenCalled();
  });

  // The near-miss on the code: any other failure is an outage and must surface.
  it('rejects on every OTHER FirebaseError and saves nothing', async () => {
    installPedido(['a1', 'offline']);
    installArquivos(['a1'], { offline: new FirebaseError('unavailable', 'Backend unavailable') });
    const save = vi.fn();

    await expect(download(save)).rejects.toThrow('Backend unavailable');
    expect(save).not.toHaveBeenCalled();
  });

  it('rejects on a non-Firebase error untouched', async () => {
    installPedido(['a1']);
    installArquivos([], { a1: new TypeError('boom') });

    await expect(download()).rejects.toBeInstanceOf(TypeError);
  });

  // The code alone is not the test: an error that merely carries the same
  // `code` is not a FirebaseError, and fails the action like any other.
  it('rejects on a non-Firebase error that carries the same code', async () => {
    installPedido(['a1', 'odd']);
    const lookalike = Object.assign(new Error('not from the SDK'), { code: 'permission-denied' });
    installArquivos(['a1'], { odd: lookalike });
    const save = vi.fn();

    await expect(download(save)).rejects.toBe(lookalike);
    expect(save).not.toHaveBeenCalled();
  });
});

describe('loadArquivosById', () => {
  const ids = Array.from({ length: 40 }, (_, i) => `a${String(i).padStart(2, '0')}`);

  it('reads every distinct id exactly once, with a bounded number in flight', async () => {
    let inFlight = 0;
    let peak = 0;
    getDoc.mockImplementation(async (ref: { id: string }) => {
      inFlight += 1;
      peak = Math.max(peak, inFlight);
      await new Promise((resolve) => setTimeout(resolve, 1));
      inFlight -= 1;
      return { exists: () => true, data: () => arquivo(ref.id) };
    });

    const { arquivos, denied: refused } = await loadArquivosById(db, [...ids, ids[0]!, '']);

    expect([...arquivos.keys()].sort()).toEqual(ids);
    expect(refused.size).toBe(0);
    expect(readIds().sort()).toEqual(ids);
    // Near-miss on both sides: concurrent, but never unbounded.
    expect(peak).toBeGreaterThan(1);
    expect(peak).toBeLessThanOrEqual(ARQUIVO_READ_CONCURRENCY);
  });

  it('separates the refused ids from the missing ones', async () => {
    installArquivos(['a1'], { r1: denied() });

    const { arquivos, denied: refused } = await loadArquivosById(db, ['a1', 'r1', 'gone']);

    expect([...arquivos.keys()]).toEqual(['a1']);
    expect([...refused]).toEqual(['r1']);
  });

  it('makes no read for an empty id list', async () => {
    const { arquivos, denied: refused } = await loadArquivosById(db, []);
    expect(arquivos.size).toBe(0);
    expect(refused.size).toBe(0);
    expect(getDoc).not.toHaveBeenCalled();
  });

  it('stops issuing reads once one has failed for another reason', async () => {
    getDoc.mockImplementation(async (ref: { id: string }) => {
      if (ref.id === ids[0]) throw new FirebaseError('unavailable', 'Backend unavailable');
      await new Promise((resolve) => setTimeout(resolve, 5));
      return { exists: () => true, data: () => arquivo(ref.id) };
    });

    await expect(loadArquivosById(db, ids)).rejects.toBeInstanceOf(FirebaseError);
    // Let the reads still in flight settle before counting.
    await new Promise((resolve) => setTimeout(resolve, 50));
    // The first wave is all that ever started: 40 ids, never more than the bound.
    expect(getDoc).toHaveBeenCalledTimes(ARQUIVO_READ_CONCURRENCY);
  });
});
