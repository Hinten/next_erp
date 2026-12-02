/**
 * `orcamentoPrecoReconcile.ts` (master plan step 13, PR 13-f1): the price units' worst cases and
 * the shared rule — a unit starts only while its worst case still ends inside the slice's 70 s.
 */
import { describe, expect, it } from 'vitest';

import {
  PIOR_CASO_LEITURA_PRECO_RECONCILE_LI_MS,
  PIOR_CASO_UNIDADE_PRECO_RECONCILE_LI_MS,
  UNIDADE_LEITURA_PRECO_RECONCILE_LI,
  UNIDADE_PRECO_RECONCILE_LI,
  abrirOrcamentoPrecoReconcileLi,
  cabeLeituraPrecoReconcileLi,
} from './orcamentoPrecoReconcile';
import { PIOR_CASO_UNIDADE_RECONCILE_LI_MS } from './orcamentoReconcile';

describe('the price units’ budget', () => {
  it('the rows, pinned: the end PAIR is the stock end plus the price end', () => {
    expect(PIOR_CASO_UNIDADE_PRECO_RECONCILE_LI_MS).toEqual({
      paisPreco: 20_000,
      fimPreco: 20_000,
      fimComPreco: 40_000,
    });
    expect(PIOR_CASO_UNIDADE_PRECO_RECONCILE_LI_MS.fimComPreco).toBe(
      PIOR_CASO_UNIDADE_RECONCILE_LI_MS.fim + PIOR_CASO_UNIDADE_PRECO_RECONCILE_LI_MS.fimPreco,
    );
  });

  it('a unit fits only while elapsed + its worst case ≤ 70 s — exactly at the edge it fits', () => {
    const agora = { ms: 0 };
    const o = abrirOrcamentoPrecoReconcileLi(() => agora.ms, 0);
    agora.ms = 30_000;
    expect(o.cabe(UNIDADE_PRECO_RECONCILE_LI.fimComPreco)).toBe(true);
    agora.ms = 30_001;
    expect(o.cabe(UNIDADE_PRECO_RECONCILE_LI.fimComPreco)).toBe(false);
    expect(o.cabe(UNIDADE_PRECO_RECONCILE_LI.paisPreco)).toBe(true);
    agora.ms = 50_001;
    expect(o.cabe(UNIDADE_PRECO_RECONCILE_LI.paisPreco)).toBe(false);
  });

  it('a unit with no row is a TypeError (only an untyped caller can pass one)', () => {
    const o = abrirOrcamentoPrecoReconcileLi(() => 0, 0);
    expect(() => o.cabe('outra' as never)).toThrow(TypeError);
  });
});

describe('the store read’s units (PR 13-f2): a table of their own', () => {
  it('the rows, pinned: a call is the stock call row (the SAME constant), the buckets 20 s', () => {
    expect(PIOR_CASO_LEITURA_PRECO_RECONCILE_LI_MS).toEqual({
      chamadaPreco: 22_000,
      baldesPreco: 20_000,
    });
    expect(PIOR_CASO_LEITURA_PRECO_RECONCILE_LI_MS.chamadaPreco).toBe(
      PIOR_CASO_UNIDADE_RECONCILE_LI_MS.chamada,
    );
  });

  it('the units are SUMMED: a call alone fits until 48 s elapsed, buckets + call until 28 s — exactly at the edge it fits', () => {
    const agora = { ms: 0 };
    const cabe = (unidades: Parameters<typeof cabeLeituraPrecoReconcileLi>[2]) =>
      cabeLeituraPrecoReconcileLi(() => agora.ms, 0, unidades);
    const ambos = [
      UNIDADE_LEITURA_PRECO_RECONCILE_LI.baldesPreco,
      UNIDADE_LEITURA_PRECO_RECONCILE_LI.chamadaPreco,
    ];
    agora.ms = 28_000;
    expect(cabe(ambos)).toBe(true);
    agora.ms = 28_001;
    expect(cabe(ambos)).toBe(false);
    expect(cabe([UNIDADE_LEITURA_PRECO_RECONCILE_LI.chamadaPreco])).toBe(true);
    agora.ms = 48_000;
    expect(cabe([UNIDADE_LEITURA_PRECO_RECONCILE_LI.chamadaPreco])).toBe(true);
    agora.ms = 48_001;
    expect(cabe([UNIDADE_LEITURA_PRECO_RECONCILE_LI.chamadaPreco])).toBe(false);
  });

  it('a unit with no row is a TypeError, and the pinned table above has no store-read row', () => {
    expect(() => cabeLeituraPrecoReconcileLi(() => 0, 0, ['outra' as never])).toThrow(TypeError);
    expect(() => cabeLeituraPrecoReconcileLi(() => 0, 0, ['fimPreco' as never])).toThrow(TypeError);
    expect(Object.keys(PIOR_CASO_UNIDADE_PRECO_RECONCILE_LI_MS)).not.toContain('chamadaPreco');
  });
});
