import { FieldPath, type Query, type QueryDocumentSnapshot } from 'firebase-admin/firestore';
import {
  MigrationArgError,
  type MigrationContext,
  type MigrationSummary,
  isMainModule,
  runMigration,
} from '../runner';
import {
  CAMPO_NOME,
  CAMPOS_LIDOS,
  type ClassificacaoNome,
  classificarNome,
  contarPorTipo,
  linhasDoRelatorio,
  motivoDoBucket,
} from './predicate';

/**
 * AUDIT (read-only): the `integracao` documents whose `nome` is missing or
 * unusable, per `tipo`. #1957 step 2 gates the Loja Integrada channel on the
 * count of tipo-3 documents with NO `nome` field reading 0. Runbook:
 * `tools/migrations/integracao-nome-audit.README.md`.
 *
 *   pnpm --filter @delfrance/migrations audit:integracao-nome \
 *     --project <project-id> --report-only   # table + gate lines, no per-doc rows
 *   pnpm --filter @delfrance/migrations audit:integracao-nome \
 *     --project <project-id>                 # one JSONL skip row per doc that is not ok
 *
 * ## No `--apply`, by construction
 *
 * The legacy model makes `nome` a required string, so the expected count is 0.
 * If a conta does turn up without one, its real store name is something an
 * operator knows and a script does not, so the fix is a hand edit (the
 * runbook). The flag is refused rather than ignored, so nobody can assume it
 * wrote anything.
 *
 * ## One index: the document key
 *
 * The walk is `orderBy(documentId())` on the declared key index
 * `integracao (__name__ ASC)` (listed in `key-walks.json`). `integracao` holds
 * a few dozen documents, so the cost is a handful of reads, but the walk is
 * paged anyway, like its siblings. Filtering happens in memory; no other index
 * is needed.
 *
 * The walk is projected to `CAMPOS_LIDOS` (`tipo`, `nome`), so the legacy
 * `token_id` credential these documents may still carry is never read into
 * this process. A projected snapshot still carries its key, so the cursor
 * works, and it reports a field as absent exactly when the stored document
 * lacks it.
 *
 * ## ⛔ Agents never run this against any project (root `CLAUDE.md` rule 8).
 */

const PAGE_SIZE = 300;

/** Page a (projected) collection by document id: a stable cursor with bounded memory. */
async function* pagesByDocId(base: Query): AsyncGenerator<QueryDocumentSnapshot[]> {
  let cursor: QueryDocumentSnapshot | undefined;
  for (;;) {
    let q: Query = base.orderBy(FieldPath.documentId()).limit(PAGE_SIZE);
    if (cursor) q = q.startAfter(cursor);
    const snap = await q.get();
    if (snap.empty) return;
    yield snap.docs;
    if (snap.size < PAGE_SIZE) return;
    cursor = snap.docs[snap.docs.length - 1];
  }
}

function log(message: string): void {
  // eslint-disable-next-line no-console -- operator-facing run output
  console.log(message);
}

async function run(ctx: MigrationContext): Promise<MigrationSummary> {
  if (ctx.apply) {
    throw new MigrationArgError(
      'This is an AUDIT, not a migration: it has no --apply path. A conta without a usable ' +
        '`nome` is fixed by hand with the store’s real name (integracao-nome-audit.README.md).',
    );
  }

  const resultados: ClassificacaoNome[] = [];
  let docsScanned = 0;
  for await (const docs of pagesByDocId(ctx.db.collection('integracao').select(...CAMPOS_LIDOS))) {
    for (const doc of docs) {
      docsScanned += 1;
      const classificacao = classificarNome(doc.data());
      resultados.push(classificacao);
      if (ctx.reportOnly) continue;
      const motivo = motivoDoBucket(classificacao.bucket);
      if (motivo === null) continue;
      // Never the stored value: the row names the document, its tipo and the bucket.
      ctx.sink.skip(
        doc.ref.path,
        CAMPO_NOME,
        { tipo: classificacao.tipo, bucket: classificacao.bucket },
        motivo,
      );
    }
  }

  log(linhasDoRelatorio(contarPorTipo(resultados), docsScanned).join('\n'));
  return { docsScanned, docsChanged: 0 };
}

if (isMainModule(import.meta.url)) {
  await runMigration('integracao-nome-audit', run, process.argv.slice(2), { reportOnly: true });
}

export { run };
