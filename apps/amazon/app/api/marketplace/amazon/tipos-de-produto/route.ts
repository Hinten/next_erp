/**
 * `GET /api/marketplace/amazon/tipos-de-produto?integracaoId=<id>&busca=<texto>` — the product
 * types Amazon suggests for a text, for the listing editor's type picker (master plan step 10,
 * PR 10-c2). Answers 200 `respostaTiposAmazonSchema` (`{ tipos: [{ productType, nome }] }`, in
 * Amazon's order), or the `erroDefinicaoAmazonSchema` envelope: 400
 * `AMAZON_DEFINICAO_CONSULTA_INVALIDA` (field paths; the text is trimmed, then 2–200 UTF-16
 * units), 503 `AMAZON_DEFINICAO_EDITOR_DESLIGADO`, 503
 * `AMAZON_DEFINICAO_AMAZON_INDISPONIVEL` / `AMAZON_DEFINICAO_CONTA_INDISPONIVEL` (+ `motivo`),
 * and the read switch's 503 `AMAZON_CHAMADAS_DESLIGADAS`.
 *
 * THIN: the strict query and the editor switch live in
 * `lib/amazon/definicoes/corpoDefinicao.ts`, the search in `obterDefinicao.ts`. Never cached:
 * each search is one Amazon call. Nothing is stored.
 *
 * The search text never reaches a line of this app, but it travels in this GET's URL, so the
 * platform's own request log keeps it. Accepted: a product name is not personal data. A POST
 * would keep it out of that log.
 *
 * `PERM.produto.read | PERM.integracao.read`, BOTH bits, as the definition route.
 *
 * What the service rethrows (a Firestore failure, the LWA pair missing from the deploy, a bug
 * of its own) reaches the platform as a 500, after ONE ERROR line and with no message of the
 * package's. A failure before the service (the Admin handle) is a 500 with no line of ours.
 * Every answer built here carries `Cache-Control: no-store` and `Referrer-Policy: no-referrer`.
 */
import type { NextResponse } from 'next/server';

import { PERM, verifyCaller } from '@/lib/auth/verifyCaller';
import { getAdminFirestore } from '@/lib/firebase/admin';
import { comCabecalhosAmazon, respostaJson } from '@/lib/amazon/core/respond';
import { LOGGER_STDOUT_AMAZON } from '@/lib/amazon/core/log';
import { responderTiposAmazon } from '@/lib/amazon/definicoes/corpoDefinicao';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

export async function GET(req: Request): Promise<NextResponse> {
  const auth = await verifyCaller(req, PERM.produto.read | PERM.integracao.read);
  if ('error' in auth) return comCabecalhosAmazon(auth.error);

  const r = await responderTiposAmazon(req, {
    ambiente: process.env,
    db: getAdminFirestore,
    agora: () => Date.now(),
    logger: LOGGER_STDOUT_AMAZON,
  });
  return respostaJson(r.status, r.corpo);
}
