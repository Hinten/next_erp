import {
  FieldPath,
  type CollectionReference,
  type Query,
  type QueryDocumentSnapshot,
  type QuerySnapshot,
} from 'firebase-admin/firestore';
import {
  MigrationArgError,
  type MigrationContext,
  type MigrationSummary,
  emPiscinaOrdenada,
  isMainModule,
  runMigration,
} from '../runner';
import { auditarReservaNegativa, type HistoricoResumo, type ReservaNegativaRow } from './predicate';

/**
 * AUDIT (read-only): estoque documents holding a NEGATIVE
 * `quantidadeReservada` — #931.
 *
 *   pnpm --filter @delfrance/migrations audit:estoque-reservada-negativa --project <id>
 *
 * ## Why
 *
 * `disponivel = quantidade − quantidadeReservada`, so a negative reservation
 * *increases* availability — `8 − (−2) = 10`, two units that do not exist —
 * which is the one failure direction that oversells on Mercado Livre. #925
 * floored it inside `estoqueDisponivel` and #931 floored the two ML-import sites
 * doing their own arithmetic, so such a row is harmless to availability TODAY.
 * It is still a real data defect, and nothing had ever looked for one. This
 * finds them and attributes each to a writer via its `historicoEstoque`.
 *
 * ## No `--apply`, by construction
 *
 * Correcting a stock counter is a business decision about real inventory, not
 * something a script gets to make in bulk — and per root `CLAUDE.md` rule 8 a
 * bulk write against production data belongs in the coordinated cutover window.
 * The flag is REJECTED rather than ignored, so nobody can assume it worked.
 *
 * ## One index: the document key
 *
 * The walk is a plain `orderBy(documentId())` key-order scan with the `< 0` test
 * done in memory, riding the DECLARED collection-group key index
 * `estoques(__name__ ASC)` (#1895, listed in `key-walks.json`). Enterprise has
 * no implicit key index: without it every page re-scans the whole group
 * (staging, #1895: an unindexed collection-group walk table-scanned all 6,342
 * `enderecos` docs on every page of 300). That key index is the ONLY one this
 * needs. `where('quantidadeReservada','<',0)` looks cheaper and is not:
 * on Firestore ENTERPRISE an undeclared range filter never throws
 * `FAILED_PRECONDITION` — it silently full-scans and bills data scanned — and on
 * STANDARD, where production still lives (rule 8), it throws and demands a new
 * composite. Either way it costs a filter-index deploy and a build wait for a
 * one-off read-only report. Do not "optimize" this.
 *
 * Only a document that actually holds a negative pays for the `historicoEstoque`
 * read below.
 *
 * ## Two walk shapes
 *
 * Default is a `collectionGroup('estoques')` key-order scan on the collection-group
 * key index above. `--target produtos` is the fallback: walk `produtos` by
 * document id, riding its declared key index `produtos(__name__ ASC)` (#1895),
 * and read each one's `estoques` subcollection. Same report, more round trips.
 * Enterprise never REFUSES either shape — a walk whose key index is missing
 * silently re-scans its collection on every page instead. The flag exists so the
 * fallback is a runtime choice rather than a code edit mid-incident.
 *
 * The fallback's per-produto read is one unfiltered, unpaged `get()` of ONE
 * parent's subcollection — not a key walk, so it has no `key-walks.json` row and
 * no index to declare. The ML staging explain evidence (`bulkEstoquePlan.ts`,
 * `check-stock-indexes.mjs`, gate run 2) shows a predicate-less per-parent read
 * compiling to a partition-bounded scan of that parent only; that is an analogy
 * from pipeline `subcollection()` probes, UNMEASURED for this classic
 * `CollectionReference.get()`. Its real cost is round trips, one per produto, so
 * each page's reads run {@link LEITURAS_EM_PARALELO} at a time and are yielded
 * back in produto order — the report's rows and their order are the same as a
 * sequential walk's.
 */

const PAGE_SIZE = 300;

/**
 * Per-produto `estoques` reads in flight at once in the `--target produtos`
 * fallback. Reads only — no write set to keep disjoint — and modest enough for
 * a freshly imported database's unsplit key ranges (the runner's ≈16 guidance).
 */
export const LEITURAS_EM_PARALELO = 16;

/** Page any collection/collection-group by document id — stable cursor, bounded memory. */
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

/**
 * The estoque's ledger, reduced to what the classification needs.
 *
 * ⚠️ `Object.hasOwn` before reading each value, NOT `?? null`. An ABSENT
 * `movimentoReservada` is the v1 (Flutter) shape and the wire encoding of
 * "unknown" that ADR 0014 §4 rests on; collapsing it to `null` would make an
 * unsummable v1 trail look like a v2 one that recorded a zero, and the row would
 * be classified as reconciling when it cannot be.
 */
async function lerHistorico(estoque: QueryDocumentSnapshot): Promise<HistoricoResumo[]> {
  const snap = await estoque.ref.collection('historicoEstoque').get();
  return snap.docs.map((d) => {
    const data = d.data() as Record<string, unknown>;
    const ler = (campo: string): unknown => (Object.hasOwn(data, campo) ? data[campo] : undefined);
    return {
      movimentoReservada: ler('movimentoReservada') as number | null | undefined,
      saldoReservada: ler('saldoReservada') as number | null | undefined,
      timestamp: ler('timestamp') as number | null | undefined,
      tipo: ler('tipo') as string | null | undefined,
      motivo: ler('motivo') as string | null | undefined,
      pedidoNumero: ler('pedidoNumero') as string | null | undefined,
      usuarioOuterRef: ler('usuarioOuterRef') as string | null | undefined,
    };
  });
}

