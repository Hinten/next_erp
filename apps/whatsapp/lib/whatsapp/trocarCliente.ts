import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import type { Firestore } from 'firebase-admin/firestore';
import {
  clienteCollection,
  controleIaCollection,
  conversaCollection,
  integracaoCollection,
  mensagemCollection,
  whatsappConversaCollection,
  whatsappIdentidadeCollection,
  whatsappVinculoCollection,
} from '@delfrance/data/admin/collections';
import {
  comEsperaDePessoa,
  ESTADO_ENVIO,
  MOTIVO_TRANSFERENCIA_IA,
  ORIGEM_CONVERSA,
  STATUS_SESSAO_IA,
  TIPO_MENSAGEM,
  idFromRefOrNull,
  nomeDoContato,
} from '@delfrance/schemas';
import { controleIaRef } from '@/lib/ia/sessao';
import {
  conversaWhatsappKey,
  identidadeRoteiaCliente,
  telefoneAtual,
  WhatsappVinculoConflitoError,
} from './contatos';

const docId = z
  .string()
  .min(1)
  .max(200)
  .regex(/^[^/]+$/);

export const trocarClienteSchema = z.object({
  /** The cliente the operator saw: a switch made meanwhile by someone else is a conflict. */
  clienteAtualId: docId,
  novoClienteId: docId,
});
export type TrocarCliente = z.infer<typeof trocarClienteSchema>;

/** Identities read per cliente; more than this is a cadastro to look at, not one to move blindly. */
export const LIMITE_IDENTIDADES_TROCA = 50;

/**
 * Moves a WhatsApp conversation from the cliente it was linked to (often one
 * created automatically) to the one the operator says it is, in one
 * transaction: the canonical reservation, every identity of the old cliente
 * whose messages the resolver files into this conversation (its active phones
 * in this integration; its BSUIDs in this portfolio, a retired one with a
 * successor included — `identidadeRoteiaCliente`) and the conversation itself.
 * The identities become operator decisions (`confirmadaManualmente`), which the
 * automatic resolver never moves again and which clear any `vinculadaDesde`
 * boundary.
 *
 * A BSUID is portfolio-wide: moving it also reroutes the contact in every other
 * integration of the portfolio. When the old cliente has a conversation in one
 * of those, the switch is refused instead of splitting the contact in two.
 *
 * Also refused while an operator's manual link is still recovering retained
 * messages into this conversation (`recuperando`/`erro`): that replay checks
 * the binding's cliente against the conversation and its reservation, so it
 * could never finish afterwards. The operator finishes it from the pending
 * contacts queue first.
 *
 * Past messages keep the `clienteMensagemOuterRef` they were received with:
 * history, which the inbox reads only to tell inbound from outbound. The old
 * cliente stays; an operator may delete an automatically created one.
 *
 * Not a merge: when the chosen cliente already has a conversation in this
 * integration the switch is refused with that conversation's id.
 */
