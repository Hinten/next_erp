import { describe, expect, it } from 'vitest';
import {
  IdsEstrangeirosError,
  formatIdsEstrangeiros,
  idsEstrangeiros,
  recusarApply,
} from './foreignIds';
import { ALLOW_FOREIGN_IDS_FLAG, extractImportArgs } from './importArgs';

describe('idsEstrangeiros', () => {
  it('flags a legacy auto-id row', () => {
    expect(idsEstrangeiros([{ id: 'Xq3vT9aLkP2mN8rB0cDe', cepInicial: 1_310_100 }])).toHaveLength(
      1,
    );
  });

  it('passes a row keyed by cmunDocId — the import and the ViaCEP write-back', () => {
    expect(idsEstrangeiros([{ id: '01310100', cepInicial: 1_310_100 }])).toEqual([]);
    expect(idsEstrangeiros([{ id: '99999999', cepInicial: 99_999_999 }])).toEqual([]);
  });

  describe('near-misses that must stay foreign (exact equality, no fold)', () => {
    it('the same CEP unpadded: "1310100" is not "01310100"', () => {
      expect(idsEstrangeiros([{ id: '1310100', cepInicial: 1_310_100 }])).toHaveLength(1);
    });

    it('a numeric-STRING cepInicial, even when the id matches its padding', () => {
      expect(idsEstrangeiros([{ id: '01310100', cepInicial: '01310100' }])).toHaveLength(1);
      expect(idsEstrangeiros([{ id: '01310100', cepInicial: '1310100' }])).toHaveLength(1);
    });

    it('an id off by one CEP', () => {
      expect(idsEstrangeiros([{ id: '01310101', cepInicial: 1_310_100 }])).toHaveLength(1);
    });

    it('a non-integer or absent cepInicial', () => {
      expect(idsEstrangeiros([{ id: '01310100', cepInicial: 1_310_100.5 }])).toHaveLength(1);
      expect(idsEstrangeiros([{ id: '01310100', cepInicial: undefined }])).toHaveLength(1);
    });
  });

  it('returns only the foreign ones, in input order', () => {
    const docs = [
      { id: 'b-auto', cepInicial: 2_000_000 },
      { id: '01000000', cepInicial: 1_000_000 },
      { id: 'a-auto', cepInicial: 1_000_000 },
    ];
    expect(idsEstrangeiros(docs).map((d) => d.id)).toEqual(['b-auto', 'a-auto']);
  });
});

describe('recusarApply', () => {
  it.each([
    // [foreign, apply, allow, refuse]
    [0, true, false, false],
    [1, true, false, true],
    [1, true, true, false],
    [1, false, false, false], // the dry-run reports, never refuses
    [0, false, true, false],
  ])('foreign=%i apply=%s allow=%s → %s', (n, apply, allowForeignIds, esperado) => {
    expect(recusarApply(n, { apply, allowForeignIds })).toBe(esperado);
  });
});

describe('the report', () => {
  it('counts every foreign doc and samples a bounded few', () => {
    const docs = Array.from({ length: 12 }, (_, i) => ({ id: `auto${i}`, cepInicial: i }));
    const texto = formatIdsEstrangeiros(docs, 3);
    expect(texto).toMatch(/^12 doc\(s\)/);
    expect(texto).toContain('auto2');
    expect(texto).not.toContain('auto3');
    expect(texto).toContain('… e mais 9.');
  });

  it('the refusal names the project and the override flag', () => {
    const err = new IdsEstrangeirosError('demo-x', [{ id: 'auto', cepInicial: undefined }]);
    expect(err.total).toBe(1);
    expect(err.message).toContain('"demo-x"');
    expect(err.message).toContain(ALLOW_FOREIGN_IDS_FLAG);
    expect(err.message).toContain('cepInicial=ausente');
  });
});

describe('extractImportArgs', () => {
  it('strips --allow-foreign-ids and --in before parseArgs sees them', () => {
    expect(
      extractImportArgs(['--project', 'p', '--allow-foreign-ids', '--in', 'x.jsonl', '--apply']),
    ).toEqual({ input: 'x.jsonl', allowForeignIds: true, rest: ['--project', 'p', '--apply'] });
  });

  it('defaults the override OFF', () => {
    expect(extractImportArgs(['--project', 'p']).allowForeignIds).toBe(false);
  });

  it('leaves a `=value` spelling for parseArgs to reject rather than guessing', () => {
    const { allowForeignIds, rest } = extractImportArgs(['--allow-foreign-ids=false']);
    expect(allowForeignIds).toBe(false);
    expect(rest).toEqual(['--allow-foreign-ids=false']);
  });

  it('still requires a value for --in', () => {
    expect(() => extractImportArgs(['--in', '--apply'])).toThrow(/requires a value/);
  });
});
