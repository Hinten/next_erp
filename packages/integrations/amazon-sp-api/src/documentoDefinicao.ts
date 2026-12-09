/**
 * The download of a product type's JSON schema: the document behind the
 * pre-signed link `getDefinitionsProductType` answers (`definicoes.ts`).
 * {@link baixarEsquemaDefinicaoAmazon} is one header-free `GET`, bounded in time
 * and size, and it raises `AmazonDocumentoDefinicaoError` (`errors.ts`) with a
 * closed `motivo`.
 *
 * This is not an SP-API call: no credential, no observer event, no `onChamada`.
 * The link is its own credential, and the schema behind it holds values of the
 * seller (brands, shipping templates). So the link, its host and its query never
 * reach an event, a log line or an error, and nothing here stores the link or
 * the document.
 *
 * ## The steps
 *
 * 1. **The URL** goes through the pre-signed URL guard (`preAssinada.ts`):
 *    `https:`, no userinfo, no port, a host ending in `.amazonaws.com`. Anything
 *    else is `'url-invalida'` and nothing is fetched. The model's own sandbox
 *    link (`https://schema-url`) is refused by this rule.
 * 2. **One request**: `fetch(url, { method: 'GET', redirect: 'error', signal })`,
 *    with NO `headers` key at all. A redirect is an error, never a hop to
 *    another host.
 * 3. **The deadline** is `PRAZO_AMAZON_MS.documento`; the body is read inside it.
 * 4. **The status**: 403 is `'expirado'`, any other non-200 is `'http'`, each
 *    with its status.
 * 5. **The body** is counted in bytes while it is read (`corpoLimitado.ts`). The
 *    first chunk past {@link MAX_ESQUEMA_DEFINICAO_BYTES} cancels the stream:
 *    `'grande-demais'`. No `Content-Length` is read.
 * 6. **The text**: strict UTF-8, then JSON whose root is an object. A malformed
 *    byte, an empty body, a page that is not JSON and a root that is an array,
 *    a string, a number or `null` are all `'json-invalido'`.
 *
 * The errors of steps 2 to 5 go through the same ladder as the feed download
 * (`documentosFeed.ts`), in the same order: our own refusal keeps its motivo; the
 * deadline is `'prazo'`; the caller's own abort is rethrown as itself; a
 * `TypeError` (DNS, TLS, a reset, a body dropped mid-stream, a refused redirect)
 * is `'rede'`; anything else is rethrown as itself.
 *
 * ⚠️ `fetch` is a REQUIRED option, with no default: a forgotten injection must
 * fail to compile rather than send a real request from a test suite that does
 * not block the global one. One that slips past the type (a cast, a JS caller)
 * is a `TypeError` thrown before the deadline opens, never a retryable `'rede'`.
 *
 * ## What it does not do
 *
 * - **No checksum.** The model gives the document's Base64 MD5, for checking the
 *   content and for seeing a change. Here it is an opaque string that a caller
 *   compares for equality; this package holds no crypto, and a cut or broken
 *   body already fails the transport or the parse.
 * - **No JSON Schema check.** The keywords inside the document are read by the
 *   app that uses it.
 */
import { abrirPrazo, lerRespostaJson } from '@delfrance/core/wire';
import { z } from 'zod';

import { lerCorpoLimitado } from './corpoLimitado';
import { AmazonDocumentoDefinicaoError } from './errors';
import { urlPreAssinadaAmazon } from './preAssinada';
import { PRAZO_AMAZON_MS } from './prazos';

/** The schema document's byte cap: the stream is cancelled past it. */
export const MAX_ESQUEMA_DEFINICAO_BYTES = 4 * 1024 * 1024;

export interface OpcoesDownloadDefinicao {
  /**
   * REQUIRED, never defaulted to the global: the app hands in the SAME `fetch`
   * its SP-API context uses, so one scripted `fetch` sees every request a test
   * makes (D11).
   */
  readonly fetch: typeof globalThis.fetch;
  /** The caller's cancellation; its abort is rethrown as itself. */
  readonly sinal?: AbortSignal;
}

/** A downloaded schema document. Its text is not kept: only the parsed object is used. */
export interface EsquemaDefinicaoAmazon {
  /** The document, parsed: its root is an object, nothing inside it is checked. */
  readonly esquema: Record<string, unknown>;
  /** The size of the document read, in bytes. */
  readonly bytes: number;
}

/** The document's root: an object. */
const raizDoEsquemaSchema = z.record(z.string(), z.unknown());

/** Strict UTF-8: a malformed byte is `'json-invalido'` (JSON text is UTF-8). */
function decodificarUtf8(bytes: Uint8Array): string {
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch (err) {
    // The fatal decoder's own refusal of a malformed sequence.
    if (err instanceof TypeError) throw new AmazonDocumentoDefinicaoError('json-invalido');
    throw err;
  }
}

/** Steps 2 to 5 of the module header: the document's bytes. */
async function baixarBytes(
  url: string,
  buscar: typeof globalThis.fetch,
  sinal: AbortSignal | undefined,
): Promise<Uint8Array> {
  sinal?.throwIfAborted();
  const prazo = abrirPrazo(PRAZO_AMAZON_MS.documento, { vincular: sinal });
  try {
    const res = await buscar(url, { method: 'GET', redirect: 'error', signal: prazo.signal });
    if (res.status !== 200) {
      await res.body?.cancel();
      throw new AmazonDocumentoDefinicaoError(res.status === 403 ? 'expirado' : 'http', {
        status: res.status,
      });
    }
    return await lerCorpoLimitado(
      res,
      MAX_ESQUEMA_DEFINICAO_BYTES,
      () => new AmazonDocumentoDefinicaoError('grande-demais'),
    );
  } catch (err) {
    // Our own refusals (status, cap) keep their motivo.
    if (err instanceof AmazonDocumentoDefinicaoError) throw err;
    // Asked of the deadline itself: `fetch` rejects with the signal's reason as-is.
    if (prazo.esgotado()) throw new AmazonDocumentoDefinicaoError('prazo');
    // The caller's own cancel is theirs: rethrown as itself, never wrapped.
    if (sinal?.aborted === true) throw err;
    // DNS, TLS, a reset, a body dropped mid-stream, a refused redirect. No
    // `cause`: a platform error can name the host.
    if (err instanceof TypeError) throw new AmazonDocumentoDefinicaoError('rede');
    throw err;
  } finally {
    prazo.liberar();
  }
}

/**
 * Download a product type's schema document (module header). `url` is
 * `schema.link.resource` of the definition answer, used at once and never kept.
 */
export async function baixarEsquemaDefinicaoAmazon(
  url: string,
  opcoes: OpcoesDownloadDefinicao,
): Promise<EsquemaDefinicaoAmazon> {
  const alvo = urlPreAssinadaAmazon(url);
  if (alvo === null) throw new AmazonDocumentoDefinicaoError('url-invalida');
  const { fetch: buscar, sinal } = opcoes;
  // A missing `fetch` is a wiring bug, not a network failure: refused here,
  // outside the ladder, so it can never read as a retryable 'rede'.
  if (typeof buscar !== 'function') {
    throw new TypeError('baixarEsquemaDefinicaoAmazon: a opção fetch é obrigatória.');
  }

  const corpo = await baixarBytes(alvo, buscar, sinal);
  const leitura = lerRespostaJson(decodificarUtf8(corpo), raizDoEsquemaSchema);
  if (!leitura.ok) throw new AmazonDocumentoDefinicaoError('json-invalido');
  return { esquema: leitura.data, bytes: corpo.byteLength };
}
