import { FieldPath, type Query, type QueryDocumentSnapshot } from 'firebase-admin/firestore';
import {
  MigrationArgError,
  type MigrationContext,
  type MigrationSummary,
  isMainModule,
  runMigration,
} from '../runner';
import {
  CAMPOS_LIDOS,
  familiasComProblema,
  lerMembro,
  linhasDoRelatorio,
  type MembroLido,
} from './predicate';

/**
 * AUDIT (read-only): kits with a variation that has no components, or whose
 * «É kit» flag is off. Runbook: `tools/migrations/kit-variacoes-sem-componentes.README.md`.
 *
 *   pnpm --filter @delfrance/migrations audit:kit-variacoes-sem-componentes \
 *     --project <project-id> --report-only   # counts only
 *   pnpm --filter @delfrance/migrations audit:kit-variacoes-sem-componentes \
 *     --project <project-id>                 # one JSONL row per family to fix
 *
 * No `--apply`: which components a variation holds is the operator's decision.
 *
 * One walk of `produtos` on the declared key index (`key-walks.json`). Kit
 * families are most of the collection, so asking for the kits and then for the
 * children of each one would read more, not less. Only the kit roots and the
 * variations are kept in memory, projected to `CAMPOS_LIDOS`.
 *
 * ⛔ Agents never run this against production (root `CLAUDE.md` rule 8).
 */

const PAGE_SIZE = 500;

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
      'This is an AUDIT, not a migration: it has no --apply path. Fix each kit on the ' +
        'products screen (kit-variacoes-sem-componentes.README.md).',
    );
  }
  const membros: MembroLido[] = [];
  let docsScanned = 0;
  for await (const docs of pagesByDocId(ctx.db.collection('produtos').select(...CAMPOS_LIDOS))) {
    for (const doc of docs) {
      docsScanned += 1;
      const membro = lerMembro(doc.id, doc.data());
      if (membro.ehKit || membro.paiId !== null) membros.push(membro);
    }
  }
  const achados = familiasComProblema(membros);
  if (!ctx.reportOnly) {
    for (const { pai, totalDeVariacoes, ...problemas } of achados) {
      ctx.sink.skip(
        `produtos/${pai.id}`,
        'componentesKit',
        { sku: pai.sku, nome: pai.nome, totalDeVariacoes, ...problemas },
        problemas.semComponentes.length > 0 ? 'variacao-sem-componentes' : 'variacao-sem-marca',
      );
    }
  }
  log(linhasDoRelatorio(achados, docsScanned).join('\n'));
  return { docsScanned, docsChanged: 0 };
}

if (isMainModule(import.meta.url)) {
  await runMigration('kit-variacoes-sem-componentes-audit', run, process.argv.slice(2), {
    reportOnly: true,
  });
}

export { run };
