import {
  FieldPath,
  type DocumentReference,
  type Query,
  type QueryDocumentSnapshot,
} from 'firebase-admin/firestore';
import {
  MigrationArgError,
  type MigrationContext,
  type MigrationSummary,
  isMainModule,
  runMigration,
} from '../runner';
import {
  CAMPOS_DO_PAGAMENTO,
  CAMPOS_DO_PEDIDO,
  ESTADO_FILTRO,
  FONTES_DE_PAGAMENTO,
  arquivarPagamento,
  auditPedidoPago,
  candidatoAuditoria,
  compararIdsDeDocumento,
  ehContaMl,
  unirPagamentos,
  type DeteccaoMl,
  type PagamentoResumo,
  type PagoAuditRow,
} from './predicate';

/**
 * AUDIT (read-only): Mercado Livre pedidos sitting at `pago` whose APPROVED-only
 * payment sum does not cover `valorCobrado` — the population left behind by the
 * `sumAllValores` defect (#791/O13), which let a REJECTED payment advance a
 * pedido to `pago` and so authorize dispatch and NF-e emission.
 *
 * Run it BEFORE the fix ships, to get a baseline, and again after, to prove
 * `never-covered` did not grow.
 *
 *   pnpm --filter @delfrance/migrations audit:ml-pedido-pago --project <id>
 *
 * ## No `--apply`, by construction
 *
 * Advancing a pedido to `pago` is one-way, and un-advancing one is a business
 * decision about a real order — not something a script gets to make in bulk.
 * The flag is rejected rather than ignored, so nobody can assume it worked.
 *
 * ## Three reads, and no per-pedido payment read
 *
 * Measured on `migracacao-teste` (Enterprise, 171,976 pedidos) on 2026-12-03 by
 * `medir:pedidos` (`medir-caminhadas-pedidos.README.md`):
 *
 * 1. **The `pago` set, read once and unpaged**: `where('estado', '==', ESTADO_FILTRO)`,
 *    projected to `CAMPOS_DO_PEDIDO`. Measured: 56,125 pedidos (14 MiB of fields) in
 *    6.4 s, 0 of them at another estado. Its plan was NOT captured (the probe's plan proxy
 *    holds full documents and skips sets over 50,000 rows), so whether it rides the
 *    declared `pedidos (estado ASC)` is unmeasured; at worst it scans `pedidos` once,
 *    which is what the key walk it replaces did on every run. It is unpaged on purpose:
 *    Enterprise omits the implicit trailing `__name__`, so no estado index is in key
 *    order, and a key-ordered PAGE of this query would re-sort the whole `pago` range on
 *    every page. Its limit is Enterprise's 128 MiB per-query memory. The projected read
 *    fit; the probe's full-document plan of a 37,062-row subset did not
 *    (`RESOURCE_EXHAUSTED`), so keep the projection, and if this read is ever refused,
 *    read it in key ranges.
 * 2. **One key walk of each payments collection group**, `pagamento` then `pagamentos`,
 *    projected to `CAMPOS_DO_PAGAMENTO`, on the declared migration-only collection-group
 *    key index of each (`__name__ ASC`, listed in `key-walks.json`), and joined to the
 *    candidates in memory (`arquivarPagamento`).
 * 3. **`orderML`, for flagged rows only.**
 *
 * ⚠️ Do not go back to reading each candidate's payments directly. On Enterprise a
 * per-pedido read (`pedidos/{id}/pagamentos` `.get()`) is NOT bounded by its parent: it
 * rides the collection-group key index and scans the whole group, 189,378 index rows
 * (65.4 MiB, 16,738 read units) to return one payment. The previous version made two such
 * reads per ML candidate (37,408 of them), which is why it ran for 2 h 49 min and scanned
 * at least 626 million read units (the singular reads add an unmeasured share). One walk
 * of each group reads every payment once instead.
 *
 * `orderML` is still read per row, because rows are few (61 on `migracacao-teste`), but
 * each of those reads scans the whole `orderML` group (50,471 rows, 3,205 read units). If
 * the row count ever reaches the thousands, walk that group too.
 *
 * Phase 0 runs this on the legacy **Standard** project. There the `pago` read rides the
 * automatic single-field index. A collection-group walk ordered only by key is believed to
 * be served by Standard's built-in key order, unverified here; but Standard refuses a
 * missing index loudly with `FAILED_PRECONDITION`, so the worst case is a failed run, never
 * a silent scan.
 *
 * The output does not change. Candidates are sorted into document-key order
 * (`compararIdsDeDocumento`) and each pedido's payments are unioned exactly as the
 * per-pedido read did it (`unirPagamentos`), so on unchanged data the JSONL is the same,
 * byte for byte. Only the runner's `scanned` count changes meaning: it counts the documents
 * read (the `pago` set plus both payment groups), no longer every pedido.
 *
 * The `pago` read is projected to `CAMPOS_DO_PEDIDO` (`predicate.ts`, pinned by its test
 * against every field the decision reads), so a pedido's `itens` / `freteInicial` maps
 * never cross the wire.
 *
 * ## ML detection goes through the shared conta-ref reader
 *
 * A pedido is ML when `contaIdFromRef` (`@delfrance/schemas`) reads its
 * `integracaoPedidoOuterRef` as a top-level ML `integracao` doc
 * (`detectarPedidoMl`). Until the scan audit this was an exact match over two
 * spellings, so a ref with a leading or trailing slash was silently not ML. No
 * such value is known on this field (the schema and every writer are
 * canonical), but a baseline taken with the OLD matcher is only comparable when
 * this run's `grafia tolerada` count is 0 — otherwise re-take the baseline.
 *
 * ## Both pagamento paths
 *
 * This app writes `pedidos/{id}/pagamentos` (plural); legacy Flutter wrote
 * `pedidos/{id}/pagamento` (singular). Reading only the plural path reports a
 * FALSE POSITIVE on every pedido whose payments came from the Flutter app, so
 * both are read and unioned by pagamento id. Each row records which path its
 * payments came from.
 */

