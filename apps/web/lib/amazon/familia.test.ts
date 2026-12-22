import { describe, expect, it } from 'vitest';

import { membroUnicoDaRaizAmazon } from './familia';

/**
 * The member a family-of-one root names (PR 11-c1): the produto's Amazon tab reads that
 * member's links beside the root's, so a pointer that cannot name another document must name
 * nobody.
 */

/** Stored produto docs, as a read hands them over (any field may hold any value). */
type Bruto = Readonly<Record<string, unknown>>;

const RAIZ_SIMPLES: Bruto = { nome: 'Raiz', paiId: null, filhoUnicoId: 'f1' };
const RAIZ_KIT: Bruto = { nome: 'Kit', paiId: null, filhoUnicoId: 'f1', ehKit: true };

describe('membroUnicoDaRaizAmazon', () => {
  it('a plain family of one ⇒ the member', () => {
    expect(membroUnicoDaRaizAmazon('raiz', RAIZ_SIMPLES)).toBe('f1');
    // No `paiId` key at all reads as a root too.
    expect(membroUnicoDaRaizAmazon('raiz', { filhoUnicoId: 'f1' })).toBe('f1');
  });

  it('a kit family of one ⇒ the member (`ehKit` is not read)', () => {
    expect(membroUnicoDaRaizAmazon('raiz', RAIZ_KIT)).toBe('f1');
  });

  it('NEAR-MISS: a numeric filhoUnicoId ⇒ null, never a document id', () => {
    expect(membroUnicoDaRaizAmazon('raiz', { ...RAIZ_SIMPLES, filhoUnicoId: 7 })).toBeNull();
    expect(membroUnicoDaRaizAmazon('raiz', { ...RAIZ_KIT, filhoUnicoId: 7 })).toBeNull();
  });

  it('NEAR-MISS: a pointer to the produto itself ⇒ null', () => {
    expect(membroUnicoDaRaizAmazon('f1', RAIZ_SIMPLES)).toBeNull();
    expect(membroUnicoDaRaizAmazon('f1', RAIZ_KIT)).toBeNull();
  });

  it('NEAR-MISS: a child (paiId set) that kept a stale pointer ⇒ null', () => {
    expect(membroUnicoDaRaizAmazon('m1', { ...RAIZ_SIMPLES, paiId: 'raiz' })).toBeNull();
    expect(membroUnicoDaRaizAmazon('m1', { ...RAIZ_KIT, paiId: 'raiz' })).toBeNull();
    // A `paiId` of another type, or `''`, is still set: still a child. A helper that read either
    // as absent would name the member here.
    expect(membroUnicoDaRaizAmazon('m1', { ...RAIZ_SIMPLES, paiId: 5 })).toBeNull();
    expect(membroUnicoDaRaizAmazon('m1', { ...RAIZ_SIMPLES, paiId: '' })).toBeNull();
  });

  it.each([['a/b'], ['a/b/c'], [''], ['.'], ['..']])(
    'NEAR-MISS: a pointer %j that is not a document id ⇒ null',
    (filhoUnicoId) => {
      expect(membroUnicoDaRaizAmazon('raiz', { ...RAIZ_SIMPLES, filhoUnicoId })).toBeNull();
    },
  );

  it.each([
    ['null', null],
    ['absent', undefined],
    ['an array', ['f1']],
    ['an object', { id: 'f1' }],
  ])('NEAR-MISS: a pointer that is %s ⇒ null', (_caso, filhoUnicoId) => {
    expect(membroUnicoDaRaizAmazon('raiz', { paiId: null, filhoUnicoId })).toBeNull();
  });

  it('the pointer is taken exactly as stored: no trim, no case fold', () => {
    expect(membroUnicoDaRaizAmazon('raiz', { ...RAIZ_SIMPLES, filhoUnicoId: 'f1 ' })).toBe('f1 ');
    expect(membroUnicoDaRaizAmazon('raiz', { ...RAIZ_SIMPLES, filhoUnicoId: 'F1' })).toBe('F1');
    // A pointer that differs from the produto's id only by case is another id.
    expect(membroUnicoDaRaizAmazon('f1', { ...RAIZ_SIMPLES, filhoUnicoId: 'F1' })).toBe('F1');
  });

  it('contract, not a rule: no stored value in either field makes it throw', () => {
    const valores: unknown[] = [null, undefined, 0, 7, '', 'f1', 'a/b', [], {}, true];
    for (const paiId of valores) {
      for (const filhoUnicoId of valores) {
        expect(() => membroUnicoDaRaizAmazon('raiz', { paiId, filhoUnicoId })).not.toThrow();
      }
    }
  });
});
