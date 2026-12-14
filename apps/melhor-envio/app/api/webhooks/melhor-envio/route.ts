/**
 * `POST /api/webhooks/melhor-envio` — enqueue-first receiver (#681).
 *
 * The raw body is HMAC-verified once, normalized, enqueued and acknowledged.
 * Successful processing writes no notification document; if enqueueing fails,
 * the payload is persisted for the scheduled sweep before the same 200 ACK.
 *
 * Signature: `X-ME-Signature` = HMAC-SHA256 of the raw request body, keyed with
 * the app's own client secret (https://docs.melhorenvio.com.br/docs/webhooks).
 * The doc never names the ENCODING. Base64 is inferred from its example header
 * value (44 characters, `=`-padded, containing `/`), so it is tried first and
 * hex stays as the fallback. Both need the real HMAC, so accepting either one
 * weakens nothing. Per the same doc, a delivery that gets no success response
 * within 6 s fails, it is attempted 5 times 15 minutes apart, and then it is
 * dropped. So a wrong encoding here would silently lose every update.
 */
import { NextResponse } from 'next/server';
import { ZodError } from 'zod';

import { getAdminFirestore } from '@/lib/firebase/admin';
import { parseNotificationBody, persistNotificationFailure } from '@/lib/freight/notificacao';
import { createMelhorEnvioTaskScheduler, isMelhorEnvioEnqueueError } from '@/lib/freight/meTasks';
import { verifyHmac } from '@/lib/signatures/hmac';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

const ACK = { ok: true, received: true } as const;

/** Tried in this order: base64 (the doc's example shape) first, hex as the fallback. */
const SIGNATURE_ENCODINGS = ['base64', 'hex'] as const;
type SignatureEncoding = (typeof SIGNATURE_ENCODINGS)[number];

/**
 * The encoding whose decoded signature equals the body's HMAC, or `null`.
 *
 * `verifyHmac` decodes the signature with the given encoding and compares
 * constant-time only after checking that the decoded length equals the 32-byte
 * digest, so a value in the other encoding fails the length check. A hex digest
 * read as base64 is 48 bytes, and a base64 digest read as hex is at most 21
 * bytes (Node's hex decoder stops at the first non-hex character). Either way
 * it returns `false` and never throws, and a wrong digest can never match.
 */
function matchSignatureEncoding(
  raw: string,
  signature: string,
  secret: string,
): SignatureEncoding | null {
  for (const encoding of SIGNATURE_ENCODINGS) {
    if (verifyHmac({ payload: raw, signature, secret, algorithm: 'sha256', encoding })) {
      return encoding;
    }
  }
  return null;
}

export async function POST(req: Request): Promise<NextResponse> {
  const secret = process.env.MELHOR_ENVIO_CLIENT_SECRET;
  if (!secret) {
    return NextResponse.json({ error: 'Webhook secret não configurado.' }, { status: 500 });
  }

  const signature = req.headers.get('x-me-signature');
  if (!signature) {
    return NextResponse.json({ error: 'Assinatura ausente.' }, { status: 401 });
  }

  const raw = await req.text();
  const encoding = matchSignatureEncoding(raw, signature, secret);
  if (!encoding) {
    return NextResponse.json({ error: 'Assinatura inválida.' }, { status: 401 });
  }
  // Temporary: ME's doc never names the encoding, so the first real delivery
  // settles it here. Drop this line (and the losing encoding) once it has.
  // eslint-disable-next-line no-console -- one diagnostic line, no secret, body or ids
  console.info('[melhor-envio/webhook] signature verified', { encoding });

  let body: unknown;
  try {
    body = JSON.parse(raw);
  } catch (err) {
    if (err instanceof SyntaxError) {
      return NextResponse.json({ error: 'Body JSON inválido.' }, { status: 400 });
    }
    throw err;
  }

  const payload = parseNotificationBody(body);
  if (!payload) return NextResponse.json(ACK);

  try {
    await createMelhorEnvioTaskScheduler().enqueue(payload);
  } catch (err) {
    if (!isMelhorEnvioEnqueueError(err)) throw err;
    console.warn('[melhor-envio/webhook] enqueue failed — persisting for the sweep', {
      message: err.message,
    });
    try {
      await persistNotificationFailure(
        getAdminFirestore(),
        payload,
        `enqueue falhou: ${err.message}`,
      );
    } catch (persistErr) {
      if (persistErr instanceof ZodError) {
        console.warn('[melhor-envio/webhook] dropping unpersistable notification', {
          message: persistErr.message,
        });
        return NextResponse.json(ACK);
      }
      throw persistErr;
    }
  }

  return NextResponse.json(ACK);
}
