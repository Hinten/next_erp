import { FieldPath, type Query, type QueryDocumentSnapshot } from 'firebase-admin/firestore';
import {
  isMainModule,
  type MigrationContext,
  type MigrationSummary,
  runMigration,
} from '../runner';
import { CAMPOS_LIDOS, FAIXA_BARE, planDepositoOuterRef } from './transform';

/**
 * Normalize every stored `depositoOuterRef` to the canonical
 * `documents/depositos/<id>` form. See `transform.ts` for the encodings and for
 * why an unrecognized ref is reported rather than rewritten.
 *
 *   pnpm --filter @delfrance/migrations migrate:deposito-outer-ref \
 *     --project <project-id> --report-only  # pre-flight: counts the stored forms
 *   pnpm --filter @delfrance/migrations migrate:deposito-outer-ref \
 *     --project <project-id>            # dry-run: logs every doc it would touch
 *   pnpm --filter @delfrance/migrations migrate:deposito-outer-ref \
 *     --project <project-id> --apply    # write
 *
 * Run `--report-only` FIRST. A dry-run enumerates documents; the number that
 * decides whether this is worth a window slot is *how many docs are actually in
 * the bare form*, per collection — and whether any `desconhecido` exists, since
 * those need a human before anything is written. ⚠️ Only `--report-only` can
 * answer the second question for `estoques`: the dry-run / `--apply` pass reads
 * the bare-prefix RANGE alone (below), so it never sees most `desconhecido`.
 *
 * ---- ⚠️ WHEN. Inside the cutover window (root `CLAUDE.md` rule 8 / ADR 0013).
 * The legacy app keeps writing the source project until the window switches it
 * off, so an earlier run is superseded by every legacy write that lands after
 * it. Running early is not harmful — the pass is idempotent — it is simply not
 * finished. Its order against the historicoEstoque v1 → v2 pass (#933) no
 * longer matters: this pass does not touch `historicoEstoque`, and the v2 pass
 * reads an estoque's `depositoOuterRef` in either form.
 *
 * ---- ⚠️ This normalizes DATA ONLY. Nothing in the read path is narrowed by it:
 * the sweep's two-form disjunction and its accumulate-don't-overwrite aggregate
 * stay exactly as they are, because the migrated corpus carries both
 * encodings. Tightening readers to a single encoding is a separate,
 * post-cutover question (#836).
 *
 * ---- ⚠️ `historicoEstoque` is NOT walked. No row of it can hold anything but
 * the canonical form or nothing (`transform.ts` header has the three reasons,
 * and `faixa.test.ts` makes the v2 one executable), so a walk of the whole
 * stock ledger — three times over inside the freeze window — could change no
 * document and surface no decision.
 *
 * ---- Cost, honestly. Firestore Enterprise bills DATA SCANNED, and creates no
 * index on its own (root rule 1).
 *  - `--report-only`: one collection-GROUP walk of `estoques` plus one root walk
 *    of `integracao`, paged by document key on the DECLARED key indexes
 *    `estoques(__name__ ASC)` COLLECTION_GROUP and `integracao(__name__ ASC)`
 *    COLLECTION (#1895, listed in `key-walks.json`). Without one every page
 *    re-scans the whole collection (staging, #1895: an unindexed
 *    collection-group walk table-scanned all 6,342 `enderecos` docs on EVERY
 *    page of 300). A full walk is unavoidable HERE: `desconhecido` is anything
 *    that is NOT one of two prefixes, and Firestore has no "not prefix"
 *    predicate.
 *  - dry-run / `--apply`: the only verdict that WRITES is `normalizado`, and
 *    every such value starts with `depositos/` — a contiguous range
 *    ({@link FAIXA_BARE}). So `estoques` is paged by that range on the declared,
 *    PERMANENT composite `estoques (depositoOuterRef ASC, __name__ ASC)`
 *    COLLECTION_GROUP (its reader is `apps/functions` `aplicarBalanco.ts`;
 *    `migrate.test.ts` pins the pairing), reading only the B docs in bare form
 *    rather than all N. A rewritten row moves to `documents/…`, after the range,
 *    so the cursor never revisits it; a re-run reads ~0. `integracao` (a handful
 *    of conta docs, and no COLLECTION-scope index on the field) keeps its key
 *    walk.
 *  - Every walk projects {@link CAMPOS_LIDOS} — the one field the decision reads
 *    — so a page carries keys and one short string per doc, not whole documents.
 */

