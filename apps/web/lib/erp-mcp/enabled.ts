/** Presentation gate only. The callable also checks the configured Firebase UID. */
export const ERP_MCP_ENABLED =
  process.env.NEXT_PUBLIC_ERP_MCP_ENABLED === '1' ||
  process.env.NEXT_PUBLIC_USE_FIREBASE_EMULATOR === 'true';
