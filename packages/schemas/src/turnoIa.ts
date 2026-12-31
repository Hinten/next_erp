import { z } from 'zod';
import type { CollectionMetadata } from './types';
import { modoAtendimentoIaSchema, motivoTransferenciaIaSchema } from './atendimentoIa';
import { millisSinceEpoch } from './shared/datetime';
import { ttlExpiry } from './shared/ttl';

// The `mensagem` bits: whoever reads the chat reads what the AI did in it.
// Write/delete are inert, because the collection is `serverOwned`.
const PERM_MENSAGEM_READ = 1n << 51n;
const PERM_MENSAGEM_WRITE = 1n << 52n;
const PERM_MENSAGEM_DELETE = 1n << 53n;

export const estadoTurnoIaSchema = z.enum([
  'gerando',
  'sombra',
  'sugerido',
  'publicado',
  'recusado',
  'transferido',
  'descartado',
  'erro',
]);
export type EstadoTurnoIa = z.infer<typeof estadoTurnoIaSchema>;

/** Named members of {@link estadoTurnoIaSchema}. */
export const ESTADO_TURNO_IA = {
  gerando: 'gerando',
  /** Logged only: the account is in shadow mode. */
  sombra: 'sombra',
  /** Waiting for a person to send, change or refuse it. */
  sugerido: 'sugerido',
  /** Became a mensagem. */
  publicado: 'publicado',
  /** A suggestion a person discarded, or answered with a text of their own. */
  recusado: 'recusado',
  /** Ended by calling a person. */
  transferido: 'transferido',
  /** Overtaken: a newer message, a person, a switch. */
  descartado: 'descartado',
  erro: 'erro',
} as const satisfies Record<string, EstadoTurnoIa>;

/** One tool call. Arguments and result are not stored: they carry customer data. */
export const ferramentaTurnoIaSchema = z.object({
  nome: z.string().min(1),
  ok: z.boolean(),
  duracaoMs: z.number().int().nonnegative(),
});

export const usoTurnoIaSchema = z.object({
  chamadas: z.number().int().nonnegative().default(0),
  tokensEntrada: z.number().int().nonnegative().default(0),
  tokensCache: z.number().int().nonnegative().default(0),
  tokensSaida: z.number().int().nonnegative().default(0),
});
export type UsoTurnoIa = z.infer<typeof usoTurnoIaSchema>;

/**
 * `chat/{conversaId}/turnosIa/{turnoId}` — one turn of the AI: what it read,
 * what it wrote and why it stopped. Under the conversa, so `onConversaDeleted`
 * deletes it too.
 *
 * It does not name the mensagem it became: `reanchor` (`apps/whatsapp` outbound)
 * re-creates a sent mensagem under another id. The link is `mensagem.autorIa.turnoId`, or
 * `mensagem.sugestaoIa.turnoId` when a person sent it: they survive that.
 */
export const turnoIaSchema = z.object({
  sessaoId: z.string().min(1),
  seq: z.number().int().nonnegative(),
  /** The mode it ran in (`modoEfetivo`). */
  modo: modoAtendimentoIaSchema,
  estado: estadoTurnoIaSchema,
  versaoPrompt: z.number().int().nonnegative(),
  modelo: z.string().min(1),
  /** What the customer wrote, already through `mascararDadosPessoais`. */
  entrada: z.string().default(''),
  /** The answer as the customer would read it. */
  resposta: z.string().nullable().default(null),
  /** The picture that goes with the answer (`arquivos/{id}`). */
  imagemArquivoId: z.string().min(1).nullable().default(null),
  /**
   * The customer proved to be this cliente, and the conversa is linked to another one. For
   * the person to consider "Trocar cliente": nothing relinks by itself.
   */
  outroClienteId: z.string().min(1).nullable().default(null),
  motivo: motivoTransferenciaIaSchema.nullable().default(null),
  /** Technical detail of a block or a failure, for whoever investigates. */
  detalhe: z.string().max(500).nullable().default(null),
  ferramentas: z.array(ferramentaTurnoIaSchema).default([]),
  uso: usoTurnoIaSchema.nullable().default(null),
  /** Time of the newest customer message it read. What a person wrote after it is their answer. */
  ultimaMensagemEm: millisSinceEpoch().nullable().default(null),
  criadoEm: millisSinceEpoch(),
  concluidoEm: millisSinceEpoch().nullable().default(null),
  /** TTL (`./shared/ttl`): `RETENCAO_TURNO_IA_DIAS` after `criadoEm`, on every turn. */
  expiraEm: ttlExpiry().nullable().optional(),
});
export type TurnoIa = z.infer<typeof turnoIaSchema>;

