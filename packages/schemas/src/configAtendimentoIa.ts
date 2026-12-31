import { z } from 'zod';
import type { CollectionMetadata } from './types';
import {
  modoAtendimentoIaSchema,
  MODO_ATENDIMENTO_IA,
  type ModoAtendimentoIa,
} from './atendimentoIa';
import { INTEGRACAO_TIPO, type Integracao } from './integracao';
import { millisSinceEpoch } from './shared/datetime';

// The `PERM.integracao` bits, for the reason `configIa.ts` gives: whoever
// connects an account is who tunes the agent on it. Write/delete are inert,
// because both collections are `serverOwned`.
const PERM_INTEGRACAO_READ = 1n << 56n;
const PERM_INTEGRACAO_WRITE = 1n << 57n;
const PERM_INTEGRACAO_DELETE = 1n << 58n;

/**
 * The modes that work today, and the only ones an account can be raised to. A mode chosen
 * before the code behind it exists would switch itself on the day that code is deployed.
 */
export const MODOS_DISPONIVEIS_IA: readonly ModoAtendimentoIa[] = [
  MODO_ATENDIMENTO_IA.desligada,
  MODO_ATENDIMENTO_IA.sombra,
  MODO_ATENDIMENTO_IA.sugestao,
];

/** What a WhatsApp account still needs before the AI can work on it. */
export function faltaParaLigarIa(
  conta: Pick<
    Integracao,
    'ativo' | 'depositoOuterRef' | 'operacaoOuterRef' | 'tabelaNormalOuterRef' | 'tipo' | 'wa_id'
  >,
): string[] {
  if (conta.tipo !== INTEGRACAO_TIPO.whatsapp) return ['não é uma conta de WhatsApp'];
  return [
    conta.ativo ? null : 'conta inativa',
    conta.wa_id ? null : 'número não conectado',
    conta.tabelaNormalOuterRef ? null : 'sem lista de preços',
    conta.depositoOuterRef ? null : 'sem depósito',
    conta.operacaoOuterRef ? null : 'sem operação',
  ].filter((f) => f !== null);
}

/** How much the model thinks before it answers. */
export const raciocinioIaSchema = z.enum(['minimo', 'baixo', 'medio', 'alto']).meta({
  labels: { minimo: 'Mínimo', baixo: 'Baixo', medio: 'Médio', alto: 'Alto' },
});
export type RaciocinioIa = z.infer<typeof raciocinioIaSchema>;

/** Named members of {@link raciocinioIaSchema}. */
export const RACIOCINIO_IA = {
  minimo: 'minimo',
  baixo: 'baixo',
  medio: 'medio',
  alto: 'alto',
} as const satisfies Record<string, RaciocinioIa>;

/** One WhatsApp account's settings, keyed by integração id in `contas`. */
export const contaAtendimentoIaSchema = z.object({
  modo: modoAtendimentoIaSchema.default(MODO_ATENDIMENTO_IA.desligada),
  /** Share of new sessions the AI takes; the others start with a person. */
  percentual: z.number().int().min(0).max(100).default(100),
});
export type ContaAtendimentoIa = z.infer<typeof contaAtendimentoIaSchema>;

/** The editable part of the prompt. The fixed safety rules live in code. */
export const promptAtendimentoIaSchema = z.object({
  identidade: z.string().max(4_000).default('').describe('Identidade e tom'),
  atendimento: z.string().max(12_000).default('').describe('Como atender'),
  antesDoPedido: z.string().max(4_000).default('').describe('O que perguntar antes do pedido'),
  exemplos: z.string().max(12_000).default('').describe('Exemplos de resposta'),
  apresentacao: z.string().max(500).default('').describe('Apresentação'),
});
export type PromptAtendimentoIa = z.infer<typeof promptAtendimentoIaSchema>;

/** A text the AI may quote. It has no other source for a policy. */
export const politicaAtendimentoIaSchema = z.object({
  id: z.string().min(1).max(60),
  titulo: z.string().min(1).max(120),
  texto: z.string().max(4_000),
  ativa: z.boolean().default(false),
});
export type PoliticaAtendimentoIa = z.infer<typeof politicaAtendimentoIaSchema>;

/** Past a limit the conversa goes to a person. Never null: "no limit" is not offered. */
export const limitesAtendimentoIaSchema = z.object({
  turnosPorHora: z.number().int().min(1).max(200).default(20),
  turnosPorDia: z.number().int().min(1).max(500).default(60),
  turnosPorSessao: z.number().int().min(1).max(200).default(40),
  segundosAudioPorDia: z.number().int().min(0).max(3_600).default(600),
  /** All accounts together, in US dollars, which is what the model is billed in. */
  gastoDiarioUsd: z.number().min(0).max(1_000).default(5),
  /** How long a chat waits for a person before the bell rings. */
  minutosParaAviso: z.number().int().min(1).max(1_440).default(10),
  /** Extra words that call a person, besides the fixed list in code. */
  palavrasParaHumano: z.array(z.string().min(1).max(60)).max(100).default([]),
});
export type LimitesAtendimentoIa = z.infer<typeof limitesAtendimentoIaSchema>;

/** The one attendant there is today. */
export const CONFIG_ATENDIMENTO_IA_WHATSAPP_DOC_ID = 'whatsapp';

/**
 * `configAtendimentoIa/{agenteId}` — every setting of the attendant.
 *
 * Not a `configIa` document: that one defaults to ON and is written by the
 * browser. This one defaults to OFF at every level, and only the server writes
 * it, because it decides what is said to customers.
 *
 * ⚠️ Read it with {@link lerConfigAtendimentoIa}, uncached: the switch must work
 * at once, and `parseRead` returns the RAW document when a field is broken.
 */
