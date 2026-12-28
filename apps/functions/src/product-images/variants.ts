import sharp from 'sharp';
import { PRODUCT_IMAGE_VARIANTS, type VariantSpec } from '@delfrance/schemas';

export { PRODUCT_IMAGE_VARIANTS };

/** Every derivative is flattened onto pure white. */
const WHITE = { r: 255, g: 255, b: 255 } as const;

export interface RenderedImage {
  buffer: Buffer;
  /** Pixel size of `buffer` as the encoder wrote it: orientation applied, after any downscale. */
  width: number;
  height: number;
}

export interface RenderedVariant extends RenderedImage {
  spec: VariantSpec;
  contentType: 'image/jpeg';
}

/**
 * Render one variant: bake in EXIF orientation, flatten any transparency onto white,
 * downscale to `spec.width` (never enlarge; `null` keeps full size), JPEG-encode.
 * Output: sRGB, 3 channels, no metadata, the source's aspect ratio (never cropped or padded).
 * sharp flattens before it resizes whatever the chain order, so edges blend against white.
 * A source with no alpha channel, or an 8-bit one whose alpha is fully opaque, renders
 * exactly as it would without the flatten. A 16-bit source with alpha may shift by a few
 * levels in the downscaled variants. The size comes from the encoder, never the source header.
 * Two rare TIFF kinds are not fully covered: a float scRGB source gets a dark one-pixel seam
 * at a transparent edge in the downscaled variants, and a 16-bit Lab source with alpha is
 * not flattened at all (its transparent area stays black, in all three variants).
 */
export async function renderVariant(input: Buffer, spec: VariantSpec): Promise<RenderedImage> {
  let pipeline = sharp(input).rotate().flatten({ background: WHITE });
  if (spec.width !== null) {
    pipeline = pipeline.resize({ width: spec.width, withoutEnlargement: true });
  }
  const { data, info } = await pipeline.jpeg({ quality: 82 }).toBuffer({ resolveWithObject: true });
  return { buffer: data, width: info.width, height: info.height };
}

/** Render every {@link PRODUCT_IMAGE_VARIANTS} entry for the input image. */
export async function renderAllVariants(input: Buffer): Promise<RenderedVariant[]> {
  const out: RenderedVariant[] = [];
  for (const spec of PRODUCT_IMAGE_VARIANTS) {
    out.push({ spec, contentType: 'image/jpeg', ...(await renderVariant(input, spec)) });
  }
  return out;
}
