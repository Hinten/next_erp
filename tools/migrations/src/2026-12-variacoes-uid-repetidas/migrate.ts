import {
  FieldPath,
  type CollectionReference,
  type Query,
  type QueryDocumentSnapshot,
} from 'firebase-admin/firestore';
import { Andamento, caminharEscrevendo, type Resultado } from '../caminhada';
import {
  escritasDe,
  isMainModule,
  type MigrationContext,
  type MigrationSummary,
  runMigration,
} from '../runner';
import {
  CAMPO,
  Censo,
  isNotFound,
  linhaDaRemovida,
  logRowsInInputOrder,
  MOTIVO_DOC,
  MOTIVO_EM_DOIS_GRUPOS,
  MOTIVO_REMOVIDA,
  PLAN_FIELDS,
  planejarVariacoes,
  type PlanoVariacoes,
  WRITE_VERDICT,
  type PendingWrite,
  type WriteVerdict,
} from './transform';

/**
 * Remove repeated variants from `produtos.variacoesUid[]`. Idempotent,
 * dry-run by default. Runbook: `tools/migrations/variacoes-uid-repetidas.README.md`.
 *
 *   pnpm --filter @delfrance/migrations migrate:variacoes-uid-repetidas \
 *     --project <id> --report-only     # counts, plus one row per produto to read
 *   pnpm --filter @delfrance/migrations migrate:variacoes-uid-repetidas \
 *     --project <id>                   # dry-run: every intended change and skip
 *   pnpm --filter @delfrance/migrations migrate:variacoes-uid-repetidas \
 *     --project <id> --apply [--escritas 96]
 *
 * ---- Reads: a key walk of `produtos` (`__name__ ASC`, `key-walks.json`),
 * PROJECTED to {@link PLAN_FIELDS}. Firestore cannot filter on "an array holds
 * a repeat", so every produto is read.
 *
 * ---- Writes: root `CLAUDE.md` rule 7 **tier 1**. The new array is DERIVED
 * from the read, so each write carries `lastUpdateTime` = the snapshot's
 * `updateTime`: a produto saved by someone else after the walk read it fails
 * the precondition instead of getting an older array back. That loser is a
 * `changed-since-read` skip, a deleted produto a `deleted` skip; neither aborts
 * the run, and a re-run picks them up. Only `variacoesUid` is written, never
 * `ultimaModificacao`, so `/produtos` keeps its order.
 *
 * ---- Log: see the runbook's "Reading `out/*.jsonl`".
 */

const PAGE_SIZE = 300;

/** Page by document id: a stable cursor with bounded memory. */
async function* pagesByDocId(
  coll: CollectionReference | Query,
): AsyncGenerator<QueryDocumentSnapshot[]> {
  let cursor: QueryDocumentSnapshot | undefined;
  for (;;) {
    let q: Query = coll.orderBy(FieldPath.documentId()).limit(PAGE_SIZE);
    if (cursor) q = q.startAfter(cursor);
    const snap = await q.get();
    if (snap.empty) return;
    yield snap.docs;
    if (snap.size < PAGE_SIZE) return;
    cursor = snap.docs[snap.docs.length - 1];
  }
}

function log(message: string): void {
  // eslint-disable-next-line no-console
  console.log(message);
}

const TAG = '[variacoes-uid-repetidas]';

/** The migration body. Exported for `migrate.test.ts`; the guard below keeps imports inert. */
export async function run(ctx: MigrationContext): Promise<MigrationSummary> {
  return ctx.reportOnly ? censo(ctx) : reescrever(ctx);
}

/**
 * The rows that describe the STORED value, whatever happens to a write. Logged
 * at plan time, on every run (dry, apply and report), so a person reads them
 * before `--apply`.
 */
function logarDoArmazenado(ctx: MigrationContext, path: string, plano: PlanoVariacoes): void {
  if (plano.motivo === MOTIVO_DOC.naoLista) {
    ctx.sink.skip(path, CAMPO, plano.de, plano.motivo);
  }
  if (plano.motivo === MOTIVO_DOC.repeticaoDivergente) {
    ctx.sink.skip(
      path,
      CAMPO,
      { de: plano.de, divergentes: plano.divergentes, removiveis: plano.removidas },
      plano.motivo,
    );
  }
  if (plano.emDoisGrupos.length > 0) {
    ctx.sink.skip(
      path,
      CAMPO,
      { de: plano.de, variantes: plano.emDoisGrupos },
      MOTIVO_EM_DOIS_GRUPOS,
    );
  }
}

