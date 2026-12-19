/**
 * `POST /api/payments/mercado-pago/links/sincronizar` — App Hosting adapter only. The handler, its contract and its tests
 * are `postLinksSincronizar` in `lib/http/linksSincronizar.ts`, framework-free so the functions codebase can
 * serve the same route.
 */
import { postLinksSincronizar } from '@/lib/http/linksSincronizar';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

export async function POST(req: Request): Promise<Response> {
  return postLinksSincronizar(req);
}
