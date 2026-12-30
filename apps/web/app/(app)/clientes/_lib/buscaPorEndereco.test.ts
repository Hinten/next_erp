import { describe, expect, it, vi } from 'vitest';
import type { Firestore } from 'firebase/firestore';

const h = vi.hoisted(() => ({ execute: vi.fn() }));
vi.mock('firebase/firestore/pipelines', () => ({
  execute: h.execute,
  or: vi.fn(),
  regexContains: vi.fn(),
}));
vi.mock('@delfrance/data/pipeline-queries', () => ({
  buildSimilarityPattern: (term: string) => term,
  isPipelineSupported: () => true,
}));

import { searchClienteIdsByEndereco } from './buscaPorEndereco';

const pipeline = {
  collectionGroup: () => pipeline,
  where: () => pipeline,
  limit: () => pipeline,
};
const db = { pipeline: () => pipeline } as unknown as Firestore;
const resultado = (clienteId: string) => ({ ref: { parent: { parent: { id: clienteId } } } });

describe('searchClienteIdsByEndereco', () => {
  it('returns each cliente once and skips addresses registered without one', async () => {
    h.execute.mockResolvedValue({
      results: ['NAO_INFORMADO', 'c1', 'NAO_INFORMADO', 'c1', 'c2'].map(resultado),
    });
    expect(await searchClienteIdsByEndereco(db, 'paulista')).toEqual(['c1', 'c2']);
  });
});
