import type { Firestore } from 'firebase-admin/firestore';
import sharp from 'sharp';
import { beforeAll, describe, expect, it } from 'vitest';
import { processProductOriginal } from './processOriginal';
import { PRODUCT_IMAGE_VARIANTS, renderAllVariants, renderVariant } from './variants';

type VariantSpec = (typeof PRODUCT_IMAGE_VARIANTS)[number];
type Bucket = Parameters<typeof processProductOriginal>[0];

async function makeImage(width: number, height: number): Promise<Buffer> {
  return sharp({
    create: {
      width,
      height,
      channels: 3,
      background: { r: 12, g: 34, b: 56 },
    },
  })
    .png()
    .toBuffer();
}

// Every input below is built here from raw pixels: invented solid colours and
// gradients, no photo.
const W = 600;
const H = 400;

function rawImage(pixels: Buffer, width: number, height: number, channels: 3 | 4): sharp.Sharp {
  return sharp(pixels, { raw: { width, height, channels } });
}

/**
 * Left half opaque red. Right half alpha 0 over junk GREEN: a render that drops
 * the alpha instead of flattening it shows green there, never white.
 */
function halfTransparent(width = W, height = H): Buffer {
  const px = Buffer.alloc(width * height * 4);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const i = (y * width + x) * 4;
      if (x < width / 2) {
        px[i] = 255;
        px[i + 3] = 255;
      } else {
        px[i + 1] = 255;
      }
    }
  }
  return px;
}

/** A smooth, fully opaque gradient, so a byte comparison has real content to compare. */
function gradient(channels: 3 | 4, width = W, height = H): Buffer {
  const px = Buffer.alloc(width * height * channels);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const i = (y * width + x) * channels;
      px[i] = Math.round((x * 255) / (width - 1));
      px[i + 1] = Math.round((y * 255) / (height - 1));
      px[i + 2] = 96;
      if (channels === 4) px[i + 3] = 255;
    }
  }
  return px;
}

function solidRgb(r: number, g: number, b: number, width = W, height = H): Buffer {
  const px = Buffer.alloc(width * height * 3);
  for (let i = 0; i < width * height; i++) {
    px[i * 3] = r;
    px[i * 3 + 1] = g;
    px[i * 3 + 2] = b;
  }
  return px;
}

/** The pipeline before the flatten onto white, kept inline as the reference. */
async function oldPipeline(input: Buffer, spec: VariantSpec): Promise<Buffer> {
  let pipeline = sharp(input).rotate();
  if (spec.width !== null) {
    pipeline = pipeline.resize({ width: spec.width, withoutEnlargement: true });
  }
  return pipeline.jpeg({ quality: 82 }).toBuffer();
}

interface Decoded {
  data: Buffer;
  width: number;
  height: number;
  channels: number;
}

async function decode(buffer: Buffer): Promise<Decoded> {
  const { data, info } = await sharp(buffer).raw().toBuffer({ resolveWithObject: true });
  return { data, width: info.width, height: info.height, channels: info.channels };
}

function pixelAt(img: Decoded, fx: number, fy: number): number[] {
  const x = Math.floor(img.width * fx);
  const y = Math.floor(img.height * fy);
  const i = (y * img.width + x) * img.channels;
  return Array.from(img.data.subarray(i, i + img.channels));
}

/** Lowest value of any channel over a box well inside the transparent right half. */
function minInsideTransparentHalf(img: Decoded): number {
  let min = 255;
  for (let y = Math.floor(img.height * 0.1); y < img.height * 0.9; y++) {
    for (let x = Math.floor(img.width * 0.6); x < img.width * 0.95; x++) {
      for (let c = 0; c < img.channels; c++) {
        min = Math.min(min, img.data[(y * img.width + x) * img.channels + c]!);
      }
    }
  }
  return min;
}

function meanAbsDiff(a: Decoded, b: Decoded): number {
  expect([a.width, a.height, a.channels]).toEqual([b.width, b.height, b.channels]);
  let sum = 0;
  for (let i = 0; i < a.data.length; i++) sum += Math.abs(a.data[i]! - b.data[i]!);
  return sum / a.data.length;
}

