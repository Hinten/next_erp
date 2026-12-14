/** Decoded RGBA pixels, row-major, 4 bytes per pixel. */
export interface PixelsRgba {
  width: number;
  height: number;
  data: Uint8ClampedArray<ArrayBuffer>;
}

/**
 * Encode decoded pixels as a JPEG through a canvas. Browser-only — jsdom has no
 * canvas, so the component tests replace this module.
 *
 * ⚠️ A canvas larger than the browser allows (iOS Safari caps the AREA near
 * 16.7 MP) yields a `null` blob rather than an error; that is turned into a
 * rejection here so the caller can tell the operator.
 */
export async function codificarJpeg(pixels: PixelsRgba, quality = 0.9): Promise<Blob> {
  const canvas = document.createElement('canvas');
  canvas.width = pixels.width;
  canvas.height = pixels.height;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('o navegador não ofereceu um canvas 2D');
  ctx.putImageData(new ImageData(pixels.data, pixels.width, pixels.height), 0, 0);
  return new Promise<Blob>((resolve, reject) => {
    canvas.toBlob(
      (blob) =>
        blob
          ? resolve(blob)
          : reject(
              new Error(
                `o navegador não gerou o JPG (${pixels.width}×${pixels.height} pode passar do limite do canvas)`,
              ),
            ),
      'image/jpeg',
      quality,
    );
  });
}
