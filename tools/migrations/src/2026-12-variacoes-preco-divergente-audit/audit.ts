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
  compararFamilias,
  lerProduto,
  linhasDoRelatorio,
  type ProdutoLido,
} from './predicate';

/**
 * AUDIT (read-only): variations whose `precos` differ from their parent's while
 * the parent propagates, and variations whose parent does not exist. Runbook,
 * read cost and repair: `tools/migrations/variacoes-preco-divergente.README.md`.
 *
 *   pnpm --filter @delfrance/migrations audit:variacoes-preco-divergente \
 *     --project <project-id> --report-only   # counts only
 *   pnpm --filter @delfrance/migrations audit:variacoes-preco-divergente \
 *     --project <project-id>                 # one JSONL row per parent
 *
 * No `--apply`: a different price can be an old deliberate one, so a person decides.
 *
 * One walk of `produtos` on the declared key index (`key-walks.json`). Every
 * produto is kept in memory, reduced to `CAMPOS_LIDOS`: looking the variations
 * up per parent would read the same documents again.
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
      'This is an AUDIT, not a migration: it has no --apply path. Repair each produto on the ' +
        'products screen (variacoes-preco-divergente.README.md).',
    );
  }
  const produtos: ProdutoLido[] = [];
  for await (const docs of pagesByDocId(ctx.db.collection('produtos').select(...CAMPOS_LIDOS))) {
    for (const doc of docs) produtos.push(lerProduto(doc.id, doc.data()));
  }
  const resultado = compararFamilias(produtos);
  if (!ctx.reportOnly) {
    for (const { pai, totalDeVariacoes, listas, variacoes } of resultado.divergentes) {
      ctx.sink.skip(
        `produtos/${pai.id}`,
        'precos',
        {
          sku: pai.sku,
          totalDeVariacoes,
          variacoesDivergentes: variacoes.length,
          listas,
          variacoes,
        },
        'preco-diferente-do-pai',
      );
    }
    for (const { id, sku, paiId } of resultado.orfas) {
      ctx.sink.skip(`produtos/${id}`, 'paiId', { sku, paiId }, 'pai-inexistente');
    }
  }
  log(linhasDoRelatorio(resultado, produtos.length).join('\n'));
  return { docsScanned: produtos.length, docsChanged: 0 };
}

if (isMainModule(import.meta.url)) {
  await runMigration('variacoes-preco-divergente-audit', run, process.argv.slice(2), {
    reportOnly: true,
  });
}

export { run };
