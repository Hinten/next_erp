import type { Firestore, Transaction } from 'firebase-admin/firestore';
import {
  arquivoCollection,
  controleIaCollection,
  conversaCollection,
  mensagemCollection,
  turnoIaCollection,
} from '@delfrance/data/admin/collections';
import {
  bloqueioSugestao,
  CODIGO_SUGESTAO_MENSAGEM_NOVA,
  comEsperaDePessoa,
  ESTADO_CONVERSA,
  ESTADO_ENVIO,
  ESTADO_TURNO_IA,
  idFromRef,
  janelaWhatsappAberta,
  MAX_LEGENDA_WHATSAPP,
  MODO_ATENDIMENTO_IA,
  TIPO_MENSAGEM,
  type ControleIa,
  type Conversa,
  type Mensagem,
  type ResponderSugestaoIa,
  type TurnoIa,
} from '@delfrance/schemas';
import { mensagemDoOperador } from '@/lib/whatsapp/autoria';
import { controleIaRef, mudarControle, mudarTurno } from './sessao';

/** What the person pressed cannot be done. The message is for them. */
export class SugestaoRecusadaError extends Error {
  constructor(
    message: string,
    readonly code: string | null = null,
  ) {
    super(message);
    this.name = 'SugestaoRecusadaError';
  }
}

/** Reads the suggestion that waits for a person. The result closes it, after every read. */
export async function lerSugestaoAberta(
  tx: Transaction,
  db: Firestore,
  conversaId: string,
  { sugestaoId }: ControleIa,
): Promise<(fim: Pick<TurnoIa, 'estado' | 'detalhe'>) => void> {
  if (sugestaoId === null) return () => {};
  const snap = await tx.get(turnoIaCollection.docRef(db, { conversaId }, sugestaoId));
  // Turns expire after 30 days, and an update of a missing one would fail everything.
  if (!snap.exists || snap.get('estado') !== ESTADO_TURNO_IA.sugerido) return () => {};
  return (fim) => void mudarTurno(tx, db, conversaId, sugestaoId, fim);
}

/**
 * A person's own message is leaving for the customer: the suggestion, the turn that is
 * running and the wait are over. Asked in the claim that sends it. If WhatsApp then refuses
 * it, `voltarAEsperar` brings the wait back. The result writes, after every read; null when there is nothing.
 *
 * Not in shadow mode, where the AI's answer is wanted for comparing.
 */
export async function prepararRespostaDePessoa(
  tx: Transaction,
  db: Firestore,
  {
    conversaId,
    conversa,
    mensagem,
    escritaEm,
  }: {
    conversaId: string;
    conversa: Conversa;
    mensagem: Mensagem;
    /** When the server stored it, in ms: the operator's clock may be wrong. */
    escritaEm: number | null;
  },
): Promise<(() => void) | null> {
  const sessao = conversa.atendimentoIa;
  if (
    !sessao ||
    sessao.modo === MODO_ATENDIMENTO_IA.sombra ||
    // `responderSugestaoIa` already closed what it answered.
    mensagem.sugestaoIa ||
    !mensagemDoOperador(mensagem)
  )
    return null;
  const snap = await tx.get(controleIaRef(db, conversaId));
  const lido = snap.exists ? controleIaCollection.parseRead(snap.data()) : null;
  const controle = lido?.sessaoId === sessao.sessaoId ? lido : null;
  // The customer wrote again before it left: that message still needs an answer.
  if (escritaEm !== null && (controle?.contadaEm ?? 0) > escritaEm) return null;
  const fecharSugestao = controle && (await lerSugestaoAberta(tx, db, conversaId, controle));
  return () => {
    if (controle) {
      fecharSugestao?.({ estado: ESTADO_TURNO_IA.recusado, detalhe: 'respondida' });
      mudarControle(tx, db, conversaId, {
        sugestaoId: null,
        seqAtendida: controle.seq,
        prazoTurno: null,
        // A turn that is running finds its lease gone and discards what it wrote.
        lease: null,
      });
    }
    encerrarEspera(tx, db, conversaId, sessao);
  };
}

function encerrarEspera(
  tx: Transaction,
  db: Firestore,
  conversaId: string,
  sessao: NonNullable<Conversa['atendimentoIa']>,
): void {
  // Each change of the conversa redraws every operator's list.
  if (sessao.aguardandoPessoaDesde === null) return;
  tx.update(
    conversaCollection.docRef(db, {}, conversaId),
    conversaCollection.parseMerge({ atendimentoIa: { ...sessao, aguardandoPessoaDesde: null } }),
  );
}

/**
 * A person's message will not reach the customer, so the customer waits again: the chat goes
 * back to the queue and the bell. Writes, after every read.
 */
