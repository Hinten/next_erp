/**
 * sharp could not turn these bytes into the derivatives — an unsupported codec
 * (HEVC-coded HEIC: the prebuilt libvips decodes AVIF only), a corrupt or
 * truncated file, an image past sharp's pixel limit. A verdict about ONE
 * original's bytes, never about the run: `resizeOriginalIsolated` records it on
 * that doc and the caller moves on to the next one.
 */
export class UndecodableImageError extends Error {
  constructor(
    readonly objectName: string,
    cause: unknown,
  ) {
    super(
      `${objectName}: sharp could not decode the original (${cause instanceof Error ? cause.message : String(cause)})`,
      { cause },
    );
    this.name = 'UndecodableImageError';
  }
}

/**
 * The ONE place a sharp rejection becomes a per-image verdict.
 *
 * ⚠️ `render` must hold only sharp work on bytes ALREADY IN MEMORY — no I/O, no
 * Firestore, no Storage. That scope is what makes the unconditional wrap a
 * narrow one rather than a generic catch: libvips is the only thing in there
 * that can reject, and a libvips rejection is a property of the bytes it was
 * handed. sharp exports no error class, so the scope is the only narrowing
 * available. Nothing is swallowed: the cause travels on the new error.
 *
 * The trade-off, stated: a BUG in the render step (say, an option sharp
 * refuses) would reject for every input and so mark every original it touches
 * `failed`, where it used to abort the sweep. `variants.test.ts` renders real
 * images through the same function, so that class of bug fails CI before it can
 * deploy, and setting `resizeState` back to `'pending'` retries a doc once the
 * bug is fixed.
 */
export async function decodeOrUndecodable<T>(
  objectName: string,
  render: () => Promise<T>,
): Promise<T> {
  try {
    return await render();
  } catch (err) {
    throw new UndecodableImageError(objectName, err);
  }
}
