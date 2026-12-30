import { NextResponse } from 'next/server';
import type { Firestore } from 'firebase-admin/firestore';
import type { z } from 'zod';
import { PERM, verifyCaller } from '@/lib/auth/verifyCaller';
import { getAdminFirestore } from '@/lib/firebase/admin';
import { ConfigIaConflitoError, ConfigIaRecusadaError, IaIndisponivelError } from '@/lib/ia/config';

/** The shared shape of the routes that change or try the attendant's settings. */
export async function mudarConfigIa<S extends z.ZodType>(
  req: Request,
  schema: S,
  mudar: (db: Firestore, uid: string, pedido: z.infer<S>) => Promise<object>,
): Promise<NextResponse> {
  const auth = await verifyCaller(req, PERM.integracao.write);
  if ('error' in auth) return auth.error;
  let raw: unknown;
  try {
    raw = await req.json();
  } catch (error) {
    if (!(error instanceof SyntaxError)) throw error;
    return NextResponse.json({ error: 'JSON inválido.' }, { status: 400 });
  }
  const parsed = schema.safeParse(raw);
  if (!parsed.success) return NextResponse.json({ error: 'Dados inválidos.' }, { status: 400 });
  try {
    return NextResponse.json(await mudar(getAdminFirestore(), auth.caller.uid, parsed.data));
  } catch (error) {
    if (error instanceof ConfigIaConflitoError)
      return NextResponse.json(
        { error: error.message, code: 'IA_CONFIG_CONFLITO' },
        { status: 409 },
      );
    if (error instanceof ConfigIaRecusadaError)
      return NextResponse.json({ error: error.message }, { status: 400 });
    if (error instanceof IaIndisponivelError)
      return NextResponse.json({ error: error.message }, { status: 503 });
    throw error;
  }
}
