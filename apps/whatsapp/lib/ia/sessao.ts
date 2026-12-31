import { randomUUID } from 'node:crypto';
import type { Firestore, Transaction, UpdateData } from 'firebase-admin/firestore';
import {
  configAtendimentoIaCollection,
  controleIaCollection,
  conversaCollection,
  mensagemCollection,
  turnoIaCollection,
} from '@delfrance/data/admin/collections';
import {
  CONFIG_ATENDIMENTO_IA_WHATSAPP_DOC_ID,
  CONFIG_IA_MODELO_PADRAO,
  CONTROLE_IA_DOC_ID,
  lerConfigAtendimentoIa,
  MODO_ATENDIMENTO_IA,
  MOTIVO_TRANSFERENCIA_IA,
  STATUS_SESSAO_IA,
  type AtendimentoIaConversa,
  type ConfigAtendimentoIa,
  type ControleIa,
  type Conversa,
  type TurnoIa,
} from '@delfrance/schemas';
import { mensagemDoOperador } from '@/lib/whatsapp/autoria';
import { sha256Hex } from '@/lib/whatsapp/ids';
import type { TarefaTurnoIa } from './fila';

const MINUTO_MS = 60_000;
/** A person who wrote this recently is still in the conversation. */
const ATENDENTE_RECENTE_MS = 30 * MINUTO_MS;
/** A template is a question a person asked: its answer, even days later, is theirs. */
const MODELO_RECENTE_MS = 72 * 60 * MINUTO_MS;
/** A page this full is a busy conversation, which counts as attended. */
const MAX_LIDAS = 100;

/**
 * How long a customer message may wait for its turn to finish. Past it the sweep calls a
 * person. Longer than a turn with its second try.
 */
export const PRAZO_TURNO_MS = 5 * MINUTO_MS;
/** Messages are processed side by side: the second one of a customer may be stored first. */
const FORA_DE_ORDEM_MS = 10 * MINUTO_MS;

/** Uncached: turning the AI off has to work at once. */
export async function lerConfigIa(
  tx: Transaction,
  db: Firestore,
): Promise<ConfigAtendimentoIa | null> {
  const ref = configAtendimentoIaCollection.docRef(db, {}, CONFIG_ATENDIMENTO_IA_WHATSAPP_DOC_ID);
  const raw = (await tx.get(ref)).data();
  const config = lerConfigAtendimentoIa(raw);
  if (raw !== undefined && config === null)
    console.error('[whatsapp] configAtendimentoIa inválida: a IA fica desligada');
  return config;
}

export const controleIaRef = (db: Firestore, conversaId: string) =>
  controleIaCollection.docRef(db, { conversaId }, CONTROLE_IA_DOC_ID);

export const mudarControle = (
  tx: Transaction,
  db: Firestore,
  conversaId: string,
  patch: Partial<ControleIa>,
) => tx.update(controleIaRef(db, conversaId), controleIaCollection.parseMerge(patch));

export const mudarTurno = (
  tx: Transaction,
  db: Firestore,
  conversaId: string,
  turnoId: string,
  patch: Partial<TurnoIa>,
) =>
  tx.update(
    turnoIaCollection.docRef(db, { conversaId }, turnoId),
    turnoIaCollection.parseMerge(patch) as UpdateData<TurnoIa>,
  );

/** The same conversa always gets the same answer, so the share is of customers. */
export const sorteada = (conversaId: string, percentual: number) =>
  Number.parseInt(sha256Hex(conversaId).slice(0, 8), 16) % 100 < percentual;

/** Did a person write just before `ate`, or send a template days before? Then it is theirs. */
async function atendenteRecente(
  tx: Transaction,
  db: Firestore,
  conversaId: string,
  ate: number,
): Promise<'agora' | 'modelo' | null> {
  const { docs } = await tx.get(
    mensagemCollection
      .ref(db, { conversaId })
      .where('timestamp', '>=', ate - MODELO_RECENTE_MS)
      .orderBy('timestamp', 'desc')
      .limit(MAX_LIDAS),
  );
  const dePessoa = docs
    .map((d) => mensagemCollection.parseRead(d.data()))
    .filter(mensagemDoOperador);
  if (
    docs.length >= MAX_LIDAS ||
    dePessoa.some((m) => (m.timestamp ?? 0) >= ate - ATENDENTE_RECENTE_MS)
  )
    return 'agora';
  return dePessoa.some((m) => m.whatsappTemplate != null) ? 'modelo' : null;
}

export interface SessaoNova {
  atendimentoIa: AtendimentoIaConversa | null;
  /** The second half, after every read of the transaction. */
  gravarControle(): void;
}

/**
 * A new session for a conversa that starts or that a customer reopened, or none when the
 * AI does not take it. The caller writes `atendimentoIa` on the conversa, null included:
 * an old session must not come back to life when the AI is turned on later.
 *
 * Only reads; `gravarControle` writes.
 */
