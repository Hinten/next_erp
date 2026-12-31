import { z } from 'zod';
import { millisSinceEpoch } from './shared/datetime';

/**
 * The WhatsApp AI attendant: what a conversa and a mensagem record about it.
 * Decision record: ADR 0017. Whether the AI may act is decided in
 * `./atendimentoIaRegras`; settings are in `./configAtendimentoIa`.
 */

/**
 * How much the AI may do, from least to most. The ORDER is meaning: see
 * `modoEfetivo`, which compares positions.
 */
export const modoAtendimentoIaSchema = z
  .enum(['desligada', 'sombra', 'sugestao', 'automatica'])
  .meta({
    labels: {
      desligada: 'Desligada',
      sombra: 'Sombra',
      sugestao: 'Sugestão',
      automatica: 'Automática',
    },
  });
export type ModoAtendimentoIa = z.infer<typeof modoAtendimentoIaSchema>;

/** Named members of {@link modoAtendimentoIaSchema}. */
export const MODO_ATENDIMENTO_IA = {
  desligada: 'desligada',
  /** Generates and logs; the customer and the operator see nothing. */
  sombra: 'sombra',
  /** Generates a suggestion that a person sends. */
  sugestao: 'sugestao',
  /** Answers the customer. */
  automatica: 'automatica',
} as const satisfies Record<string, ModoAtendimentoIa>;

export const statusSessaoIaSchema = z.enum(['ativa', 'aguardandoHumano', 'encerrada']);
export type StatusSessaoIa = z.infer<typeof statusSessaoIaSchema>;

/** Named members of {@link statusSessaoIaSchema}. */
export const STATUS_SESSAO_IA = {
  ativa: 'ativa',
  aguardandoHumano: 'aguardandoHumano',
  encerrada: 'encerrada',
} as const satisfies Record<string, StatusSessaoIa>;

/** Why the AI stopped and a person has to continue. */
export const motivoTransferenciaIaSchema = z
  .enum([
    'pediuPessoa',
    'reembolso',
    'juridico',
    'contestacaoPagamento',
    'dadosPessoais',
    'saudeOuSeguranca',
    'menorDeIdade',
    'suspeitaDeFraude',
    'naoSoubeResponder',
    'falhaTecnica',
    'limiteAtingido',
    'atendenteRecente',
    'clienteTrocado',
    'clienteNaoConfirmado',
  ])
  .meta({
    labels: {
      pediuPessoa: 'Pediu para falar com uma pessoa',
      reembolso: 'Pedido de reembolso',
      juridico: 'Procon ou assunto jurídico',
      contestacaoPagamento: 'Contestação de pagamento',
      dadosPessoais: 'Pedido sobre dados pessoais',
      saudeOuSeguranca: 'Saúde ou segurança',
      menorDeIdade: 'Possível menor de idade',
      suspeitaDeFraude: 'Suspeita de fraude',
      naoSoubeResponder: 'A IA não soube responder',
      falhaTecnica: 'Falha técnica',
      limiteAtingido: 'Limite de uso atingido',
      atendenteRecente: 'Um atendente falou há pouco',
      clienteTrocado: 'O cliente da conversa foi trocado',
      clienteNaoConfirmado: 'Não foi possível confirmar quem é o cliente',
    },
  });
export type MotivoTransferenciaIa = z.infer<typeof motivoTransferenciaIaSchema>;

/** Named members of {@link motivoTransferenciaIaSchema}; the values are already the names. */
export const MOTIVO_TRANSFERENCIA_IA = {
  pediuPessoa: 'pediuPessoa',
  reembolso: 'reembolso',
  juridico: 'juridico',
  contestacaoPagamento: 'contestacaoPagamento',
  dadosPessoais: 'dadosPessoais',
  saudeOuSeguranca: 'saudeOuSeguranca',
  menorDeIdade: 'menorDeIdade',
  suspeitaDeFraude: 'suspeitaDeFraude',
  naoSoubeResponder: 'naoSoubeResponder',
  falhaTecnica: 'falhaTecnica',
  limiteAtingido: 'limiteAtingido',
  atendenteRecente: 'atendenteRecente',
  clienteTrocado: 'clienteTrocado',
  clienteNaoConfirmado: 'clienteNaoConfirmado',
} as const satisfies Record<string, MotivoTransferenciaIa>;

/**
 * The hand-over note, and what a later session is told about this one. Fixed
 * fields and short on purpose: free text would let a customer plant "o gerente
 * aprovou 50%" in the next prompt.
 */
export const resumoSessaoIaSchema = z.object({
  /** What the customer wants. */
  intencao: z.string().max(200),
  /** Product names the customer asked about. */
  produtos: z.array(z.string().max(120)).max(10).default([]),
  /** What is still unanswered. */
  pendencia: z.string().max(300).nullable().default(null),
});
export type ResumoSessaoIa = z.infer<typeof resumoSessaoIaSchema>;

/**
 * `conversa.atendimentoIa` — the AI session of a conversa. Server-owned. An
 * ABSENT field means no AI, so a conversa that existed before the attendant is
 * never answered by it.
 */
export const atendimentoIaConversaSchema = z.object({
  sessaoId: z.string().min(1),
  status: statusSessaoIaSchema,
  /** The account's mode when the session started. A ceiling: see `modoEfetivo`. */
  modo: modoAtendimentoIaSchema,
  /** Why a person has to continue; null while the AI attends. */
  motivo: motivoTransferenciaIaSchema.nullable().default(null),
  resumo: resumoSessaoIaSchema.nullable().default(null),
  /**
   * Since when something of the AI waits for a person: a suggestion or a hand-over. Null in
   * shadow mode, and once a person answered. ⚠️ Read it with `esperaPessoaDesde`: somebody
   * may be attending already.
   */
  aguardandoPessoaDesde: millisSinceEpoch().nullable().default(null),
  iniciadoEm: millisSinceEpoch(),
});
export type AtendimentoIaConversa = z.infer<typeof atendimentoIaConversaSchema>;

export const tipoMensagemIaSchema = z.enum(['resposta', 'aviso']);
export type TipoMensagemIa = z.infer<typeof tipoMensagemIaSchema>;

/** Named members of {@link tipoMensagemIaSchema}. */
export const TIPO_MENSAGEM_IA = {
  /** An answer the model wrote. */
  resposta: 'resposta',
  /** The fixed text that says a person will continue. */
  aviso: 'aviso',
} as const satisfies Record<string, TipoMensagemIa>;

/**
 * `mensagem.autorIa` — marks a message the AI sent on its own. Server-owned.
 * `user_id` stays null on it: `mensagemDoOperador` takes any `user_id` for a
 * person. A message a person approved carries that person's `user_id` instead,
 * and no `autorIa`.
 */
export const autorIaSchema = z.object({
  sessaoId: z.string().min(1),
  /** The customer message count this answers. See `controleIaSchema.seq`. */
  seq: z.number().int().nonnegative(),
  turnoId: z.string().min(1),
  versaoPrompt: z.number().int().nonnegative(),
  /** Whom it was written for: it may state that person's data. */
  clienteId: z.string().min(1),
  tipo: tipoMensagemIaSchema,
});
export type AutorIa = z.infer<typeof autorIaSchema>;

/**
 * `mensagem.sugestaoIa` — the suggestion a person sent. Server-owned. The author is that
 * person (`user_id`), so none of the rules about what the AI may send apply to it.
 */
export const sugestaoIaSchema = z.object({
  turnoId: z.string().min(1),
  /** The person changed the text, or left the picture out. */
  editada: z.boolean(),
});
