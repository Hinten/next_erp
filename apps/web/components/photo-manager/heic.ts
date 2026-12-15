import { codificarJpeg, type PixelsRgba } from './jpegCanvas';

/**
 * Browser-side HEIC → JPEG for the photo picker.
 *
 * Why it exists: the resize Cloud Function's prebuilt sharp decodes AVIF but not
 * HEVC-coded HEIC — the iPhone's default photo format — so a HEIC original never
 * got its 200/400/jpeg derivatives (it is now stamped `resizeState: 'failed'`
 * server-side), and most browsers cannot display it either. Converting here means
 * the bytes that reach Storage are a JPEG every consumer can read.
 *
 * ⚠️ The decoder (libheif compiled to wasm, ~2 MB) is loaded with a dynamic
 * `import()` ONLY when a dropped file really is HEIC, the same lazy pattern as
 * `jspdf` in the pedido print. A JPG/PNG/WEBP/AVIF drop costs one 64-byte read
 * and nothing else. libheif-js is LGPL-3.0 and ships unmodified in its own chunk.
 */

/** HEIF brands whose image is HEVC-coded (ISO/IEC 23008-12 Annex B). */
const HEVC_BRANDS = new Set(['heic', 'heix', 'heim', 'heis', 'hevc', 'hevx', 'hevm', 'hevs']);
/** AV1-coded HEIF: the browser displays it and sharp decodes it — never convert. */
const AVIF_BRANDS = new Set(['avif', 'avis']);
/** Bytes read from each dropped file to sniff its `ftyp` box. */
const CABECALHO_BYTES = 64;

function marca(bytes: Uint8Array, offset: number): string {
  return String.fromCharCode(...bytes.subarray(offset, offset + 4));
}

/**
 * Whether these leading bytes open an HEVC-coded HEIF file. Sniffs the ISOBMFF
 * `ftyp` box (`[size][ftyp][major brand][minor version][compatible brands…]`)
 * instead of trusting the MIME type: Windows often hands a `.heic` over with an
 * EMPTY type, and `image/heif` is just as often AV1 inside.
 *
 * Equal (convert): major brand `heic`/`heix`/… — or a generic `mif1` major brand
 * listing an HEVC brand among its compatible ones. Distinct (leave alone): AVIF,
 * whose box is the same shape with `avif` as major brand and `mif1` compatible,
 * and anything that is not ISOBMFF at all.
 */
export function ehHeicHevc(head: Uint8Array): boolean {
  if (head.length < 12 || marca(head, 4) !== 'ftyp') return false;
  const major = marca(head, 8);
  if (AVIF_BRANDS.has(major)) return false;
  if (HEVC_BRANDS.has(major)) return true;
  const tamanho = new DataView(head.buffer, head.byteOffset, head.byteLength).getUint32(0);
  const fim = Math.min(tamanho, head.length);
  // Compatible brands start after the 4-byte minor version, at offset 16.
  for (let o = 16; o + 4 <= fim; o += 4) {
    if (HEVC_BRANDS.has(marca(head, o))) return true;
  }
  return false;
}

/** The slice of libheif-js this module uses (the package ships no types for it). */
interface HeifImagem {
  get_width(): number;
  get_height(): number;
  display(alvo: PixelsRgba, pronto: (resultado: PixelsRgba | null) => void): void;
  free(): void;
}
interface LibHeif {
  HeifDecoder: new () => { decode(bytes: Uint8Array): HeifImagem[] };
}

/**
 * Decode the primary image of a HEIC file to RGBA. THE lazy load: the libheif
 * chunk is requested here and nowhere else. Rotation/mirroring from the file is
 * applied by libheif, so the pixels come out upright.
 */
export async function decodificarHeic(bytes: Uint8Array): Promise<PixelsRgba> {
  // CommonJS `module.exports = <instance>`: bundlers hand it over as `default`.
  const libheif = (await import('libheif-js/wasm-bundle')).default as LibHeif;
  const imagens = new libheif.HeifDecoder().decode(bytes);
  try {
    const imagem = imagens[0];
    if (!imagem) throw new Error('nenhuma imagem dentro do arquivo');
    const width = imagem.get_width();
    const height = imagem.get_height();
    const alvo: PixelsRgba = { width, height, data: new Uint8ClampedArray(width * height * 4) };
    return await new Promise<PixelsRgba>((resolve, reject) => {
      imagem.display(alvo, (resultado) =>
        resultado ? resolve(resultado) : reject(new Error('o libheif não decodificou a imagem')),
      );
    });
  } finally {
    for (const imagem of imagens) imagem.free();
  }
}

/** A HEIC photo the browser could not turn into a JPG that fits the upload cap. */
export class ConversaoHeicError extends Error {
  constructor(
    readonly arquivo: string,
    message: string,
    options?: { cause?: unknown },
  ) {
    super(message, options);
    this.name = 'ConversaoHeicError';
  }
}

function nomeJpg(nome: string): string {
  const ponto = nome.lastIndexOf('.');
  return `${ponto > 0 ? nome.slice(0, ponto) : nome}.jpg`;
}

async function lerCabecalho(file: Blob): Promise<Uint8Array> {
  return new Uint8Array(await file.slice(0, CABECALHO_BYTES).arrayBuffer());
}

export interface ConversorHeic {
  decodificar: (bytes: Uint8Array) => Promise<PixelsRgba>;
  codificar: (pixels: PixelsRgba) => Promise<Blob>;
}

const CONVERSOR_PADRAO: ConversorHeic = {
  decodificar: decodificarHeic,
  codificar: (pixels) => codificarJpeg(pixels),
};

/**
 * What the picker uploads for one dropped file. Anything that is not
 * HEVC-coded HEIF comes back AS IS — same object, no decoder loaded. A HEIC
 * comes back as a new `foto.jpg` (`image/jpeg`).
 *
 * Throws {@link ConversaoHeicError} — with a message for the operator, in
 * Portuguese — when the conversion fails or the JPG would exceed `maxBytes`
 * (the `storage.rules` photo cap). The decode/encode step is wrapped WHOLE: it
 * is all in-memory work on bytes the operator just picked (plus the chunk
 * load), so any failure in it means "this photo could not be converted here",
 * and the cause rides along for the console.
 */
export async function prepararFotoParaEnvio(
  file: File,
  maxBytes: number,
  conversor: ConversorHeic = CONVERSOR_PADRAO,
): Promise<File> {
  if (!ehHeicHevc(await lerCabecalho(file))) return file;

  let jpeg: Blob;
  try {
    const pixels = await conversor.decodificar(new Uint8Array(await file.arrayBuffer()));
    jpeg = await conversor.codificar(pixels);
  } catch (err) {
    const motivo = err instanceof Error ? err.message : String(err);
    throw new ConversaoHeicError(
      file.name,
      `Não foi possível converter "${file.name}" de HEIC para JPG (${motivo}). Exporte a foto como JPG e envie de novo.`,
      { cause: err },
    );
  }
  if (jpeg.size > maxBytes) {
    throw new ConversaoHeicError(
      file.name,
      `"${file.name}" passou de ${Math.round(maxBytes / (1024 * 1024))} MB depois de convertida para JPG. Reduza a foto e envie de novo.`,
    );
  }
  return new File([jpeg], nomeJpg(file.name), {
    type: 'image/jpeg',
    lastModified: file.lastModified,
  });
}