export async function prepararSessaoIa(
  tx: Transaction,
  db: Firestore,
  {
    conversaId,
    contaId,
    mensagemEm,
    reaberta,
  }: {
    conversaId: string;
    contaId: string | null;
    /** Of the message that starts it, in ms: the session is what was said from here on. */
    mensagemEm: number;
    reaberta: boolean;
  },
): Promise<SessaoNova> {
  const config = await lerConfigIa(tx, db);
  const conta =
    config?.ativo && contaId != null && Object.hasOwn(config.contas, contaId)
      ? config.contas[contaId]
      : undefined;
  if (
    !config ||
    !conta ||
    conta.modo === MODO_ATENDIMENTO_IA.desligada ||
    !sorteada(conversaId, conta.percentual)
  )
    return { atendimentoIa: null, gravarControle: () => {} };

  const comPessoa = reaberta ? await atendenteRecente(tx, db, conversaId, mensagemEm) : null;
  const sessaoId = randomUUID();
  return {
    atendimentoIa: {
      sessaoId,
      status: comPessoa ? STATUS_SESSAO_IA.aguardandoHumano : STATUS_SESSAO_IA.ativa,
      modo: conta.modo,
      motivo: comPessoa ? MOTIVO_TRANSFERENCIA_IA.atendenteRecente : null,
      resumo: null,
      // Whoever wrote just now is still there. Whoever sent a template days ago is not.
      aguardandoPessoaDesde:
        comPessoa === 'modelo' && conta.modo !== MODO_ATENDIMENTO_IA.sombra ? Date.now() : null,
      iniciadoEm: mensagemEm,
    },
    // A whole new document: nobody is confirmed and nothing is pending in a new session.
    gravarControle: () =>
      tx.set(
        controleIaRef(db, conversaId),
        controleIaCollection.parse({
          sessaoId,
          versaoPrompt: config.versaoPublicada ?? 0,
          modelo: config.modelo ?? CONFIG_IA_MODELO_PADRAO,
        }),
      ),
  };
}

const sessaoAtiva = (conversa: Pick<Conversa, 'atendimentoIa'>, controle: ControleIa) =>
  conversa.atendimentoIa?.sessaoId === controle.sessaoId &&
  conversa.atendimentoIa.status === STATUS_SESSAO_IA.ativa;

/**
 * Counts a customer message for the AI, in the transaction that creates it. `contar`
 * writes, after every read; null when no AI attends this conversa.
 */
export async function prepararContagemIa(
  tx: Transaction,
  db: Firestore,
  conversaId: string,
  /** `mensagemEm` is the time of the message on WhatsApp, in ms. */
  { mensagemEm, agora }: { mensagemEm: number; agora: number },
): Promise<{ contar(): TarefaTurnoIa } | null> {
  const ref = controleIaRef(db, conversaId);
  // First, and alone: without it, as in every conversa while the AI is off, it is one read.
  const snap = await tx.get(ref);
  if (!snap.exists) return null;
  const controle = controleIaCollection.parseRead(snap.data());
  const conversaRef = conversaCollection.docRef(db, {}, conversaId);
  const conversa = conversaCollection.parseRead((await tx.get(conversaRef)).data());
  const sessao = conversa.atendimentoIa;
  if (!sessao || !sessaoAtiva(conversa, controle)) return null;
  // Older than the message that began the session. One that arrives hours late is history:
  // the turn would not read it.
  const adiantada = sessao.iniciadoEm - mensagemEm;
  if (adiantada > FORA_DE_ORDEM_MS) return null;
  const seq = controle.seq + 1;
  return {
    contar() {
      if (adiantada > 0)
        tx.update(
          conversaRef,
          conversaCollection.parseMerge({ atendimentoIa: { ...sessao, iniciadoEm: mensagemEm } }),
        );
      tx.update(
        ref,
        controleIaCollection.parseMerge({
          seq,
          // Of the FIRST message that waits: writing more does not move it.
          prazoTurno: controle.prazoTurno ?? agora + PRAZO_TURNO_MS,
          contadaEm: agora,
        }),
      );
      return { conversaId, sessaoId: controle.sessaoId, seq, imediata: false, falhas: 0 };
    },
  };
}

/** The turn a redelivered message still waits for: the first delivery may have died before asking. */
export async function turnoPendenteIa(
  db: Firestore,
  conversaId: string,
): Promise<TarefaTurnoIa | null> {
  const snap = await controleIaRef(db, conversaId).get();
  if (!snap.exists) return null;
  const { sessaoId, seq, seqAtendida } = controleIaCollection.parseRead(snap.data());
  return seq > seqAtendida ? { conversaId, sessaoId, seq, imediata: false, falhas: 0 } : null;
}