/**
 * Page size of the two collection-group walks. The walk is latency-bound, about 400 ms a
 * page whatever its size (the probe's `walk` section), so 1000 reads the same rows as 300 in
 * a third of the round trips; a projected payment page of 1000 is well under 1 MiB.
 */
const PAGE_SIZE = 1000;

/** A progress line every this many pages of a collection-group walk. */
const PAGINAS_POR_AVISO = 50;

function avisar(mensagem: string): void {
  // eslint-disable-next-line no-console
  console.log(`[ml-pedido-pago-audit] ${mensagem}`);
}

function segundosDesde(inicio: number): string {
  return `${((Date.now() - inicio) / 1000).toFixed(1)} s`;
}

/**
 * Page a (projected) query by document id — a stable cursor with bounded
 * memory. A projected snapshot still carries its key, so `startAfter` works.
 */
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
 * The doc ids of every Mercado Livre `integracao`. Read ONCE (there are a
 * handful of accounts), then matched per pedido in memory by
 * `detectarPedidoMl` — so identifying ML pedidos costs nothing per document.
 */
async function mlIntegracaoIds(ctx: MigrationContext): Promise<Set<string>> {
  const snap = await ctx.db.collection('integracao').get();
  const ids = new Set<string>();
  for (const doc of snap.docs) {
    if (ehContaMl(doc.data())) ids.add(doc.id);
  }
  return ids;
}

interface Candidato {
  id: string;
  ref: DocumentReference;
  data: Record<string, unknown>;
  deteccao: DeteccaoMl;
}

/** The ML pedidos at `pago`, in document-key order, and how many pedidos the read returned. */
async function lerCandidatos(
  ctx: MigrationContext,
  idsMl: ReadonlySet<string>,
): Promise<{ candidatos: Candidato[]; lidos: number }> {
  const inicio = Date.now();
  const snap = await ctx.db
    .collection('pedidos')
    .where('estado', '==', ESTADO_FILTRO)
    .select(...CAMPOS_DO_PEDIDO)
    .get();
  const candidatos: Candidato[] = [];
  for (const doc of snap.docs) {
    const data = doc.data() as Record<string, unknown>;
    const deteccao = candidatoAuditoria(data, idsMl);
    if (deteccao !== null) candidatos.push({ id: doc.id, ref: doc.ref, data, deteccao });
  }
  candidatos.sort((a, b) => compararIdsDeDocumento(a.id, b.id));
  avisar(
    `${ESTADO_FILTRO}: ${snap.size} pedidos, ${candidatos.length} candidatos ML ` +
      `(${segundosDesde(inicio)})`,
  );
  return { candidatos, lidos: snap.size };
}

/**
 * Every payment of the candidates, per fonte and per pedido: one key walk of each payments
 * collection group, filed in memory. Returns the maps and how many payment documents the
 * walks read.
 */
