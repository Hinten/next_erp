/**
 * `GET /api/oauth/mercado-pago/callback` — App Hosting adapter only. The handler, its contract and its tests
 * are `getOauthCallback` in `lib/http/oauthCallback.ts`, framework-free so the functions codebase can
 * serve the same route.
 */
import { getOauthCallback } from '@/lib/http/oauthCallback';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

export async function GET(req: Request): Promise<Response> {
  return getOauthCallback(req);
}
