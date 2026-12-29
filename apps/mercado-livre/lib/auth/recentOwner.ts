/**
 * The recent-login rule for a send approved in the ERP review screen. Kept free
 * of imports because the functions bundle reaches it through `mcpUptin.ts`. The
 * token check that feeds it is `verifyRecentOwner.ts`, and the transaction that
 * claims the send checks that the user is still an active superuser.
 */
const RECENT_LOGIN_MS = 600_000;
const CLOCK_SKEW_MS = 30_000;

export interface RecentOwner {
  uid: string;
  /** Firebase `auth_time`, in seconds. */
  authTime: number;
}

/** An operator signed in within the last 10 minutes, while the MCP is on. */
export function isRecentOwner({ uid, authTime }: RecentOwner): boolean {
  const age = Date.now() - authTime * 1000;
  return (
    process.env.ERP_MCP_ENABLED === '1' &&
    !!uid &&
    Number.isFinite(age) &&
    age >= -CLOCK_SKEW_MS &&
    age <= RECENT_LOGIN_MS
  );
}
