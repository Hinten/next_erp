/**
 * Whether the header shows the "Testes" badge. Display only: it gates nothing.
 *
 * On unless `NEXT_PUBLIC_DEBUG_MODE` is `false`, which only production sets, so an
 * environment nobody configured is labelled as a test one. Next inlines the value
 * at build time: changing it needs a new build, not a restart.
 */
export const DEBUG_MODE =
  (process.env.NEXT_PUBLIC_DEBUG_MODE ?? '').trim().toLowerCase() !== 'false';
