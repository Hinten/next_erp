/**
 * `POST /api/webhooks/mercado-pago` — #531
 *
 * Mercado Pago payment-notification receiver on App Hosting. MP posts tiny event
 * pointers (`{ type:'payment', data:{ id }, user_id, live_mode }`, or the legacy
 * `?topic=payment&id=…` IPN) to the URL registered for the connected account.
 *
 * The receiver itself — signature verdict, parse, enqueue, the persist-for-the-
 * sweep fallback — is `receberWebhookMercadoPago` (lib/payments/receptorWebhook.ts),
 * shared with the public Cloud Function `receiveMercadoPagoWebhook`. This route
 * only binds it to App Hosting's Firestore handle, scheduler and `console`.
 *
 * ⚠️ App Hosting's edge strips every inbound header whose name starts with
 * `x-request-id` — the one MP signs — so a real notification never verifies HERE
 * (proven 2026-12-16): leave `MERCADO_PAGO_WEBHOOK_SIGNATURE_ENFORCED` unset on
 * this backend. The function, on plain Cloud Run, receives the header; point the
 * MP panel there for a real signature check, and back here to roll back.
 *
 * No Bearer token and OUT of the `proxy.ts` CORS matcher — it's a server→server
 * call from MP, not a browser request.
 */
import { NextResponse } from 'next/server';

import { getAdminFirestore } from '@/lib/firebase/admin';
import { createMpTaskScheduler } from '@/lib/payments/mpTasks';
import { receberWebhookMercadoPago } from '@/lib/payments/receptorWebhook';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

export async function POST(req: Request): Promise<NextResponse> {
  const resposta = await receberWebhookMercadoPago(req, {
    db: getAdminFirestore,
    criarScheduler: createMpTaskScheduler,
    log: console,
  });
  return NextResponse.json(resposta.body, { status: resposta.status });
}
