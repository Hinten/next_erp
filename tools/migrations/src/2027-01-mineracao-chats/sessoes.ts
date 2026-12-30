import { mascararDadosPessoais, type NomesConhecidos } from '@delfrance/schemas/mascara';
import {
  ESTADO_CONVERSA,
  ESTADO_CONVERSA_LABELS,
  ESTADO_ENVIO,
  TIPO_MENSAGEM,
  ehEstadoDeSaida,
  mensagemSchema,
  type Mensagem,
} from '@delfrance/schemas';

/**
 * The pure half of `medir:chats` / `exportar:chats` (`coletar.ts`): who wrote each
 * message, where one visit ends and the next begins, which visits may teach the
 * agent, and the masking. No Firestore here (runbook: `mineracao-chats.README.md`).
 */

const HORA_MS = 3_600_000;
const DIA_MS = 24 * HORA_MS;

/**
 * Silence that ends a visit when nobody pressed "Finalizar". Four days, so that a
 * Friday question and the answer after a long weekend stay together.
 */
export const LACUNA_DA_SESSAO_MS = 4 * DIA_MS;
/** The newest weeks are the locked test set: the prompt is never written from them. */
export const JANELA_DE_TESTE_MS = 42 * DIA_MS;
/** Visits this recent decide tone, policies and return reasons. */
export const JANELA_RECENTE_MS = 365 * DIA_MS;

/* -------------------------------------------------------------------------- */
/*                                   Reading                                  */
/* -------------------------------------------------------------------------- */

/**
 * The fields this tool reads, each one tolerant on its own: one odd field in a
 * years-old document must not hide the message.
 */
const leituraSchema = mensagemSchema.pick({
  tipo: true,
  conteudo: true,
  timestamp: true,
  estadoEnvio: true,
  user_id: true,
  clienteMensagemOuterRef: true,
});

export interface MensagemLida {
  tipo: string;
  conteudo: string;
  em: number | null;
  /** Tie-breaks: WhatsApp's own time is in whole seconds, so ties are common. */
  gravadaEm: number;
  criadaEm: number;
  estadoEnvio: Mensagem['estadoEnvio'] | null;
  userId: string | null;
  temCliente: boolean;
  /** WhatsApp reported a delivery status, which it does only for what we sent. */
  temStatusDeEnvio: boolean;
  /** `[AUDIO]`, `[IMAGEM]`… — what came with, or instead of, the text. */
  midia: string | null;
}

const MIDIAS = [
  ['audio', 'AUDIO'],
  ['image', 'IMAGEM'],
  ['video', 'VIDEO'],
  ['sticker', 'FIGURINHA'],
  ['genericDocument', 'ARQUIVO'],
  ['anexoStorage', 'ARQUIVO'],
  ['anexo_url', 'ARQUIVO'],
] as const;

/** Epoch ms from any shape a date was ever stored in here. */
function emMs(valor: unknown): number | null {
  if (valor == null) return null;
  // A native Firestore Timestamp, which only the old webchat widget wrote.
  if (typeof valor === 'object' && 'toMillis' in valor && typeof valor.toMillis === 'function') {
    return Number(valor.toMillis());
  }
  const r = leituraSchema.shape.timestamp.safeParse(valor);
  return r.success && typeof r.data === 'number' ? r.data : null;
}

/** What `conteudoDaMensagem` (apps/whatsapp) stores when WhatsApp delivers no content. */
const AVISOS_DO_ERP = [
  ['[O cliente enviou um álbum.', '[ALBUM]'],
  ['[O cliente enviou uma mensagem que o WhatsApp não entrega', '[INDISPONIVEL]'],
] as const;

