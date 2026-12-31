import { describe, expect, it } from 'vitest';
import { sanitizeSearchDsl } from './buscaProduto';

describe('sanitizeSearchDsl', () => {
  // ⚠️ BOTH HALVES, deliberately. This function decides which two terms are the
  // SAME query, and a test that only shows it folding cannot show where the fold
  // STOPS — the failure mode is folding too much, silently, which is why the
  // repo keeps an equivalence-fold inventory at all.

  it('folds a term whose operators the DSL would have read as syntax', () => {
    // The hazard, on a real catalogue name: the hyphen is documented negation,
    // so raw this asks for "Porta, but NOT lápis".
    expect(sanitizeSearchDsl('Porta-lápis')).toBe('Porta lápis');
    expect(sanitizeSearchDsl('Camiseta  Polo')).toBe('Camiseta Polo');
    expect(sanitizeSearchDsl('  Bandeja  ')).toBe('Bandeja');
    expect(sanitizeSearchDsl('"Camiseta" (Polo)')).toBe('Camiseta Polo');
  });

  it('keeps NEAR-MISSES distinct — the analyzer relates them, not this', () => {
    // Singular and plural must arrive as different DSL strings. Stemming is a
    // property of the pt-BR index and happens at QUERY time; folding them here
    // would move a measured backend behaviour into untested string code.
    expect(sanitizeSearchDsl('Camiseta')).not.toBe(sanitizeSearchDsl('Camisetas'));
    // Accents survive. Measured on staging, folding is INCONSISTENT across
    // words (`Leao` reaches `Leão`, `Ceramica` does not reach `Cerâmica`), so
    // stripping them here would replace a partial backend behaviour with a
    // total one and change which rows come back.
    expect(sanitizeSearchDsl('Leão')).toBe('Leão');
    expect(sanitizeSearchDsl('Leão')).not.toBe(sanitizeSearchDsl('Leao'));
    // Case survives too: the analyzer lowercases, this does not pretend to.
    expect(sanitizeSearchDsl('Bandeja')).not.toBe(sanitizeSearchDsl('bandeja'));
  });

  it('returns undefined when nothing searchable survives', () => {
    // A term of pure operators must not become the empty DSL string, which
    // `documentMatches('')` would send as a query matching who-knows-what.
    expect(sanitizeSearchDsl('')).toBeUndefined();
    expect(sanitizeSearchDsl('   ')).toBeUndefined();
    expect(sanitizeSearchDsl('---')).toBeUndefined();
    expect(sanitizeSearchDsl('"" ()')).toBeUndefined();
  });
});
