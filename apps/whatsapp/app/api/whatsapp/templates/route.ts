import { NextResponse } from 'next/server';
import { PERM, verifyCaller } from '@/lib/auth/verifyCaller';
import { getAdminFirestore } from '@/lib/firebase/admin';
import { WhatsappVinculoConflitoError } from '@/lib/whatsapp/contatos';
import { isWhatsappError, whatsappErrorResponse } from '@/lib/whatsapp/respond';
import { conversaWhatsapp, modelosWhatsapp } from '@/lib/whatsapp/templates';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

export async function GET(req: Request): Promise<NextResponse> {
  const auth = await verifyCaller(req, PERM.chat.write);
  if ('error' in auth) return auth.error;
  const id = new URL(req.url).searchParams.get('conversaId');
  if (!id || id.includes('/') || id === '.' || id === '..')
    return NextResponse.json({ error: 'Conversa inválida.' }, { status: 400 });
  try {
    const db = getAdminFirestore();
    const { integracaoId } = await conversaWhatsapp(db, id);
    const { modelos } = await modelosWhatsapp(db, integracaoId);
    return NextResponse.json({ modelos }, { headers: { 'Cache-Control': 'private, no-store' } });
  } catch (err) {
    if (err instanceof WhatsappVinculoConflitoError)
      return NextResponse.json(
        { error: err.message, code: 'WA_DESTINO_CONFLITO' },
        { status: 409 },
      );
    if (isWhatsappError(err)) return whatsappErrorResponse(err);
    throw err;
  }
}
