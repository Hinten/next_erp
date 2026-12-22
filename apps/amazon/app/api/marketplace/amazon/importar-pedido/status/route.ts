import type { NextResponse } from 'next/server';

import { PERM, verifyCaller } from '@/lib/auth/verifyCaller';
import { comCabecalhosAmazon } from '@/lib/amazon/core/respond';
import { lerStatusImportacaoManualAmazon } from '@/lib/amazon/pedidos/solicitarImportacaoManual';
import { getAdminFirestore } from '@/lib/firebase/admin';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

export async function GET(req: Request): Promise<NextResponse> {
  const auth = await verifyCaller(req, PERM.integracao.read | PERM.pedido.write);
  if ('error' in auth) return comCabecalhosAmazon(auth.error);

  return lerStatusImportacaoManualAmazon(req, auth.caller.uid, {
    db: getAdminFirestore,
    agora: Date.now,
  });
}
