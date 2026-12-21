import { NextResponse } from 'next/server';
import { PERM, verifyCaller } from '@/lib/auth/verifyCaller';
import { getAdminFirestore } from '@/lib/firebase/admin';
import { WhatsappVinculoConflitoError } from '@/lib/whatsapp/contatos';
import { trocarClienteSchema, trocarClienteWhatsapp } from '@/lib/whatsapp/trocarCliente';

export const dynamic = 'force-dynamic';

/** "Trocar cliente": moves a WhatsApp conversation and its contact to another cliente. */
export async function POST(req: Request, context: { params: Promise<{ id: string }> }) {
  const auth = await verifyCaller(req, PERM.chat.read | PERM.chat.write | PERM.cliente.read);
  if ('error' in auth) return auth.error;
  let raw: unknown;
  try {
    raw = await req.json();
  } catch (error) {
    if (!(error instanceof SyntaxError)) throw error;
    return NextResponse.json({ error: 'JSON inválido.' }, { status: 400 });
  }
  const parsed = trocarClienteSchema.safeParse(raw);
  if (!parsed.success)
    return NextResponse.json(
      { error: 'Dados da troca inválidos.', details: parsed.error.flatten() },
      { status: 400 },
    );
  const { id } = await context.params;
  try {
    return NextResponse.json(
      await trocarClienteWhatsapp(getAdminFirestore(), id, parsed.data, auth.caller.uid),
    );
  } catch (error) {
    if (!(error instanceof WhatsappVinculoConflitoError)) throw error;
    return NextResponse.json(
      {
        error: error.message,
        code: 'WA_VINCULO_CONFLITO',
        clienteId: error.clienteId,
        conversaId: error.conversaId,
      },
      { status: 409 },
    );
  }
}
