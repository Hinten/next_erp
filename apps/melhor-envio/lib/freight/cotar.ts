import { NextResponse } from 'next/server';
import { z } from 'zod';
import { calculateRequestSchema } from '@delfrance/integrations-freight-br';

import { getAdminFirestore } from '@/lib/firebase/admin';
import { loadMelhorEnvioContext } from './melhorEnvio';
import { isMelhorEnvioError, melhorEnvioErrorResponse } from './respond';

const bodySchema = calculateRequestSchema.extend({
  // One document id: a slash would read another path.
  intFreteId: z.string().regex(/^[^/]+$/),
});

/**
 * Quotes with one account. The body is `{ intFreteId, from, to, package | volumes, options? }`.
 *
 * ⚠️ It checks nobody: every route that uses it authorizes the caller first.
 */
export async function responderCotacao(req: Request, rota: string): Promise<NextResponse> {
  let json: unknown;
  try {
    json = await req.json();
  } catch (err) {
    if (err instanceof SyntaxError) {
      return NextResponse.json({ error: 'Body JSON inválido.' }, { status: 400 });
    }
    throw err;
  }

  const parsed = bodySchema.safeParse(json);
  if (!parsed.success) {
    return NextResponse.json(
      {
        error: `Validação falhou: ${parsed.error.issues
          .map((i) => `${i.path.join('.')}: ${i.message}`)
          .join('; ')}`,
      },
      { status: 400 },
    );
  }
  const { intFreteId, ...request } = parsed.data;

  try {
    const ctx = await loadMelhorEnvioContext(getAdminFirestore(), intFreteId);
    return NextResponse.json(await ctx.api.calculate(request));
  } catch (err) {
    if (isMelhorEnvioError(err)) return melhorEnvioErrorResponse(err, { rota });
    throw err;
  }
}
