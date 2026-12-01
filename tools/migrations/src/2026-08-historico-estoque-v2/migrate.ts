import {
  FieldPath,
  type Firestore,
  type Query,
  type QueryDocumentSnapshot,
  type QuerySnapshot,
} from 'firebase-admin/firestore';
import {
  isMainModule,
  type MigrationContext,
  type MigrationSummary,
  runMigration,
} from '../runner';
import {
  CAMPOS_DO_ESTOQUE_PAI,
  type EstoquePai,
  estoquePaiAConsultar,
  type HistoricoV2Verdict,
  planHistoricoV2,
} from './transform';

/**
 * Reshape `historicoEstoque` v1 → v2 so the stock ledger can be SUMMED
 * (ADR 0014, #695). See `transform.ts` for the field mapping and, above all,
 * for why a balanço's delta is sometimes left UNKNOWN instead of guessed.
 *
 *   pnpm --filter @delfrance/migrations migrate:historico-estoque-v2 \
 *     --project <project-id> --report-only  # pre-flight: counts the stored shapes
 *   pnpm --filter @delfrance/migrations migrate:historico-estoque-v2 \
 *     --project <project-id>            # dry-run: logs every row it would touch
 *   pnpm --filter @delfrance/migrations migrate:historico-estoque-v2 \
 *     --project <project-id> --apply    # write
 *
 * Run `--report-only` FIRST: a dry-run enumerates what the transform already
 * knows how to handle, which is precisely why it cannot describe the corpus.
 *
 * ---- ⚠️ WHEN. The authoritative `--apply` runs inside the cutover window (root
 * `CLAUDE.md` rule 8 / ADR 0013), not before. The legacy app keeps writing v1
 * rows into the source project until the window switches it off, so an earlier
 * run is superseded by every legacy write that lands after it. Running early is
 * not harmful (the pass is idempotent), it is simply not finished.
 *
 * ⚠️ Only the `--apply` belongs in the window. `--report-only` and the dry-run
 * are full walks too, and every minute of the window is downtime: run them
 * against the REHEARSAL import before the window and keep their output as the
 * baseline. In the window: one `--apply`, then optionally one `--report-only`
 * as the zero-write idempotence check (`migrado` must read 0). See the README's
 * "Verifying a run".
 *
 * ---- Cost, honestly: this walks EVERY `historicoEstoque` row in the database
 * via a collection-group scan, and Firestore Enterprise bills DATA SCANNED. The
 * walk is paged by document key, riding the DECLARED collection-group key index
 * `historicoEstoque(__name__ ASC)` (#1895, listed in `key-walks.json`) —
 * Enterprise has no implicit key index, and without it every page re-scans the
 * whole group (staging, #1895: an unindexed collection-group walk table-scanned
 * all 6,342 `enderecos` docs on every page of 300). That key index is the only
 * one it needs; every decision is made in code on the fetched page.
 * There is no cheaper shape: the rows to convert are exactly "all of them", so
 * no predicate could narrow it, and a `where movimento == null` filter would
 * need an index over a field that does not exist yet on any row.
 *
 * The one other read is a POINT read: a row under a legacy AUTO-id estoque
 * takes its keys from that parent estoque (`transform.ts`), fetched with one
 * masked `getAll` per page for the distinct parents not read yet — index-free,
 * and none at all on a page whose estoques are all canonical. The walk is
 * key-ordered, so one estoque's rows are contiguous: few parents per page.
 *
 * ---- Time: the next page's read is PREFETCHED while the current page is
 * processed, so a page read overlaps the previous page's batch commit instead
 * of queueing behind it. Wall time ≈ max(read chain, commit chain), not their
 * sum. Writes are unchanged — the shared `BatchWriter`, 400 per batch.
 *
 * ---- Idempotent: a row already carrying a numeric `movimento` is skipped, so a
 * re-run after an interrupted pass converts only what is left. The rows with an
 * UNKNOWN movimento are the exception — they never gain the field, so each pass
 * re-writes them with the same values. Deliberate: it keeps the count in front
 * of the operator, and re-writing identical values costs one write each.
 *
 * ---- Rule 7: tier 0, unchanged. The patch is derived from the row's own
 * immutable v1 fields, its path and its parent estoque's keys; no trigger
 * listens on `historicoEstoque`, and in the window the legacy writer and the
 * apps are off, so this pass is the sole writer of these fields.
 */

export const PAGE_SIZE = 300;

/** A page read, SETTLED: a prefetch must never surface as an unhandled rejection. */
type Leitura = { snap: QuerySnapshot } | { falha: unknown };

