/**
 * `GET /api/payments/mercado-pago/oauth/start` — App Hosting adapter only. The handler, its contract and its tests
 * are `getOauthStart` in `lib/http/oauthStart.ts`, framework-free so the functions codebase can
 * serve the same route.
 */
import { getOauthStart } from '@/lib/http/oauthStart';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

export async function GET(req: Request): Promise<Response> {
  return getOauthStart(req);
}