export async function trocarClienteWhatsapp(
  db: Firestore,
  conversaId: string,
  input: TrocarCliente,
  uid: string,
  now: number = Date.now(),
): Promise<{ conversaId: string; clienteId: string }> {
  const eventoId = 'evento_troca_cliente_' + randomUUID();
  return db.runTransaction(async (tx) => {
    const conversaRef = conversaCollection.docRef(db, {}, conversaId);
    const conversaSnap = await tx.get(conversaRef);
    if (!conversaSnap.exists) throw new WhatsappVinculoConflitoError('Conversa não encontrada.');
    const conversa = conversaCollection.parseRead(conversaSnap.data());
    if (conversa.origem !== ORIGEM_CONVERSA.whatsapp)
      throw new WhatsappVinculoConflitoError('Esta conversa não é do WhatsApp.');
    const atualId = idFromRefOrNull(conversa.clienteOuterRef);
    // A retry of a switch that already landed gets the same answer.
    if (atualId === input.novoClienteId) return { conversaId, clienteId: input.novoClienteId };
    if (atualId !== input.clienteAtualId)
      throw new WhatsappVinculoConflitoError(
        'O cliente desta conversa mudou. Atualize a página e confira antes de trocar.',
        atualId,
        conversaId,
      );
    const integracaoId = idFromRefOrNull(conversa.integracaoOuterRef);
    if (!integracaoId) throw new WhatsappVinculoConflitoError('Conversa sem integração.');

    const claimAtualRef = whatsappConversaCollection.docRef(
      db,
      {},
      conversaWhatsappKey(integracaoId, atualId),
    );
    const claimNovoRef = whatsappConversaCollection.docRef(
      db,
      {},
      conversaWhatsappKey(integracaoId, input.novoClienteId),
    );
    const [contaSnap, claimAtual, claimNovo, anteriorSnap, novoSnap, identidades, recuperando] =
      await Promise.all([
        tx.get(integracaoCollection.docRef(db, {}, integracaoId)),
        tx.get(claimAtualRef),
        tx.get(claimNovoRef),
        tx.get(clienteCollection.docRef(db, {}, atualId)),
        tx.get(clienteCollection.docRef(db, {}, input.novoClienteId)),
        tx.get(
          whatsappIdentidadeCollection
            .ref(db, {})
            .where('clienteId', '==', atualId)
            .limit(LIMITE_IDENTIDADES_TROCA),
        ),
        tx.get(
          whatsappVinculoCollection
            .ref(db, {})
            .where('conversaId', '==', conversaId)
            .where('estado', 'in', ['recuperando', 'erro'])
            .limit(1),
        ),
      ]);
    if (!contaSnap.exists) throw new WhatsappVinculoConflitoError('Integração não encontrada.');
    // Only the canonical conversation carries the contact's future messages.
    if (!claimAtual.exists || String(claimAtual.data()?.conversaId) !== conversaId)
      throw new WhatsappVinculoConflitoError(
        'Esta não é a conversa principal do cliente nesta integração.',
        atualId,
        claimAtual.exists ? String(claimAtual.data()?.conversaId) : null,
      );
    if (!novoSnap.exists) throw new WhatsappVinculoConflitoError('Cliente não encontrado.');
    if (claimNovo.exists)
      throw new WhatsappVinculoConflitoError(
        'O cliente escolhido já tem uma conversa nesta integração. Abra-a para continuar o atendimento.',
        input.novoClienteId,
        String(claimNovo.data()?.conversaId),
      );
    if (!recuperando.empty)
      throw new WhatsappVinculoConflitoError(
        'Ainda há mensagens retidas deste contato sendo recuperadas para esta conversa. Conclua a recuperação em "Contatos aguardando vínculo" antes de trocar o cliente.',
      );
    if (identidades.size >= LIMITE_IDENTIDADES_TROCA)
      throw new WhatsappVinculoConflitoError(
        'O cliente atual tem identidades WhatsApp demais para trocar automaticamente.',
      );

    const conta = integracaoCollection.parseRead(contaSnap.data());
    const novo = clienteCollection.parseRead(novoSnap.data());
    const anterior = anteriorSnap.exists ? clienteCollection.parseRead(anteriorSnap.data()) : null;
    const telefoneDestino =
      conversa.whatsappDestino?.tipo === 'telefone' ? conversa.whatsappDestino.valor : null;
    const nomeNovo = nomeDoContato([novo.nome], telefoneDestino) ?? 'Cliente';
    const nomeAnterior = nomeDoContato([anterior?.nome], telefoneDestino) ?? 'o cliente anterior';

    // Everything that routes into this conversation: the old cliente's phones in
    // this integration and its BSUIDs in this portfolio, as the resolver reads
    // them. A retired phone stays: it routes nowhere by itself.
    const mover = identidades.docs
      .map((snap) => ({ snap, identidade: whatsappIdentidadeCollection.parseRead(snap.data()) }))
      .filter(
        ({ identidade }) =>
          identidadeRoteiaCliente(identidade) &&
          (identidade.tipo === 'telefone'
            ? identidade.escopo === integracaoId
            : identidade.escopo === conta.portfolioId),
      );
    if (mover.some(({ identidade }) => identidade.tipo === 'bsuid')) {
      const reservas = await tx.get(
        whatsappConversaCollection
          .ref(db, {})
          .where('clienteId', '==', atualId)
          .limit(LIMITE_IDENTIDADES_TROCA),
      );
      if (reservas.size >= LIMITE_IDENTIDADES_TROCA)
        throw new WhatsappVinculoConflitoError(
          'O cliente atual tem conversas WhatsApp demais para trocar automaticamente.',
        );
      const outras = reservas.docs
        .map((snap) => whatsappConversaCollection.parseRead(snap.data()))
        .filter((reserva) => reserva.integracaoId !== integracaoId);
      const integracoes = await Promise.all(
        outras.map((reserva) => tx.get(integracaoCollection.docRef(db, {}, reserva.integracaoId))),
      );
      const mesmoPortfolio = outras.find((_, i) => {
        const snap = integracoes[i]!;
        return (
          snap.exists &&
          integracaoCollection.parseRead(snap.data()).portfolioId === conta.portfolioId
        );
      });
      if (mesmoPortfolio)
        throw new WhatsappVinculoConflitoError(
          'O cliente atual também conversa com este contato por outra integração do mesmo portfólio do WhatsApp. Trocar só aqui separaria o contato entre dois clientes.',
          atualId,
          mesmoPortfolio.conversaId,
        );
    }

    const controleSnap = await tx.get(controleIaRef(db, conversaId));
    const controle = controleSnap.exists
      ? controleIaCollection.parseRead(controleSnap.data())
      : null;
    // A turn that is running ends with the session, and its customer would wait for nobody.
    const semResposta =
      controle !== null &&
      controle.sessaoId === conversa.atendimentoIa?.sessaoId &&
      controle.seq > controle.seqAtendida;

    mover.forEach(({ snap, identidade }) => {
      tx.set(
        snap.ref,
        whatsappIdentidadeCollection.parse({
          ...identidade,
          clienteId: input.novoClienteId,
          confirmadaManualmente: true,
          // The outbound guard compares this with the new cliente's main phone.
          telefoneClienteNoVinculo: telefoneAtual(novo),
          vinculadaDesde: null,
        }),
      );
    });
    tx.delete(claimAtualRef);
    tx.create(
      claimNovoRef,
      whatsappConversaCollection.parse({
        integracaoId,
        clienteId: input.novoClienteId,
        conversaId,
      }),
    );
    tx.update(conversaRef, {
      clienteOuterRef: 'documents/clientes/' + input.novoClienteId,
      nome: nomeNovo,
      // What the AI said and confirmed was about someone else: a person continues.
      ...(conversa.atendimentoIa?.status === STATUS_SESSAO_IA.ativa
        ? {
            atendimentoIa: {
              ...(semResposta
                ? comEsperaDePessoa(conversa.atendimentoIa, now)
                : conversa.atendimentoIa),
              status: STATUS_SESSAO_IA.aguardandoHumano,
              motivo: MOTIVO_TRANSFERENCIA_IA.clienteTrocado,
            },
          }
        : {}),
    });
    tx.create(
      mensagemCollection.docRef(db, { conversaId }, eventoId),
      mensagemCollection.parse({
        tipo: TIPO_MENSAGEM.evento,
        estadoEnvio: ESTADO_ENVIO.salva,
        conteudo: `Cliente da conversa alterado de ${nomeAnterior} para ${nomeNovo}.`,
        user_id: uid,
        usarioMensagemOuterRef: 'documents/usuarios/' + uid,
        timestamp: now,
      }),
    );
    return { conversaId, clienteId: input.novoClienteId };
  });
}
