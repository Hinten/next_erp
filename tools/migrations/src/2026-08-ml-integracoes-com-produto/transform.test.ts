import { describe, expect, it } from 'vitest';

import {
  asStringArray,
  contaIdFromRef,
  contaRefEfetivaDaVariacao,
  normalizarCaminho,
  planContaOuterRefBackfill,
  planIntegracoesComProduto,
} from './transform';

const ML_A = 'conta-ml-a';
const ML_B = 'conta-ml-b';
const AMAZON = 'conta-amazon';
const CONTAS_ML = new Set([ML_A, ML_B]);

describe('asStringArray', () => {
  it('keeps strings, drops everything else, and de-duplicates first-seen', () => {
    expect(asStringArray([ML_A, 42, null, ML_A, '', ML_B])).toEqual([ML_A, ML_B]);
  });

  it('is empty for a missing or non-array field', () => {
    expect(asStringArray(undefined)).toEqual([]);
    expect(asStringArray('nope')).toEqual([]);
  });
});

describe('contaIdFromRef', () => {
  it('accepts both stored ref forms', () => {
    expect(contaIdFromRef(`documents/integracao/${ML_A}`)).toBe(ML_A);
    expect(contaIdFromRef(`integracao/${ML_A}`)).toBe(ML_A);
  });

  it('rejects a ref pointing anywhere else, and junk', () => {
    expect(contaIdFromRef('documents/produtos/p1')).toBeNull();
    expect(contaIdFromRef(null)).toBeNull();
    expect(contaIdFromRef(7)).toBeNull();
  });
});

describe('planIntegracoesComProduto', () => {
  it('adds a missing ML conta the links justify', () => {
    expect(planIntegracoesComProduto([], CONTAS_ML, new Set([ML_A]))).toEqual({
      from: [],
      to: [ML_A],
    });
  });

  it('drops an ML conta with no surviving link', () => {
    expect(planIntegracoesComProduto([ML_A], CONTAS_ML, new Set())).toEqual({
      from: [ML_A],
      to: [],
    });
  });

  it('NEVER touches a non-ML id — Amazon writes and reads this same array', () => {
    expect(planIntegracoesComProduto([AMAZON], CONTAS_ML, new Set())).toBeNull();
    expect(planIntegracoesComProduto([AMAZON], CONTAS_ML, new Set([ML_A]))).toEqual({
      from: [AMAZON],
      to: [AMAZON, ML_A],
    });
  });

  it('reconciles ML ids around a foreign one without disturbing it', () => {
    expect(planIntegracoesComProduto([ML_A, AMAZON, ML_B], CONTAS_ML, new Set([ML_B]))).toEqual({
      from: [ML_A, AMAZON, ML_B],
      to: [AMAZON, ML_B],
    });
  });

  it('is a no-op when the array already agrees — the idempotence the runbook checks', () => {
    expect(planIntegracoesComProduto([AMAZON, ML_A], CONTAS_ML, new Set([ML_A]))).toBeNull();
  });

  it('a second run over its own output writes nothing', () => {
    const primeira = planIntegracoesComProduto([ML_A], CONTAS_ML, new Set([ML_B]));
    expect(primeira).toEqual({ from: [ML_A], to: [ML_B] });
    expect(planIntegracoesComProduto(primeira!.to, CONTAS_ML, new Set([ML_B]))).toBeNull();
  });

  it('appends additions in sorted order so a re-run is byte-identical', () => {
    expect(planIntegracoesComProduto([], CONTAS_ML, new Set([ML_B, ML_A]))?.to).toEqual([
      ML_A,
      ML_B,
    ]);
  });

  it('leaves a legacy array that merely repeats an id alone — a duplicate is inert for arrayContains', () => {
    expect(planIntegracoesComProduto([ML_A, ML_A], CONTAS_ML, new Set([ML_A]))).toBeNull();
  });

  it('still reconciles a duplicated array when membership actually moved', () => {
    expect(planIntegracoesComProduto([ML_A, ML_A], CONTAS_ML, new Set([ML_B]))).toEqual({
      from: [ML_A],
      to: [ML_B],
    });
  });
});