function expectWithin(actual: number[], expected: number[], tolerance: number): void {
  expect(actual).toHaveLength(expected.length);
  actual.forEach((v, c) => expect(Math.abs(v - expected[c]!)).toBeLessThanOrEqual(tolerance));
}

function isWithin(actual: number[], expected: number[], tolerance: number): boolean {
  return actual.every((v, c) => Math.abs(v - expected[c]!) <= tolerance);
}

describe('renderVariant', () => {
  let big: Buffer;
  beforeAll(async () => {
    big = await makeImage(800, 600);
  });

  it('downscales to the target width and encodes JPEG', async () => {
    const out = await renderVariant(big, { key: '200', width: 200 });
    const meta = await sharp(out.buffer).metadata();
    expect(meta.format).toBe('jpeg');
    expect(meta.width).toBe(200);
  });

  it('keeps full size when width is null', async () => {
    const out = await renderVariant(big, { key: 'jpeg', width: null });
    const meta = await sharp(out.buffer).metadata();
    expect(meta.format).toBe('jpeg');
    expect(meta.width).toBe(800);
  });

  it('never upscales a smaller-than-target source, in any variant', async () => {
    const small = await makeImage(100, 80);
    for (const spec of PRODUCT_IMAGE_VARIANTS) {
      const out = await renderVariant(small, spec);
      expect([out.width, out.height], spec.key).toEqual([100, 80]);
      const meta = await sharp(out.buffer).metadata();
      expect([meta.width, meta.height], spec.key).toEqual([100, 80]);
    }
  });
});

describe('renderVariant — transparency is flattened onto white', () => {
  const kinds: ReadonlyArray<{
    name: string;
    sixteenBit: boolean;
    encode: (s: sharp.Sharp) => sharp.Sharp;
  }> = [
    { name: 'PNG 8-bit RGBA', sixteenBit: false, encode: (s) => s.png() },
    { name: 'PNG palette', sixteenBit: false, encode: (s) => s.png({ palette: true }) },
    { name: 'PNG grey + alpha', sixteenBit: false, encode: (s) => s.toColourspace('b-w').png() },
    { name: 'PNG 16-bit RGBA', sixteenBit: true, encode: (s) => s.toColourspace('rgb16').png() },
    {
      name: 'PNG 16-bit grey + alpha',
      sixteenBit: true,
      encode: (s) => s.toColourspace('grey16').png(),
    },
    { name: 'WebP lossless', sixteenBit: false, encode: (s) => s.webp({ lossless: true }) },
    { name: 'GIF', sixteenBit: false, encode: (s) => s.gif() },
    { name: 'AVIF', sixteenBit: false, encode: (s) => s.avif() },
    {
      // sharp's TIFF default compression is jpeg, which drops the alpha channel
      // and would make this case pass without testing anything. lzw keeps it.
      name: 'TIFF CMYK + alpha',
      sixteenBit: false,
      encode: (s) => s.toColourspace('cmyk').tiff({ compression: 'lzw' }),
    },
  ];

  it.each(kinds)(
    '$name: transparent pixels come out white and the opaque half keeps its colour',
    async ({ sixteenBit, encode }) => {
      const input = await encode(rawImage(halfTransparent(), W, H, 4)).toBuffer();
      // The input really carries an alpha channel, or the case proves nothing.
      expect((await sharp(input).metadata()).hasAlpha).toBe(true);

      for (const spec of PRODUCT_IMAGE_VARIANTS) {
        const out = await decode((await renderVariant(input, spec)).buffer);
        const lowest = minInsideTransparentHalf(out);
        // Soft, so a failure reports every variant rather than only the first.
        if (spec.width === null || !sixteenBit) {
          // The full-size jpeg is exact white for every kind; so are the
          // thumbnails of 8-bit sources.
          expect.soft(lowest, spec.key).toBe(255);
        } else {
          // sharp scales the flatten background by 256, not 257, for a 16-bit
          // image (`Flatten` in sharp's src/operations.cc), so white is 65280
          // rather than 65535. Measured with sharp 0.34.5: the downscaled
          // variants of such a source read 254, the full-size one 255.
          expect.soft(lowest, spec.key).toBeGreaterThanOrEqual(254);
        }

        // Near-miss: the frame was not painted white. The opaque half matches
        // what the pipeline without the flatten gives for the same input.
        const old = await decode(await oldPipeline(input, spec));
        const centre = pixelAt(out, 0.25, 0.5);
        expectWithin(centre, pixelAt(old, 0.25, 0.5), 3);
        expect(centre, spec.key).not.toEqual(centre.map(() => 255));
      }
    },
  );

  it('blends a half-transparent pixel against white: not black, and not a threshold', async () => {
    const px = Buffer.alloc(W * H * 4);
    for (let i = 0; i < W * H; i++) {
      px[i * 4] = 255;
      px[i * 4 + 3] = 128;
    }
    const input = await rawImage(px, W, H, 4).png().toBuffer();

    for (const spec of PRODUCT_IMAGE_VARIANTS) {
      const centre = pixelAt(await decode((await renderVariant(input, spec)).buffer), 0.5, 0.5);
      // Red at alpha 128 over white is 255, 127, 127.
      expectWithin(centre, [255, 127, 127], 4);
      // Near-miss: the pipeline without the flatten blends against black.
      const old = pixelAt(await decode(await oldPipeline(input, spec)), 0.5, 0.5);
      expectWithin(old, [128, 0, 0], 4);
    }
  });
});

