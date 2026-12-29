import { createHash } from 'node:crypto';
import { getAuth } from 'firebase-admin/auth';
import type { Firestore, Transaction } from 'firebase-admin/firestore';
import { Timestamp } from 'firebase-admin/firestore';
import { PERM } from '@delfrance/auth';
import { mcpRecords } from '@delfrance/data/admin/collections';
import { readActiveSuperUser } from '@delfrance/data/admin/cargo-claims';
import { isSuperUserBits } from '@delfrance/schemas';
import { getAdminApp } from '../lib/admin';
import { McpError } from './types';

export const digest = (s: string | Buffer) => createHash('sha256').update(s).digest('hex');
export const expiry = (ms: number) => Timestamp.fromMillis(ms);
export const controlRef = (db: Firestore) => mcpRecords.control.docRef(db, {}, 'settings');
export const scopes = [
  'catalog.read',
  'catalog.propose',
  'context.write',
  'photos.stage',
  'offline_access',
];
export const denied = () => new McpError('Acesso ao MCP indisponível ou revogado.');
export function requireBits(bits: bigint, required: bigint) {
  if ((bits & required) !== required) throw denied();
}
export type Principal = {
  uid: string;
  mask: bigint;
  authTime: number;
  grant?: { id: string; hash: string; scopes: string[] };
};
/**
 * Who may use the MCP: an active superuser whose login carries the full mask. This
 * is the half that needs no read. `authorize` checks the profile.
 */
export function requireSuperLogin(bits: bigint) {
  if (process.env.ERP_MCP_ENABLED !== '1' || !isSuperUserBits(bits)) throw denied();
}

function mask(value: unknown) {
  return typeof value === 'string' && /^(?:\d+|0x[a-f0-9]+)$/i.test(value) ? BigInt(value) : 0n;
}

export async function human(token: string): Promise<Principal> {
  const decoded = await getAuth(getAdminApp()).verifyIdToken(token, true);
  const bits = mask(decoded.permissions);
  requireSuperLogin(bits);
  return { uid: decoded.uid, mask: bits, authTime: decoded.auth_time };
}

export function recent(person: Principal) {
  if (!Number.isFinite(person.authTime) || Date.now() - person.authTime * 1000 > 600000)
    throw new McpError('Entre novamente para confirmar esta ação.');
}
export async function activeUser(uid: string, authTime: number, ceiling: bigint) {
  const account = await getAuth(getAdminApp()).getUser(uid);
  // Firebase returns an RFC 1123 UTC string with whole-second precision.
  // eslint-disable-next-line delfrance/no-lossy-date-parse
  const revoked = Date.parse(account.tokensValidAfterTime ?? '');
  if (account.disabled || !Number.isFinite(revoked) || authTime * 1000 < revoked) throw denied();
  const bits = mask(account.customClaims?.permissions) & ceiling;
  requireSuperLogin(bits);
  return bits;
}

/** Every privileged operation repeats this inside the same transaction as its writes. */
export async function authorize(
  db: Firestore,
  tx: Transaction,
  person: Principal,
  required = PERM.produto.read,
) {
  const { uid, grant, mask: bits } = person;
  requireSuperLogin(bits);
  // Never the cached answer: a user who lost the option must lose this write.
  if (!(await readActiveSuperUser(db, uid, tx))) throw denied();
  requireBits(bits, required);
  if (grant) {
    const control = await tx.get(controlRef(db));
    const session = (await tx.get(mcpRecords.sessions.docRef(db, {}, grant.id))).data();
    if (
      control.get('enabled') === false ||
      !session ||
      session.uid !== uid ||
      session.revoked ||
      session.generation !== (control.get('generation') ?? 0) ||
      session.accessHash !== grant.hash ||
      session.accessUntil <= Date.now() ||
      session.expiresAt <= Date.now()
    )
      throw denied();
  }
  return bits;
}

// Distributed limit, so adding instances cannot multiply the allowed burst.
export async function consumeBudget(db: Firestore, person: Principal, cost: number) {
  const window = Math.floor(Date.now() / 60000);
  const ref = mcpRecords.credentials.docRef(db, {}, 'rate-' + digest(person.uid + ':' + window));
  await db.runTransaction(async (tx) => {
    const used = Number((await tx.get(ref)).get('used') ?? 0);
    if (used + cost > 120) throw new McpError('Limite de chamadas por minuto atingido.');
    tx.set(ref, { used: used + cost, expiraEm: expiry((window + 2) * 60000) });
  });
}
