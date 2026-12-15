import { readFileSync } from 'node:fs';
import sharp from 'sharp';
import { describe, expect, it } from 'vitest';

import { UndecodableImageError, decodeOrUndecodable } from './undecodable';
import { renderAllVariants } from './variants';

// Synthetic 64×64 two-colour images, no real data. `amostra.heic` was encoded
// by libheif's `heif-enc` (x265, brand `heic`) and `amostra.avif` by sharp
// (AV1, brand `avif`) — the SAME HEIF container, two codecs. That pair is the
// boundary this file pins: the prebuilt sharp decodes the AV1 one and not the
// HEVC one.
const fixture = (name: string) => readFileSync(new URL(`./testdata/${name}`, import.meta.url));
const NAME = 'produtos/p1/originals/abc.heic';

describe('decodeOrUndecodable', () => {
  it('classifies a HEVC-coded HEIC as undecodable, keeping sharp’s reason as the cause', async () => {
    // Runs in ci-storage's offline unit job on ubuntu-latest: this is the Linux
    // proof that the prebuilt sharp cannot decode HEIC. If a future sharp CAN,
    // this test fails — the signal to revisit the browser-side conversion.
    const heic = fixture('amostra.heic');
    const err = await decodeOrUndecodable(NAME, () => renderAllVariants(heic)).then(
      () => null,
      (e: unknown) => e,
    );
    expect(err).toBeInstanceOf(UndecodableImageError);
    expect((err as UndecodableImageError).objectName).toBe(NAME);
    expect(String(((err as UndecodableImageError).cause as Error).message)).toMatch(/heif/i);
  });

  it('near-miss: an AVIF — same HEIF container, AV1 codec — renders all three variants', async () => {
    const avif = fixture('amostra.avif');
    expect((await sharp(avif).metadata()).compression).toBe('av1');
    const rendered = await decodeOrUndecodable(NAME, () => renderAllVariants(avif));
    expect(rendered.map((r) => r.spec.key)).toEqual(['200', '400', 'jpeg']);
    const meta = await sharp(rendered[2]!.buffer).metadata();
    expect(meta.format).toBe('jpeg');
    expect(meta.width).toBe(64);
  });

  it('classifies bytes that are not an image at all', async () => {
    const junk = Buffer.from('this is not an image');
    await expect(decodeOrUndecodable(NAME, () => renderAllVariants(junk))).rejects.toBeInstanceOf(
      UndecodableImageError,
    );
  });

  it('near-miss: a valid PNG passes through untouched', async () => {
    const png = await sharp({
      create: { width: 300, height: 200, channels: 3, background: { r: 1, g: 2, b: 3 } },
    })
      .png()
      .toBuffer();
    const rendered = await decodeOrUndecodable(NAME, () => renderAllVariants(png));
    expect(rendered).toHaveLength(3);
  });
});
