import { GoogleAuth } from 'google-auth-library';
import type { z } from 'zod';
import { MCP_PREFLIGHT_URL } from '@delfrance/data/admin/mcp-preflight';
import { McpError } from './types';

/**
 * Asks one channel backend's read-only preflight. Only a deployment-configured Google
 * service identity crosses this boundary: the browser's Firebase credentials, the MCP
 * grant and the channel's own tokens stay at their respective ends.
 */
export async function askPreflight<S extends z.ZodType>(
  channel: {
    /** The backend's deployed preflight URL, which is also the token's audience. */
    url: string | undefined;
    /** Shown while `url` is not configured. */
    disabled: string;
    /** Shown when the backend refuses or cannot answer. */
    refused: string;
    result: S;
  },
  payload: unknown,
): Promise<z.output<S>> {
  const { url, result } = channel;
  if (!url || !MCP_PREFLIGHT_URL.test(url)) throw new McpError(channel.disabled);
  const client = await new GoogleAuth().getIdTokenClient(url);
  const token = await client.idTokenProvider.fetchIdToken(url);
  const response = await fetch(url, {
    method: 'POST',
    redirect: 'error',
    headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + token },
    body: JSON.stringify(payload),
    signal: AbortSignal.timeout(30_000),
  });
  if (!response.ok) throw new McpError(channel.refused);
  return result.parse(await response.json());
}