describe('renderVariant — an opaque source renders as it did before the flatten', () => {
  it('an opaque JPEG and an 8-bit RGBA PNG with every alpha at 255 are byte-equal', async () => {
    const jpeg = await rawImage(gradient(3), W, H, 3).jpeg().toBuffer();
    const png = await rawImage(gradient(4), W, H, 4).png().toBuffer();
    expect((await sharp(png).metadata()).hasAlpha).toBe(true);

    for (const input of [jpeg, png]) {
      for (const spec of PRODUCT_IMAGE_VARIANTS) {
        const out = await renderVariant(input, spec);
        expect(out.buffer.equals(await oldPipeline(input, spec)), spec.key).toBe(true);
      }
    }

    // Near-miss: the byte comparison can fail. A half-transparent PNG does differ.
    const transparent = await rawImage(halfTransparent(), W, H, 4).png().toBuffer();
    for (const spec of PRODUCT_IMAGE_VARIANTS) {
      const out = await renderVariant(transparent, spec);
      expect(out.buffer.equals(await oldPipeline(transparent, spec)), spec.key).toBe(false);
    }
  });

  it('an opaque 16-bit RGBA PNG: the full-size jpeg is byte-equal, the thumbnails within 2 levels', async () => {
    const input = await rawImage(gradient(4), W, H, 4).toColourspace('rgb16').png().toBuffer();
    const meta = await sharp(input).metadata();
    expect(meta.depth).toBe('ushort');
    expect(meta.hasAlpha).toBe(true);

    for (const spec of PRODUCT_IMAGE_VARIANTS) {
      const out = await renderVariant(input, spec);
      const reference = await oldPipeline(input, spec);
      if (spec.width === null) {
        expect(out.buffer.equals(reference)).toBe(true);
      } else {
        // The 16-bit flatten rounds differently from the old path: a mean shift of
        // about one level; single pixels can move more.
        expect(
          meanAbsDiff(await decode(out.buffer), await decode(reference)),
          spec.key,
        ).toBeLessThanOrEqual(2);
      }
    }

    // Near-miss: the same measure on a half-transparent PNG is far above 2.
    const transparent = await rawImage(halfTransparent(), W, H, 4).png().toBuffer();
    for (const spec of PRODUCT_IMAGE_VARIANTS.filter((v) => v.width !== null)) {
      const out = await decode((await renderVariant(transparent, spec)).buffer);
      const old = await decode(await oldPipeline(transparent, spec));
      expect(meanAbsDiff(out, old), spec.key).toBeGreaterThan(50);
    }
  });
});

