import { NextResponse } from 'next/server';
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import {
  ORIGEM_CONVERSA,
  INTEGRACAO_TIPO,
  whatsappModeloSchema,
  ESTADO_ENVIO,
  TIPO_MENSAGEM,
  idFromRef,
  mesmoDestinoWhatsapp,
  whatsappDestinoSchema,
} from '@delfrance/schemas';
import {
  conversaCollection,
  mensagemCollection,
  integracaoCollection,
} from '@delfrance/data/admin/collections';
import { conversaWhatsapp, modelosWhatsapp } from '@/lib/whatsapp/templates';
import { PERM, verifyCaller } from '@/lib/auth/verifyCaller';
import { getAdminFirestore } from '@/lib/firebase/admin';
import { dispatchOutbound } from '@/lib/whatsapp/outbound';
import { WhatsappVinculoConflitoError } from '@/lib/whatsapp/contatos';
import { isWhatsappError, whatsappErrorResponse } from '@/lib/whatsapp/respond';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';
const bodySchema = z.object({
  conversaId: z
    .string()
    .min(1)
    .regex(/^[^/]+$/),
  whatsappDestino: whatsappDestinoSchema,
  whatsappIntegracaoId: z.string().min(1),
  modelo: whatsappModeloSchema.pick({ id: true, nome: true, versao: true }),
});
/** Persist the accepted recipient before Graph. The shared sender claim excludes a concurrent trigger. */
export async function POST(req: Request): Promise<NextResponse> {
  const auth = await verifyCaller(req, PERM.chat.write);
  if ('error' in auth) return auth.error;
  let raw: unknown;
  try {
    raw = await req.json();
  } catch (error) {
    if (!(error instanceof SyntaxError)) throw error;
    return NextResponse.json({ error: 'JSON inválido.' }, { status: 400 });
  }
  const parsed = bodySchema.safeParse(raw);
  if (!parsed.success)
    return NextResponse.json(
      { error: 'Informe a conversa, o destino WhatsApp e o modelo selecionado.' },
      { status: 400 },
    );
  const body = parsed.data;
  const db = getAdminFirestore();
  const messageId = randomUUID();
  const ref = mensagemCollection.docRef(db, { conversaId: body.conversaId }, messageId);
  try {
    const { integracaoId, destino } = await conversaWhatsapp(db, body.conversaId);
    if (
      integracaoId !== body.whatsappIntegracaoId ||
      !mesmoDestinoWhatsapp(destino, body.whatsappDestino)
    )
      throw new WhatsappVinculoConflitoError('O destino mudou. Revise a conversa antes de enviar.');
    const { modelos, wabaId, phoneNumberId } = await modelosWhatsapp(
      db,
      integracaoId,
      body.modelo.nome,
    );
    const modelo = modelos.find(
      (m) =>
        m.id === body.modelo.id && m.nome === body.modelo.nome && m.versao === body.modelo.versao,
    );
    if (!modelo)
      return NextResponse.json(
        {
          error:
            'O modelo mudou ou deixou de estar disponível. Atualize a lista e confira a prévia.',
          code: 'WA_MODELO_ALTERADO',
        },
        { status: 409 },
      );
    const data = await db.runTransaction(async (tx) => {
      const snap = await tx.get(conversaCollection.docRef(db, {}, body.conversaId));
      const conversa = snap.exists ? conversaCollection.parseRead(snap.data()) : null;
      if (!conversa || conversa.origem !== ORIGEM_CONVERSA.whatsapp)
        throw new WhatsappVinculoConflitoError('Conversa WhatsApp não encontrada.');
      if (
        !mesmoDestinoWhatsapp(conversa.whatsappDestino, body.whatsappDestino) ||
        idFromRef(conversa.integracaoOuterRef ?? '') !== body.whatsappIntegracaoId
      )
        throw new WhatsappVinculoConflitoError(
          'O destino mudou. Revise a conversa antes de enviar.',
        );
      const contaSnap = await tx.get(integracaoCollection.docRef(db, {}, integracaoId));
      const conta = contaSnap.exists ? integracaoCollection.parseRead(contaSnap.data()) : null;
      if (
        conta?.tipo !== INTEGRACAO_TIPO.whatsapp ||
        conta.waba_id !== wabaId ||
        conta.phoneNumberId !== phoneNumberId
      )
        throw new WhatsappVinculoConflitoError(
          'A conta WhatsApp mudou. Confira a conversa e tente novamente.',
        );
      const data = mensagemCollection.parse({
        tipo: TIPO_MENSAGEM.comum,
        conteudo: modelo.conteudo,
        estadoEnvio: ESTADO_ENVIO.salva,
        whatsappTemplate: modelo.nome,
        whatsappTemplateIdioma: modelo.idioma,
        whatsappTemplateWabaId: wabaId,
        whatsappDestino: conversa.whatsappDestino,
        whatsappIntegracaoId: body.whatsappIntegracaoId,
        user_id: auth.caller.uid,
        usarioMensagemOuterRef: 'documents/usuarios/' + auth.caller.uid,
        timestamp: Date.now(),
        data_cadastro: Date.now(),
      });
      tx.create(ref, data);
      // A person spoke to the customer, even without entering: the AI does not answer alone.
      tx.update(
        conversaCollection.docRef(db, {}, body.conversaId),
        conversaCollection.parseMerge({ iaPausadaEm: Date.now() }),
      );
      return data;
    });
    const result = await dispatchOutbound(db, body.conversaId, messageId, data);
    if (result.kind === 'error')
      return NextResponse.json(
        { error: result.reason, code: 'WA_TEMPLATE_SEND_FAILED' },
        { status: 502 },
      );
    if (
      result.kind === 'skipped' &&
      [
        'destino alterado',
        'identidade inativa',
        'integração indisponível',
        'conta alterada',
      ].includes(result.reason)
    )
      throw new WhatsappVinculoConflitoError(
        'Confira a conta e o destinatário antes de enviar novamente.',
      );
    return NextResponse.json({
      ok: true,
      enviado: result.kind === 'sent',
      messageId: result.kind === 'sent' ? result.wamid : messageId,
    });
  } catch (error) {
    if (error instanceof WhatsappVinculoConflitoError)
      return NextResponse.json(
        { error: error.message, code: 'WA_DESTINO_CONFLITO' },
        { status: 409 },
      );
    if (isWhatsappError(error)) return whatsappErrorResponse(error);
    throw error;
  }
}
