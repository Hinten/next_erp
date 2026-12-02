import { describe, expect, it, vi } from 'vitest';
import { buildDevVariacoesWrites } from './seed-variacoes-dev';

vi.mock('./admin', () => ({ db: () => ({}) }));

const NOW = 1_764_460_800_000; // 2025-11-30T00:00:00Z in ms

describe('buildDevVariacoesWrites', () => {
  const { grupos, produtos } = buildDevVariacoesWrites(NOW);

  it('writes 1 parent + 6 Cartesian children with distinct ids', () => {
    expect(produtos).toHaveLength(7);
    expect(new Set(produtos.map((p) => p.id)).size).toBe(7);
    expect(produtos.filter((p) => p.data.paiId === null).map((p) => p.id)).toEqual([
      'dev-camiseta-pai',
    ]);
  });

  it('stamps every produto timestamp/ultimaModificacao as the ms-epoch INT (produtoSchema)', () => {
    for (const p of produtos) {
      expect(p.data.ultimaModificacao, p.id).toBe(NOW);
      expect(p.data.timestamp, p.id).toBe(NOW);
    }
  });

  it('near-miss: the ISO string of the same instant is NOT an accepted stamp', () => {
    // Firestore orders by type before value (numbers < strings), so the string
    // form of the SAME instant sorts above every numeric stamp under DESC. The
    // assertion above must tell the two apart.
    const iso = new Date(NOW).toISOString();
    for (const p of produtos) {
      expect(p.data.ultimaModificacao).not.toBe(iso);
      expect(typeof p.data.ultimaModificacao).toBe('number');
      expect(typeof p.data.timestamp).toBe('number');
    }
  });

  it('keeps grupoDeVariacoes stamps on the same ms clock', () => {
    for (const g of grupos) {
      expect(g.data.timestamp).toBe(NOW);
      for (const v of g.data.variacoes as { timestamp: unknown }[]) expect(v.timestamp).toBe(NOW);
    }
  });
});