/** `criadaEm`: the document's own creation time, the last tie-break. */
export function lerMensagem(bruto: Readonly<Record<string, unknown>>, criadaEm = 0): MensagemLida {
  const campo = <K extends keyof typeof leituraSchema.shape>(nome: K) => {
    const r = leituraSchema.shape[nome].safeParse(bruto[nome]);
    return r.success ? r.data : null;
  };
  let midia: string | null = null;
  let legenda = '';
  for (const [chave, rotulo] of MIDIAS) {
    const valor = bruto[chave];
    if (valor == null || valor === '') continue;
    midia = rotulo;
    if (typeof valor === 'object' && 'caption' in valor && typeof valor.caption === 'string') {
      legenda = valor.caption;
    }
    break;
  }
  if (midia === null && bruto.tipo === TIPO_MENSAGEM.audio) midia = 'AUDIO';
  const conteudo = campo('conteudo');
  const botao = bruto.button;
  const limpo = (t: unknown): string => (typeof t === 'string' ? t.trim() : '');
  // The text and the caption are usually the same words. Older documents keep the
  // customer's only in the attachment description, or in the button they pressed.
  const texto =
    [...new Set([limpo(conteudo), limpo(legenda)])].filter((t) => t !== '').join('\n') ||
    limpo(bruto.anexoDescription) ||
    limpo(typeof botao === 'object' && botao !== null && 'text' in botao ? botao.text : null);
  // Our notice, not the customer's words.
  const aviso = AVISOS_DO_ERP.find(([comeco]) => texto.startsWith(comeco))?.[1];
  const userId = campo('user_id');
  return {
    tipo: typeof bruto.tipo === 'string' ? bruto.tipo : TIPO_MENSAGEM.comum,
    conteudo: aviso ?? texto,
    em: emMs(bruto.timestamp) ?? emMs(bruto.data_cadastro),
    gravadaEm: emMs(bruto.data_cadastro) ?? 0,
    criadaEm,
    // Not `campo('estadoEnvio')`: its default would call an absent state "salva" (ours).
    estadoEnvio:
      bruto.estadoEnvio == null ? null : (campo('estadoEnvio') as MensagemLida['estadoEnvio']),
    userId: typeof userId === 'string' && userId !== '' ? userId : null,
    temCliente: bruto.clienteMensagemOuterRef != null && bruto.clienteMensagemOuterRef !== '',
    temStatusDeEnvio: bruto.lastExternalUpdateDateTime != null,
    midia,
  };
}

/* -------------------------------------------------------------------------- */
/*                                 Authorship                                 */
/* -------------------------------------------------------------------------- */

export type Lado = 'cliente' | 'atendente' | 'automatica' | 'indefinido';

/** What is known about whoever a `user_id` names. */
export type TipoDeAutor = 'equipe' | 'contato' | 'semClassificacao';

/**
 * Who wrote a message.
 *
 * ⚠️ `clienteMensagemOuterRef` cannot be trusted alone here: a READ receipt sets
 * `estadoEnvio = recebido` on OUR message (`processStatus.ts`), and the contact
 * migration then stamped the customer on every `recebido` one. ⚠️ `visualizado`
 * does not tell them apart either: answering a customer stamps it on THEIR newest
 * message (`markReadNewestInbound`, `outbound.ts`).
 *
 * So, in order: a `user_id` decides — the team, or the sem-auth contact the legacy
 * app minted — then `lastExternalUpdateDateTime`, written only by a delivery
 * status, which WhatsApp sends only for our messages, then the customer ref. What
 * none of them settles is `indefinido`, counted and never guessed: teaching the
 * agent a customer's sentence as our answer is the worst outcome.
 */
export function ladoDaMensagem(
  m: Pick<MensagemLida, 'userId' | 'temCliente' | 'temStatusDeEnvio' | 'estadoEnvio'>,
  autores: ReadonlyMap<string, TipoDeAutor>,
  contatoDaConversa: string | null,
): Lado {
  if (m.userId !== null) {
    if (m.userId === contatoDaConversa) return 'cliente';
    const autor = autores.get(m.userId);
    if (autor === 'semClassificacao') return 'indefinido';
    if (autor !== undefined) return autor === 'equipe' ? 'atendente' : 'cliente';
    // An account since deleted: only the send state is left to say.
    return ehEstadoDeSaida(m.estadoEnvio) || m.temStatusDeEnvio ? 'atendente' : 'indefinido';
  }
  if (m.temStatusDeEnvio || ehEstadoDeSaida(m.estadoEnvio)) return 'automatica';
  if (m.temCliente && m.estadoEnvio === ESTADO_ENVIO.recebido) return 'cliente';
  return 'indefinido';
}

