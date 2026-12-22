/**
 * `GET /api/marketplace/amazon/definicao-produto?integracaoId=<id>&tipo=<tipo>&parentesco=<NONE|PARENT|CHILD>`
 * — one Amazon product type's JSON schema for one conta and one parentage level, for the
 * listing editor (master plan step 10, PR 10-c2). Answers 200 `respostaDefinicaoAmazonSchema`
 * (`esquema`, `grupos`, `checksum`, `versao`, `verificadoEmMs`; `desatualizada` when it is an
 * older stored copy), or the `erroDefinicaoAmazonSchema` envelope: 400
 * `AMAZON_DEFINICAO_CONSULTA_INVALIDA` (field paths), 503 `AMAZON_DEFINICAO_EDITOR_DESLIGADO`,
 * 404 `AMAZON_DEFINICAO_TIPO_DESCONHECIDO`, 503 `AMAZON_DEFINICAO_AMAZON_INDISPONIVEL` /
 * `AMAZON_DEFINICAO_CONTA_INDISPONIVEL` (+ `motivo`; `ocupado` also when this instance is
 * already building as many answers as it may), and the read switch's 503
 * `AMAZON_CHAMADAS_DESLIGADAS` when no stored copy can answer.
 *
 * THIN: the strict query, the editor switch, the builds in flight, the one-minute read cache
 * and the service live in `lib/amazon/definicoes/corpoDefinicao.ts`; the ladder in
 * `obterDefinicao.ts`. The answer is the one the service built, never cloned (each request
 * serializes its own JSON).
 *
 * `PERM.produto.read | PERM.integracao.read`, BOTH bits: the editor is a produto screen, and a
 * stored schema holds the conta's own channel data.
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
import { responderDefinicaoAmazon } from '@/lib/amazon/definicoes/corpoDefinicao';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

export async function GET(req: Request): Promise<NextResponse> {
  const auth = await verifyCaller(req, PERM.produto.read | PERM.integracao.read);
  if ('error' in auth) return comCabecalhosAmazon(auth.error);

  const r = await responderDefinicaoAmazon(req, {
    ambiente: process.env,
    db: getAdminFirestore,
    agora: () => Date.now(),
    logger: LOGGER_STDOUT_AMAZON,
  });
  return respostaJson(r.status, r.corpo);
}
