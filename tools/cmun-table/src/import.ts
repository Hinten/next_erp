import { readFileSync, readdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { cmunDocId } from '@delfrance/schemas';
import { migrationDb, parseArgs } from '@delfrance/migrations';
import {
  type DocAlvo,
  IdsEstrangeirosError,
  formatIdsEstrangeiros,
  idsEstrangeiros,
  recusarApply,
} from './foreignIds';
import { ALLOW_FOREIGN_IDS_FLAG, extractImportArgs } from './importArgs';
import { docDaFaixa } from './importDoc';
import { pagesByDocId } from './pages';
import { type CmunDumpRow, formatGapReport, validateDump } from './validate';

/**
 * Import a `CMUN` dump into a target project's `CMUN` collection.
 *
 *   pnpm --filter @delfrance/cmun-table run import --project <id>          # dry-run
 *   pnpm --filter @delfrance/cmun-table run import --project <id> --apply  # write
 *
 * `run` is required: bare `import` is pnpm's built-in lockfile importer, which
 * pnpm resolves before this package's `import` script.
 *
 * **Production needs this too.** The legacy table lives in the legacy AUTH
 * project (the Flutter `[DEFAULT]` app), not in the tenant project ADR 0013
 * exports, so the migrated corpus arrives without it. One kept dump seeds
 * staging and, in the migration window, the new production (README).
 *
 * Idempotent: the doc id is derived from `cepInicial` (`cmunDocId`), so a
 * re-run overwrites rather than duplicates. The legacy seeder used Firestore
 * auto-ids and duplicated every row on a second run — and that is also why the
 * import is idempotent only over a target keyed the same way. A read-only
 * pre-flight (`src/foreignIds.ts`) walks the target's `CMUN` in BOTH modes and
 * `--apply` refuses a target holding rows under any other id, unless
 * `--allow-foreign-ids` says the duplication is intended. ⚠️ So the dry-run opens
 * the target too, and needs the same credentials as `--apply`.
 *
 * Credentials follow the migrations contract (`tools/migrations/src/admin.ts`):
 * service account only, `--project` REQUIRED and never inferred.
 */

/** Firestore caps a batch at 500 writes; leave headroom like the migrations do. */
const BATCH_SIZE = 400;

function log(message: string): void {
  // eslint-disable-next-line no-console
  console.log(message);
}

/** Newest `data/cmun-export-*.jsonl`, so the happy path takes no arguments. */
function newestDump(): string {
  const dir = resolve(process.cwd(), 'data');
  const candidates = readdirSync(dir)
    .filter((name) => name.startsWith('cmun-export-') && name.endsWith('.jsonl'))
    .sort();
  const newest = candidates[candidates.length - 1];
  if (!newest) {
    throw new Error(
      `Nenhum dump encontrado em ${dir}. Rode primeiro: ` +
        'pnpm --filter @delfrance/cmun-table dump --project <legacy-auth-project-id> ' +
        "(com FIREBASE_DATABASE_ID='(default)'), ou passe --in <arquivo>",
    );
  }
  return resolve(dir, newest);
}

export function parseJsonl(raw: string): CmunDumpRow[] {
  return raw
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line.length > 0)
    .map((line, index) => {
      try {
        return JSON.parse(line) as CmunDumpRow;
      } catch (err) {
        if (err instanceof SyntaxError) {
          throw new Error(`Linha ${index + 1} do dump não é JSON válido: ${err.message}`);
        }
        throw err;
      }
    });
}

async function main(): Promise<void> {
  const { input, allowForeignIds, rest } = extractImportArgs(process.argv.slice(2));
  const args = parseArgs(rest);
  const dumpPath = input ? resolve(process.cwd(), input) : newestDump();

  const rows = parseJsonl(readFileSync(dumpPath, 'utf8'));
  log(`[cmun-import] ${dumpPath} → ${rows.length} linha(s)`);

  // Same gatekeeper as before: a corrupt dump must fail loudly here, not become
  // wrong <cMun> values on signed NF-e later. Offline — before the target opens.
  const result = validateDump(rows);
  for (const warning of result.warnings) log(`[cmun-import] aviso: ${warning}`);
  log('');
  log('=== Relatório de buracos ===');
  log(formatGapReport(result.gaps));
  log('');
  log(
    `[cmun-import] project=${args.projectId} mode=${args.apply ? 'APPLY' : 'DRY-RUN'} — ` +
      `${result.ranges.length} faixas, ${result.codeCount} municípios`,
  );

  // Pre-flight, READ-ONLY, in both modes: is the target keyed the way the import
  // writes? One key walk (~11 pages on the declared CMUN(__name__ ASC) index),
  // projected to `cepInicial` so each page carries keys plus one integer.
  const db = migrationDb(args.projectId, args.serviceAccountPath);
  let noAlvo = 0;
  const estrangeiros: DocAlvo[] = [];
  for await (const docs of pagesByDocId(db.collection('CMUN').select('cepInicial'))) {
    noAlvo += docs.length;
    estrangeiros.push(
      ...idsEstrangeiros(docs.map((doc) => ({ id: doc.id, cepInicial: doc.get('cepInicial') }))),
    );
  }
  log(`[cmun-import] alvo: ${noAlvo} doc(s) em CMUN, ${estrangeiros.length} fora de cmunDocId`);
  if (estrangeiros.length > 0) {
    log(`[cmun-import] ${formatIdsEstrangeiros(estrangeiros)}`);
  }

  if (recusarApply(estrangeiros.length, { apply: args.apply, allowForeignIds })) {
    throw new IdsEstrangeirosError(args.projectId, estrangeiros);
  }

  if (!args.apply) {
    if (estrangeiros.length > 0 && !allowForeignIds) {
      log(`[cmun-import] ⚠️ --apply será recusado sem ${ALLOW_FOREIGN_IDS_FLAG}.`);
    }
    log('[cmun-import] DRY-RUN — nenhuma escrita. Reexecute com --apply para gravar.');
    return;
  }

  const now = Date.now();
  let written = 0;
  let batch = db.batch();
  let pending = 0;

  for (const range of result.ranges) {
    const data = docDaFaixa(range, now);

    // `set` (not `create`): the import is a seed that must be safely re-runnable
    // over an existing collection.
    batch.set(db.collection('CMUN').doc(cmunDocId(range.cepInicial)), data);
    pending += 1;

    if (pending >= BATCH_SIZE) {
      await batch.commit();
      written += pending;
      log(`[cmun-import] ${written}/${result.ranges.length}…`);
      batch = db.batch();
      pending = 0;
    }
  }

  if (pending > 0) {
    await batch.commit();
    written += pending;
  }

  log(`[cmun-import] pronto: ${written} faixa(s) gravada(s) em ${args.projectId}.`);
}

await main();
