import { NextResponse } from 'next/server';
import { OAuth2Client } from 'google-auth-library';
import { z } from 'zod';
import { authorizeMcpPreflight } from '@delfrance/data/admin/mcp-preflight';
import { mlPreflightSchema } from '@delfrance/schemas/mercado-livre';
import { createMercadoLivreApi } from '@delfrance/integrations-mercado-livre';
import { getAdminAuth, getAdminFirestore } from '@/lib/firebase/admin';
import { loadMercadoLivreContext } from '@/lib/marketplace/core/mercadoLivre';
import { isMercadoLivreError } from '@/lib/marketplace/core/respond';
import { ConsultaInvalida, readMlPreflight } from '@/lib/marketplace/anuncios/mcpPreflight';

export const runtime = 'nodejs';
const verifier = new OAuth2Client();
const reject = (status: number) =>
  NextResponse.json({ error: 'Não foi possível concluir a consulta.' }, { status });

/** Internal audience, deliberately outside the ERP browser's CORS and Firebase ID-token routes. */
export async function POST(request: Request) {
  try {
    const access = await authorizeMcpPreflight(request, {
      audience: process.env.ERP_MCP_ML_URL,
      serviceAccount: process.env.ERP_MCP_ML_SERVICE_ACCOUNT,
      verifyIdToken: (options) => verifier.verifyIdToken(options),
      getAdminAuth,
      getAdminFirestore,
      parse: (body) => mlPreflightSchema.parse(body),
    });
    if (access.status !== 200) return reject(access.status);
    const { input, db } = access;
    const context = await loadMercadoLivreContext(db, input.integracaoId);
    if (!context.conta.ativo) return reject(403);
    const channel = await context.resolveChannelContext();
    const deadline = AbortSignal.timeout(25_000);
    const api = createMercadoLivreApi({
      getAccessToken: channel.getAccessToken,
      onAccessTokenRejected: channel.invalidateAccessToken,
      maxRetries: 0,
      fetch: (url, init) => fetch(url, { ...init, redirect: 'error', signal: deadline }),
    });
    const result = await readMlPreflight(db, api, input);
    return NextResponse.json(result, { headers: { 'Cache-Control': 'private, no-store' } });
  } catch (err) {
    if (err instanceof SyntaxError || err instanceof z.ZodError || err instanceof ConsultaInvalida)
      return reject(422);
    if (isMercadoLivreError(err)) return reject(502);
    throw err;
  }
}
