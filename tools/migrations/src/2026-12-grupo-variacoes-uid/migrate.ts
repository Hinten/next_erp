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
  CENSO_FIELDS,
  type EntradaRemovida,
  isNotFound,
  logRowsInInputOrder,
  MOTIVO_DOC,
  MOTIVO_REMOVIDA,
  PLAN_FIELDS,
  planejarGrupos,
  WRITE_VERDICT,
  type PendingWrite,
  type WriteVerdict,
} from './transform';

/**
 * Rewrite every `produtos.grupoDeVariacoesUid[]` path entry to the bare group
 * id this app reads. Idempotent, dry-run by default.
 * Runbook: `tools/migrations/grupo-variacoes-uid.README.md`.
 *
 *   pnpm --filter @delfrance/migrations migrate:grupo-variacoes-uid \
 *     --project <id> --report-only     # census, this field and its two siblings
 *   pnpm --filter @delfrance/migrations migrate:grupo-variacoes-uid \
 *     --project <id>                   # dry-run: log every intended change and skip
 *   pnpm --filter @delfrance/migrations migrate:grupo-variacoes-uid \
 *     --project <id> --apply [--escritas 96]
 *
 * ---- Reads: a key walk of `produtos` (`__name__ ASC`, `key-walks.json`),
 * PROJECTED to {@link PLAN_FIELDS} on a dry-run/apply and to
 * {@link CENSO_FIELDS} on `--report-only`. Firestore cannot filter on "an
 * array entry contains a slash", so every produto is read.
 *
 * ---- Writes: root `CLAUDE.md` rule 7 **tier 1**. The new array is DERIVED
 * from the read, so each write carries `lastUpdateTime` = the snapshot's
 * `updateTime`: a produto saved by someone else after the walk read it fails
 * the precondition instead of getting an older array back. That loser is a
 * `changed-since-read` skip, a deleted produto a `deleted` skip; neither aborts
 * the run, and a re-run picks them up. Only `grupoDeVariacoesUid` is written —
 * never `ultimaModificacao`, so `/produtos` keeps its order.
 *
 * ---- Log: one `change` row per produto that landed (`from` = the stored
 * array, `to` = the written one), one `skip` row per ENTRY left as stored
 * (`field` = `grupoDeVariacoesUid[<i>]`, `reason` = its motive), one per
 * produto whose value is not an array (`nao-lista`), and — just before a landed
 * `change` — one `duplicata-removida` row per repeated id that write removed. On `--report-only` the
 * log holds instead one `skip` row per sibling value that is not canonical
 * (`reason` = `censo:<forma>`), for a human to read; the console prints counts.
 */

const PAGE_SIZE = 300;

/** Page by document id — a stable cursor with bounded memory. */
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

const TAG = '[grupo-variacoes-uid]';

/** The migration body. Exported for `migrate.test.ts`; the guard below keeps imports inert. */
export async function run(ctx: MigrationContext): Promise<MigrationSummary> {
  return ctx.reportOnly ? censo(ctx) : reescrever(ctx);
}

/** `--report-only`: read, classify, count. No write, not even a planned one. */
async function censo(ctx: MigrationContext): Promise<MigrationSummary> {
  const censo = new Censo();
  for await (const docs of pagesByDocId(ctx.db.collection('produtos').select(...CENSO_FIELDS))) {
    for (const doc of docs) {
      for (const a of censo.somar(doc.data() as Record<string, unknown>)) {
        ctx.sink.skip(doc.ref.path, a.campo, a.valor, `censo:${a.forma}`);
      }
    }
  }
  for (const linha of censo.linhas()) log(`${TAG} ${linha}`);
  return { docsScanned: censo.docs, docsChanged: 0 };
}

async function reescrever(ctx: MigrationContext): Promise<MigrationSummary> {
  const andamento = new Andamento({ rotulo: TAG.slice(1, -1) });
  const semMudanca = new Map<string, number>();
  let comRepeticao = 0;

  type Pendente = PendingWrite & {
    doc: QueryDocumentSnapshot;
    removidas: readonly EntradaRemovida[];
  };

  // ⚠️ The projection IS the plan's input: `PLAN_FIELDS` sits next to
  // `planejarGrupos`, and its test fails if the plan reads anything else.
  const planejar = (docs: QueryDocumentSnapshot[]) => {
    const pending: Pendente[] = [];
    for (const doc of docs) {
      andamento.lidos += 1;
      const plano = planejarGrupos(doc.data() as Record<string, unknown>);
      // Entry skips describe the STORED value, whatever happens to the write,
      // so they are logged at plan time — on every run, dry or not.
      for (const p of plano.pulas) {
        ctx.sink.skip(doc.ref.path, `${CAMPO}[${p.indice}]`, p.valor, p.motivo);
      }
      if (plano.acao === 'pular') {
        if (plano.motivo === MOTIVO_DOC.naoLista) {
          ctx.sink.skip(doc.ref.path, CAMPO, plano.de, plano.motivo);
        }
        const k = plano.motivo ?? '';
        semMudanca.set(k, (semMudanca.get(k) ?? 0) + 1);
        continue;
      }
      if (plano.removidas.length > 0) comRepeticao += 1;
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
            // A removed repeat is named only once its write LANDED — one row
            // per removed entry, with its stored index and value, right before
            // the produto's `change` row.
            for (const r of porCaminho.get(row.path)?.removidas ?? []) {
              ctx.sink.skip(row.path, `${CAMPO}[${r.indice}]`, r.valor, MOTIVO_REMOVIDA);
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
    `${TAG} ${escritos} rewritten, ${conflitos} changed or deleted since read (skipped, logged), ` +
      `${comRepeticao} planned writes remove a repeated id (logged); no write: ${fmt}`,
  );
  return { docsScanned: lidos, docsChanged: escritos };
}

if (isMainModule(import.meta.url)) {
  runMigration('grupo-variacoes-uid', run, process.argv.slice(2), {
    reportOnly: true,
    escritas: true,
  }).catch((err: unknown) => {
    console.error(err);
    process.exitCode = 1;
  });
}
