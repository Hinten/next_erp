import type { Firestore } from 'firebase-admin/firestore';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { buscarFamiliasPorTexto } from './buscaTexto';

function banco(achados: { id: string; paiId?: unknown }[]) {
  const buscas: unknown[] = [];
  const pipeline = {
    collection: () => pipeline,
    search: (o: unknown) => (buscas.push(o), pipeline),
    limit: () => pipeline,
    execute: async () => ({
      results: achados.map(({ id, ...dados }) => ({ ref: { id }, data: () => dados })),
    }),
  };
  return { db: { pipeline: () => pipeline } as unknown as Firestore, buscas };
}

afterEach(() => void vi.unstubAllEnvs());

describe('buscarFamiliasPorTexto', () => {
  it('answers each family once, by the parent', async () => {
    vi.stubEnv('FIRESTORE_EMULATOR_HOST', '');
    const { db } = banco([{ id: 'v1', paiId: 'p' }, { id: 'v2', paiId: 'p' }, { id: 'q' }]);
    expect(await buscarFamiliasPorTexto(db, 'camiseta')).toEqual({
      ids: ['p', 'q'],
      truncado: false,
    });
  });

  it('sends the words without the operators', async () => {
    vi.stubEnv('FIRESTORE_EMULATOR_HOST', '');
    const { db, buscas } = banco([]);
    await buscarFamiliasPorTexto(db, ' "camiseta" -preta ');
    await buscarFamiliasPorTexto(db, 'camisetas preta');
    // Plural and singular stay two different searches.
    expect(buscas).toEqual([{ query: 'camiseta preta' }, { query: 'camisetas preta' }]);
  });

  it('asks nothing when no word is left, or on the emulator', async () => {
    const { db, buscas } = banco([{ id: 'q' }]);
    vi.stubEnv('FIRESTORE_EMULATOR_HOST', '');
    expect(await buscarFamiliasPorTexto(db, '"-"')).toEqual({ ids: [], truncado: false });
    vi.stubEnv('FIRESTORE_EMULATOR_HOST', 'localhost:1');
    expect(await buscarFamiliasPorTexto(db, 'camiseta')).toEqual({ ids: [], truncado: false });
    expect(buscas).toEqual([]);
  });
});
