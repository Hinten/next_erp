import { sha256Hex } from './ids';
import { parseGraphErrorBody } from './respond';
import type { Firestore } from 'firebase-admin/firestore';
import { WhatsAppHttpError } from '@delfrance/integrations-whatsapp-cloud-api';
import { conversaCollection } from '@delfrance/data/admin/collections';
import { idFromRef, ORIGEM_CONVERSA, type WhatsappModelo } from '@delfrance/schemas';
import { WhatsappVinculoConflitoError } from './contatos';
import { loadWhatsappContext, WhatsappContaNotConfiguredError } from './whatsapp';

export async function conversaWhatsapp(db: Firestore, id: string) {
  const snap = await conversaCollection.docRef(db, {}, id).get();
  const conversa = snap.exists ? conversaCollection.parseRead(snap.data()) : null;
  if (!conversa || conversa.origem !== ORIGEM_CONVERSA.whatsapp)
    throw new WhatsappVinculoConflitoError('Conversa WhatsApp não encontrada.');
  const integracaoId = idFromRef(conversa.integracaoOuterRef ?? '');
  if (!integracaoId || !conversa.whatsappDestino)
    throw new WhatsappVinculoConflitoError(
      'Confira a integração e o vínculo do destinatário no WhatsApp.',
    );
  return { integracaoId, destino: conversa.whatsappDestino };
}

/** Scope both the catalog and the last-minute approval check to the conversation's WABA. */
export async function modelosWhatsapp(db: Firestore, integracaoId: string, nome?: string) {
  const ctx = await loadWhatsappContext(db, integracaoId);
  const wabaId = ctx.conta.waba_id;
  if (!wabaId || !/^\d+$/.test(wabaId))
    throw new WhatsappContaNotConfiguredError(
      'Configure o ID da conta empresarial (WABA) na integração WhatsApp.',
    );
  const client = await ctx.buildClient();
  try {
    const templates = await client.listStaticTemplates(wabaId, nome);
    const modelos: WhatsappModelo[] = templates.map(({ id, name, language, content }) => ({
      id,
      nome: name,
      idioma: language,
      conteudo: content,
      versao: sha256Hex(
        JSON.stringify([
          integracaoId,
          wabaId,
          ctx.conta.phoneNumberId,
          id,
          name,
          language,
          content,
        ]),
      ),
    }));
    modelos.sort(
      (a, b) =>
        Number(b.idioma === 'pt_BR') - Number(a.idioma === 'pt_BR') ||
        a.nome.localeCompare(b.nome) ||
        a.idioma.localeCompare(b.idioma),
    );
    return { modelos, wabaId, phoneNumberId: ctx.conta.phoneNumberId };
  } catch (err) {
    if (!(err instanceof WhatsAppHttpError)) throw err;
    const { code } = parseGraphErrorBody(err.body);
    if (err.status === 403 || code === 10 || code === 200)
      throw new WhatsappContaNotConfiguredError(
        'Verifique o acesso à conta WABA e a permissão whatsapp_business_management do token.',
      );
    throw err;
  }
}