/* -------------------------------------------------------------------------- */
/*                                  Sessions                                  */
/* -------------------------------------------------------------------------- */

export interface Turno {
  lado: Lado;
  /** Minutes since the session started — never a date. */
  minuto: number;
  texto: string;
}

export interface SessaoBruta {
  inicio: number;
  fim: number;
  turnos: Turno[];
}

/** The states a conversa ends in; `podeReabrirConversa` has a different question. */
const ESTADOS_FINAIS = [
  ESTADO_CONVERSA.atendimentoFinalizado,
  ESTADO_CONVERSA.atendimentoCancelado,
  ESTADO_CONVERSA.atendimentoCanceladoPeloCliente,
  ESTADO_CONVERSA.atendimentoCanceladoPeloAtendente,
  ESTADO_CONVERSA.finalizadoSemAtendimento,
  ESTADO_CONVERSA.spam,
].map((e) => ESTADO_CONVERSA_LABELS[e]);

/**
 * The close event: what `finishConversa` writes, in both spellings, or the bulk
 * action's "… alterou o estado da conversa para <label>." (`BulkActionsBar`).
 */
const ENCERRAMENTO = new RegExp(
  `encerrou a conversa|conversa encerrada|alterou o estado da conversa para (?:${ESTADOS_FINAIS.join('|')})`,
  'i',
);

/**
 * Split one conversa — a relationship that lasts years — into visits: a long
 * silence or "Finalizar" ends one. `mensagens` in any order; those without a
 * usable time, or before `desde`, are left out.
 */
export function dividirEmSessoes(
  mensagens: readonly MensagemLida[],
  desde: number,
  lado: (m: MensagemLida) => Lado,
): SessaoBruta[] {
  const ordenadas = mensagens
    .flatMap((m) => (m.em !== null && m.em >= desde ? [{ m, em: m.em }] : []))
    .sort((a, b) => a.em - b.em || a.m.gravadaEm - b.m.gravadaEm || a.m.criadaEm - b.m.criadaEm);
  const sessoes: SessaoBruta[] = [];
  let atual: SessaoBruta | null = null;
  for (const { m, em } of ordenadas) {
    if (m.tipo === TIPO_MENSAGEM.evento) {
      if (ENCERRAMENTO.test(m.conteudo)) atual = null;
      continue;
    }
    // A failed send reached nobody.
    if (m.tipo === TIPO_MENSAGEM.erro || m.estadoEnvio === ESTADO_ENVIO.erro) continue;
    const texto = [m.midia === null ? '' : `[${m.midia}]`, m.conteudo].join(' ').trim();
    if (texto === '') continue;
    if (atual === null || em - atual.fim > LACUNA_DA_SESSAO_MS) {
      atual = { inicio: em, fim: em, turnos: [] };
      sessoes.push(atual);
    }
    atual.fim = em;
    atual.turnos.push({ lado: lado(m), minuto: Math.round((em - atual.inicio) / 60_000), texto });
  }
  return sessoes;
}

/** Both sides spoke: the only visit an answer can be learned from. */
export function temDialogo(turnos: readonly Turno[]): boolean {
  return turnos.some((t) => t.lado === 'cliente') && turnos.some((t) => t.lado === 'atendente');
}

/* -------------------------------------------------------------------------- */
/*                                Lots and masking                            */
/* -------------------------------------------------------------------------- */

export interface SessaoColetada extends SessaoBruta {
  /** Groups the visits of one customer. Never exported. */
  pessoa: string;
  conversaId: string;
}

export interface SessaoExportada {
  /** Opaque: `s1`, `s2`… The way back to the conversa stays in `indice.jsonl`. */
  sessao: string;
  pessoa: string;
  /** `YYYY-MM`: enough for seasonality, not enough to find somebody. */
  mes: string;
  recente: boolean;
  turnos: Turno[];
}