async function lerPagamentos(
  ctx: MigrationContext,
  candidatos: ReadonlySet<string>,
): Promise<{
  porFonte: Record<PagamentoResumo['fonte'], Map<string, PagamentoResumo[]>>;
  lidos: number;
}> {
  const porFonte: Record<PagamentoResumo['fonte'], Map<string, PagamentoResumo[]>> = {
    pagamento: new Map(),
    pagamentos: new Map(),
  };
  let lidos = 0;
  for (const fonte of FONTES_DE_PAGAMENTO) {
    const inicio = Date.now();
    let paginas = 0;
    let doGrupo = 0;
    let arquivados = 0;
    for await (const docs of pagesByDocId(
      ctx.db.collectionGroup(fonte).select(...CAMPOS_DO_PAGAMENTO),
    )) {
      for (const doc of docs) {
        doGrupo += 1;
        const entrada = {
          path: doc.ref.path,
          id: doc.id,
          dados: doc.data() as Record<string, unknown>,
        };
        if (arquivarPagamento(porFonte[fonte], candidatos, fonte, entrada)) arquivados += 1;
      }
      paginas += 1;
      if (paginas % PAGINAS_POR_AVISO === 0) {
        avisar(`${fonte}: ${doGrupo} lidos... (${segundosDesde(inicio)})`);
      }
    }
    lidos += doGrupo;
    avisar(
      `${fonte}: ${doGrupo} lidos, ${arquivados} de candidatos ` +
        `(${porFonte[fonte].size} pedidos) (${segundosDesde(inicio)})`,
    );
  }
  return { porFonte, lidos };
}

async function run(ctx: MigrationContext): Promise<MigrationSummary> {
  if (ctx.apply) {
    throw new MigrationArgError(
      'This is an AUDIT, not a migration: it has no --apply path. Advancing a pedido to ' +
        '`pago` is one-way and un-advancing it is a business decision, not a script’s. ' +
        'Read the JSONL under out/ and decide per pedido.',
    );
  }

  const idsMl = await mlIntegracaoIds(ctx);
  const { candidatos, lidos: pedidosLidos } = await lerCandidatos(ctx, idsMl);
  const { porFonte, lidos: pagamentosLidos } = await lerPagamentos(
    ctx,
    new Set(candidatos.map((c) => c.id)),
  );

  const porKind = new Map<string, number>();
  let docsChanged = 0;
  let grafiaTolerada = 0;

  for (const c of candidatos) {
    if (!c.deteccao.grafiaExata) grafiaTolerada += 1;

    const pagamentos = unirPagamentos(
      porFonte.pagamento.get(c.id) ?? [],
      porFonte.pagamentos.get(c.id) ?? [],
    );
    const row = auditPedidoPago(c.ref.path, c.data, pagamentos);
    if (row == null) continue;

    // Confirmation, on hits only: only the ML import writes `orderML`, so a
    // non-empty mirror is definitional. Its ids make each row a link a human
    // can open in Mercado Livre. (Each of these reads scans the whole `orderML`
    // group on Enterprise: see the module doc.)
    const orderMl = await c.ref.collection('orderML').get();
    const orderIds = orderMl.docs.map((d) => d.id);

    docsChanged += 1;
    porKind.set(row.kind, (porKind.get(row.kind) ?? 0) + 1);
    registrar(ctx, row, orderIds, c.deteccao.grafiaExata);
  }

  avisar(`por kind: ${[...porKind.entries()].map(([k, n]) => `${k}=${n}`).join(', ') || 'nenhum'}`);
  avisar(
    `pedidos ML em pago com grafia tolerada da ref (fora das duas ` +
      `grafias exatas do matcher anterior): ${grafiaTolerada}` +
      (grafiaTolerada > 0
        ? ' — NÃO comparável com uma linha de base do matcher anterior; refaça a linha de base.'
        : ''),
  );
  return { docsScanned: pedidosLidos + pagamentosLidos, docsChanged };
}

/**
 * One JSONL line per flagged pedido. Uses `sink.change` because the runner's
 * counters and log format are already wired to it — `from`/`to` carry the
 * shortfall rather than an intended write, and this script can never write.
 */
function registrar(
  ctx: MigrationContext,
  row: PagoAuditRow,
  orderIds: readonly string[],
  grafiaExata: boolean,
): void {
  ctx.sink.change(row.pedidoPath, row.kind, `aprovado=${row.somaAprovada}`, {
    valorCobrado: row.valorCobrado,
    somaAprovada: row.somaAprovada,
    somaTodos: row.somaTodos,
    deficit: row.deficit,
    fonte: row.fonte,
    orderIds,
    ultimaModificacao: row.ultimaModificacao,
    lastMarketplaceUpdate: row.lastMarketplaceUpdate,
    pagamentos: row.pagamentos,
    // `false` = matched only through the shared reader's tolerance (see the
    // module doc): a row the earlier exact matcher would have skipped.
    refGrafiaExata: grafiaExata,
  });
}

if (isMainModule(import.meta.url)) {
  await runMigration('ml-pedido-pago-audit', run, process.argv.slice(2), { reportOnly: true });
}

export { run };
