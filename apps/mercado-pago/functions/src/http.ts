import type {
  Request as FunctionsRequest,
  Response as FunctionsResponse,
} from 'firebase-functions/v2/https';

/**
 * The Express ↔ web-standard bridge of this codebase's two HTTP functions
 * (`receiveMercadoPagoWebhook`, `mercadoPagoApi`). Both serve handlers written
 * against the web `Request`/`Response` (`lib/payments/receptorWebhook.ts`,
 * `lib/http/*`), so the same code runs in a function and in a unit test with no
 * framework underneath.
 */

/** Base for the request URL; only its path and query are ever read. */
const BASE_URL = 'https://mercado-pago-functions.invalid';

/**
 * Rebuild the web `Request` a handler reads from the Express request the
 * Functions runtime hands us: every header as delivered (repeated ones
 * appended, not collapsed), the original path + query (MP puts `data.id` in the
 * query, and it is part of the signed manifest), and the RAW body bytes — never
 * the runtime's parsed `req.body`, so nothing re-serialised reaches the handler.
 */
export function paraRequestWeb(
  req: Pick<FunctionsRequest, 'method' | 'originalUrl' | 'url' | 'headers' | 'rawBody'>,
): Request {
  const headers = new Headers();
  for (const [nome, valor] of Object.entries(req.headers)) {
    if (valor === undefined) continue;
    for (const v of Array.isArray(valor) ? valor : [valor]) headers.append(nome, v);
  }
  // The runtime leaves `rawBody` unset on a body-less request, whatever its type says.
  const corpo: Buffer | undefined = req.rawBody;
  const temCorpo =
    req.method !== 'GET' && req.method !== 'HEAD' && corpo !== undefined && corpo.length > 0;
  // A request-target is a path. Resolved against a base, one starting `//` —
  // or `/\`, `\\`, `\/`, since WHATWG reads `\` as `/` for `https:` — would
  // parse as protocol-relative and lend its first segment to the host. Appending
  // any origin-form target to the fixed base keeps the host ours and the whole
  // target in the path.
  const alvo = req.originalUrl || req.url;
  const origemForm = alvo.startsWith('/') || alvo.startsWith('\\');
  return new Request(new URL(origemForm ? `${BASE_URL}${alvo}` : alvo, BASE_URL), {
    method: req.method,
    headers,
    body: temCorpo ? new Uint8Array(corpo) : undefined,
  });
}

/**
 * Write a web `Response` out through Express: its status, every header (on top
 * of the ones already set — the CORS headers go on before dispatch, and those
 * must survive: a `Vary` is appended to, every `Set-Cookie` kept), and its body
 * bytes verbatim, so a JSON body leaves exactly as the handler serialised it.
 * The body is read FIRST: a body stream that fails must leave the response
 * untouched, or the runtime's 500 would go out under the handler's content-type.
 */
export async function enviarResposta(
  resposta: Response,
  res: Pick<FunctionsResponse, 'status' | 'setHeader' | 'getHeader' | 'end'>,
): Promise<void> {
  const corpo = Buffer.from(await resposta.arrayBuffer());
  res.status(resposta.status);
  resposta.headers.forEach((valor, nome) => {
    if (nome === 'set-cookie') return;
    if (nome === 'vary') {
      const atual = res.getHeader('vary');
      res.setHeader('vary', atual === undefined ? valor : `${String(atual)}, ${valor}`);
      return;
    }
    res.setHeader(nome, valor);
  });
  const cookies = resposta.headers.getSetCookie();
  if (cookies.length > 0) res.setHeader('set-cookie', cookies);
  res.end(corpo.length > 0 ? corpo : undefined);
}