export const PAGE_SIZE = 300;

/**
 * How the dry-run / `--apply` pass reads a target. `--report-only` always walks
 * everything by key, whatever this says.
 *  - `faixa-bare`: only the {@link FAIXA_BARE} range, on the composite index.
 *  - `tudo`: the whole collection by key.
 */
type LeituraDoApply = 'faixa-bare' | 'tudo';

/** The collections walked, in scan order. `historicoEstoque` is deliberately absent. */
export const ALVOS = [
  { nome: 'estoques', escopo: 'grupo', noApply: 'faixa-bare' },
  { nome: 'integracao', escopo: 'raiz', noApply: 'tudo' },
] as const satisfies ReadonlyArray<{
  nome: string;
  escopo: 'grupo' | 'raiz';
  noApply: LeituraDoApply;
}>;

type Alvo = (typeof ALVOS)[number];

/**
 * The first page of one target. `estoques` needs a collection GROUP query (its
 * docs live under every produto); `integracao` is a root collection.
 */
function primeiraPagina(ctx: MigrationContext, alvo: Alvo, leitura: LeituraDoApply): Query {
  const raiz =
    alvo.escopo === 'grupo' ? ctx.db.collectionGroup(alvo.nome) : ctx.db.collection(alvo.nome);
  const base = raiz.select(...CAMPOS_LIDOS);
  if (leitura === 'faixa-bare') {
    // Range + the key as tiebreak: exactly the composite's (depositoOuterRef
    // ASC, __name__ ASC) order, so the index serves both filter and paging.
    return base
      .where('depositoOuterRef', '>=', FAIXA_BARE.de)
      .where('depositoOuterRef', '<', FAIXA_BARE.ate)
      .orderBy('depositoOuterRef')
      .orderBy(FieldPath.documentId())
      .limit(PAGE_SIZE);
  }
  return base.orderBy(FieldPath.documentId()).limit(PAGE_SIZE);
}

/**
 * Page one target. The cursor is the last SNAPSHOT, so a range page resumes
 * after the `(depositoOuterRef, key)` it READ — whether or not the batch that
 * rewrote that row has flushed in between.
 */
async function* paginas(
  ctx: MigrationContext,
  alvo: Alvo,
  leitura: LeituraDoApply,
): AsyncGenerator<QueryDocumentSnapshot[]> {
  const base = primeiraPagina(ctx, alvo, leitura);
  let cursor: QueryDocumentSnapshot | undefined;
  for (;;) {
    const q: Query = cursor ? base.startAfter(cursor) : base;
    const snap = await q.get();
    if (snap.empty) return;
    yield snap.docs;
    if (snap.size < PAGE_SIZE) return;
    cursor = snap.docs[snap.docs.length - 1];
  }
}

/**
 * `--report-only`: classify everything and print counts per collection, writing
 * nothing and logging no per-field rows. This answers what a dry-run cannot —
 * *which encodings are actually stored, and where* — and surfaces any
 * `desconhecido` up front, which is the one verdict that needs a decision before
 * an `--apply` run rather than after it.
 */
