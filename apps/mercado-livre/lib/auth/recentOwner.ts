/**
 * The recent-login rule for a send approved in the ERP review screen. Kept free
 * of imports because the functions bundle reaches it through `mcpUptin.ts`; the
 * token check that feeds it is `verifyRecentOwner.ts`.
 */
const RECENT_LOGIN_MS = 600_000;
const CLOCK_SKEW_MS = 30_000;

export interface RecentOwner {
  uid: string;
  /** Firebase `auth_time`, in seconds. */
  authTime: number;
}

/** The configured MCP operator, signed in within the last 10 minutes. */
export function isRecentOwner({ uid, authTime }: RecentOwner): boolean {
  const age = Date.now() - authTime * 1000;
  return (
    process.env.ERP_MCP_ENABLED === '1' &&
    !!uid &&
    uid === process.env.ERP_MCP_UID &&
    Number.isFinite(age) &&
    age >= -CLOCK_SKEW_MS &&
    age <= RECENT_LOGIN_MS
  );
}
