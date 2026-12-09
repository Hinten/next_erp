import {
  FieldPath,
  FieldValue,
  type Query,
  type QueryDocumentSnapshot,
} from 'firebase-admin/firestore';
import { Andamento, caminharEscrevendo, type Resultado } from '../caminhada';
import {
  escritasDe,
  isMainModule,
  type MigrationContext,
  type MigrationSummary,
  parseArgs,
  runMigration,
} from '../runner';
import { isNotFound } from '../2026-08-produto-ultima-modificacao/transform';
import {
  CAMPOS_POR_COLECAO,
  type ColecaoComEmbeddings,
  descreverValor,
  planejarRemocao,
  resolverColecoes,
  type ValorDescrito,
  WRITE_VERDICT,
  type WriteVerdict,
} from './transform';

/**
 * One-time sweep (#1559): delete the embedding vectors #1558 dropped from the
 * schemas: `nome_embedding` on every produto, and `nome_embedding` +
 * `telefone_embedding` on every cliente. The decision and the WHY live in
 * `transform.ts`. The runbook is `tools/migrations/drop-embeddings.README.md`.
 *
 *   pnpm --filter @delfrance/migrations migrate:drop-embeddings \
 *     --project <id>                       # dry-run: count + log what it would delete
 *   pnpm --filter @delfrance/migrations migrate:drop-embeddings \
 *     --project <id> --apply [--escritas 96]   # write
 *   pnpm --filter @delfrance/migrations migrate:drop-embeddings \
 *     --project <id> --target clientes     # one collection only
 *
 * Idempotent: a document the sweep already cleaned carries none of the keys,
 * so a re-run plans nothing for it. Run a dry-run after `--apply`. Every
 * summary line reading `0 documents carrying the key` is the convergence check.
 *
 * ---- Cost: one key-ordered walk per collection, riding the DECLARED key
 * indexes `produtos(__name__ ASC)` and `clientes(__name__ ASC)` (#1895, listed
 * in `key-walks.json`). Enterprise has no implicit key index, and without one
 * every page re-scans the collection. No query can ask "has this key", so the
 * test runs in code on each page. The walk is PROJECTED to the collection's
 * keys: a document without them comes back empty, and one with them brings
 * only the vectors, not its media, `precos` or integration maps.
 *
 * ---- Writes: root `CLAUDE.md` rule 7 **tier 0**, so there is deliberately NO
 * `lastUpdateTime` guard. The patch does not depend on what the read returned:
 * deleting a key is idempotent, and it commutes with any concurrent write that
 * does not set that key. A tier-1 guard would only make the sweep lose to
 * unrelated edits. The one writer that DOES set these keys is the legacy app,
 * and that is a timing question (the runbook's "When"), not a race a
 * precondition could win. A document deleted between the read and the write
 * fails NOT_FOUND. That is logged as a `deleted` skip, and the pass goes on.
 *
 * Each changed document gets its OWN `update`, never a shared 400-op
 * `WriteBatch`: one deleted document would fail the other 399 with it
 * (`2026-08-produto-ultima-modificacao` moved off batches for exactly that).
 *
 * ---- Speed: this runs inside the cutover freeze, so its wall-clock time is
 * downtime. The first version read a page, deleted its keys 16 at a time, and
 * only then read the next: on the production copy (2026-12, from a laptop)
 * 168,906 updates took 60 min 26 s — ≈47 writes/s, 16 in flight over a
 * ≈0.3 s round trip. The walk now goes through `caminharEscrevendo`
 * (`../caminhada.ts`): the next page is read while this one's writes run, and
 * ONE pool of `--escritas` writes (default 96) serves every page. Each page is
 * still logged in walk order once its writes settled, so the JSONL is the
 * per-page loop's, line for line. Only a delete that landed gets a `change`
 * row, and a fault is rethrown after every landed write is logged.
 *
 * ⚠️ Every produto write fires `onProdutoChanged` and `onProdutoMediaChanged`
 * when the functions are deployed. `PRODUTO_HISTORY_IGNORE_FIELDS` keeps
 * `nome_embedding` so that those writes record no history row, but each one is
 * still an invocation. Run it BEFORE the functions deploy (the runbook says
 * where). `clientes` has no trigger.
 */

const PAGE_SIZE = 300;

const TAG = '[drop-embeddings]';

function log(message: string): void {
  // eslint-disable-next-line no-console -- operator-facing run summary
  console.log(message);
}

/** Page one collection by document key, fetching only `campos`. */
async function* paginas(
  ctx: MigrationContext,
  colecao: ColecaoComEmbeddings,
  campos: readonly string[],
): AsyncGenerator<QueryDocumentSnapshot[]> {
  let cursor: QueryDocumentSnapshot | undefined;
  for (;;) {
    let q: Query = ctx.db
      .collection(colecao)
      .select(...campos)
      .orderBy(FieldPath.documentId())
      .limit(PAGE_SIZE);
    if (cursor) q = q.startAfter(cursor);
    const snap = await q.get();
    if (snap.empty) return;
    yield snap.docs;
    if (snap.size < PAGE_SIZE) return;
    cursor = snap.docs[snap.docs.length - 1];
  }
}

