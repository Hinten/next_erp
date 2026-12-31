import { NextResponse } from 'next/server';
import { PERM, verifyCaller } from '@/lib/auth/verifyCaller';
import { getAdminFirestore } from '@/lib/firebase/admin';
import { lerRevisao } from '@/lib/ia/revisao';

export const dynamic = 'force-dynamic';

/** What the AI wrote beside what people answered. It shows chats, so it asks for that. */
export async function GET(req: Request) {
  const auth = await verifyCaller(req, PERM.mensagem.read);
  if ('error' in auth) return auth.error;
  const cursor = new URL(req.url).searchParams.get('cursor');
  if (cursor !== null && !/^\d{1,15}$/.test(cursor))
    return NextResponse.json({ error: 'cursor inválido' }, { status: 400 });
  return NextResponse.json(
    await lerRevisao(getAdminFirestore(), cursor === null ? null : Number(cursor)),
  );
}
