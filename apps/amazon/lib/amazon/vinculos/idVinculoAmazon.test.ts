import { describe, expect, it } from 'vitest';

import { idVinculoAmazon } from './idVinculoAmazon';

describe('★ idVinculoAmazon (the link doc id)', () => {
  it('pins the digest of (c1, SKU-1): the preimage spelling is load-bearing', () => {
    expect(idVinculoAmazon('c1', 'SKU-1')).toBe(
      'f26c51b84f17818ea340bf74d63aa48e948e9500fd72e444e443d0fe24448340',
    );
  });

  it('is deterministic: the same pair, the same id', () => {
    expect(idVinculoAmazon('c1', 'SKU-1')).toBe(idVinculoAmazon('c1', 'SKU-1'));
  });

  it.each([
    ['the same SKU on another conta', 'c2', 'SKU-1'],
    ['a trailing space (exact bytes, never trimmed)', 'c1', 'SKU-1 '],
    ['a leading space', 'c1', ' SKU-1'],
    ['another case (never case-folded)', 'c1', 'sku-1'],
  ])('NEAR-MISS: %s ⇒ another id', (_nome, conta, sku) => {
    expect(idVinculoAmazon(conta, sku)).not.toBe(idVinculoAmazon('c1', 'SKU-1'));
  });

  it('★ the separator keeps every pair apart: the conta grammar holds no |', () => {
    // With `-` as the separator these two would share the preimage `c1-a-b`.
    expect(idVinculoAmazon('c1-a', 'b')).not.toBe(idVinculoAmazon('c1', 'a-b'));
    // A SKU holding the separator stays unambiguous: the SKU comes last.
    expect(idVinculoAmazon('c1', 'a|b')).toMatch(/^[0-9a-f]{64}$/);
  });

  it('a conta id outside the grammar is a RangeError: a |, a /, empty', () => {
    for (const conta of ['a|b', 'a/b', '', 'a.b']) {
      expect(() => idVinculoAmazon(conta, 'SKU-1'), conta).toThrow(RangeError);
    }
  });

  it('an empty SKU is a RangeError; NEAR-MISS: a single space is a SKU (exact bytes)', () => {
    expect(() => idVinculoAmazon('c1', '')).toThrow(RangeError);
    expect(idVinculoAmazon('c1', ' ')).toMatch(/^[0-9a-f]{64}$/);
  });
});
