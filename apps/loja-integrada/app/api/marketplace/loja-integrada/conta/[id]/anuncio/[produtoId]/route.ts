/**
 * `GET /api/marketplace/loja-integrada/conta/[id]/anuncio/[produtoId]` — what the listing card shows
 * of one main product in one Loja Integrada conta (master plan step 11). Requires
 * `PERM.integracao.read`. The answer is built by `lib/lojaIntegrada/anuncio/cartaoAnuncio.ts`.
 *
 * - 200 `respostaAnuncioLiSchema`, never cached and with no log line: it is meant to be asked again
 *   while a job runs. An inactive conta, a closed valve and a closed read switch answer it too: the
 *   card still shows what is stored.
 * - 401/403 (the caller) and 400 `LI_ID_INVALIDO` (either id outside its grammar), before any read.
 * - 404 `LI_CONTA_NAO_ENCONTRADA`, 404 `LI_PRODUTO_NAO_ENCONTRADO`, and 422 `LI_ANUNCIO_RECUSADO`
 *   for a variation: its card is the main product's.
 * - Anything else is rethrown, a 500.
 *
 * It calls no store, reads no credential, writes nothing and enqueues nothing.
 */
import { NextResponse } from 'next/server';
import {
  CODIGO_RECUSA_ANUNCIO_LI,
  CONTA_ID_LI_REGEX,
  idDocumentoEstoqueLiSchema,
  mensagemRecusaAnuncioLi,
} from '@delfrance/schemas';

import { PERM, verifyCaller } from '@/lib/auth/verifyCaller';
import { getAdminFirestore } from '@/lib/firebase/admin';
import { lerCartaoAnuncioLi } from '@/lib/lojaIntegrada/anuncio/cartaoAnuncio';
import { LiContaNaoEncontradaError } from '@/lib/lojaIntegrada/core/erros';
import {
  respostaAnuncioRecusado,
  respostaDeErroLi,
  respostaIdDeProdutoInvalido,
  respostaIdInvalido,
  respostaProdutoNaoEncontrado,
} from '@/lib/lojaIntegrada/core/respond';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

export async function GET(
  req: Request,
  { params }: { params: Promise<{ id: string; produtoId: string }> },
): Promise<NextResponse> {
  const auth = await verifyCaller(req, PERM.integracao.read);
  if ('error' in auth) return auth.error;
  const { id: contaId, produtoId } = await params;
  if (!CONTA_ID_LI_REGEX.test(contaId)) return respostaIdInvalido();
  if (!idDocumentoEstoqueLiSchema.safeParse(produtoId).success) {
    return respostaIdDeProdutoInvalido();
  }

  const lido = await lerCartaoAnuncioLi(
    getAdminFirestore(),
    { contaId, produtoId },
    { agoraMs: () => Date.now(), ambiente: process.env },
  );
  switch (lido.kind) {
    case 'conta-ausente':
      return respostaDeErroLi(new LiContaNaoEncontradaError(contaId));
    case 'produto-ausente':
      return respostaProdutoNaoEncontrado();
    case 'nao-e-raiz': {
      const codigo = CODIGO_RECUSA_ANUNCIO_LI.naoERaiz;
      const mensagem = mensagemRecusaAnuncioLi(codigo, {});
      return respostaAnuncioRecusado([{ codigo, produtoId, params: {}, mensagem }], null);
    }
    case 'cartao':
      return NextResponse.json(lido.resposta, { headers: { 'Cache-Control': 'no-store' } });
  }
}