/** `--report-only`: read, decide, count. No write, not even a planned one. */
async function censo(ctx: MigrationContext): Promise<MigrationSummary> {
  const censo = new Censo();
  for await (const docs of pagesByDocId(ctx.db.collection('produtos').select(...PLAN_FIELDS))) {
    for (const doc of docs) {
      const plano = planejarVariacoes(doc.data() as Record<string, unknown>);
      censo.somar(plano);
      logarDoArmazenado(ctx, doc.ref.path, plano);
      if (plano.acao === 'reescrever') {
        ctx.sink.skip(doc.ref.path, CAMPO, { de: plano.de, para: plano.para }, 'censo:removivel');
      }
    }
  }
  for (const linha of censo.linhas()) log(`${TAG} ${linha}`);
  return { docsScanned: censo.docs, docsChanged: 0 };
}

async function reescrever(ctx: MigrationContext): Promise<MigrationSummary> {
  const andamento = new Andamento({ rotulo: TAG.slice(1, -1) });
  const semMudanca = new Map<string, number>();

  type Pendente = PendingWrite & { doc: QueryDocumentSnapshot };

  // ⚠️ The projection IS the plan's input: `PLAN_FIELDS` sits next to
  // `planejarVariacoes`, and its test fails if the plan reads anything else.
  const planejar = (docs: QueryDocumentSnapshot[]) => {
    const pending: Pendente[] = [];
    for (const doc of docs) {
      andamento.lidos += 1;
      const plano = planejarVariacoes(doc.data() as Record<string, unknown>);
      logarDoArmazenado(ctx, doc.ref.path, plano);
      if (plano.acao === 'pular') {
        const k = plano.motivo ?? '';
        semMudanca.set(k, (semMudanca.get(k) ?? 0) + 1);
        continue;
      }
      pending.push({
        doc,
        path: doc.ref.path,
        de: plano.de,
        para: plano.para ?? [],
        removidas: plano.removidas,
      });
    }
    return {
      escritas: pending,
      emitir: (resultados: ReadonlyArray<Resultado<WriteVerdict>>) => {
        const porCaminho = new Map(pending.map((p) => [p.path, p]));
        for (const row of logRowsInInputOrder(pending, resultados)) {
          if (row.kind === 'change') {
            // A removed repeat is named only once its write LANDED: one row per
            // removed entry, carrying the whole before/after array, right
            // before the produto's `change` row.
            const w = porCaminho.get(row.path);
            if (w !== undefined) {
              for (const r of w.removidas) {
                ctx.sink.skip(
                  row.path,
                  `${CAMPO}[${r.indice}]`,
                  linhaDaRemovida(w, r),
                  MOTIVO_REMOVIDA,
                );
              }
            }
            ctx.sink.change(row.path, CAMPO, row.from, row.to);
            andamento.escritos += 1;
          } else {
            ctx.sink.skip(row.path, CAMPO, row.value, row.reason);
            andamento.conflitos += 1;
          }
        }
      },
    };
  };

  const escrever = (item: Pendente): Promise<WriteVerdict> =>
    ctx.writer.updateGuarded(item.doc.ref, { [CAMPO]: item.para }, item.doc.updateTime).then(
      (landed) => (landed ? WRITE_VERDICT.landed : WRITE_VERDICT.changedSinceRead),
      (err: unknown) => {
        // Rule 6: a numeric gRPC code check, everything else rethrown.
        if (isNotFound(err)) return WRITE_VERDICT.deleted;
        throw err;
      },
    );

  await caminharEscrevendo(
    pagesByDocId(ctx.db.collection('produtos').select(...PLAN_FIELDS)),
    planejar,
    escrever,
    { escritas: escritasDe(ctx), andamento, medirEscritas: ctx.apply },
  );

  const { lidos, escritos, conflitos } = andamento;
  const fmt = [...semMudanca.entries()].map(([k, n]) => `${k}=${n}`).join(' · ') || '(none)';
  log(
    `${TAG} ${escritos} rewritten, ${conflitos} changed or deleted since read (skipped, logged); ` +
      `no write: ${fmt}`,
  );
  return { docsScanned: lidos, docsChanged: escritos };
}

if (isMainModule(import.meta.url)) {
  runMigration('variacoes-uid-repetidas', run, process.argv.slice(2), {
    reportOnly: true,
    escritas: true,
  }).catch((err: unknown) => {
    console.error(err);
    process.exitCode = 1;
  });
}
