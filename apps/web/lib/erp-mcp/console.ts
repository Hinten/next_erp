import { z } from 'zod';
import {
  AdminClientHttpError,
  AdminClientNetworkError,
  chamarCallable,
  type TextosCallable,
} from '@/lib/firebase/callable';

const labels: TextosCallable = {
  servico: 'O serviço de revisão',
  semResposta: () => 'A resposta não chegou. Atualize a página antes de tentar novamente.',
  respostaInvalida: () =>
    'Não foi possível verificar a resposta. Confira o estado da solicitação antes de continuar.',
};

const fields = z.record(z.string(), z.unknown());
/**
 * What the agent joined into this proposal: the originals it took the place of, and
 * every value it had to choose. `proposta: null` is the value already in the ERP.
 */
const juncao = z.object({
  propostas: z.array(
    z.object({ id: z.string(), tool: z.string(), comentario: z.string().nullish() }),
  ),
  decisoes: z.array(
    z.object({
      campo: z.string(),
      opcoes: z.array(z.object({ proposta: z.string().nullable(), valor: z.unknown() })),
      escolhido: z.unknown(),
    }),
  ),
  motivo: z.string().nullish(),
});
export type Juncao = z.infer<typeof juncao>;
export const proposalSchema = z.object({
  id: z.string().min(1),
  revision: z.number().int(),
  tool: z.string().min(1),
  status: z.enum([
    'review',
    'changes',
    'rejected',
    'applied',
    'conflict',
    'draft',
    'sending',
    'validation',
    'unconfirmed',
    'withdrawn',
  ]),
  createdAt: z.number(),
  updatedAt: z.number(),
  input: fields,
  preview: fields,
  warnings: z.array(z.string()),
  confirmations: z.array(z.string()),
  blocked: z.array(z.string()),
  links: z.array(z.string()),
  comment: z.string().nullish(),
  send: fields.nullish(),
  juncao: juncao.nullish(),
});
export type Proposal = z.infer<typeof proposalSchema>;
export type Target = { scope: 'global' } | { scope: 'product' | 'integration'; id: string };
const contextFields = z.object({ manual: z.string(), automatic: z.string(), paused: z.boolean() });
const contextSchema = contextFields.extend({
  revision: z.number().int(),
  history: z.array(contextFields.extend({ updatedAt: z.number(), source: z.string() })),
});
export type Context = z.infer<typeof contextSchema>;
export type Decision = 'approve' | 'reject' | 'changes';
const sessions = z.object({
  enabled: z.boolean(),
  items: z.array(
    z.object({
      id: z.string(),
      clientId: z.string(),
      createdAt: z.number(),
      expiresAt: z.number(),
    }),
  ),
});
function call<S extends z.ZodType>(data: Record<string, unknown>, schema: S) {
  return chamarCallable('erpMcpConsole', data, schema, labels, { timeout: 130_000 });
}
const ok = z.object({ ok: z.literal(true) });
/** What the server accepts, by content. Shown from this origin, so never HTML. */
const stagedPart = z.object({
  base64: z.base64().min(1),
  contentType: z.enum([
    'application/pdf',
    'image/jpeg',
    'image/png',
    'image/webp',
    'video/mp4',
    'video/quicktime',
  ]),
  partes: z.number().int().positive(),
});
export const consoleApi = {
  list: () => call({ action: 'list' }, z.object({ items: z.array(proposalSchema) })),
  get: (id: string) => call({ action: 'get', id }, proposalSchema),
  edit: ({ id, revision }: Proposal, input: Proposal['input']) =>
    call({ action: 'edit', id, revision, input }, proposalSchema),
  review: (
    { id, revision }: Proposal,
    decision: Decision,
    confirmations: string[],
    comment?: string,
  ) => call({ action: 'review', id, revision, decision, confirmations, comment }, proposalSchema),
  sent: (
    { id, revision }: Proposal,
    status: 'applied' | 'validation' | 'unconfirmed',
    comment?: string,
  ) => call({ action: 'sent', id, revision, status, comment }, proposalSchema),
  context: (target: Target) => call({ action: 'context', ...target }, contextSchema),
  saveContext: (target: Target, revision: number, text: z.infer<typeof contextFields>) =>
    call({ action: 'saveContext', ...target, revision, ...text }, contextSchema),
  sessions: () => call({ action: 'sessions' }, sessions),
  revoke: (id: string) => call({ action: 'revoke', id }, ok),
  toggle: (enabled: boolean) => call({ action: 'switch', enabled }, ok),
  consentInfo: (requestId: string) =>
    call(
      { action: 'consentInfo', requestId },
      z.object({ clientId: z.string(), scopes: z.array(z.string()), redirectUri: z.string() }),
    ),
  consent: (requestId: string, allow: boolean) =>
    call({ action: 'consent', requestId, allow }, z.object({ redirect: z.string() })),
  upload: (base64: string) =>
    call({ action: 'upload', base64 }, z.object({ uploadId: z.string().min(1) })),
  photo: (uploadId: string) =>
    call({ action: 'photo', uploadId }, z.object({ base64: z.base64().min(1) })),
  /** A staged video or attachment. It arrives in parts: one answer cannot hold a large one. */
  file: async (uploadId: string) => {
    const parts: Uint8Array<ArrayBuffer>[] = [];
    let type = '';
    let total = 1;
    for (let parte = 0; parte < total; parte++) {
      const part = await call({ action: 'arquivo', uploadId, parte }, stagedPart);
      parts.push(Uint8Array.from(atob(part.base64), (c) => c.charCodeAt(0)));
      type = part.contentType;
      total = part.partes;
    }
    return new Blob(parts, { type });
  },
};

export function errorMessage(error: unknown): string {
  if (error instanceof AdminClientHttpError || error instanceof AdminClientNetworkError)
    return error.message;
  return 'Não foi possível concluir a operação. Atualize os dados e tente novamente.';
}

export function formatTime(ms: number) {
  return new Date(ms).toLocaleString('pt-BR', { dateStyle: 'short', timeStyle: 'short' });
}

/** Compare the callback to the one the operator saw, independent of the returned code and state. */
export function checkedCallback(expected: string, redirect: string): string | null {
  if (!URL.canParse(expected) || !URL.canParse(redirect)) return null;
  const shown = new URL(expected);
  const actual = new URL(redirect);
  const trusted =
    (shown.protocol === 'https:' && shown.origin === 'https://chatgpt.com') ||
    (shown.protocol === 'http:' && ['localhost', '127.0.0.1'].includes(shown.hostname));
  if (
    !trusted ||
    shown.protocol !== actual.protocol ||
    shown.origin !== actual.origin ||
    shown.pathname !== actual.pathname ||
    shown.hash ||
    actual.hash ||
    shown.username ||
    shown.password ||
    actual.username ||
    actual.password
  )
    return null;
  for (const [key, value] of shown.searchParams) {
    if (actual.searchParams.getAll(key).length !== 1 || actual.searchParams.get(key) !== value)
      return null;
  }
  for (const key of actual.searchParams.keys()) {
    if (
      !shown.searchParams.has(key) &&
      !['code', 'state', 'error', 'error_description', 'iss'].includes(key)
    )
      return null;
    if (actual.searchParams.getAll(key).length !== 1) return null;
  }
  return actual.href;
}
