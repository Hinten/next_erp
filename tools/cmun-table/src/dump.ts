import { createWriteStream, mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { migrationDb, parseArgs } from '@delfrance/migrations';
import { type CmunDumpLinha, linhaDoDump, proximoPasso } from './dumpLine';
import { pagesByDocId } from './pages';
import { CmunDumpError } from './validate';

/**
 * Export the legacy `CMUN` collection to JSONL.
 *
 * READ-ONLY. This is the human step of #785: the legacy `TabelaoCmun` CEP-range
 * table exists ONLY in the legacy AUTH project's Firestore — the Flutter
 * `[DEFAULT]` app, NOT the tenant project ADR 0013 exports. There is no CSV,
 * JSON or seed file anywhere in `.old/`, and the legacy seeder
 * (`.old/lib/clientes/etc.dart`) read a CSV that was never committed. Lose this
 * collection and the dataset is gone, so the dump file is kept (README).
 *
 *   FIREBASE_DATABASE_ID='(default)' \
 *     pnpm --filter @delfrance/cmun-table dump --project <legacy-auth-project-id>
 *
 * The variable is needed because that project is Firestore Standard, whose
 * database is `(default)`, while `migrationDb` defaults to `default`.
 *
 * Credentials follow the migrations contract (`tools/migrations/src/admin.ts`):
 * service account only, `--project` is REQUIRED and never inferred, and the
 * service account's own project must match it.
 *
 * Output is sorted by `cepInicial` so a future re-export diffs line-wise
 * against the committed dump instead of as one opaque blob.
 *
 * Both shapes of the state column are read (`uf` on legacy rows, `estado` on
 * every row this repo writes) — the mapping and its refusal rule live in
 * `src/dumpLine.ts`. The file is written only when every line is faithful.
 */

const OUT_FLAG = '--out';

/**
 * `parseArgs` (shared with the migrations) rejects unknown flags, so pull
 * `--out` out of `argv` before handing the rest over.
 */
function extractOut(argv: readonly string[]): { out: string | null; rest: string[] } {
  const rest: string[] = [];
  let out: string | null = null;

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]!;
    if (arg === OUT_FLAG) {
      const value = argv[i + 1];
      if (value === undefined || value.startsWith('--')) {
        throw new Error(`${OUT_FLAG} requires a value.`);
      }
      out = value;
      i += 1;
    } else if (arg.startsWith(`${OUT_FLAG}=`)) {
      out = arg.slice(OUT_FLAG.length + 1);
    } else {
      rest.push(arg);
    }
  }
  return { out, rest };
}

function log(message: string): void {
  // eslint-disable-next-line no-console
  console.log(message);
}

async function main(): Promise<void> {
  const { out, rest } = extractOut(process.argv.slice(2));
  const args = parseArgs(rest.filter((arg) => arg !== '--apply'));

  const stamp = new Date().toISOString().slice(0, 10);
  const outPath = resolve(process.cwd(), out ?? `data/cmun-export-${stamp}.jsonl`);
  mkdirSync(dirname(outPath), { recursive: true });

  const db = migrationDb(args.projectId, args.serviceAccountPath);
  log(`[cmun-dump] project=${args.projectId} → ${outPath}`);

  // The legacy collection is literally uppercase `CMUN`
  // (`.old/packages/clientes/lib/src/models.dart:20`), unlike every other
  // collection in the database. The key walk and its index: `src/pages.ts`.
  const rows: CmunDumpLinha[] = [];
  const problemas: string[] = [];
  for await (const docs of pagesByDocId(db.collection('CMUN'))) {
    for (const doc of docs) {
      const { linha, problema } = linhaDoDump(doc.id, doc.data());
      rows.push(linha);
      if (problema !== null) problemas.push(problema);
    }
    log(`[cmun-dump] ${rows.length} linha(s)…`);
  }

  if (rows.length === 0) {
    throw new Error(
      `A coleção CMUN do projeto "${args.projectId}" está vazia. ` +
        'Confirme o projeto — este dump é a única cópia do dataset.',
    );
  }

  // Refuse BEFORE writing: a file missing a row's state would look like a good
  // backup and fail only at import time (`uf desconhecida`), possibly long after
  // the source changed.
  if (problemas.length > 0) throw new CmunDumpError(problemas);

  rows.sort((a, b) => {
    const ai = typeof a.cepInicial === 'number' ? a.cepInicial : Number.MAX_SAFE_INTEGER;
    const bi = typeof b.cepInicial === 'number' ? b.cepInicial : Number.MAX_SAFE_INTEGER;
    return ai - bi || a.docId.localeCompare(b.docId);
  });

  const stream = createWriteStream(outPath, { flags: 'w' });
  for (const row of rows) stream.write(`${JSON.stringify(row)}\n`);
  await new Promise<void>((done) => stream.end(done));

  log(`[cmun-dump] pronto: ${rows.length} linha(s) em ${outPath}`);
  log(`[cmun-dump] próximo passo: ${proximoPasso(outPath, out !== null)}`);
}

await main();