export function voltarAEsperar(
  tx: Transaction,
  db: Firestore,
  conversaId: string,
  conversa: Conversa,
  mensagem: Mensagem,
  agora = Date.now(),
): void {
  const sessao = conversa.atendimentoIa;
  if (!sessao || sessao.aguardandoPessoaDesde !== null || !mensagemDoOperador(mensagem)) return;
  const esperando = comEsperaDePessoa(sessao, agora);
  if (esperando !== sessao)
    tx.update(
      conversaCollection.docRef(db, {}, conversaId),
      conversaCollection.parseMerge({ atendimentoIa: esperando }),
    );
}

/** A person sends the suggestion, with their own changes, or discards it. */
export async function responderSugestaoIa(
  db: Firestore,
  uid: string,
  pedido: ResponderSugestaoIa,
  agora = Date.now(),
): Promise<{ ok: true }> {
  const { conversaId, turnoId } = pedido;
  return db.runTransaction(async (tx) => {
    const [conversaSnap, controleSnap, turnoSnap] = await tx.getAll(
      conversaCollection.docRef(db, {}, conversaId),
      controleIaRef(db, conversaId),
      turnoIaCollection.docRef(db, { conversaId }, turnoId),
    );
    if (!conversaSnap?.exists || !controleSnap?.exists || !turnoSnap?.exists)
      throw new SugestaoRecusadaError('Esta sugestão não existe mais.');
    const conversa = conversaCollection.parseRead(conversaSnap.data());
    const controle = controleIaCollection.parseRead(controleSnap.data());
    const turno = turnoIaCollection.parseRead(turnoSnap.data());
    if (bloqueioSugestao(conversa, turno) || controle.sugestaoId !== turnoId)
      throw new SugestaoRecusadaError('Esta sugestão já foi respondida ou trocada por outra.');

    if (pedido.acao === 'descartar') {
      mudarTurno(tx, db, conversaId, turnoId, {
        estado: ESTADO_TURNO_IA.recusado,
        detalhe: 'descartada',
      });
      mudarControle(tx, db, conversaId, { sugestaoId: null });
      return { ok: true };
    }

    // The same gate as the message box: whoever writes is attending.
    if (conversa.estadoConversa !== ESTADO_CONVERSA.emResposta || !conversa.usuarios?.includes(uid))
      throw new SugestaoRecusadaError('Entre na conversa antes de enviar.');
    if (!janelaWhatsappAberta(conversa.whatsappDestino?.ultimaMensagemEm, agora))
      throw new SugestaoRecusadaError(
        'A janela de 24 horas do WhatsApp fechou. Envie um modelo aprovado.',
      );
    const escreveuDepois = controle.seq > turno.seq;
    if (escreveuDepois && !pedido.mesmoAssim)
      throw new SugestaoRecusadaError(
        'O cliente escreveu depois desta sugestão. Leia a mensagem nova antes de enviar.',
        CODIGO_SUGESTAO_MENSAGEM_NOVA,
      );

    const imagemId = pedido.comImagem ? turno.imagemArquivoId : null;
    if (imagemId !== null) {
      if (pedido.texto.length > MAX_LEGENDA_WHATSAPP)
        throw new SugestaoRecusadaError(
          `Com a foto, o texto pode ter até ${MAX_LEGENDA_WHATSAPP} caracteres. Encurte o texto ou envie sem a foto.`,
        );
      const arquivo = await tx.get(arquivoCollection.docRef(db, {}, imagemId));
      if (!arquivo.exists || arquivo.get('markedForDeletionAt') != null)
        throw new SugestaoRecusadaError('A foto não existe mais. Envie sem ela.');
    }

    const imagemRef = `documents/arquivos/${imagemId}`;
    tx.create(
      mensagemCollection.docRef(
        db,
        { conversaId },
        mensagemCollection.newDocId(db, { conversaId }),
      ),
      mensagemCollection.parse({
        tipo: TIPO_MENSAGEM.comum,
        estadoEnvio: ESTADO_ENVIO.salva,
        conteudo: pedido.texto,
        // The same two halves the message box writes: one is sent, the other is shown.
        ...(imagemId === null
          ? {}
          : {
              anexoStorage: imagemRef,
              anexoDescription: pedido.texto,
              image: { image: imagemRef, caption: pedido.texto },
            }),
        whatsappDestino: conversa.whatsappDestino,
        whatsappIntegracaoId: idFromRef(conversa.integracaoOuterRef ?? ''),
        user_id: uid,
        usarioMensagemOuterRef: 'documents/usuarios/' + uid,
        sugestaoIa: {
          turnoId,
          editada: pedido.texto !== turno.resposta?.trim() || imagemId !== turno.imagemArquivoId,
        },
        timestamp: agora,
        data_cadastro: agora,
      }),
    );
    mudarTurno(tx, db, conversaId, turnoId, { estado: ESTADO_TURNO_IA.publicado });
    mudarControle(tx, db, conversaId, { sugestaoId: null });
    // Otherwise the turn of the newer message is on its way, and the customer still waits.
    // With the AI turned off meanwhile there is none, and this answer is the last.
    if (!escreveuDepois || controle.prazoTurno === null)
      encerrarEspera(tx, db, conversaId, conversa.atendimentoIa!);
    return { ok: true };
  });
}
