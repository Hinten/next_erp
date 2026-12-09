import { isMainModule, runMigration } from '../runner';
import { runUltimaModificacao } from '../2026-08-produto-ultima-modificacao/migrate';

/**
 * Backfill: give every `clientes/{id}` an `ultimaModificacao` key, so none is
 * hidden by the `/clientes` default sort (#2265). Idempotent, dry-run by default.
 * Runbook: `tools/migrations/cliente-ultima-modificacao.README.md`.
 *
 *   pnpm --filter @delfrance/migrations migrate:cliente-ultima-modificacao \
 *     --project <id>                    # dry-run: count + log what would change
 *   pnpm --filter @delfrance/migrations migrate:cliente-ultima-modificacao \
 *     --project <id> --apply [--escritas 96]   # write
 *
 * Only an entrypoint: the walk, the projection, the guarded write and the pure
 * plan are the produto backfill's (#1213), run over `clientes` — see
 * `../2026-08-produto-ultima-modificacao/migrate.ts`. That directory is the one
 * `key-walks.json` lists for the `clientes` key walk, since the
 * `orderBy(FieldPath.documentId())` lives there.
 */

if (isMainModule(import.meta.url)) {
  runMigration(
    'cliente-ultima-modificacao',
    runUltimaModificacao('clientes'),
    process.argv.slice(2),
    {
      escritas: true,
    },
  ).catch((err: unknown) => {
    console.error(err);
    process.exitCode = 1;
  });
}