/** One document the walk decided to clean, with its removed values already described. */
interface Remocao {
  doc: QueryDocumentSnapshot;
  campos: Array<{ campo: string; de: ValorDescrito }>;
}

/**
 * Delete one document's keys. A dry-run issues no RPC and reports `landed`, as
 * `BatchWriter` does. A write that lands is counted on the shared writer, so
 * the runner's `done` and `aborted` lines report it.
 */
function remover(ctx: MigrationContext, r: Remocao): Promise<WriteVerdict> {
  if (!ctx.apply) return Promise.resolve(WRITE_VERDICT.landed);
  const patch = Object.fromEntries(r.campos.map(({ campo }) => [campo, FieldValue.delete()]));
  return r.doc.ref.update(patch).then(
    () => {
      ctx.writer.registrarCommitExterno(1);
      return WRITE_VERDICT.landed;
    },
    (err: unknown) => {
      // Rule 6: a numeric gRPC code check, everything else rethrown.
      if (isNotFound(err)) return WRITE_VERDICT.deleted;
      throw err;
    },
  );
}

/** Sweep one collection. */
async function varrer(
  ctx: MigrationContext,
  colecao: ColecaoComEmbeddings,
): Promise<MigrationSummary> {
  const campos = CAMPOS_POR_COLECAO[colecao];
  const comChave = new Map<string, number>(campos.map((c) => [c, 0]));
  // `lidos` / `escritos` are this collection's docsScanned / docsChanged;
  // `conflitos` counts the documents deleted between the read and the write.
  const andamento = new Andamento({ rotulo: `drop-embeddings ${colecao}` });

  // ⚠️ The projection IS the plan's input: `planejarRemocao` reads exactly
  // `campos`, and this selects exactly `campos`.
  const planejar = (docs: QueryDocumentSnapshot[]) => {
    const remocoes: Remocao[] = [];
    for (const doc of docs) {
      andamento.lidos += 1;
      const data = doc.data();
      const presentes = planejarRemocao(data, campos);
      if (presentes.length === 0) continue;
      for (const campo of presentes) comChave.set(campo, (comChave.get(campo) ?? 0) + 1);
      remocoes.push({
        doc,
        campos: presentes.map((campo) => ({ campo, de: descreverValor(data[campo]) })),
      });
    }
    return {
      escritas: remocoes,
      // Log in WALK order once every started write of the page has settled. A
      // write that failed or never started is not logged: the next run re-reads
      // it. `caminharEscrevendo` rethrows a fault only after this ran.
      emitir: (resultados: ReadonlyArray<Resultado<WriteVerdict>>) => {
        remocoes.forEach((r, i) => {
          const resultado = resultados[i];
          if (resultado === undefined || resultado.status === 'rejected') return;
          const path = r.doc.ref.path;
          if (resultado.value === WRITE_VERDICT.deleted) {
            andamento.conflitos += 1;
            for (const { campo, de } of r.campos) ctx.sink.skip(path, campo, de, resultado.value);
            return;
          }
          // `to: null` is the log's sentinel for "removed" (as in
          // `2026-08-ml-precos-ghost-keys`): a FieldValue does not serialize.
          for (const { campo, de } of r.campos) ctx.sink.change(path, campo, de, null);
          andamento.escritos += 1;
        });
      },
    };
  };

  await caminharEscrevendo(
    paginas(ctx, colecao, campos),
    planejar,
    (r: Remocao) => remover(ctx, r),
    { escritas: escritasDe(ctx), andamento, medirEscritas: ctx.apply },
  );

  const { lidos: docsScanned, escritos: docsChanged, conflitos: apagados } = andamento;
  log(
    [
      `${TAG} ${colecao}: ${docsScanned} document(s) read; ${docsChanged} ` +
        `${ctx.apply ? 'cleaned' : 'would be cleaned (dry-run)'}` +
        (apagados > 0 ? `; ${apagados} deleted between the read and the write (skipped)` : ''),
      ...campos.map((c) => `  ${colecao}.${c}: ${comChave.get(c) ?? 0} documents carrying the key`),
    ].join('\n'),
  );
  return { docsScanned, docsChanged };
}

/** Exported for `migrate.test.ts`; the entrypoint guard below keeps imports inert. */
export async function run(ctx: MigrationContext): Promise<MigrationSummary> {
  const colecoes = resolverColecoes(ctx.args.targets);
  log(`${TAG} collections: ${colecoes.join(', ')}`);

  let docsScanned = 0;
  let docsChanged = 0;
  for (const colecao of colecoes) {
    const parcial = await varrer(ctx, colecao);
    docsScanned += parcial.docsScanned;
    docsChanged += parcial.docsChanged;
  }
  return { docsScanned, docsChanged };
}

// ⚠️ `isMainModule`, never an `argv[1].endsWith('migrate.ts')` test (`runner.ts`).
if (isMainModule(import.meta.url)) {
  const argv = process.argv.slice(2);
  Promise.resolve()
    .then(() => {
      // Refuse an unknown `--target` BEFORE any credential is read or any out/
      // log is opened. `run` resolves it again, which is what its tests drive.
      resolverColecoes(parseArgs(argv).targets);
      return runMigration('drop-embeddings', run, argv, { escritas: true });
    })
    .catch((err: unknown) => {
      console.error(err);
      process.exitCode = 1;
    });
}