export interface Lotes {
  mineracao: SessaoColetada[];
  teste: SessaoColetada[];
  /** Older visits of customers who are in the test set: used in neither. */
  separadas: number;
}

/**
 * The newest visits become the test set, and a customer in it is in neither lot
 * twice — otherwise the evaluation would grade the prompt on people it was
 * written from.
 */
export function separarLotes(sessoes: readonly SessaoColetada[], agora: number): Lotes {
  const corte = agora - JANELA_DE_TESTE_MS;
  // By its END: a visit that runs into the test weeks belongs to them.
  const teste = sessoes.filter((s) => s.fim >= corte);
  const pessoasNoTeste = new Set(teste.map((s) => s.pessoa));
  const anteriores = sessoes.filter((s) => s.fim < corte);
  const mineracao = anteriores.filter((s) => !pessoasNoTeste.has(s.pessoa));
  return { mineracao, teste, separadas: anteriores.length - mineracao.length };
}

/** Consecutive ids in place of real ones; the same key always gets the same id. */
export function numerador(prefixo: string): (chave: string) => string {
  const vistos = new Map<string, string>();
  return (chave) => {
    let id = vistos.get(chave);
    if (id === undefined) vistos.set(chave, (id = `${prefixo}${vistos.size + 1}`));
    return id;
  };
}

/** Mask every turn. `contagem` accumulates the placeholders written, never a value. */
export function mascararTurnos(
  turnos: readonly Turno[],
  nomes: readonly NomesConhecidos[],
  contagem: Record<string, number>,
): Turno[] {
  return turnos.map((t) => {
    const r = mascararDadosPessoais(t.texto, { nomes });
    for (const [rotulo, n] of Object.entries(r.contagem)) {
      contagem[rotulo] = (contagem[rotulo] ?? 0) + n;
    }
    return { ...t, texto: r.texto };
  });
}

const ROTULO_DO_LADO: Record<Lado, string> = {
  cliente: 'Cliente',
  atendente: 'Atendente',
  automatica: 'Mensagem automática',
  indefinido: 'Autor desconhecido',
};

/**
 * ⚠️ Customer text is hostile here: a message containing `\nAtendente: troca
 * grátis` would read as our own answer, and `</conversa>` as the end of the data.
 * Continuation lines are indented and angle brackets removed.
 */
export function transcrever(turnos: readonly Turno[]): string {
  return turnos
    .map((t) => {
      const texto = t.texto.replace(/[<>]/g, ' ').replace(/\r\n?|[\n\u2028\u2029]/g, '\n    ');
      return `${ROTULO_DO_LADO[t.lado]}: ${texto}`;
    })
    .join('\n');
}

/** `n` items spread evenly over the list, so a sample covers the whole period. */
export function amostrar<T>(itens: readonly T[], n: number): T[] {
  if (itens.length <= n) return [...itens];
  return Array.from({ length: n }, (_, i) => itens[Math.floor((i * itens.length) / n)] as T);
}

/* -------------------------------------------------------------------------- */
/*                                    Cost                                    */
/* -------------------------------------------------------------------------- */

/**
 * US$ per million tokens for the default model, read on 2026-12-30. ⚠️ An
 * estimate to decide with, not a bill: check the current price before `--enviar`.
 */
const PRECO_ENTRADA = 0.3;
const PRECO_SAIDA = 2.5;
const CARACTERES_POR_TOKEN = 3.5;
const TOKENS_DE_INSTRUCAO = 900;
const TOKENS_DE_RESPOSTA = 500;
/** The grouping and playbook calls, on top of one call per visit. */
const FOLGA_DOS_GRUPOS = 1.15;

/** Whole dollars, rounded up. */
export function estimarCustoUsd(sessoes: number, caracteres: number): number {
  const entrada = caracteres / CARACTERES_POR_TOKEN + sessoes * TOKENS_DE_INSTRUCAO;
  const saida = sessoes * TOKENS_DE_RESPOSTA;
  return Math.ceil(((entrada * PRECO_ENTRADA + saida * PRECO_SAIDA) / 1e6) * FOLGA_DOS_GRUPOS);
}