function lerPagina(db: Firestore, cursor: QueryDocumentSnapshot | undefined): Promise<Leitura> {
  let q: Query = db
    .collectionGroup('historicoEstoque')
    .orderBy(FieldPath.documentId())
    .limit(PAGE_SIZE);
  if (cursor) q = q.startAfter(cursor);
  // Recorded, never swallowed: the failure is rethrown at the `await` that
  // consumes it. Settling here is what keeps a prefetch still in flight when
  // the CONSUMER throws (a failed commit) from crashing the process as an
  // unhandled rejection before the runner's `finally` writes its ABORTED record.
  return q.get().then(
    (snap): Leitura => ({ snap }),
    (falha: unknown): Leitura => ({ falha }),
  );
}

/**
 * Page the `historicoEstoque` COLLECTION GROUP by document key. Unlike a
 * single-collection walk this crosses every produto × estoque, which is the
 * point: the rows live three levels deep and there is no other way to reach
 * them all without enumerating parents.
 *
 * Page k+1's read is issued BEFORE page k is yielded, so it runs while the
 * caller processes (and commits) page k. Depth 1: at most one read in flight
 * ahead of the consumer. The cursor is page k's last key, which the caller's
 * writes never move, so the prefetch reads exactly what a sequential walk would.
 */
export async function* pagesByDocId(db: Firestore): AsyncGenerator<QueryDocumentSnapshot[]> {
  let proxima = lerPagina(db, undefined);
  for (;;) {
    const leitura = await proxima;
    if ('falha' in leitura) throw leitura.falha;
    const { snap } = leitura;
    if (snap.empty) return;
    const ultima = snap.size < PAGE_SIZE;
    if (!ultima) proxima = lerPagina(db, snap.docs[snap.docs.length - 1]);
    yield snap.docs;
    if (ultima) return;
  }
}

/**
 * Point-read the parent estoques this page's rows need ({@link estoquePaiAConsultar})
 * that the run has not read yet — ONE masked `getAll`, none when the page needs
 * nothing. Fills `cache` (run-scoped, keyed by estoque path): the walk is
 * key-ordered, so an estoque's rows are contiguous and a parent is read once.
 * The entries are two masked fields each, so even tens of thousands of auto-id
 * estoques stay a few MB.
 */
async function carregarEstoquesPai(
  db: Firestore,
  alvos: ReadonlyArray<string | null>,
  cache: Map<string, EstoquePai>,
): Promise<void> {
  const faltando = new Set<string>();
  for (const alvo of alvos) {
    if (alvo != null && !cache.has(alvo)) faltando.add(alvo);
  }
  if (faltando.size === 0) return;
  const snaps = await db.getAll(...[...faltando].map((c) => db.doc(c)), {
    fieldMask: [...CAMPOS_DO_ESTOQUE_PAI],
  });
  for (const snap of snaps) {
    cache.set(snap.ref.path, snap.exists ? { existe: true, data: snap.data() } : { existe: false });
  }
}

interface Linha {
  doc: QueryDocumentSnapshot;
  data: unknown;
  verdict: HistoricoV2Verdict;
}

/** Every page of the walk, classified — its parent estoques read first. */
async function* linhasClassificadas(ctx: MigrationContext): AsyncGenerator<Linha[]> {
  const cache = new Map<string, EstoquePai>();
  for await (const docs of pagesByDocId(ctx.db)) {
    const lidas = docs.map((doc) => {
      const data: unknown = doc.data();
      return { doc, data, alvo: estoquePaiAConsultar(data, doc.ref.path) };
    });
    await carregarEstoquesPai(
      ctx.db,
      lidas.map((l) => l.alvo),
      cache,
    );
    yield lidas.map(({ doc, data, alvo }) => {
      const pai = alvo == null ? undefined : cache.get(alvo);
      return { doc, data, verdict: planHistoricoV2(data, doc.ref.path, pai) };
    });
  }
}

/**
 * `--report-only`: classify the whole corpus and print counts, writing nothing
 * and logging no per-field rows. This answers the question a dry-run cannot —
 * *what shapes are actually stored?* — and specifically the two numbers worth
 * knowing before committing to a run: **how many balanços will end up with no
 * recoverable delta** (those make the ML sweep re-send rather than skip until
 * they age out of every window), and **how many rows get no join keys at all**
 * (`sem-chaves`: under a deleted or unreadable parent estoque).
 *
 * Same scan, same cost as a dry-run (see the cost note above) — it just tallies
 * instead of enumerating.
 */
