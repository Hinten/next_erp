/**
 * `POST /api/internal/mcp/preflight` — the ERP's MCP functions reading Shopee for the
 * agent. READ-ONLY, and outside the browser's CORS and Firebase ID-token routes: the
 * caller is one Google service account (`authorizeMcpPreflight`), and off by default.
 *
 * ⚠️ `ERP_MCP_ML_SERVICE_ACCOUNT` is the identity of the functions, not of Mercado
 * Livre: the same account calls both backends.
 */
import { NextResponse } from 'next/server';
import { OAuth2Client } from 'google-auth-library';
import { ZodError } from 'zod';
import { authorizeMcpPreflight } from '@delfrance/data/admin/mcp-preflight';
import { shopeePreflightSchema } from '@delfrance/schemas/shopee-preflight';

import { getAdminAuth, getAdminFirestore } from '@/lib/firebase/admin';
import { ConsultaInvalida, lerPreflightDoMcp } from '@/lib/shopee/anuncios/mcpPreflight';
import { isShopeeError } from '@/lib/shopee/core/respond';
import { loadShopeeContext } from '@/lib/shopee/core/shopee';
import { taxonomiaCtx } from '@/lib/shopee/taxonomia/cache';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

const verifier = new OAuth2Client();
const recusar = (status: number) =>
  NextResponse.json({ error: 'Não foi possível concluir a consulta.' }, { status });

export async function POST(request: Request): Promise<NextResponse> {
  try {
    const acesso = await authorizeMcpPreflight(request, {
      audience: process.env.ERP_MCP_SHOPEE_URL,
      serviceAccount: process.env.ERP_MCP_ML_SERVICE_ACCOUNT,
      verifyIdToken: (options) => verifier.verifyIdToken(options),
      getAdminAuth,
      getAdminFirestore,
      parse: (body) => shopeePreflightSchema.parse(body),
    });
    if (acesso.status !== 200) return recusar(acesso.status);
    const { input, db } = acesso;
    const ctx = await loadShopeeContext(db, input.integracaoId);
    if (!ctx.conta.ativo || ctx.conta.shop_id === null) return recusar(403);
    const resultado = await lerPreflightDoMcp(db, taxonomiaCtx(ctx), ctx.conta.shop_id, input);
    return NextResponse.json(resultado, { headers: { 'Cache-Control': 'private, no-store' } });
  } catch (err) {
    if (err instanceof SyntaxError || err instanceof ZodError || err instanceof ConsultaInvalida)
      return recusar(422);
    if (isShopeeError(err)) return recusar(502);
    throw err;
  }
}