describe('renderVariant — the reported size is the encoded size', () => {
  it('900×600 → 200×133, 400×267 and 900×600, each equal to the bytes', async () => {
    const input = await rawImage(solidRgb(200, 100, 50, 900, 600), 900, 600, 3)
      .png()
      .toBuffer();
    const rendered = await renderAllVariants(input);
    expect(rendered.map((r) => [r.spec.key, r.width, r.height])).toEqual([
      ['200', 200, 133],
      ['400', 400, 267],
      ['jpeg', 900, 600],
    ]);
    for (const r of rendered) {
      const meta = await sharp(r.buffer).metadata();
      expect([meta.width, meta.height], r.spec.key).toEqual([r.width, r.height]);
    }
  });

  it('applies EXIF orientation 6: a 600×400 stored image is reported and encoded as portrait', async () => {
    // White, with a blue marker in the STORED top-left corner.
    const px = solidRgb(255, 255, 255);
    for (let y = 0; y < 60; y++) {
      for (let x = 0; x < 60; x++) {
        const i = (y * W + x) * 3;
        px[i] = 0;
        px[i + 1] = 0;
        px[i + 2] = 255;
      }
    }
    const input = await rawImage(px, W, H, 3).jpeg().withMetadata({ orientation: 6 }).toBuffer();
    const header = await sharp(input).metadata();
    expect([header.width, header.height, header.orientation]).toEqual([600, 400, 6]);

    const expected: Record<string, [number, number]> = {
      '200': [200, 300],
      '400': [400, 600],
      jpeg: [400, 600],
    };
    for (const spec of PRODUCT_IMAGE_VARIANTS) {
      const out = await renderVariant(input, spec);
      expect([out.width, out.height], spec.key).toEqual(expected[spec.key]);

      // The stored top-left now sits at the displayed top-right.
      const img = await decode(out.buffer);
      expectWithin(pixelAt(img, 0.95, 0.04), [0, 0, 255], 24);
      expectWithin(pixelAt(img, 0.05, 0.04), [255, 255, 255], 8);
    }
  });
});

describe('renderVariant — output carries no metadata and is sRGB', () => {
  it('strips EXIF, orientation and ICC; output is 3-channel sRGB with no alpha', async () => {
    const exif6 = await rawImage(gradient(3), W, H, 3)
      .jpeg()
      .withMetadata({ orientation: 6 })
      .toBuffer();
    const p3 = await rawImage(solidRgb(255, 0, 0), W, H, 3)
      .withIccProfile('p3')
      .png()
      .toBuffer();
    const transparent = await rawImage(halfTransparent(), W, H, 4).png().toBuffer();

    // The inputs really carry what the output must not.
    const exifMeta = await sharp(exif6).metadata();
    expect(exifMeta.exif).toBeDefined();
    expect(exifMeta.orientation).toBe(6);
    expect((await sharp(p3).metadata()).icc).toBeDefined();
    expect((await sharp(transparent).metadata()).hasAlpha).toBe(true);

    for (const input of [exif6, p3, transparent]) {
      for (const spec of PRODUCT_IMAGE_VARIANTS) {
        const meta = await sharp((await renderVariant(input, spec)).buffer).metadata();
        expect(meta.exif, spec.key).toBeUndefined();
        expect(meta.icc, spec.key).toBeUndefined();
        expect(meta.orientation, spec.key).toBeUndefined();
        expect(meta.space, spec.key).toBe('srgb');
        expect(meta.channels, spec.key).toBe(3);
        expect(meta.hasAlpha, spec.key).toBe(false);
      }
    }
  });

  it('converts a P3-tagged image to sRGB instead of relabelling its numbers', async () => {
    // sRGB red, written as Display P3: the stored numbers are about 234, 51, 35.
    const input = await rawImage(solidRgb(255, 0, 0), W, H, 3)
      .withIccProfile('p3')
      .png()
      .toBuffer();

    for (const spec of PRODUCT_IMAGE_VARIANTS) {
      const [r, g, b] = pixelAt(await decode((await renderVariant(input, spec)).buffer), 0.5, 0.5);
      expect(r, spec.key).toBeGreaterThanOrEqual(250);
      expect(g, spec.key).toBeLessThanOrEqual(8);
      expect(b, spec.key).toBeLessThanOrEqual(8);

      // Near-miss: the same chain reading the stored numbers as sRGB (profile
      // ignored) gives the relabelled colour, which the output must not match.
      let relabelled = sharp(input, { ignoreIcc: true })
        .rotate()
        .flatten({ background: '#ffffff' });
      if (spec.width !== null) {
        relabelled = relabelled.resize({ width: spec.width, withoutEnlargement: true });
      }
      const stored = pixelAt(
        await decode(await relabelled.jpeg({ quality: 82 }).toBuffer()),
        0.5,
        0.5,
      );
      expect(stored[1], spec.key).toBeGreaterThan(20);
      expect(isWithin([r!, g!, b!], stored, 3), spec.key).toBe(false);
    }
  });
});