describe('planContaOuterRefBackfill', () => {
  it('writes the canonical ref for a row that predates the field', () => {
    expect(planContaOuterRefBackfill(undefined, `integracao/${ML_A}`)).toBe(
      `documents/integracao/${ML_A}`,
    );
  });

  it('skips a row that already carries one', () => {
    expect(
      planContaOuterRefBackfill(`documents/integracao/${ML_A}`, `integracao/${ML_B}`),
    ).toBeNull();
  });

  it('skips rather than guesses when the parent link is gone', () => {
    expect(planContaOuterRefBackfill(undefined, null)).toBeNull();
  });

  it('skips an unparseable parent ref instead of writing junk', () => {
    expect(planContaOuterRefBackfill(undefined, 'integracao')).toBeNull();
  });
});

describe('contaRefEfetivaDaVariacao', () => {
  const PAI_A = `integracao/${ML_A}`;
  const conta = (armazenado: unknown, pai: string | null) =>
    contaIdFromRef(contaRefEfetivaDaVariacao(armazenado, pai));

  it('falls back to the parent for every "absent" stored shape — the same conta a stored canonical ref names', () => {
    const daPropria = conta(`documents/integracao/${ML_A}`, null);
    expect(daPropria).toBe(ML_A);
    for (const ausente of [undefined, null, '', 42, true, { path: 'x' }]) {
      expect(conta(ausente, PAI_A)).toBe(daPropria);
    }
  });

  it('near-miss: a NON-EMPTY unparseable child string is kept, never replaced by the parent', () => {
    expect(contaRefEfetivaDaVariacao('produtos/X', PAI_A)).toBe('produtos/X');
    expect(conta('produtos/X', PAI_A)).toBeNull();
    expect(conta('integracao', PAI_A)).toBeNull();
  });

  it("near-miss: the child's own conta wins over a different parent conta", () => {
    expect(conta(`integracao/${ML_B}`, PAI_A)).toBe(ML_B);
  });

  it('resolves to no conta when neither the child nor the parent names one', () => {
    expect(contaRefEfetivaDaVariacao(undefined, null)).toBeNull();
    expect(contaRefEfetivaDaVariacao('', null)).toBeNull();
  });

  it('whenever the backfill fires, membership resolves to the conta it writes', () => {
    const pais = [PAI_A, `documents/integracao/${ML_B}`, 'integracao', null];
    for (const armazenado of [undefined, null, '', 42, `integracao/${ML_A}`, 'produtos/X']) {
      for (const pai of pais) {
        const novoRef = planContaOuterRefBackfill(armazenado, pai);
        if (novoRef == null) continue;
        expect(conta(armazenado, pai)).toBe(contaIdFromRef(novoRef));
      }
    }
    // Not vacuous: the `''` row is exactly the one the old `raw ?? pai` chain
    // got wrong — it backfills ML_A yet resolved to no conta.
    const antiga = (armazenado: unknown, pai: string | null) => contaIdFromRef(armazenado ?? pai);
    expect(planContaOuterRefBackfill('', PAI_A)).toBe(`documents/integracao/${ML_A}`);
    expect(antiga('', PAI_A)).toBeNull();
    expect(conta('', PAI_A)).toBe(ML_A);
  });
});

describe('normalizarCaminho', () => {
  it('lets a stored outer-ref and a live snapshot path compare as one key', () => {
    expect(normalizarCaminho('documents/produtos/p1/produtoMercadoLivre/l1')).toBe(
      'produtos/p1/produtoMercadoLivre/l1',
    );
    expect(normalizarCaminho('produtos/p1/produtoMercadoLivre/l1')).toBe(
      'produtos/p1/produtoMercadoLivre/l1',
    );
  });
});
