/**
 * `POST /api/internal/atendimento/cotar`
 *
 * The same quote as `calculate`, for the AI attendant of `apps/whatsapp`: there is no person, so
 * no Firebase token. The caller proves its own Google service account instead. Closed until
 * `ATENDIMENTO_IA_SERVICE_ACCOUNTS` and `MELHOR_ENVIO_PUBLIC_URL` are set.
 *
 * Read-only. Outside `/api/freight/*`, so no browser gets CORS for it.
 */
import { NextResponse } from 'next/server';
import { OAuth2Client } from 'google-auth-library';
import { checkServiceIdentity } from '@delfrance/data/admin/conta-de-servico';
import { urlCotacaoInterna } from '@delfrance/integrations-freight-br';

import { responderCotacao } from '@/lib/freight/cotar';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

const verifier = new OAuth2Client();

export async function POST(req: Request): Promise<NextResponse> {
  const audience = urlCotacaoInterna(process.env.MELHOR_ENVIO_PUBLIC_URL);
  const status = audience
    ? await checkServiceIdentity(req, {
        audience,
        serviceAccounts: (process.env.ATENDIMENTO_IA_SERVICE_ACCOUNTS ?? '')
          .split(',')
          .map((conta) => conta.trim()),
        verifyIdToken: (options) => verifier.verifyIdToken(options),
      })
    : 401;
  if (status !== 200) return NextResponse.json({ error: 'Não autorizado.' }, { status });
  return responderCotacao(req, 'cotar-atendimento');
}
