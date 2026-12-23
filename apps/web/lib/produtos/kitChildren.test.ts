import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Firestore } from 'firebase/firestore';
import { MemoryFirestore } from '@delfrance/data/testing';
import { AfterSaveBlockedError } from '@delfrance/ui';
import { commitChildKitEdits, exigirComposicaoDasVariacoes } from './kitChildren';

const h = vi.hoisted(() => ({ memory: undefined as MemoryFirestore | undefined }));
const db = {} as Firestore;

vi.mock('firebase/firestore', async (importOriginal) => ({
  ...(await importOriginal<typeof import('firebase/firestore')>()),
  getDocFromServer: async (ref: { path: string }) => {
    const data = h.memory!.docs('produtos').get(ref.path.split('/').at(-1)!);
    return { data: () => data };
  },
  getDocsFromServer: async ({ paiId }: { paiId: string }) => ({
    docs: [...h.memory!.docs('produtos')]
      .filter(([, data]) => data.paiId === paiId)
      .map(([id, data]) => ({ id, data: () => data })),
  }),
  runTransaction: (_db: unknown, callback: Parameters<MemoryFirestore['runTransaction']>[0]) =>
    h.memory!.runTransaction((tx) =>
      callback({
        ...tx,
        get: async (ref) => ({
          ...(await tx.get(ref)),
          ref,
          id: ref.path.split('/').at(-1),
        }),
      }),
    ),
}));

vi.mock('@delfrance/data', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@delfrance/data')>()),
  buildQuery: (_ref: unknown, [paiId]: [string]) => ({ paiId }),
  whereEqual: (_field: string, value: string) => value,
}));

vi.mock('@/lib/data/produtoCollection', () => ({
  produtoCollection: {
    ref: () => ({}),
    docRef: (_db: unknown, _context: unknown, id: string) => h.memory!.doc(`produtos/${id}`),
  },
}));

const entry = { quantidade: 2, limitarEstoque: true, timestamp: null };
const oldRecipe = { old: entry };
const replacement = { replacement: entry };

function seed(id: string, data: Record<string, unknown>) {
  h.memory!.seed('produtos', id, data);
}

function saved(id: string) {
  return h.memory!.docs('produtos').get(id);
}

beforeEach(() => {
  h.memory = new MemoryFirestore();
  seed('p1', { ehKit: true, ehKitVirtual: true, componentesKit: replacement });
  for (const id of ['c1', 'c2']) {
    seed(id, {
      paiId: 'p1',
      ehKit: true,
      ehKitVirtual: true,
      componentesKit: oldRecipe,
      componentesKitKeys: ['old'],
    });
  }
});

