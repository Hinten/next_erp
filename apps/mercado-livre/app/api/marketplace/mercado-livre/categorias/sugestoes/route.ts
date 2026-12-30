/**
 * `GET /api/marketplace/mercado-livre/categorias/sugestoes?integracaoId=&q=[&limit=]`
 *
 * ML's category suggestions for a product title
 * (`GET /sites/MLB/domain_discovery/search`). This route OFFERS them — it
 * writes nothing and picks nothing.
 *
 * That is the whole point of #799. Publish used to call
 * `suggestCategories(produto.nome, 1)` and apply `[0]` with no human in the
 * loop, so a wrong first hit only surfaced once the listing existed, in the
 * wrong category, on a live marketplace. The full ranked list comes back here
 * and a person chooses.
 *
 * Requires `PERM.integracao.read`.
 */
import { NextResponse } from 'next/server';
import { createMercadoLivreApi } from '@delfrance/integrations-mercado-livre';

import { PERM, verifyCaller } from '@/lib/auth/verifyCaller';
import { getAdminFirestore } from '@/lib/firebase/admin';
import { loadMercadoLivreContext } from '@/lib/marketplace/core/mercadoLivre';
import {
  MAX_SUGESTOES,
  MIN_QUERY_LENGTH,
  sugerirCategorias,
} from '@/lib/marketplace/categorias/sugestoes';
import { isMercadoLivreError, mercadoLivreErrorResponse } from '@/lib/marketplace/core/respond';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

export async function GET(req: Request): Promise<NextResponse> {
  const auth = await verifyCaller(req, PERM.integracao.read);
  if ('error' in auth) return auth.error;

  const params = new URL(req.url).searchParams;
  const integracaoId = params.get('integracaoId');
  if (!integracaoId) {
    return NextResponse.json({ error: 'integracaoId é obrigatório.' }, { status: 400 });
  }
  const q = (params.get('q') ?? '').trim();
  if (q.length < MIN_QUERY_LENGTH) {
    return NextResponse.json(
      { error: `q deve ter ao menos ${MIN_QUERY_LENGTH} caracteres.` },
      { status: 400 },
    );
  }
  const rawLimit = Number(params.get('limit') ?? MAX_SUGESTOES);
  const limit = Number.isFinite(rawLimit)
    ? Math.min(Math.max(Math.trunc(rawLimit), 1), MAX_SUGESTOES)
    : MAX_SUGESTOES;

  try {
    const ctx = await loadMercadoLivreContext(getAdminFirestore(), integracaoId);
    const channelCtx = await ctx.resolveChannelContext();
    const api = createMercadoLivreApi({
      getAccessToken: channelCtx.getAccessToken,
      onAccessTokenRejected: channelCtx.invalidateAccessToken,
    });

    // The picker walks the tree itself, so it is not told which rows are leaves.
    const sugestoes = (await sugerirCategorias(api, q, limit)).map(
      ({ isLeaf: _isLeaf, ...sugestao }) => sugestao,
    );
    return NextResponse.json({ sugestoes });
  } catch (err) {
    if (isMercadoLivreError(err)) return mercadoLivreErrorResponse(err);
    throw err;
  }
}
