/**
 * `POST /api/freight/melhor-envio/calculate`
 *
 * Resolves the account, refreshes the token if needed, and proxies
 * `shipment/calculate` to Melhor Envio. The browser never holds a ME
 * token. Requires PERM.frete.read (quoting is a read).
 */
import type { NextResponse } from 'next/server';

import { PERM, verifyCaller } from '@/lib/auth/verifyCaller';
import { responderCotacao } from '@/lib/freight/cotar';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

export async function POST(req: Request): Promise<NextResponse> {
  const auth = await verifyCaller(req, PERM.frete.read);
  if ('error' in auth) return auth.error;
  return responderCotacao(req, 'calculate');
}
