/**
 * `POST /api/webhooks/melhor-envio` — enqueue-first receiver (#681).
 *
 * The raw body is HMAC-verified once, normalized, enqueued and acknowledged.
 * Successful processing writes no notification document; if enqueueing fails,
 * the payload is persisted for the scheduled sweep before the same 200 ACK.
 *
 * Signature: `X-ME-Signature` = HMAC-SHA256 of the raw request body, keyed with
 * the app's own client secret (https://docs.melhorenvio.com.br/docs/webhooks),
 * BASE64-encoded. The doc never names the encoding (its example value is 44
 * characters and `=`-padded), so #2443 accepted base64 or hex and logged which
 * one matched. Production settled it: every delivery from 2026-12-14 to
 * 2026-12-18 (75 of 75) matched base64 and none matched hex, so hex is no
 * longer accepted. Per the same doc, a delivery that gets no success response
 * within 6 s fails, it is attempted 5 times 15 minutes apart, and then it is
 * dropped; the tracking poll (`lib/freight/rastreioPeriodico.ts`) catches up
 * whatever a refused delivery would have carried.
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

/**
 * Whether `signature` is the base64 HMAC-SHA256 of the raw body.
 *
 * `verifyHmac` decodes the signature as base64 and compares constant-time only
 * after checking that the decoded length equals the 32-byte digest. A hex
 * digest read as base64 is 48 bytes, so it fails that check, as does any other
 * malformed value: the answer is `false`, never a throw, and a wrong digest can
 * never match.
 */
function assinaturaValida(raw: string, signature: string, secret: string): boolean {
  return verifyHmac({ payload: raw, signature, secret, algorithm: 'sha256', encoding: 'base64' });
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
  if (!assinaturaValida(raw, signature, secret)) {
    return NextResponse.json({ error: 'Assinatura inválida.' }, { status: 401 });
  }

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
