import type { NextResponse } from 'next/server';

import { PERM, verifyCaller } from '@/lib/auth/verifyCaller';
import { comCabecalhosAmazon } from '@/lib/amazon/core/respond';
import { solicitarImportacaoManualAmazon } from '@/lib/amazon/pedidos/solicitarImportacaoManual';
import { getAdminFirestore } from '@/lib/firebase/admin';
import {
  enfileirarImportacaoManualAmazon,
  filaLeituraDesligadaAmazon,
} from '@/lib/firebase/filaLeitura';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

export async function POST(req: Request): Promise<NextResponse> {
  const auth = await verifyCaller(req, PERM.integracao.read | PERM.pedido.write);
  if ('error' in auth) return comCabecalhosAmazon(auth.error);

  return solicitarImportacaoManualAmazon(req, auth.caller.uid, {
    db: getAdminFirestore,
    agora: Date.now,
    ambiente: process.env,
    filaDesligada: filaLeituraDesligadaAmazon(),
    enfileirar: enfileirarImportacaoManualAmazon,
  });
}
