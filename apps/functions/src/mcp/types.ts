import type { Firestore, Transaction } from 'firebase-admin/firestore';
import type { z } from 'zod';
import type { Principal } from './auth';

/** Only explicitly safe, operator-facing failures may cross the transport. */
export class McpError extends Error {}

/**
 * A one-time right to stage a file (an upload ticket), re-read inside the
 * transaction that creates the upload. `done` is the upload it already produced;
 * otherwise `use` records the new one, atomically with it.
 */
export type Staged = { uploadId: string; expiresAt: number };
export type Claim = (
  tx: Transaction,
) => Promise<{ done: Staged | null; use: (staged: Staged) => void }>;

/** Fields a proposal will save on one produto; `novo` when it also creates the document. */
export type Projetado = { id: string; data: Record<string, unknown>; novo?: true };
/**
 * The family as the earlier parts of the same proposal leave it, by produto id. Only
 * `propor_edicao_produto` fills it: each part then reads what the previous ones will save,
 * so a price follows the kit saved with it. The documents are still read in the
 * transaction and these fields are laid over them, so every `versao` is the stored one.
 */
export type Projecao = ReadonlyMap<string, Omit<Projetado, 'id'>>;

export type ToolContext = {
  db: Firestore;
  tx: Transaction;
  uid: string;
  bits: bigint;
  id: string;
  now: number;
  applying: boolean;
  remote?: unknown;
  projecao?: Projecao;
};

export type ToolResult = {
  preview: Record<string, unknown>;
  apply?: () => void;
  warnings?: string[];
  confirmations?: string[];
  blocked?: string[];
  links?: string[];
  send?: Record<string, unknown>;
  /** What `apply` leaves on the family, for the next part of the same proposal. Never stored. */
  projeta?: Projetado[];
};

export type Tool = {
  description: string;
  schema: z.ZodObject;
  permissions: bigint;
  /** Extra bits required when the input names a channel account in `integracaoId`. */
  accountPermissions?: bigint;
  /** Extra bits for the parts this input carries, when a tool takes optional parts. */
  inputPermissions?: (input: Record<string, unknown>) => bigint;
  /** `withdraw` is the agent's own retirar_proposta: a write, but never a proposal. */
  kind: 'read' | 'proposal' | 'context' | 'upload' | 'withdraw';
  /**
   * Slow reads that must not sit in a transaction. Runs once, after the caller is
   * authorized; its result reaches `run` as `ctx.remote`. `run` executes after a
   * second authorization, so access revoked meanwhile returns nothing, but it must
   * check again any permission beyond `permissions`.
   */
  prepare?: (
    ctx: { db: Firestore; actor: Principal; bits: bigint },
    input: Record<string, unknown>,
  ) => Promise<unknown>;
  run: (ctx: ToolContext, input: Record<string, unknown>) => Promise<ToolResult>;
};