/** Every estoque document in the project, whichever walk shape was selected. */
async function* todosOsEstoques(ctx: MigrationContext): AsyncGenerator<QueryDocumentSnapshot[]> {
  if (!ctx.args.targets.includes('produtos')) {
    yield* pagesByDocId(ctx.db.collectionGroup('estoques'));
    return;
  }
  // Fallback: produtos by key order, then each one's subcollection. More round
  // trips; the walk rides the declared collection key index
  // `produtos(__name__ ASC)` (#1895) instead of the collection-group one.
  const produtos = ctx.db.collection('produtos') as CollectionReference;
  for await (const docs of pagesByDocId(produtos)) {
    yield* estoquesDaPagina(docs);
  }
}

/**
 * One page of produtos → each one's `estoques`, read with bounded concurrency
 * and yielded in PRODUTO order, so the JSONL is row-for-row what a sequential
 * walk would write.
 *
 * On a failed read it yields the contiguous fulfilled prefix — exactly the
 * produtos a sequential walk would have reported before reaching the failure —
 * and then rethrows the pool's first rejection unchanged (rule 6: no `catch`;
 * the pool records, this rethrows). A later produto whose read happened to
 * finish is NOT reported, because the sequential walk never got to it.
 */
async function* estoquesDaPagina(
  produtos: readonly QueryDocumentSnapshot[],
): AsyncGenerator<QueryDocumentSnapshot[]> {
  const { resultados, primeiraFalha } = await emPiscinaOrdenada<
    QueryDocumentSnapshot,
    QuerySnapshot
  >(produtos, LEITURAS_EM_PARALELO, (produto) => produto.ref.collection('estoques').get());
  for (const resultado of resultados) {
    if (resultado?.status !== 'fulfilled') break;
    if (!resultado.value.empty) yield resultado.value.docs;
  }
  if (primeiraFalha !== undefined) throw primeiraFalha.reason;
}

async function run(ctx: MigrationContext): Promise<MigrationSummary> {
  if (ctx.apply) {
    throw new MigrationArgError(
      'This is an AUDIT, not a migration: it has no --apply path. Correcting a stock ' +
        'counter is a decision about real inventory, and per root CLAUDE.md rule 8 a bulk ' +
        'write against production belongs in the coordinated cutover window. Read the JSONL ' +
        'under out/ and decide per document.',
    );
  }

  const porKind = new Map<string, number>();
  let docsScanned = 0;
  let docsChanged = 0;
  let unidadesInventadas = 0;

  for await (const docs of todosOsEstoques(ctx)) {
    for (const doc of docs) {
      docsScanned += 1;
      const data = doc.data() as Record<string, unknown>;

      // Cheap in-memory filter first: only a real hit pays for the ledger read.
      const reservada = data.quantidadeReservada;
      if (typeof reservada !== 'number' || !Number.isFinite(reservada) || reservada >= 0) continue;

      const historico = await lerHistorico(doc);
      const row = auditarReservaNegativa(doc.ref.path, data, historico);
      if (row == null) continue;

      docsChanged += 1;
      unidadesInventadas += row.unidadesInventadas;
      porKind.set(row.kind, (porKind.get(row.kind) ?? 0) + 1);
      registrar(ctx, row);
    }
  }

  /* eslint-disable no-console */
  console.log(
    `[estoque-reservada-negativa] por kind: ${
      [...porKind.entries()].map(([k, n]) => `${k}=${n}`).join(', ') || 'nenhum'
    }`,
  );
  console.log(
    `[estoque-reservada-negativa] unidades que teriam sido inventadas sem o piso: ${unidadesInventadas}`,
  );
  /* eslint-enable no-console */

  return { docsScanned, docsChanged };
}

/**
 * One JSONL line per flagged estoque. Uses `sink.change` because the runner's
 * counters and log format are already wired to it — `from` carries the stored
 * counter and `to` the forensic payload, rather than an intended write, since
 * this script can never write.
 */
function registrar(ctx: MigrationContext, row: ReservaNegativaRow): void {
  ctx.sink.change(row.estoquePath, row.kind, `reservada=${row.quantidadeReservada}`, {
    quantidade: row.quantidade,
    quantidadeReservada: row.quantidadeReservada,
    disponivelIngenuo: row.disponivelIngenuo,
    disponivelFloored: row.disponivelFloored,
    unidadesInventadas: row.unidadesInventadas,
    parentId: row.parentId,
    depositoOuterRef: row.depositoOuterRef,
    ultimaModificacao: row.ultimaModificacao,
    somaMovimentoReservada: row.somaMovimentoReservada,
    nLinhas: row.nLinhas,
    nSemMovimentoReservada: row.nSemMovimentoReservada,
    ultimasLinhas: row.ultimasLinhas,
  });
}

if (isMainModule(import.meta.url)) {
  await runMigration('estoque-reservada-negativa', run, process.argv.slice(2), {
    reportOnly: true,
  });
}

export { run };
