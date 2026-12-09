/**
 * `POST /api/marketplace/amazon/vincular-pedido` — link the listing of an Amazon order line
 * that has no produto to the produto the operator picked (master plan step 9), then re-import
 * the order so the importer binds the line. Body: `{ pedidoId, orderItemId, produtoId,
 * confirmarPacote? }`, strict — no `sku`: the stored line's exact bytes are linked. Answers
 * 200 `respostaVinculoAmazonSchema` (`reimportacao` `enfileirada`, `adiada` or `congelado`),
 * or the `{ error, code, issues?, motivo?, produtoId? }` envelope (`erroVinculoAmazonSchema`,
 * codes from `CODIGO_ERRO_VINCULO_AMAZON` plus the read switch's
 * `AMAZON_CHAMADAS_DESLIGADAS`). Every coded answer means nothing was linked.
 *
 * THIN: the pedido and its line, then the conta screen's ladder, then the order's re-import
 * onto the reads queue — all in `lib/amazon/vinculos/vinculoManual.ts`.
 *
 * `PERM.produto.write | PERM.pedido.write`, BOTH bits: the link is a produto write (the
 * rules' own create bit), asked from a pedido the re-import may rewrite.
 *
 * What the body module rethrows (a missing or malformed region, a Firestore failure, the LWA
 * pair missing from the deploy, a bug) reaches the platform as a 500: after the create it is
 * uncertain, and a repeat answers `existente`. Every answer built here carries
 * `Cache-Control: no-store` and `Referrer-Policy: no-referrer`.
 */
import type { NextResponse } from 'next/server';

import { PERM, verifyCaller } from '@/lib/auth/verifyCaller';
import { getAdminFirestore } from '@/lib/firebase/admin';
import {
  agendadorDaFilaLeituraAmazon,
  filaEstoqueDesligadaAmazon,
  filaLeituraDesligadaAmazon,
  produtorDaFilaEstoqueAmazon,
  regiaoDaFilaLeituraAmazon,
} from '@/lib/firebase/filaLeitura';
import { comCabecalhosAmazon, respostaJson } from '@/lib/amazon/core/respond';
import { LOGGER_STDOUT_AMAZON } from '@/lib/amazon/core/log';
import { vincularItemPedidoAmazon } from '@/lib/amazon/vinculos/vinculoManual';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

export async function POST(req: Request): Promise<NextResponse> {
  const auth = await verifyCaller(req, PERM.produto.write | PERM.pedido.write);
  if ('error' in auth) return comCabecalhosAmazon(auth.error);

  const r = await vincularItemPedidoAmazon(req, {
    ambiente: process.env,
    db: getAdminFirestore,
    filaEstoqueDesligada: filaEstoqueDesligadaAmazon(),
    filaLeituraDesligada: filaLeituraDesligadaAmazon(),
    regiao: regiaoDaFilaLeituraAmazon,
    produtor: produtorDaFilaEstoqueAmazon,
    agendador: agendadorDaFilaLeituraAmazon,
    agora: () => Date.now(),
    // The Web Crypto global: a fresh request id, never the link id.
    gerarReferencia: () => crypto.randomUUID(),
    logger: LOGGER_STDOUT_AMAZON,
  });
  return respostaJson(r.status, r.corpo);
}