async function runReport(ctx: MigrationContext): Promise<MigrationSummary> {
  const veredito = new Map<string, number>();
  const motivosDelta = new Map<string, number>();
  const motivosChaves = new Map<string, number>();
  const conta = (m: Map<string, number>, k: string): void => void m.set(k, (m.get(k) ?? 0) + 1);
  let docsScanned = 0;

  for await (const linhas of linhasClassificadas(ctx)) {
    for (const { verdict: v } of linhas) {
      docsScanned += 1;
      conta(veredito, v.kind);
      if (v.kind === 'movimento-desconhecido') conta(motivosDelta, v.motivo);
      if (v.kind === 'sem-chaves') conta(motivosChaves, v.motivo);
    }
  }

  const saida = [
    `[historico-estoque-v2] REPORT — ${docsScanned} linha(s) de historicoEstoque`,
    ...[...veredito.entries()]
      .sort((a, b) => b[1] - a[1])
      .map(([k, n]) => `  ${k.padEnd(24)} ${String(n).padStart(8)}`),
  ];
  const secao = (titulo: string, m: Map<string, number>): void => {
    if (m.size === 0) return;
    saida.push(`  motivos de "${titulo}":`);
    for (const [motivo, n] of [...m.entries()].sort((a, b) => b[1] - a[1])) {
      saida.push(`    ${String(n).padStart(8)}  ${motivo}`);
    }
  };
  secao('movimento-desconhecido', motivosDelta);
  secao('sem-chaves', motivosChaves);
  // eslint-disable-next-line no-console -- the report IS the deliverable
  console.log(saida.join('\n'));

  return { docsScanned, docsChanged: 0 };
}

export async function run(ctx: MigrationContext): Promise<MigrationSummary> {
  if (ctx.reportOnly) return runReport(ctx);

  let docsScanned = 0;
  let docsChanged = 0;
  let semDelta = 0;
  let semChaves = 0;

  for await (const linhas of linhasClassificadas(ctx)) {
    for (const { doc, data, verdict } of linhas) {
      docsScanned += 1;

      if (verdict.kind === 'ja-migrado') continue;
      if (verdict.kind === 'sem-dados') {
        ctx.sink.skip(doc.ref.path, 'movimento', null, 'linha sem shape reconhecível');
        continue;
      }
      if (verdict.kind === 'sem-chaves') {
        semChaves += 1;
        ctx.sink.skip(doc.ref.path, 'depositoOuterRef', null, verdict.motivo);
        continue;
      }

      for (const [campo, valor] of Object.entries(verdict.patch)) {
        ctx.sink.change(doc.ref.path, campo, null, valor);
      }
      if (verdict.kind === 'movimento-desconhecido') {
        semDelta += 1;
        // Loud in the JSONL as well as in the change log: `movimento` is left
        // ABSENT on these rows, which is how the sweep's fail-open counter sees
        // them — it SENDS rather than skips. Correct, but the operator should
        // know how many there are (`--report-only` counts them up front).
        ctx.sink.skip(
          doc.ref.path,
          'movimento',
          (data as Record<string, unknown>).quantidade,
          verdict.motivo,
        );
      }
      await ctx.writer.update(doc.ref, verdict.patch);
      docsChanged += 1;
    }
  }

  if (semDelta > 0) {
    // eslint-disable-next-line no-console -- operator-facing run summary
    console.log(
      `[historico-estoque-v2] ${semDelta} linha(s) sem delta recuperável — gravadas SEM o campo ` +
        `movimento (fail-open: o sweep envia em vez de pular). Procure "sem" no JSONL, ou rode ` +
        `--report-only para o resumo por motivo.`,
    );
  }
  if (semChaves > 0) {
    // eslint-disable-next-line no-console -- operator-facing run summary
    console.log(
      `[historico-estoque-v2] ${semChaves} linha(s) SEM chaves (estoque pai ausente, ilegível ou divergente, ou path fora de produtos) — ` +
        `NÃO gravadas: ficam fora do agregado do sweep. Procure as linhas skip de "depositoOuterRef" no JSONL, ou rode ` +
        `--report-only para o resumo por motivo.`,
    );
  }

  return { docsScanned, docsChanged };
}

if (isMainModule(import.meta.url)) {
  runMigration('historico-estoque-v2', run, process.argv.slice(2), { reportOnly: true }).catch(
    (err: unknown) => {
      console.error(err);
      process.exitCode = 1;
    },
  );
}
