/**
 * The bounded body reader the three document modules share: the Easy Ship label
 * download (`documentosEasyShip.ts`), the feed report download and the read of a
 * refused transfer's `<Code>` (`documentosFeed.ts`), and the product type schema
 * download (`documentoDefinicao.ts`).
 *
 * It counts the bytes it receives, chunk by chunk. No header is read, so a
 * `Content-Length` that lies decides nothing. `fetch` undoes a
 * `Content-Encoding` before the body stream, so these are the DECODED bytes: a
 * small compressed answer that expands past the limit is stopped too.
 *
 * Each module passes its own limit and raises its own error class. The read
 * happens inside the caller's deadline.
 *
 * ⚠️ INTERNAL. The barrel (`index.ts`) does not re-export this module.
 */

/**
 * At most `limite` bytes of the body. The first chunk past the limit cancels the
 * stream. Then, with `recusar`, the error it builds is thrown; with `null`, the
 * read simply stops there and answers the first `limite` bytes.
 */
export async function lerCorpoLimitado(
  res: Response,
  limite: number,
  recusar: (() => Error) | null,
): Promise<Uint8Array> {
  if (res.body === null) return new Uint8Array(0);
  const leitor = res.body.getReader();
  const partes: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await leitor.read();
    if (done) break;
    if (total + value.byteLength > limite) {
      await leitor.cancel();
      if (recusar !== null) throw recusar();
      partes.push(value.subarray(0, limite - total));
      total = limite;
      break;
    }
    total += value.byteLength;
    partes.push(value);
  }
  const bytes = new Uint8Array(total);
  let posicao = 0;
  for (const parte of partes) {
    bytes.set(parte, posicao);
    posicao += parte.byteLength;
  }
  return bytes;
}
