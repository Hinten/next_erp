import type { Firestore, QueryDocumentSnapshot } from 'firebase-admin/firestore';
import { custoUsd } from '@delfrance/ai';
import {
  conversaCollection,
  mensagemCollection,
  turnoIaCollection,
} from '@delfrance/data/admin/collections';
import {
  ESTADO_TURNO_IA,
  type ItemRevisaoIa,
  type RevisaoIaResposta,
  type TurnoIa,
} from '@delfrance/schemas';
import { autorDaMensagem, textoDaMensagem } from './historico';

const POR_PAGINA = 20;
/** Enough to pass the customer's own next messages and reach the answer. */
const MAX_DEPOIS = 30;
/** What reached a decision. A turn that failed or was overtaken has nothing to compare. */
const ESTADOS = [
  ESTADO_TURNO_IA.sombra,
  ESTADO_TURNO_IA.sugerido,
  ESTADO_TURNO_IA.publicado,
  ESTADO_TURNO_IA.recusado,
  ESTADO_TURNO_IA.transferido,
];

/** What a person wrote after the messages the AI answered, up to the customer's next word or
 * the end of that attendance. */
async function respostaDaPessoa(
  db: Firestore,
  conversaId: string,
  depoisDe: number,
): Promise<string[]> {
  const { docs } = await mensagemCollection
    .ref(db, { conversaId })
    .where('timestamp', '>=', depoisDe)
    .orderBy('timestamp')
    .limit(MAX_DEPOIS)
    .get();
  const respostas: string[] = [];
  for (const doc of docs) {
    const m = mensagemCollection.parseRead(doc.data());
    // The event of this same attendance has the time of its first message.
    if (doc.id.startsWith('evento_reaberto_') && (m.timestamp ?? 0) > depoisDe) break;
    const autor = autorDaMensagem(m);
    if (autor === 'cliente' && respostas.length > 0) break;
    const texto = textoDaMensagem(m);
    if (autor === 'loja' && !m.autorIa && texto !== null) respostas.push(texto);
  }
  return respostas;
}

async function lerItem(
  db: Firestore,
  doc: QueryDocumentSnapshot,
  turno: TurnoIa,
  ultimaMensagemEm: number,
): Promise<ItemRevisaoIa> {
  const conversaId = doc.ref.parent.parent!.id;
  const [conversa, daPessoa] = await Promise.all([
    conversaCollection.docRef(db, {}, conversaId).get(),
    respostaDaPessoa(db, conversaId, ultimaMensagemEm),
  ]);
  return {
    turnoId: doc.id,
    conversaId,
    nome: conversa.exists ? conversaCollection.parseRead(conversa.data()).nome : null,
    estado: turno.estado,
    criadoEm: turno.criadoEm,
    entrada: turno.entrada,
    resposta: turno.resposta,
    motivo: turno.motivo,
    ferramentas: turno.ferramentas,
    versaoPrompt: turno.versaoPrompt,
    modelo: turno.modelo,
    custoUsd: turno.uso ? custoUsd(turno.modelo, turno.uso) : null,
    respostaDaPessoa: daPessoa,
  };
}

/**
 * The AI's answers beside the ones people gave, newest first.
 *
 * `cursor` is the time of the last item seen. Two turns of the very same millisecond on a
 * page border would show one of them, which a list for sampling can live with.
 */
export async function lerRevisao(db: Firestore, cursor: number | null): Promise<RevisaoIaResposta> {
  // Index: turnosIa COLLECTION_GROUP (estado, criadoEm desc).
  let query = turnoIaCollection
    .groupQuery(db)
    .where('estado', 'in', ESTADOS)
    .orderBy('criadoEm', 'desc');
  if (cursor !== null) query = query.startAfter(cursor);
  const { docs } = await query.limit(POR_PAGINA).get();
  const turnos = docs.map((doc) => ({ doc, turno: turnoIaCollection.parseRead(doc.data()) }));
  const itens = await Promise.all(
    // A turn a limit stopped at the door read nothing, so there is nothing to compare.
    turnos.flatMap(({ doc, turno }) => {
      const { ultimaMensagemEm } = turno;
      return ultimaMensagemEm === null ? [] : [lerItem(db, doc, turno, ultimaMensagemEm)];
    }),
  );
  return {
    itens,
    // Of what was read, not of what is shown: a page may come back short.
    proximo: turnos.length === POR_PAGINA ? String(turnos.at(-1)!.turno.criadoEm) : null,
  };
}
