import { z } from 'zod';
import { defineAdminCollection } from '../defineAdminCollection';

// Operational records only. These paths have no client rules, even for super users.
// Each reader validates its own discriminated payload before using it.
function operational(path: string) {
  return defineAdminCollection({ path, schema: z.record(z.string(), z.unknown()) });
}
export const mcpRecords = {
  credentials: operational('mcpCredentials'),
  sessions: operational('mcpSessions'),
  control: operational('mcpControl'),
  proposals: operational('mcpProposals'),
  audit: operational('mcpAudit'),
  uploads: operational('mcpUploads'),
  global: operational('mcpContext'),
  product: operational('produtos/{id}/mcpContext'),
  integration: operational('integracao/{id}/mcpContext'),
};
