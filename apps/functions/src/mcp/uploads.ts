import { randomBytes } from 'node:crypto';
import type { Firestore, Transaction } from 'firebase-admin/firestore';
import { z } from 'zod';
import { mcpRecords } from '@delfrance/data/admin/collections';
import {
  activeUser,
  authorize,
  consumeBudget,
  denied,
  digest,
  expiry,
  type Principal,
} from './auth';
import { mediaName, stageMediaBytes } from './media';
import { liveSession, settings, type Settings } from './oauth';
import { photoBits, stagePhoto } from './photos';
import { McpError, type Claim, type Tool } from './types';

/** Largest body the upload route reads: a 30 MiB video, under Cloud Run's 32 MiB request limit. */
export const UPLOAD_LIMIT = 30 * 1024 * 1024;
const LIFE_MS = 10 * 60_000;
const tipo = z.enum(['foto', 'video', 'anexo']);
const prepare = z.strictObject({
  arquivos: z
    .array(z.strictObject({ tipo, nome: mediaName.optional() }))
    .min(1)
    .max(30),
});
const ticketSchema = z.object({
  kind: z.literal('upload-ticket'),
  uid: z.string(),
  mask: z.string(),
  authTime: z.number(),
  sessionId: z.uuid(),
  generation: z.number(),
  tipo,
  nome: z.string().nullable(),
  expiresAt: z.number(),
  /** Set by the one upload that used the ticket, with the digest of the bytes it received. */
  used: z.object({ uploadId: z.uuid(), expiresAt: z.number(), body: z.string() }).optional(),
});
type Ticket = z.infer<typeof ticketSchema>;
const ticketRef = (db: Firestore, secret: string) =>
  mcpRecords.credentials.docRef(db, {}, digest(secret));

/**
 * Issues one short-lived, single-use ticket per file, so the agent can send the
 * bytes itself with an ordinary HTTP request instead of passing them through the
 * model as base64. Only the ticket's digest is stored.
 */
export async function prepareUploads(db: Firestore, actor: Principal, raw: unknown) {
  const { arquivos } = prepare.parse(raw);
  const { grant } = actor;
  if (!grant) throw denied();
  const url = new URL('/upload', settings().issuer).href;
  const expiresAt = Date.now() + LIFE_MS;
  const envios = arquivos.map((a) => ({
    tipo: a.tipo,
    nome: a.nome ?? null,
    ticket: randomBytes(32).toString('base64url'),
  }));
  await db.runTransaction(async (tx) => {
    // `authorize` has just required the session to be of the current generation.
    await authorize(db, tx, actor, photoBits);
    const session = await tx.get(mcpRecords.sessions.docRef(db, {}, grant.id));
    const base = {
      kind: 'upload-ticket' as const,
      uid: actor.uid,
      mask: actor.mask.toString(),
      authTime: actor.authTime,
      sessionId: grant.id,
      generation: z.number().parse(session.get('generation')),
      expiresAt,
    };
    for (const { ticket, ...rest } of envios)
      tx.create(ticketRef(db, ticket), {
        ...base,
        ...rest,
        expiraEm: expiry(expiresAt),
      } satisfies Ticket & { expiraEm: unknown });
  });
  return {
    envios,
    comando: `curl --fail-with-body -sS -X POST "${url}" -H "Authorization: Bearer TICKET" -H "Content-Type: application/octet-stream" --data-binary "@ARQUIVO"`,
    expiraEm: new Date(expiresAt).toISOString(),
    instrucoes:
      'Rode o comando uma vez por arquivo, um de cada vez, trocando TICKET pelo ticket e ARQUIVO pelo caminho local. No Windows use curl.exe. A resposta traz o uploadId para fotos, videos ou anexos da proposta. Se a conexão falhar, repita o mesmo comando com o mesmo arquivo.',
  };
}

/** Bad ticket: the route answers 401, as opposed to a file the checks refused (422). */
export class TicketError extends McpError {}
/** The caller must slow down (429). */
export class BudgetError extends McpError {}

/**
 * Receives one file for a ticket. The ticket, its session, the MCP switch and the
 * operator's permissions are re-read in the transaction that stages the file, and
 * that same transaction marks the ticket used: two concurrent requests leave one
 * upload. Repeating the request with the same bytes returns the same uploadId;
 * different bytes are refused, or a loop that reused one ticket would silently
 * attach the first photo in place of the second.
 */
export async function receiveUpload(db: Firestore, config: Settings, secret: string, body: Buffer) {
  const sent = digest(body);
  const read = async (tx: Transaction) => {
    const parsed = ticketSchema.safeParse((await tx.get(ticketRef(db, secret))).data());
    if (!parsed.success || parsed.data.expiresAt <= Date.now())
      throw new TicketError('Ticket de envio inválido ou expirado. Peça outro em preparar_envios.');
    const ticket = parsed.data;
    const session = await liveSession(db, tx, config, ticket.sessionId);
    if (
      !session ||
      session.uid !== ticket.uid ||
      session.generation !== ticket.generation ||
      !session.scopes.includes('photos.stage')
    )
      throw new TicketError('A conexão que pediu este ticket foi encerrada.');
    if (ticket.used && ticket.used.body !== sent)
      throw new McpError(
        'Este ticket já foi usado com outro arquivo. Use um ticket de preparar_envios por arquivo.',
      );
    return ticket;
  };
  const ticket = await db.runTransaction(read);
  const person: Principal = {
    uid: ticket.uid,
    authTime: ticket.authTime,
    mask: await activeUser(ticket.uid, ticket.authTime, BigInt(ticket.mask)),
  };
  const answer = (done: { uploadId: string; expiresAt: number }) => ({
    uploadId: done.uploadId,
    tipo: ticket.tipo,
    nome: ticket.nome,
    expiraEm: new Date(done.expiresAt).toISOString(),
  });
  if (ticket.used) {
    await db.runTransaction((tx) => authorize(db, tx, person, photoBits));
    return answer(ticket.used);
  }
  await consumeBudget(db, person, ticket.tipo === 'foto' ? 3 : 10).catch((err: unknown) => {
    if (err instanceof McpError) throw new BudgetError(err.message);
    throw err;
  });
  const claim: Claim = async (tx) => {
    const { used } = await read(tx);
    return {
      done: used ?? null,
      use: ({ uploadId, expiresAt }) => {
        tx.update(ticketRef(db, secret), { used: { uploadId, expiresAt, body: sent } });
      },
    };
  };
  return answer(
    ticket.tipo === 'foto'
      ? await stagePhoto(db, person, body, claim)
      : await stageMediaBytes(db, person, { tipo: ticket.tipo, nome: ticket.nome }, body, claim),
  );
}

export const uploadTools: Record<string, Tool> = {
  preparar_envios: {
    description:
      'Prepare o envio direto de até 30 arquivos locais (fotos, vídeos e anexos) por curl, sem base64. Devolve um ticket de uso único por arquivo, válido por 10 minutos, e o comando pronto. É o caminho preferido para enviar todas as fotos de um produto antes de uma única proposta.',
    schema: prepare,
    permissions: photoBits,
    kind: 'upload',
    async run() {
      throw denied();
    },
  },
};
