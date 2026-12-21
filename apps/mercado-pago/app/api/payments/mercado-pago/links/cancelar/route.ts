/**
 * `POST /api/payments/mercado-pago/links/cancelar` — App Hosting adapter only. The handler, its contract and its tests
 * are `postLinksCancelar` in `lib/http/linksCancelar.ts`, framework-free so the functions codebase can
 * serve the same route.
 */
import { postLinksCancelar } from '@/lib/http/linksCancelar';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

export async function POST(req: Request): Promise<Response> {
  return postLinksCancelar(req);
}
