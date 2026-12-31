import type { Firestore } from 'firebase-admin/firestore';
import { mensagemCollection } from '@delfrance/data/admin/collections';
import { TIPO_MENSAGEM, type Mensagem, type MensagemDeTurnoIa } from '@delfrance/schemas';
import { mensagemDoOperador } from '@/lib/whatsapp/autoria';

/** More than the model reads. Older ones are only lost to a very long session. */
const MAX_LIDAS = 100;
const MAX_TEXTO = 4_096;

export interface MensagemLida extends MensagemDeTurnoIa {
  id: string;
  em: number;
  /** An audio nobody transcribed yet. */
  audioRef: string | null;
}

/** What the model reads when it cannot see something. A fixed rule of the prompt explains it. */
export const AUDIO_NAO_TRANSCRITO = '[áudio não transcrito]';

/** The words of a message, or a notice for what has none. Null for a message with nothing. */
export function textoDaMensagem(m: Mensagem): string | null {
  const partes = [
    m.image ? '[foto]' : null,
    m.video ? '[vídeo]' : null,
    m.sticker ? '[figurinha]' : null,
    m.genericDocument || m.anexoStorage || m.anexo ? '[arquivo]' : null,
    m.audio && !m.transcription ? AUDIO_NAO_TRANSCRITO : null,
    m.transcription,
    m.image?.caption ?? m.video?.caption ?? m.genericDocument?.caption ?? m.anexoDescription,
    m.conteudo,
  ].filter((p) => p != null && p.trim() !== '');
  return partes.length === 0 ? null : partes.join('\n').slice(0, MAX_TEXTO);
}

/** Who wrote it: the customer, a person of the shop or the AI. Null for the rest: events,
 * reactions, the automatic greeting, a message that was never delivered. */
export function autorDaMensagem(m: Mensagem): MensagemDeTurnoIa['de'] | null {
  if (m.tipo === TIPO_MENSAGEM.evento || m.tipo === TIPO_MENSAGEM.erro || m.reaction) return null;
  if (mensagemDoOperador(m) || m.autorIa) return 'loja';
  return m.clienteMensagemOuterRef != null && !m.user_id ? 'cliente' : null;
}

/** The conversation from `desde` on, oldest first. */
export async function lerHistorico(
  db: Firestore,
  conversaId: string,
  desde: number,
): Promise<MensagemLida[]> {
  const { docs } = await mensagemCollection
    .ref(db, { conversaId })
    .where('timestamp', '>=', desde)
    .orderBy('timestamp', 'desc')
    .limit(MAX_LIDAS)
    .get();
  const lidas = docs.map((doc) => ({ doc, m: mensagemCollection.parseRead(doc.data()) }));
  // WhatsApp counts in whole seconds. Two messages of the same one go by when they were stored.
  lidas.sort(
    (a, b) =>
      (a.m.timestamp ?? 0) - (b.m.timestamp ?? 0) ||
      a.doc.createTime.toMillis() - b.doc.createTime.toMillis(),
  );
  return lidas.flatMap(({ doc, m }) => {
    const de = autorDaMensagem(m);
    const texto = textoDaMensagem(m);
    if (de === null || texto === null || m.timestamp == null) return [];
    const audioRef = de === 'cliente' && !m.transcription ? (m.audio?.audio ?? null) : null;
    return [{ id: doc.id, em: m.timestamp, de, texto, audioRef }];
  });
}
