/**
 * `POST /api/payments/mercado-pago/links/criar` — App Hosting adapter only. The handler, its contract and its tests
 * are `postLinksCriar` in `lib/http/linksCriar.ts`, framework-free so the functions codebase can
 * serve the same route.
 */
import { postLinksCriar } from '@/lib/http/linksCriar';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

export async function POST(req: Request): Promise<Response> {
  return postLinksCriar(req);
}