export const MAX_POLITICAS_IA = 40;

export const configAtendimentoIaSchema = z.object({
  /** Master switch. */
  ativo: z.boolean().default(false),
  /** Null = the shipped default (`CONFIG_IA_MODELO_PADRAO`). */
  modelo: z.string().min(1).nullable().default(null),
  temperatura: z.number().min(0).max(2).default(0.3),
  /** ⚠️ Covers what the model thinks as well as what it writes. */
  maxOutputTokens: z.number().int().min(256).max(8_192).default(1_024),
  /** Null = the model's own default, which differs a lot between models. */
  raciocinio: raciocinioIaSchema.nullable().default(null),
  /** An account that is not here is off. */
  contas: z.record(z.string(), contaAtendimentoIaSchema).default({}),
  politicas: z.array(politicaAtendimentoIaSchema).max(MAX_POLITICAS_IA).default([]),
  limites: limitesAtendimentoIaSchema.prefault({}),
  /** The `int_frete` accounts the AI may quote. Empty = it has no freight tool. */
  integracoesFrete: z
    .array(z.string().regex(/^[^/]{1,1500}$/))
    .max(10)
    .default([]),
  /** The `numero` new sessions use. Null = the prompt shipped in code. */
  versaoPublicada: z.number().int().positive().nullable().default(null),
  /** Being edited; no conversa uses it. */
  rascunho: promptAtendimentoIaSchema.nullable().default(null),
  /** Rises on every save. A save made over an older one is refused. */
  revisao: z.number().int().nonnegative().default(0),
  ultimaModificacao: millisSinceEpoch().nullable().default(null),
  /** uid of who saved last. */
  alteradoPor: z.string().nullable().default(null),
});
export type ConfigAtendimentoIa = z.infer<typeof configAtendimentoIaSchema>;

/**
 * The settings, or null when the document is missing or any field of it is
 * broken — and null means off. The caller logs a broken one.
 */
export function lerConfigAtendimentoIa(raw: unknown): ConfigAtendimentoIa | null {
  if (raw == null) return null;
  const lido = configAtendimentoIaSchema.safeParse(raw);
  return lido.success ? lido.data : null;
}

/**
 * The settings for the settings page and for saving over them. A broken field becomes its
 * default and the rest is kept, so a person can repair the document from the page.
 * ⚠️ Never decide with it whether the AI may act: there, broken means off.
 */
export function configAtendimentoIaParaEditar(raw: unknown): {
  config: ConfigAtendimentoIa;
  quebrada: boolean;
} {
  const lida = configAtendimentoIaSchema.safeParse(raw ?? {});
  if (lida.success) return { config: lida.data, quebrada: false };
  const campos = Object.entries(typeof raw === 'object' && raw !== null ? raw : {});
  const boas = campos.filter(([campo, valor]) => {
    const schema = Object.hasOwn(configAtendimentoIaSchema.shape, campo)
      ? configAtendimentoIaSchema.shape[campo as keyof ConfigAtendimentoIa]
      : null;
    return schema?.safeParse(valor).success === true;
  });
  return { config: configAtendimentoIaSchema.parse(Object.fromEntries(boas)), quebrada: true };
}

/** What a person changes on the page. The server stamps every other field. */
export const CAMPOS_EDITAVEIS_CONFIG_IA = [
  'ativo',
  'modelo',
  'temperatura',
  'maxOutputTokens',
  'raciocinio',
  'contas',
  'politicas',
  'limites',
  'integracoesFrete',
  'rascunho',
] as const satisfies readonly (keyof ConfigAtendimentoIa)[];
export type ConfigAtendimentoIaEditavel = Pick<
  ConfigAtendimentoIa,
  (typeof CAMPOS_EDITAVEIS_CONFIG_IA)[number]
>;

export const configAtendimentoIaMeta: CollectionMetadata = {
  collectionPath: 'configAtendimentoIa',
  permissions: {
    read: PERM_INTEGRACAO_READ,
    write: PERM_INTEGRACAO_WRITE,
    delete: PERM_INTEGRACAO_DELETE,
  },
  serverOwned: true,
};

export const configAtendimentoIa = {
  schema: configAtendimentoIaSchema,
  meta: configAtendimentoIaMeta,
};

/**
 * `configAtendimentoIa/{agenteId}/versoes/{numero}` — a published prompt. Never
 * edited: every AI message names the version that wrote it, so restoring an old
 * one publishes a new number with the old text.
 */
export const versaoPromptIaSchema = z.object({
  numero: z.number().int().positive(),
  prompt: promptAtendimentoIaSchema,
  /** Why it changed, in the author's words. */
  nota: z.string().max(300).nullable().default(null),
  publicadoPor: z.string().min(1),
  publicadoEm: millisSinceEpoch(),
  /** Set when this republishes an older version. 0 = the text shipped in code. */
  restauradaDe: z.number().int().nonnegative().nullable().default(null),
});
export type VersaoPromptIa = z.infer<typeof versaoPromptIaSchema>;

export const versaoPromptIaMeta: CollectionMetadata = {
  collectionPath: 'configAtendimentoIa/{agenteId}/versoes',
  permissions: configAtendimentoIaMeta.permissions,
  serverOwned: true,
  noCollectionGroupRead: true,
  defaultQuery: {
    orderBy: [{ field: 'numero', direction: 'desc' }],
    limit: 50,
  },
};

export const versaoPromptIa = { schema: versaoPromptIaSchema, meta: versaoPromptIaMeta };
