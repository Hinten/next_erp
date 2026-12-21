import type { Firestore, Transaction } from 'firebase-admin/firestore';
import type { z } from 'zod';

/** Only explicitly safe, operator-facing failures may cross the transport. */
export class McpError extends Error {}

export type ToolContext = {
  db: Firestore;
  tx: Transaction;
  uid: string;
  bits: bigint;
  id: string;
  now: number;
  applying: boolean;
  remote?: unknown;
};

export type ToolResult = {
  preview: Record<string, unknown>;
  apply?: () => void;
  warnings?: string[];
  confirmations?: string[];
  blocked?: string[];
  links?: string[];
  send?: Record<string, unknown>;
};

export type Tool = {
  description: string;
  schema: z.ZodObject;
  permissions: bigint;
  /** `withdraw` is the agent's own retirar_proposta: a write, but never a proposal. */
  kind: 'read' | 'proposal' | 'context' | 'upload' | 'withdraw';
  run: (ctx: ToolContext, input: Record<string, unknown>) => Promise<ToolResult>;
};
