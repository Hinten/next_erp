/**
 * `orcamentoPrecoReconcile.ts`, the price QUEUE phase's table (master plan step 13, PR 13-f3): its
 * two rows — the batch the stock queue's own row, by identity — and the shared rule at its edges.
 * The 13-f1 and 13-f2 tables never move.
 */
import { describe, expect, it } from 'vitest';

import {
  PIOR_CASO_FILA_PRECO_RECONCILE_LI_MS,
  PIOR_CASO_LEITURA_PRECO_RECONCILE_LI_MS,
  PIOR_CASO_UNIDADE_PRECO_RECONCILE_LI_MS,
  UNIDADE_FILA_PRECO_RECONCILE_LI,
  type UnidadeFilaPrecoReconcileLi,
  cabeFilaPrecoReconcileLi,
} from './orcamentoPrecoReconcile';
import { PIOR_CASO_UNIDADE_RECONCILE_LI_MS } from './orcamentoReconcile';

describe('the price queue phase’s budget', () => {
  it('the rows, pinned: a start 20 s, a batch the stock queue batch’s own row (30 s)', () => {
    expect(PIOR_CASO_FILA_PRECO_RECONCILE_LI_MS).toEqual({
      filaPrecoInicio: 20_000,
      filaPrecoLote: 30_000,
    });
    expect(PIOR_CASO_FILA_PRECO_RECONCILE_LI_MS.filaPrecoLote).toBe(
      PIOR_CASO_UNIDADE_RECONCILE_LI_MS.lote,
    );
  });

  it.each([
    [39_999, true],
    [40_000, true],
    [40_001, false],
  ] as const)('a batch (30 s) at %i ms elapsed ⇒ %s', (decorrido, cabe) => {
    expect(
      cabeFilaPrecoReconcileLi(
        () => 1_000 + decorrido,
        1_000,
        UNIDADE_FILA_PRECO_RECONCILE_LI.filaPrecoLote,
      ),
    ).toBe(cabe);
  });

  it('a start (20 s) fits up to 50 s elapsed, never after', () => {
    const inicio = UNIDADE_FILA_PRECO_RECONCILE_LI.filaPrecoInicio;
    expect(cabeFilaPrecoReconcileLi(() => 50_000, 0, inicio)).toBe(true);
    expect(cabeFilaPrecoReconcileLi(() => 50_001, 0, inicio)).toBe(false);
  });

  it('a unit with no row ⇒ TypeError', () => {
    expect(() =>
      cabeFilaPrecoReconcileLi(() => 0, 0, 'lote' as UnidadeFilaPrecoReconcileLi),
    ).toThrow(TypeError);
  });

  it('the 13-f1 and 13-f2 tables are unchanged', () => {
    expect(PIOR_CASO_UNIDADE_PRECO_RECONCILE_LI_MS).toEqual({
      paisPreco: 20_000,
      fimPreco: 20_000,
      fimComPreco: 40_000,
    });
    expect(PIOR_CASO_LEITURA_PRECO_RECONCILE_LI_MS).toEqual({
      chamadaPreco: 22_000,
      baldesPreco: 20_000,
    });
  });
});
