import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Firestore } from 'firebase/firestore';

const h = vi.hoisted(() => ({ execute: vi.fn(), estagios: [] as unknown[][] }));
vi.mock('firebase/firestore/pipelines', () => ({
  execute: h.execute,
  documentId: (e: unknown) => `documentId(${String(e)})`,
  parent: (e: unknown) => `parent(${String(e)})`,
  field: (nome: string) => nome,
  notEqual: (e: unknown, valor: unknown) => `${String(e)} != ${String(valor)}`,
  or: () => 'termo',
  regexContains: vi.fn(),
}));
vi.mock('@delfrance/data/pipeline-queries', () => ({
  buildSimilarityPattern: (term: string) => term,
  isPipelineSupported: () => true,
}));

import { searchClienteIdsByEndereco } from './buscaPorEndereco';

const estagio =
  (nome: string) =>
  (...args: unknown[]) => {
    h.estagios.push([nome, ...args]);
    return pipeline;
  };
const pipeline: Record<string, unknown> = {
  collectionGroup: estagio('collectionGroup'),
  where: estagio('where'),
  limit: estagio('limit'),
};
const db = { pipeline: () => pipeline } as unknown as Firestore;
const resultado = (clienteId: string) => ({ ref: { parent: { parent: { id: clienteId } } } });

beforeEach(() => {
  h.estagios = [];
});

describe('searchClienteIdsByEndereco', () => {
  it('returns each cliente once', async () => {
    h.execute.mockResolvedValue({ results: ['c1', 'c1', 'c2'].map(resultado) });
    expect(await searchClienteIdsByEndereco(db, 'paulista')).toEqual(['c1', 'c2']);
  });

  // After the limit, each of them would still take the place of a real cliente.
  it('drops addresses registered without a cliente BEFORE the scan limit', async () => {
    h.execute.mockResolvedValue({ results: [] });
    await searchClienteIdsByEndereco(db, 'paulista');
    expect(h.estagios).toEqual([
      ['collectionGroup', 'enderecos'],
      ['where', 'termo'],
      ['where', 'documentId(parent(__name__)) != NAO_INFORMADO'],
      ['limit', 200],
    ]);
  });
});
