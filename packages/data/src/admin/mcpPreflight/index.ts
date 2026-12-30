/**
 * Who may call a channel backend's read-only `/api/internal/mcp/preflight`: the ERP's
 * MCP functions, on behalf of an active superuser. One copy of the checks for every
 * channel (Mercado Livre, Shopee).
 *
 * The caller proves itself with a Google-signed ID token of ONE service account, minted
 * for this exact URL; the operator named in the body is then checked against the ERP.
 * The route keeps its own `NextResponse`, body schema and provider errors, and injects
 * the token verifier: this package has no google-auth-library.
 */
import type { Auth } from 'firebase-admin/auth';
import type { Firestore } from 'firebase-admin/firestore';
import { hasPerm } from '@delfrance/auth';
import { SUPERUSER_MASK } from '@delfrance/schemas';
import { cachedActiveSuperUser } from '../cargoClaims';

/** The only URL shape accepted as an audience, on both ends of the call. */
export const MCP_PREFLIGHT_URL = /^https:\/\/[a-z0-9.-]+\/api\/internal\/mcp\/preflight$/;
const MAX_BODY_BYTES = 48_000;

interface TokenIdentity {
  readonly aud: string;
  readonly iss: string;
  readonly email?: string;
  readonly email_verified?: boolean;
}

export interface McpPreflightGate<T extends { readonly uid: string }> {
  /** This backend's own preflight URL, as deployed; the token must be minted for it. */
  readonly audience: string | undefined;
  /** The one service account the MCP functions run as. */
  readonly serviceAccount: string | undefined;
  /** google-auth-library's `OAuth2Client.verifyIdToken`. */
  readonly verifyIdToken: (options: {
    idToken: string;
    audience: string;
  }) => Promise<{ getPayload(): TokenIdentity | undefined }>;
  readonly getAdminAuth: () => Pick<Auth, 'getUser'>;
  readonly getAdminFirestore: () => Firestore;
  /** The channel's body schema; what it throws reaches the caller. */
  readonly parse: (body: unknown) => T;
}

export type McpPreflightAccess<T> =
  | { readonly status: 401 | 403 | 413 }
  | { readonly status: 200; readonly input: T; readonly db: Firestore };

/**
 * Runs every check, in order: enabled and configured, service identity, body size, body
 * shape, operator. Firestore is not touched before the body is valid. A malformed body
 * THROWS (`SyntaxError`, or whatever `parse` throws), for the route to map.
 */
export async function authorizeMcpPreflight<T extends { readonly uid: string }>(
  request: Request,
  gate: McpPreflightGate<T>,
): Promise<McpPreflightAccess<T>> {
  const { audience, serviceAccount } = gate;
  const bearer = request.headers.get('authorization')?.match(/^Bearer ([\w.-]{20,8192})$/)?.[1];
  if (
    process.env.ERP_MCP_ENABLED !== '1' ||
    !audience ||
    !MCP_PREFLIGHT_URL.test(audience) ||
    !serviceAccount ||
    !serviceAccount.endsWith('.gserviceaccount.com') ||
    !bearer
  )
    return { status: 401 };
  // google-auth-library exposes no common typed token rejection. Fail closed for any refusal.
  const identity = await gate.verifyIdToken({ idToken: bearer, audience }).then(
    (ticket) => ticket.getPayload(),
    () => null,
  );
  if (
    !identity ||
    identity.aud !== audience ||
    identity.email_verified !== true ||
    identity.email !== serviceAccount ||
    !['accounts.google.com', 'https://accounts.google.com'].includes(identity.iss)
  )
    return { status: 403 };
  if (Number(request.headers.get('content-length') ?? 0) > MAX_BODY_BYTES) return { status: 413 };
  const input = gate.parse(await request.json());
  const db = gate.getAdminFirestore();
  // These routes only read, so the profile may be up to 60 seconds old.
  if (!(await cachedActiveSuperUser(db, input.uid))) return { status: 403 };
  const operator = await gate.getAdminAuth().getUser(input.uid);
  if (operator.disabled || !hasPerm(operator.customClaims?.permissions, SUPERUSER_MASK))
    return { status: 403 };
  return { status: 200, input, db };
}
