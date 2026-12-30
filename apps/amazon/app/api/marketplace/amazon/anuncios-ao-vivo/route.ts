/**
 * `POST /api/marketplace/amazon/anuncios-ao-vivo` with `{ integracaoId, skus }` (1 to 20 SKUs,
 * strict): what Amazon has NOW for each SKU, for the listing editor (master plan step 11). It reads
 * only, and changes nothing on Amazon; a POST because a SKU in a URL would stay in the platform's
 * request log. The contract, with every code and reason, is
 * `packages/schemas/src/anunciosAoVivoAmazon.ts`.
 *
 * THIN: the strict body, the editor switch, the one read at a time, the batched read and the rows
 * live in `lib/amazon/anunciosAoVivo/corpoAnunciosAoVivo.ts`.
 *
 * `PERM.produto.read | PERM.integracao.read`, BOTH bits: the editor is a produto screen, and the
 * values are the conta's own channel data.
 *
 * What the body rethrows (a Firestore failure, the LWA pair missing from the deploy, a bug of the
 * read) reaches the platform as a 500, after ONE ERROR line and with no message of the package's.
 * Every answer built here carries `Cache-Control: no-store` and `Referrer-Policy: no-referrer`.
 */
import type { NextResponse } from 'next/server';

import { PERM, verifyCaller } from '@/lib/auth/verifyCaller';
import { getAdminFirestore } from '@/lib/firebase/admin';
import { responderAnunciosAoVivoAmazon } from '@/lib/amazon/anunciosAoVivo/corpoAnunciosAoVivo';
import { LOGGER_STDOUT_AMAZON } from '@/lib/amazon/core/log';
import { comCabecalhosAmazon, respostaJson } from '@/lib/amazon/core/respond';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

const dormir = (ms: number): Promise<void> => new Promise((resolver) => setTimeout(resolver, ms));

export async function POST(req: Request): Promise<NextResponse> {
  const auth = await verifyCaller(req, PERM.produto.read | PERM.integracao.read);
  if ('error' in auth) return comCabecalhosAmazon(auth.error);

  const r = await responderAnunciosAoVivoAmazon(req, {
    ambiente: process.env,
    db: getAdminFirestore,
    agora: () => Date.now(),
    esperar: dormir,
    esperarVez: dormir,
    logger: LOGGER_STDOUT_AMAZON,
  });
  return respostaJson(r.status, r.corpo);
}
