import { isDeepStrictEqual } from 'node:util';
import type { Firestore, Transaction } from 'firebase-admin/firestore';
import { z } from 'zod';
import { PERM } from '@delfrance/auth';
import { readCargos, usuarioAccessSchema } from '@delfrance/data/admin/cargo-claims';
import {
  integracaoCollection,
  mcpRecords,
  usuarioCollection,
} from '@delfrance/data/admin/collections';
import { effectiveUsuarioPermissoes, INTEGRACAO_TIPO } from '@delfrance/schemas';
import {
  isEligibleUptin,
  mlUptinPreview,
  mlUptinSend,
  UPTIN_CONFIRMATION,
  UPTIN_APPROVAL_TTL_MS,
  type MlUptinPreview,
} from '@delfrance/schemas/mercado-livre';

export const uptinPermissions =
  PERM.produto.read | PERM.produto.write | PERM.integracao.read | PERM.integracao.write;

export const uptinApproval = z.strictObject({
  id: z.uuid(),
  revision: z.number().int().positive(),
});
export type UptinApproval = z.infer<typeof uptinApproval> & { uid: string; authTime: number };

export class UptinApprovalError extends Error {
  constructor(readonly status = 409) {
    super(
      status === 403
        ? 'Entre novamente e confira suas permissões para enviar a migração.'
        : 'A autorização ou o anúncio mudou. Revise a migração no ERP.',
    );
  }
}

// Preserve the proposal verbatim outside of the two server-owned send markers.
const proposal = z.looseObject({
  id: z.uuid(),
  revision: z.number().int().positive(),
  tool: z.literal('preparar_migracao_uptin'),
  status: z.enum(['sending', 'unconfirmed']),
  updatedAt: z.number(),
  confirmations: z.array(z.string()),
  blocked: z.array(z.string()).length(0),
  preview: z.looseObject({ uptin: mlUptinPreview }),
  send: mlUptinSend,
});
function decode(json: unknown) {
  if (typeof json !== 'string') return null;
  try {
    return proposal.safeParse(JSON.parse(json)).data ?? null;
  } catch (err) {
    if (err instanceof SyntaxError) return null;
    throw err;
  }
}

export function requireRecentOwner({ uid, authTime }: UptinApproval) {
  const age = Date.now() - authTime * 1000;
  if (
    process.env.ERP_MCP_ENABLED !== '1' ||
    !uid ||
    uid !== process.env.ERP_MCP_UID ||
    !Number.isFinite(age) ||
    age < -30_000 ||
    age > 600_000
  )
    throw new UptinApprovalError(403);
}

function approvedRow(
  data: Record<string, unknown> | undefined,
  actor: UptinApproval,
  consumed: boolean,
) {
  const row = decode(data?.json);
  if (!row) throw new UptinApprovalError();
  const pending = row.send.uptin;
  const age = Date.now() - row.updatedAt;
  if (
    data?.uid !== actor.uid ||
    row.id !== actor.id ||
    row.send.attempt !== actor.id ||
    row.revision !== actor.revision ||
    row.status !== 'sending' ||
    (row.send.consumed === true) !== consumed ||
    row.send.erro != null ||
    age < -30_000 ||
    age > UPTIN_APPROVAL_TTL_MS ||
    !row.confirmations.includes(UPTIN_CONFIRMATION) ||
    !isEligibleUptin(pending) ||
    !isDeepStrictEqual(row.preview.uptin, pending)
  )
    throw new UptinApprovalError();
  return row;
}

/** Refuse a stale request before contacting the provider. This read grants no
 * authority to write; both transactions below re-read the complete binding. */
export async function expectedUptin(
  db: Firestore,
  actor: UptinApproval,
  target: { integracaoId: string; produtoId: string; linkDocId: string; itemId: string },
) {
  requireRecentOwner(actor);
  const [doc, control] = await db.getAll(
    mcpRecords.proposals.docRef(db, {}, actor.id),
    mcpRecords.control.docRef(db, {}, 'settings'),
  );
  const pending = approvedRow(doc?.data(), actor, false).send.uptin;
  if (
    control?.data()?.enabled === false ||
    pending.integracaoId !== target.integracaoId ||
    pending.produtoId !== target.produtoId ||
    pending.linkDocId !== target.linkDocId ||
    pending.itemId !== target.itemId
  )
    throw new UptinApprovalError();
  return pending;
}

/** Repeat the approval check on both sides of arming the recovery task. */
export async function verifyUptinApproval(
  db: Firestore,
  tx: Transaction,
  actor: UptinApproval,
  current: MlUptinPreview,
  phase: 'claim' | 'dispatch',
) {
  requireRecentOwner(actor);
  const ref = mcpRecords.proposals.docRef(db, {}, actor.id);
  const [doc, control, user, account] = await tx.getAll(
    ref,
    mcpRecords.control.docRef(db, {}, 'settings'),
    usuarioCollection.docRef(db, {}, actor.uid),
    integracaoCollection.docRef(db, {}, current.integracaoId),
  );
  const person = usuarioAccessSchema.safeParse(user?.data()).data;
  const conta = account?.data();
  if (
    control?.data()?.enabled === false ||
    !person ||
    !conta?.ativo ||
    conta.tipo !== INTEGRACAO_TIPO.mercadoLivre ||
    conta.user_id !== current.sellerId ||
    (effectiveUsuarioPermissoes(person, await readCargos(db, person.cargos, tx)) &
      uptinPermissions) !==
      uptinPermissions
  )
    throw new UptinApprovalError(403);
  const row = approvedRow(doc?.data(), actor, phase === 'dispatch');
  if (!isDeepStrictEqual(row.send.uptin, current)) throw new UptinApprovalError();
  if (phase === 'claim') {
    row.send.consumed = true;
    tx.update(ref, { json: JSON.stringify(row) });
  }
}

/** A definitive release also closes the original single-use proposal, including
 * when the delayed recovery task is the one to release it. */
export async function recordUptinRelease(
  db: Firestore,
  tx: Transaction,
  attempt: string,
  integracaoId: string,
  itemId: string,
) {
  if (!z.uuid().safeParse(attempt).success) return;
  const ref = mcpRecords.proposals.docRef(db, {}, attempt);
  const row = decode((await tx.get(ref)).data()?.json);
  if (
    !row ||
    row.id !== attempt ||
    row.send.attempt !== attempt ||
    !row.send.consumed ||
    row.send.uptin.integracaoId !== integracaoId ||
    row.send.uptin.itemId !== itemId
  )
    return;
  row.send.erro = 'A migração não foi iniciada. Revise o anúncio antes de criar outra proposta.';
  tx.update(ref, { json: JSON.stringify(row) });
}
