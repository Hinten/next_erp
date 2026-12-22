/**
 * `GET /api/freight/melhor-envio/situacao-etiqueta?pedidoId=…`
 *
 * What Melhor Envio says NOW about the label a pedido holds, for the window that
 * buys another one: whether the old label is cancelled or expired, still unpaid,
 * or a good label. Read-only.
 *
 * ⚠️ Display only. `comprar` re-reads the label itself before it replaces
 * anything, so a stale or forged answer here cannot cause a purchase.
 *
 * The label and the account come from the pedido document, never the caller. A
 * label Melhor Envio could not be asked about is an ERROR (the usual mapping),
 * never a situation: "could not read" must not look like an answer.
 */
import { NextResponse } from 'next/server';
import { podeComprarEtiqueta } from '@delfrance/auth';
import { pedidoCollection } from '@delfrance/data/admin/collections';
import { situacaoDaEtiqueta } from '@delfrance/integrations-freight-br';
import type { FreightSituacaoEtiquetaResult } from '@delfrance/integrations-freight-br/http-client';
import { docIdSchema } from '@delfrance/schemas';

import { PERM, verifyCaller } from '@/lib/auth/verifyCaller';
import { getAdminFirestore } from '@/lib/firebase/admin';
import { loadMelhorEnvioContext } from '@/lib/freight/melhorEnvio';
import { intFreteIdFromOuterRef, readFrete } from '@/lib/freight/notificacao';
import {
  compraSemPermissaoResponse,
  isMelhorEnvioError,
  melhorEnvioErrorResponse,
} from '@/lib/freight/respond';
import {
  ancoraDe,
  impedimentoDoPedido,
  MENSAGEM_RECUSA_SUBSTITUICAO,
} from '@/lib/freight/substituicaoEtiqueta';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

export async function GET(req: Request): Promise<NextResponse> {
  const auth = await verifyCaller(req, PERM.frete.read);
  if ('error' in auth) return auth.error;
  if (!podeComprarEtiqueta(auth.caller.permissions)) return compraSemPermissaoResponse();

  const pedidoId = new URL(req.url).searchParams.get('pedidoId');
  if (pedidoId === null || !docIdSchema.safeParse(pedidoId).success) {
    return NextResponse.json(
      { error: 'pedidoId é obrigatório e deve ser o id de um pedido.' },
      { status: 400 },
    );
  }

  const db = getAdminFirestore();
  const snap = await pedidoCollection.docRef(db, {}, pedidoId).get();
  if (!snap.exists) {
    return NextResponse.json({ error: `Pedido ${pedidoId} não encontrado.` }, { status: 404 });
  }
  const pedido: unknown = snap.data();
  const motivo = impedimentoDoPedido(pedido);
  const impedimento = motivo === null ? null : MENSAGEM_RECUSA_SUBSTITUICAO[motivo];

  const printLabelId = ancoraDe(pedido);
  if (printLabelId === null) {
    return NextResponse.json({
      printLabelId: null,
      situacao: null,
      tracking: null,
      impedimento,
    } satisfies FreightSituacaoEtiquetaResult);
  }

  const intFreteId = intFreteIdFromOuterRef(readFrete(pedido).integracaoFreteOuterRef);
  if (intFreteId === null) {
    return NextResponse.json(
      { error: 'O pedido não tem uma integração de frete válida.' },
      { status: 404 },
    );
  }

  try {
    const ctx = await loadMelhorEnvioContext(db, intFreteId);
    const order = await ctx.api.getOrder(printLabelId);
    return NextResponse.json({
      printLabelId,
      situacao: situacaoDaEtiqueta(order, printLabelId),
      tracking: order.tracking ?? null,
      impedimento,
    } satisfies FreightSituacaoEtiquetaResult);
  } catch (err) {
    if (isMelhorEnvioError(err)) {
      return melhorEnvioErrorResponse(err, { rota: 'situacao-etiqueta', pedidoId });
    }
    throw err;
  }
}
