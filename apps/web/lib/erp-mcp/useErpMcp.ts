'use client';

import { useState } from 'react';
import { useAuth } from '../auth/useAuth';
import { useSuperUserAccess } from '../auth/useIsSuperUser';
import { ERP_MCP_ENABLED } from './enabled';

function useAccess(): { allowed: boolean; loading: boolean } {
  const uid = useAuth().user?.uid;
  const access = useSuperUserAccess();
  const [confirmed, setConfirmed] = useState<string>();
  const known = access.loading ? confirmed : access.allowed ? uid : undefined;
  if (confirmed !== known) setConfirmed(known);
  // A dropped connection makes the answer unknown again. Keep the screen until the
  // server says no, or an unsaved note or review edit would unmount with it.
  if (access.loading && uid && confirmed === uid) return { allowed: true, loading: false };
  return access;
}
const useNoAccess = () => ({ allowed: false, loading: false });

/**
 * Whether to show the MCP screens: the build has them and the user is an active
 * superuser. Presentation only, the server decides again on every call. Chosen
 * once per build, so a build without the MCP opens no listener.
 */
export const useErpMcp = ERP_MCP_ENABLED ? useAccess : useNoAccess;
