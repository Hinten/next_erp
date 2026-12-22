// @vitest-environment node
//
// Node, not jsdom: this file runs the REAL libheif-js wasm decoder on a real HEIC.
// (Canvas encoding is browser-only and is covered with a stand-in in
// PhotoManager.heic.test.tsx.)
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

import { ConversaoHeicError, decodificarHeic, ehHeicHevc, prepararFotoParaEnvio } from './heic';

// Synthetic 64×64 images, no real data: left half orange (230,120,30), right half
// blue (30,90,200). `amostra.heic` came from libheif's heif-enc (x265, brand
// `heic`), `amostra.avif` from sharp (AV1, brand `avif`) — the same HEIF
// container with two codecs, which is exactly the line the sniff must draw.
const fixture = (name: string) =>
  new Uint8Array(readFileSync(new URL(`./testdata/${name}`, import.meta.url)));

/** A minimal `ftyp` box: size, 'ftyp', major brand, minor version 0, compatible brands. */
function ftyp(major: string, ...compat: string[]): Uint8Array {
  const size = 16 + 4 * compat.length;
  const bytes = new Uint8Array(size);
  new DataView(bytes.buffer).setUint32(0, size);
  bytes.set(new TextEncoder().encode(`ftyp${major}`), 4);
  compat.forEach((b, i) => bytes.set(new TextEncoder().encode(b), 16 + 4 * i));
  return bytes;
}

describe('ehHeicHevc', () => {
  it('recognises the real HEIC fixture', () => {
    expect(ehHeicHevc(fixture('amostra.heic'))).toBe(true);
  });

  it('near-miss: the real AVIF fixture — same container, AV1 — is NOT converted', () => {
    expect(ehHeicHevc(fixture('amostra.avif'))).toBe(false);
  });

  it.each([
    ['heic', [], true],
    ['heix', [], true],
    ['hevc', [], true],
    ['mif1', ['heic'], true], // generic HEIF major brand, HEVC compatible brand
    ['mif1', ['miaf'], false], // generic HEIF with no HEVC brand
    ['avif', ['mif1', 'heic'], false], // AVIF major brand wins
    ['isom', ['mp41'], false], // an MP4 video
  ] as const)('major %s + %j → %s', (major, compat, expected) => {
    expect(ehHeicHevc(ftyp(major, ...compat))).toBe(expected);
  });

  it('ignores files that are not ISOBMFF, and truncated heads', () => {
    const jpeg = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0, 16, 74, 70, 73, 70, 0, 1]);
    expect(ehHeicHevc(jpeg)).toBe(false);
    expect(ehHeicHevc(ftyp('heic').subarray(0, 10))).toBe(false);
  });

  it('does not read compatible brands past the box size', () => {
    // A 16-byte box (no compatible brands) followed by bytes that LOOK like one.
    const head = new Uint8Array(24);
    head.set(ftyp('mif1'));
    head.set(new TextEncoder().encode('heic'), 16);
    expect(ehHeicHevc(head)).toBe(false);
  });
});

describe('decodificarHeic (real libheif-js wasm)', () => {
  it('decodes the HEIC fixture to upright 64×64 RGBA with the source colours', async () => {
    const pixels = await decodificarHeic(fixture('amostra.heic'));
    expect([pixels.width, pixels.height]).toEqual([64, 64]);
    expect(pixels.data).toHaveLength(64 * 64 * 4);
    const at = (x: number, y: number) =>
      Array.from(pixels.data.subarray((y * 64 + x) * 4, (y * 64 + x) * 4 + 3));
    // Lossy codec: compare within a tolerance, away from the colour edge.
    const near = (got: number[], want: number[]) =>
      got.every((v, i) => Math.abs(v - want[i]!) <= 12);
    expect(near(at(8, 32), [230, 120, 30])).toBe(true);
    expect(near(at(56, 32), [30, 90, 200])).toBe(true);
  });
});

describe('prepararFotoParaEnvio', () => {
  const MAX = 20 * 1024 * 1024;
  const pixels = { width: 1, height: 1, data: new Uint8ClampedArray(4) };

  it('converts a HEIC into foto.jpg / image/jpeg', async () => {
    const heic = new File([fixture('amostra.heic')], 'IMG_0001.HEIC', { type: '' });
    const out = await prepararFotoParaEnvio(heic, MAX, {
      decodificar: async () => pixels,
      codificar: async () => new Blob([new Uint8Array([0xff, 0xd8, 0xff])], { type: 'image/jpeg' }),
    });
    expect(out.name).toBe('IMG_0001.jpg');
    expect(out.type).toBe('image/jpeg');
  });

  it('near-miss: an AVIF comes back as the SAME file and the decoder is never called', async () => {
    const avif = new File([fixture('amostra.avif')], 'foto.avif', { type: 'image/avif' });
    let chamadas = 0;
    const out = await prepararFotoParaEnvio(avif, MAX, {
      decodificar: async () => {
        chamadas += 1;
        return pixels;
      },
      codificar: async () => new Blob([]),
    });
    expect(out).toBe(avif);
    expect(chamadas).toBe(0);
  });

  it('a decode failure becomes ConversaoHeicError with an operator message and the cause', async () => {
    const heic = new File([fixture('amostra.heic')], 'foto.heic', { type: 'image/heic' });
    const causa = new Error('boom');
    const err = await prepararFotoParaEnvio(heic, MAX, {
      decodificar: async () => {
        throw causa;
      },
      codificar: async () => new Blob([]),
    }).then(
      () => null,
      (e: unknown) => e,
    );
    expect(err).toBeInstanceOf(ConversaoHeicError);
    expect((err as ConversaoHeicError).message).toMatch(/Não foi possível converter "foto.heic"/);
    expect((err as ConversaoHeicError).cause).toBe(causa);
  });

  it('refuses a JPG that would exceed the upload cap', async () => {
    const heic = new File([fixture('amostra.heic')], 'foto.heic', { type: 'image/heic' });
    await expect(
      prepararFotoParaEnvio(heic, 2, {
        decodificar: async () => pixels,
        codificar: async () => new Blob([new Uint8Array(3)]),
      }),
    ).rejects.toThrow(/depois de convertida para JPG/);
  });
});
