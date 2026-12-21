/**
 * `GET /api/payments/mercado-pago/conta` — App Hosting adapter only. The handler, its contract and its tests
 * are `getConta` in `lib/http/conta.ts`, framework-free so the functions codebase can
 * serve the same route.
 */
import { getConta } from '@/lib/http/conta';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

export async function GET(req: Request): Promise<Response> {
  return getConta(req);
}
