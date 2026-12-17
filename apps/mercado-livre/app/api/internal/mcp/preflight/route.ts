import { NextResponse } from 'next/server';
import { OAuth2Client } from 'google-auth-library';
import { z } from 'zod';
import { PERM } from '@delfrance/auth';
import { readCargos, usuarioAccessSchema } from '@delfrance/data/admin/cargo-claims';
import { usuarioCollection } from '@delfrance/data/admin/collections';
import { effectiveUsuarioPermissoes } from '@delfrance/schemas';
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
  const audience = process.env.ERP_MCP_ML_URL;
  const account = process.env.ERP_MCP_ML_SERVICE_ACCOUNT;
  const bearer = request.headers.get('authorization')?.match(/^Bearer ([\w.-]{20,8192})$/)?.[1];
  if (
    process.env.ERP_MCP_ENABLED !== '1' ||
    !audience ||
    !/^https:\/\/[a-z0-9.-]+\/api\/internal\/mcp\/preflight$/.test(audience) ||
    !account ||
    !account.endsWith('.gserviceaccount.com') ||
    !bearer
  )
    return reject(401);
  // google-auth-library exposes no common typed token rejection. Fail closed for any refusal.
  const identity = await verifier.verifyIdToken({ idToken: bearer, audience }).then(
    (ticket) => ticket.getPayload(),
    () => null,
  );
  if (
    !identity ||
    identity.aud !== audience ||
    identity.email_verified !== true ||
    identity.email !== account ||
    !['accounts.google.com', 'https://accounts.google.com'].includes(identity.iss)
  )
    return reject(403);
  if (Number(request.headers.get('content-length') ?? 0) > 48_000) return reject(413);
  try {
    const input = mlPreflightSchema.parse(await request.json());
    if (input.uid !== process.env.ERP_MCP_UID) return reject(403);
    const db = getAdminFirestore();
    const user = (await usuarioCollection.docRef(db, {}, input.uid).get()).data();
    if (!user || (await getAdminAuth().getUser(input.uid)).disabled) return reject(403);
    const actor = usuarioAccessSchema.parse(user);
    const bits = effectiveUsuarioPermissoes(actor, await readCargos(db, actor.cargos));
    const required = PERM.produto.read | PERM.integracao.read;
    if ((bits & required) !== required) return reject(403);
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
