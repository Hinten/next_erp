/**
 * `POST /api/marketplace/loja-integrada/desvincular` — unlink a family, or some of its variations,
 * from one Loja Integrada conta (master plan step 11). Body `corpoDesvincularLiSchema` (strict).
 * Requires `PERM.produto.delete`, the bit the ruleset asks for to delete a link document. The work is
 * `lib/lojaIntegrada/anuncio/desvincularAnuncio.ts`.
 *
 * It writes nothing outside the ERP, so no valve and no switch closes it, and an inactive conta is
 * unlinked like any other. It calls no store, reads no credential and enqueues nothing.
 *
 * - 200 `respostaDesvincularLiSchema`, never cached.
 * - 401/403 (the caller) and 400 `LI_CORPO_INVALIDO` (the body, field paths only), before any read.
 * - 404 `LI_CONTA_NAO_ENCONTRADA` (missing, or another channel's) and `LI_PRODUTO_NAO_ENCONTRADO`,
 *   422 `LI_ANUNCIO_RECUSADO` (a variation where the main product was meant), 400
 *   `LI_CORPO_INVALIDO` on `alvo` (a variation of another produto), 409 `LI_ANUNCIO_EM_ANDAMENTO`
 *   and 500 `LI_ANUNCIO_ILEGIVEL`: nothing was deleted.
 * - 503 `LI_ANUNCIO_EM_CONFLITO`: another writer won every attempt. Its sentence tells an unlink that
 *   deleted nothing from one that stopped halfway.
 * - Anything else is rethrown, a 500: some links may be gone. The same request finishes the unlink.
 *
 * ONE structured line per answer of the core, an ERROR for a listing document that does not read.
 */
import { NextResponse } from 'next/server';
import { corpoDesvincularLiSchema, type RespostaDesvincularLi } from '@delfrance/schemas';

import { PERM, verifyCaller } from '@/lib/auth/verifyCaller';
import { getAdminFirestore } from '@/lib/firebase/admin';
import { desvincularAnuncioLi } from '@/lib/lojaIntegrada/anuncio/desvincularAnuncio';
import { LiContaNaoEncontradaError } from '@/lib/lojaIntegrada/core/erros';
import { lerContaLojaIntegrada } from '@/lib/lojaIntegrada/core/leituraDaConta';
import { escritorPadrao } from '@/lib/lojaIntegrada/core/log';
import {
  lerCorpoLi,
  respostaAlvoInvalido,
  respostaAnuncioDeVariacao,
  respostaAnuncioEmAndamento,
  respostaAnuncioEmConflito,
  respostaAnuncioIlegivel,
  respostaDeErroLi,
  respostaDesvinculoParcial,
  respostaProdutoNaoEncontrado,
} from '@/lib/lojaIntegrada/core/respond';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

const LOG = '[loja-integrada/desvincular]';

export async function POST(req: Request): Promise<NextResponse> {
  const auth = await verifyCaller(req, PERM.produto.delete);
  if ('error' in auth) return auth.error;

  const corpo = await lerCorpoLi(req, corpoDesvincularLiSchema);
  if (!corpo.ok) return corpo.resposta;
  const { contaId, produtoId, alvo } = corpo.dados;

  const db = getAdminFirestore();
  const conta = await lerContaLojaIntegrada(db, contaId);
  if (conta === null) return respostaDeErroLi(new LiContaNaoEncontradaError(contaId));

  const loja = conta.nome.trim() === '' ? contaId : conta.nome;
  const r = await desvincularAnuncioLi(
    db,
    { contaId, loja, produtoId, alvo },
    { agoraMs: () => Date.now() },
  );
  const { kind, ...contagens } = r;
  escritorPadrao(kind === 'documento-ilegivel' ? 'ERROR' : 'INFO', `${LOG} ${kind}`, {
    integracaoId: contaId,
    produtoId,
    alvo: alvo === 'familia' ? 'familia' : 'variacoes',
    ...contagens,
  });
  switch (r.kind) {
    case 'desvinculado':
      return NextResponse.json({ apagados: r.apagados } satisfies RespostaDesvincularLi, {
        headers: { 'Cache-Control': 'no-store' },
      });
    case 'produto-ausente':
      return respostaProdutoNaoEncontrado();
    case 'nao-e-raiz':
      return respostaAnuncioDeVariacao(produtoId);
    case 'alvo-invalido':
      return respostaAlvoInvalido();
    case 'documento-ilegivel':
      return respostaAnuncioIlegivel();
    case 'em-andamento':
      return respostaAnuncioEmAndamento();
    case 'em-conflito':
      return r.apagados === 0 ? respostaAnuncioEmConflito() : respostaDesvinculoParcial();
  }
}
