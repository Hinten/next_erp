import { describe, expect, it } from 'vitest';
import { integracaoBadgeStyle, integracaoRowStyle } from './cor';

// The codec itself (corToRgb / corToHex / hexToCor / corToEtiquetaArgb) is
// covered in `packages/core/src/cor/cor.test.ts`, where it lives. These cover
// only the web-side presentation built on top of it.
const AZUL_RGB = 0x2196f3; // this app's colour input
const AZUL_ARGB = 0xff2196f3; // legacy Flutter `Colors.blue.value`

describe('integracaoBadgeStyle', () => {
  it('paints the stored blue and chooses the foreground with enough contrast', () => {
    expect(integracaoBadgeStyle(AZUL_ARGB)).toEqual({
      backgroundColor: '#2196f3',
      color: '#000000',
    });
  });

  it('retains white text for a dark colour', () => {
    expect(integracaoBadgeStyle(0x673ab7)).toEqual({
      backgroundColor: '#673ab7',
      color: '#ffffff',
    });
  });

  it('picks black text on a pale colour', () => {
    expect(integracaoBadgeStyle(0xffffe0)).toEqual({
      backgroundColor: '#ffffe0',
      color: '#000000',
    });
  });

  it('agrees across the two stored encodings', () => {
    expect(integracaoBadgeStyle(AZUL_RGB)).toEqual(integracaoBadgeStyle(AZUL_ARGB));
  });

  it('returns null when no colour is registered, so the caller can fall back', () => {
    expect(integracaoBadgeStyle(null)).toBeNull();
    expect(integracaoBadgeStyle(undefined)).toBeNull();
  });
});

describe('integracaoRowStyle', () => {
  it('gives a solid edge and a translucent tint of the same colour', () => {
    expect(integracaoRowStyle(AZUL_RGB)).toEqual({
      bar: 'rgb(33, 150, 243)',
      tint: 'rgba(33, 150, 243, 0.1)',
    });
  });

  it('agrees across the two stored encodings', () => {
    expect(integracaoRowStyle(AZUL_ARGB)).toEqual(integracaoRowStyle(AZUL_RGB));
  });

  it('returns null when no colour is registered', () => {
    expect(integracaoRowStyle(null)).toBeNull();
    expect(integracaoRowStyle(undefined)).toBeNull();
  });

  it('NEAR MISS — 0 is black, not "no colour"', () => {
    expect(integracaoRowStyle(0)?.bar).toBe('rgb(0, 0, 0)');
  });
});