async function runReport(ctx: MigrationContext): Promise<MigrationSummary> {
  const linhas = ['[deposito-outer-ref] REPORT'];
  let docsScanned = 0;

  for (const alvo of ALVOS) {
    const veredito = new Map<string, number>();
    const motivos = new Map<string, number>();
    const conta = (m: Map<string, number>, k: string): void => void m.set(k, (m.get(k) ?? 0) + 1);
    let doAlvo = 0;

    for await (const docs of paginas(ctx, alvo, 'tudo')) {
      for (const doc of docs) {
        doAlvo += 1;
        docsScanned += 1;
        const v = planDepositoOuterRef(doc.data().depositoOuterRef);
        conta(veredito, v.kind);
        if (v.kind === 'desconhecido') conta(motivos, v.motivo);
      }
    }

    linhas.push(`  ${alvo.nome} (${alvo.escopo}) — ${doAlvo} documento(s)`);
    for (const [k, n] of [...veredito.entries()].sort((a, b) => b[1] - a[1])) {
      linhas.push(`    ${k.padEnd(16)} ${String(n).padStart(8)}`);
    }
    for (const [motivo, n] of [...motivos.entries()].sort((a, b) => b[1] - a[1])) {
      linhas.push(`      desconhecido: ${String(n).padStart(6)}  ${motivo}`);
    }
  }

  // eslint-disable-next-line no-console -- the report IS the deliverable
  console.log(linhas.join('\n'));
  return { docsScanned, docsChanged: 0 };
}

/**
 * Exported for `migrate.test.ts` only. Importing this module is safe: the
 * entrypoint guard at the bottom compares `import.meta.url` to the process
 * entrypoint, which under vitest is the vitest binary.
 */
export async function run(ctx: MigrationContext): Promise<MigrationSummary> {
  if (ctx.reportOnly) return runReport(ctx);

  let docsScanned = 0;
  let docsChanged = 0;
  let desconhecidos = 0;

  for (const alvo of ALVOS) {
    for await (const docs of paginas(ctx, alvo, alvo.noApply)) {
      for (const doc of docs) {
        docsScanned += 1;
        const verdict = planDepositoOuterRef(doc.data().depositoOuterRef);

        if (verdict.kind === 'ja-canonico' || verdict.kind === 'ausente') continue;

        if (verdict.kind === 'desconhecido') {
          // Left exactly as found. A ref pointing somewhere unexpected is a data
          // problem to look at, not one to paper over with a guessed rewrite.
          desconhecidos += 1;
          ctx.sink.skip(doc.ref.path, 'depositoOuterRef', verdict.valor, verdict.motivo);
          continue;
        }

        ctx.sink.change(doc.ref.path, 'depositoOuterRef', verdict.de, verdict.para);
        await ctx.writer.update(doc.ref, { depositoOuterRef: verdict.para });
        docsChanged += 1;
      }
    }
  }

  if (desconhecidos > 0) {
    // eslint-disable-next-line no-console -- operator-facing run summary
    console.log(
      `[deposito-outer-ref] ${desconhecidos} documento(s) com depositoOuterRef fora das duas ` +
        `formas aceitas — NÃO alterados. Procure "skip" no JSONL. Cada um precisa de decisão ` +
        `humana.`,
    );
  }
  // eslint-disable-next-line no-console -- operator-facing run summary
  console.log(
    `[deposito-outer-ref] estoques: lida só a faixa "${FAIXA_BARE.de}…" (forma bare) — os ` +
      `desconhecido de estoques FORA dessa faixa (não-string, vazio, outra coleção, id ` +
      `canônico composto) não aparecem nesta passada. A contagem completa é a do --report-only.`,
  );

  return { docsScanned, docsChanged };
}

// ⚠️ `isMainModule`, never an `argv[1].endsWith('migrate.ts')` test: EVERY
// module in this package is named `migrate.ts`, so that shape answers "is the
// entrypoint called migrate.ts", not "is the entrypoint me" — and a migration
// importing this one would also start it, with the same `--apply`.
if (isMainModule(import.meta.url)) {
  runMigration('deposito-outer-ref', run, process.argv.slice(2), { reportOnly: true }).catch(
    (err: unknown) => {
      console.error(err);
      process.exitCode = 1;
    },
  );
}