describe('renderAllVariants', () => {
  it('renders the 200 / 400 / full-jpeg set', async () => {
    const big = await makeImage(1000, 1000);
    const rendered = await renderAllVariants(big);
    expect(rendered.map((r) => r.spec.key)).toEqual(['200', '400', 'jpeg']);
    const widths = await Promise.all(
      rendered.map(async (r) => (await sharp(r.buffer).metadata()).width),
    );
    expect(widths).toEqual([200, 400, 1000]);
    expect(rendered.map((r) => r.width)).toEqual([200, 400, 1000]);
    expect(rendered.every((r) => r.contentType === 'image/jpeg')).toBe(true);
  });
});

/**
 * In-memory stand-ins for the bucket and the database, with only what
 * processProductOriginal calls: doc get/set/update, object download/save.
 */
function fakeStorage(
  original: Buffer,
  originalPath: string,
  seeded: Record<string, Record<string, unknown>>,
) {
  const docs = new Map<string, Record<string, unknown>>(Object.entries(seeded));
  const objects = new Map<string, Buffer>();
  const db = {
    collection: (path: string) => ({
      doc: (id: string) => {
        const key = `${path}/${id}`;
        return {
          get: () => Promise.resolve({ exists: docs.has(key) }),
          set: (data: Record<string, unknown>) => {
            docs.set(key, data);
            return Promise.resolve();
          },
          update: (patch: Record<string, unknown>) => {
            docs.set(key, { ...docs.get(key), ...patch });
            return Promise.resolve();
          },
        };
      },
    }),
  } as unknown as Firestore;
  const bucket = {
    name: 'test-bucket',
    file: (name: string) => ({
      download: () => Promise.resolve([name === originalPath ? original : Buffer.alloc(0)]),
      save: (buffer: Buffer) => {
        objects.set(name, buffer);
        return Promise.resolve();
      },
    }),
  } as unknown as Bucket;
  return { db, bucket, docs, objects };
}

describe('processProductOriginal — each derivative doc records the size of its own bytes', () => {
  it('a 300×200 original: the 400 doc records the encoded 300×200, not the 400 target', async () => {
    const original = await rawImage(halfTransparent(300, 200), 300, 200, 4).png().toBuffer();
    const path = 'produtos/p1/originals/h1.png';
    const { db, bucket, docs, objects } = fakeStorage(original, path, {
      'arquivos/p1_h1': { resizeState: 'pending' },
    });

    expect(await processProductOriginal(bucket, db, path)).toBe(3);

    const recorded = Object.fromEntries(
      PRODUCT_IMAGE_VARIANTS.map(({ key }) => {
        const doc = docs.get(`arquivos/p1_h1_${key}`);
        return [key, [doc?.larguraPx, doc?.alturaPx]];
      }),
    );
    // The source is narrower than the 400 target, so the target width and the
    // encoded width differ there.
    expect(recorded).toEqual({ '200': [200, 133], '400': [300, 200], jpeg: [300, 200] });

    for (const { key } of PRODUCT_IMAGE_VARIANTS) {
      const bytes = objects.get(`produtos/p1/derivatives/h1_${key}.jpeg`);
      if (!bytes) throw new Error(`no ${key} derivative was saved`);
      // The pair is the size of the bytes saved for the same derivative, and
      // those bytes are the render flattened on white.
      const meta = await sharp(bytes).metadata();
      expect([meta.width, meta.height], key).toEqual(recorded[key]);
      expect(minInsideTransparentHalf(await decode(bytes)), key).toBe(255);
    }

    // The original's doc is only marked done; it never gets the size.
    expect(docs.get('arquivos/p1_h1')).toEqual({ resizeState: 'done' });
  });
});
