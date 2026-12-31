import { NextResponse } from 'next/server';
import { responderSugestaoIaSchema } from '@delfrance/schemas';
import { PERM, verifyCaller } from '@/lib/auth/verifyCaller';
import { getAdminFirestore } from '@/lib/firebase/admin';
import { responderSugestaoIa, SugestaoRecusadaError } from '@/lib/ia/sugestao';

export const dynamic = 'force-dynamic';

/** A person sends or discards what the AI suggested. `sendOutbound` delivers it. */
export async function POST(req: Request) {
  const auth = await verifyCaller(req, PERM.chat.write | PERM.mensagem.write);
  if ('error' in auth) return auth.error;
  let raw: unknown;
  try {
    raw = await req.json();
  } catch (error) {
    if (!(error instanceof SyntaxError)) throw error;
    return NextResponse.json({ error: 'JSON inválido.' }, { status: 400 });
  }
  const parsed = responderSugestaoIaSchema.safeParse(raw);
  if (!parsed.success) return NextResponse.json({ error: 'Dados inválidos.' }, { status: 400 });
  try {
    return NextResponse.json(
      await responderSugestaoIa(getAdminFirestore(), auth.caller.uid, parsed.data),
    );
  } catch (error) {
    if (!(error instanceof SugestaoRecusadaError)) throw error;
    return NextResponse.json(
      { error: error.message, ...(error.code ? { code: error.code } : {}) },
      { status: 409 },
    );
  }
}
