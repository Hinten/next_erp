/**
 * `POST /api/marketplace/amazon/vincular` — link ONE SKU of an Amazon conta to the produto
 * the operator picked (master plan step 9): ONE link doc at a deterministic id under the
 * produto's sellable unit, then ONE named stock task. Body: `{ integracaoId, sku, produtoId,
 * confirmarPacote? }`, strict. Answers 200 `respostaVinculoAmazonSchema` (`reimportacao:
 * null`), or the `{ error, code, issues?, motivo?, produtoId? }` envelope
 * (`erroVinculoAmazonSchema`, codes from `CODIGO_ERRO_VINCULO_AMAZON` plus the read switch's
 * `AMAZON_CHAMADAS_DESLIGADAS`). Every coded answer means nothing was linked.
 *
 * THIN: every decision — the strict body, the read switch and the queue's region before any
 * read, the SKU's readability, the conta, the existing links, the holder, the unit's
 * variations, the context, Amazon's live listing (one search, plus one listing read on a
 * miss), the gate, the create and the stock task — lives in
 * `lib/amazon/vinculos/vinculoManual.ts`.
 *
 * `PERM.produto.write | PERM.integracao.write`, BOTH bits: the link is a produto write (the
 * rules' own create bit) on a conta's channel data.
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
  filaEstoqueDesligadaAmazon,
  produtorDaFilaEstoqueAmazon,
  regiaoDaFilaLeituraAmazon,
} from '@/lib/firebase/filaLeitura';
import { comCabecalhosAmazon, respostaJson } from '@/lib/amazon/core/respond';
import { LOGGER_STDOUT_AMAZON } from '@/lib/amazon/core/log';
import { vincularSkuAmazon } from '@/lib/amazon/vinculos/vinculoManual';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

export async function POST(req: Request): Promise<NextResponse> {
  const auth = await verifyCaller(req, PERM.produto.write | PERM.integracao.write);
  if ('error' in auth) return comCabecalhosAmazon(auth.error);

  const r = await vincularSkuAmazon(req, {
    ambiente: process.env,
    db: getAdminFirestore,
    filaEstoqueDesligada: filaEstoqueDesligadaAmazon(),
    regiao: regiaoDaFilaLeituraAmazon,
    produtor: produtorDaFilaEstoqueAmazon,
    agora: () => Date.now(),
    // The Web Crypto global: a fresh request id, never the link id.
    gerarReferencia: () => crypto.randomUUID(),
    logger: LOGGER_STDOUT_AMAZON,
  });
  return respostaJson(r.status, r.corpo);
}