export const turnoIaMeta: CollectionMetadata = {
  collectionPath: 'chat/{conversaId}/turnosIa',
  permissions: {
    read: PERM_MENSAGEM_READ,
    write: PERM_MENSAGEM_WRITE,
    delete: PERM_MENSAGEM_DELETE,
  },
  serverOwned: true,
  // Every read is scoped to one conversa; the review list goes through a route.
  noCollectionGroupRead: true,
};

export const turnoIa = { schema: turnoIaSchema, meta: turnoIaMeta };

/** The single document id under `chat/{conversaId}/controleIa`. */
export const CONTROLE_IA_DOC_ID = 'atual';

/** ⚠️ Admin-only and default-deny: not a DomainSchema, not in `ALL_DOMAINS`. */
export const CONTROLE_IA_COLLECTION_PATH = 'chat/{conversaId}/controleIa';

/**
 * `chat/{conversaId}/controleIa/atual` — the working state of the session. Apart
 * from the conversa because it changes on every message, and each change of the
 * conversa re-renders the inbox of every operator.
 */
export const controleIaSchema = z.object({
  sessaoId: z.string().min(1),
  /**
   * Customer messages of this session. Rises in the transaction that CREATES the
   * mensagem, so a redelivery does not count twice.
   */
  seq: z.number().int().nonnegative().default(0),
  /** The last `seq` a turn finished with, whatever its outcome. */
  seqAtendida: z.number().int().nonnegative().default(0),
  turnos: z.number().int().nonnegative().default(0),
  /** Fixed for the session, so the tone does not change midway. 0 = the prompt in code. */
  versaoPrompt: z.number().int().nonnegative(),
  modelo: z.string().min(1),
  /**
   * When the pending turn must have finished; null when none is pending. The
   * sweep reads this and calls a person for whatever is overdue.
   */
  prazoTurno: millisSinceEpoch().nullable().default(null),
  /**
   * When the server counted the last customer message. ⚠️ Not when the customer sent it:
   * whether a person had seen it before answering is asked with this server's clock.
   */
  contadaEm: millisSinceEpoch().nullable().default(null),
  /**
   * Who the customer proved to be (`confirmar_cliente`). Here, so that a new session
   * starts with nobody confirmed. Nothing about it is written on a cliente or a conversa.
   */
  confirmacao: z
    .object({
      /** The conversa's cliente at that moment: "Trocar cliente" undoes the confirmation. */
      clienteDaConversaId: z.string().min(1).nullable(),
      /** More than one when a person has duplicated records and proved each of them. */
      clienteIds: z.array(z.string().min(1)),
      falhas: z.number().int().nonnegative(),
      /** Hashes of what each counted failure compared: the same data twice is one failure. */
      tentativas: z.array(z.string()).default([]),
    })
    .nullable()
    .default(null),
  /** The turn whose suggestion waits for a person. There is one at most. */
  sugestaoId: z.string().min(1).nullable().default(null),
  /** Messages whose audio gave no text: heard once, not in every turn. */
  audiosIlegiveis: z.array(z.string()).default([]),
  /** The turn being generated (its id), and until when no other may start. */
  lease: z
    .object({ id: z.string().min(1), ate: millisSinceEpoch() })
    .nullable()
    .default(null),
});
export type ControleIa = z.infer<typeof controleIaSchema>;

/** ⚠️ Admin-only and default-deny: not a DomainSchema, not in `ALL_DOMAINS`. */
export const LIMITE_IA_COLLECTION_PATH = 'limitesIa';

/**
 * `limitesIa/{chave}` — how much of one limit was used in one window: turns of a customer
 * in an hour or a day, seconds of audio, dollars of all accounts. The window is in the id.
 */
export const limiteIaSchema = z.object({
  used: z.number().nonnegative(),
  /** TTL (`./shared/ttl`): two days after the window started. */
  expiraEm: ttlExpiry(),
});