describe('commitChildKitEdits', () => {
  it('blocks recipe saves if the parent stopped being a kit', async () => {
    seed('p1', { ehKit: false, ehKitVirtual: false });
    await expect(
      commitChildKitEdits(db, 'p1', {
        recipes: [{ id: 'c1', baseline: oldRecipe, componentesKit: replacement }],
        mirrorSoleMember: false,
      }),
    ).rejects.toBeInstanceOf(AfterSaveBlockedError);
    expect(saved('c1')?.componentesKit).toEqual(oldRecipe);
  });

  it('rejects all recipe writes when a child recipe changed since the draft began', async () => {
    const concurrent = { old: { ...entry, quantidade: 3 } };
    const memory = h.memory!;
    memory.occ.beforeCommit = async () => {
      memory.occ.beforeCommit = null;
      await memory.runTransaction((tx) => {
        tx.update(memory.doc('produtos/c2'), { componentesKit: concurrent });
        return Promise.resolve();
      });
    };
    await expect(
      commitChildKitEdits(db, 'p1', {
        recipes: [
          { id: 'c1', baseline: oldRecipe, componentesKit: replacement },
          { id: 'c2', baseline: oldRecipe, componentesKit: null },
        ],
        mirrorSoleMember: false,
      }),
    ).rejects.toBeInstanceOf(AfterSaveBlockedError);
    expect(saved('c1')?.componentesKit).toEqual(oldRecipe);
    expect(saved('c2')?.componentesKit).toEqual(concurrent);
    expect(memory.occ.txLog).toContainEqual(
      expect.objectContaining({ phase: 'abort', conflictPath: 'produtos/c2' }),
    );
  });

  it('saves a variation-only edit even when the baseline map has a different key order', async () => {
    const baseline = { a: entry, b: entry };
    seed('c1', { ...saved('c1'), componentesKit: { b: entry, a: entry } });
    await commitChildKitEdits(db, 'p1', {
      recipes: [{ id: 'c1', baseline, componentesKit: oldRecipe }],
      mirrorSoleMember: false,
    });
    expect(saved('c1')).toMatchObject({ componentesKit: oldRecipe, componentesKitKeys: ['old'] });
    expect(saved('c2')?.componentesKit).toEqual(oldRecipe);
    expect(saved('p1')?.componentesKit).toEqual(replacement);
  });

  it('mirrors the rebuilt parent recipe onto the sole sellable member on reset', async () => {
    seed('p1', { ...saved('p1'), filhoUnicoId: 'c1' });
    await commitChildKitEdits(db, 'p1', {
      recipes: [{ id: 'c1', baseline: oldRecipe, componentesKit: null }],
      mirrorSoleMember: true,
    });
    expect(saved('c1')).toMatchObject({
      ehKit: true,
      ehKitVirtual: true,
      componentesKit: replacement,
      componentesKitKeys: ['replacement'],
    });
  });

  it('keeps the rebuilt recipe of a single explicit variation on reset', async () => {
    seed('p1', { ...saved('p1'), filhoUnicoId: 'c1' });
    seed('c1', { ...saved('c1'), variacoesUid: ['documents/grupoDeVariacoes/t/variacoes/p'] });
    const rebuilt = { sizeP: entry };
    await commitChildKitEdits(db, 'p1', {
      recipes: [{ id: 'c1', baseline: oldRecipe, componentesKit: rebuilt }],
      mirrorSoleMember: true,
    });
    expect(saved('c1')).toMatchObject({ componentesKit: rebuilt, componentesKitKeys: ['sizeP'] });
  });

  it('writes the kit flags with the recipe, repairing a variation stored as a non-kit', async () => {
    seed('c1', { ...saved('c1'), ehKit: false, ehKitVirtual: false, componentesKit: null });
    seed('c2', { ...saved('c2'), ehKit: false });
    await commitChildKitEdits(db, 'p1', {
      recipes: [{ id: 'c1', baseline: null, componentesKit: replacement }],
      mirrorSoleMember: false,
    });
    expect(saved('c1')).toMatchObject({
      ehKit: true,
      ehKitVirtual: true,
      componentesKit: replacement,
    });
    // NEAR-MISS: a variation this save does not edit is left alone.
    expect(saved('c2')?.ehKit).toBe(false);
  });
});

describe('exigirComposicaoDasVariacoes', () => {
  it('names a variation another operator added without components', async () => {
    seed('c3', { paiId: 'p1', nome: 'Kit G', sku: 'KIT-G', componentesKit: null });
    const check = exigirComposicaoDasVariacoes(db, 'p1');
    await expect(check).rejects.toBeInstanceOf(AfterSaveBlockedError);
    await expect(check).rejects.toThrow('Sem componentes: KIT-G – Kit G.');
  });

  it('passes a complete family', async () => {
    await expect(exigirComposicaoDasVariacoes(db, 'p1')).resolves.toBeUndefined();
  });

  it('passes when the parent stopped being a kit meanwhile', async () => {
    seed('p1', { ehKit: false });
    seed('c1', { paiId: 'p1', componentesKit: null });
    await expect(exigirComposicaoDasVariacoes(db, 'p1')).resolves.toBeUndefined();
  });

  it('exempts the hidden sole member ⟷ NEAR-MISS a single real variation', async () => {
    seed('p2', {
      nome: 'Kit',
      sku: 'K',
      ehKit: true,
      filhoUnicoId: 'm',
      componentesKit: oldRecipe,
    });
    seed('m', { paiId: 'p2', nome: 'Kit', sku: 'K', ordem: null, componentesKit: null });
    await expect(exigirComposicaoDasVariacoes(db, 'p2')).resolves.toBeUndefined();
    seed('m', {
      ...saved('m'),
      nome: 'Kit P',
      sku: 'K-P',
      ordem: 0,
      variacoesUid: ['documents/grupoDeVariacoes/t/variacoes/p'],
    });
    await expect(exigirComposicaoDasVariacoes(db, 'p2')).rejects.toThrow('K-P – Kit P');
  });
});
