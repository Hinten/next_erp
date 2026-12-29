/**
 * `POST /api/marketplace/mercado-livre/size-charts/specs` — the domain's
 * grid technical specs. Body `{ integracaoId, domainId, attributes? }`:
 * without `attributes` returns the FULL domain spec (where the UI finds the
 * `grid_template_required` / `grid_filter` attributes); with `attributes`
 * (the chosen GENDER/BRAND/filters, old-app body shape) returns the concrete
 * grid columns (`?section=grids`). Requires `PERM.integracao.read`.
 */
import { NextResponse } from 'next/server';
import { z } from 'zod';
import { createMercadoLivreApi } from '@delfrance/integrations-mercado-livre';
import { docIdSchema } from '@delfrance/schemas';

import { PERM, verifyCaller } from '@/lib/auth/verifyCaller';
import { getAdminFirestore } from '@/lib/firebase/admin';
import { loadMercadoLivreContext } from '@/lib/marketplace/core/mercadoLivre';
import { isMercadoLivreError, mercadoLivreErrorResponse } from '@/lib/marketplace/core/respond';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

/**
 * The request body, PARSED — never cast. `domainId` becomes a path segment of
 * the ML call, so it is held to an identifier shape here, before the account is
 * even loaded.
 *
 * ⚠️ No `MLB-` prefix is required: the browser sends the domain both with it
 * (`MLB-T_SHIRTS`, off a category's `settings.catalog_domain`) and without.
 */
const bodySchema = z.object({
  integracaoId: docIdSchema,
  domainId: z.string().regex(/^[A-Za-z0-9_-]{1,100}$/),
  attributes: z.array(z.record(z.string(), z.unknown())).nullish(),
});

export async function POST(req: Request): Promise<NextResponse> {
  const auth = await verifyCaller(req, PERM.integracao.read);
  if ('error' in auth) return auth.error;

  let parsed: unknown;
  try {
    parsed = await req.json();
  } catch (err) {
    if (err instanceof SyntaxError) {
      return NextResponse.json({ error: 'Body JSON inválido.' }, { status: 400 });
    }
    throw err;
  }
  // `req.json()` legally yields null/arrays/scalars — those are 400s, not 500s.
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return NextResponse.json({ error: 'Body JSON inválido.' }, { status: 400 });
  }
  const result = bodySchema.safeParse(parsed);
  if (!result.success) {
    return NextResponse.json(
      { error: 'integracaoId e domainId são obrigatórios e devem ser identificadores válidos.' },
      { status: 400 },
    );
  }
  const body = result.data;

  try {
    const ctx = await loadMercadoLivreContext(getAdminFirestore(), body.integracaoId);
    const channelCtx = await ctx.resolveChannelContext();
    const api = createMercadoLivreApi({
      getAccessToken: channelCtx.getAccessToken,
      onAccessTokenRejected: channelCtx.invalidateAccessToken,
    });

    const specs =
      body.attributes != null
        ? await api.getGridTechnicalSpecs(body.domainId, body.attributes)
        : await api.getDomainTechnicalSpecs(body.domainId);
    return NextResponse.json(specs);
  } catch (err) {
    if (isMercadoLivreError(err)) return mercadoLivreErrorResponse(err);
    throw err;
  }
}
