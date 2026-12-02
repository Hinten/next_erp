import { FieldPath, type Query, type QueryDocumentSnapshot } from 'firebase-admin/firestore';
import {
  MigrationArgError,
  type MigrationContext,
  type MigrationSummary,
  isMainModule,
  runMigration,
} from '../runner';
import {
  CAMPOS_DO_PEDIDO,
  auditPedidoPago,
  candidatoAuditoria,
  ehContaMl,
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
 * ## One index: the document key
 *
 * The walk is a plain `orderBy(documentId())` key-order scan with the filtering
 * done in memory, riding the DECLARED key index `pedidos(__name__ ASC)` (#1895,
 * listed in `key-walks.json`). Enterprise has no implicit key index: without it
 * every page re-scans the collection (staging, #1895: 1,665 index rows read per
 * page of 300 on `pedidos`). That key index is the ONLY one this needs, and no
 * filter index should be added. The narrower `where('estado','==','pago')` form
 * looks cheaper and is not: Firestore ENTERPRISE never throws
 * `FAILED_PRECONDITION` for a missing index — it silently full-scans and bills
 * data scanned — and making it genuinely indexed needs a NEW composite
 * (`estado ASC, __name__ ASC`, since Enterprise omits the implicit trailing
 * `__name__`), i.e. an index deploy and a build wait, for a one-off read-only
 * report. Do not "optimize" this.
 *
 * The walk is PROJECTED to `CAMPOS_DO_PEDIDO` (`predicate.ts`, pinned by its
 * test against every field the decision reads), so a pedido's `itens` /
 * `freteInicial` maps never cross the wire. That cuts transfer and run time; a
 * read is still billed at least one unit per pedido, and whether Enterprise
 * bills the projected or the stored size above that was never measured.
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

const PAGE_SIZE = 300;

/**
 * Page a (projected) collection by document id — a stable cursor with bounded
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

function resumosFrom(
  docs: readonly QueryDocumentSnapshot[],
  fonte: PagamentoResumo['fonte'],
): PagamentoResumo[] {
  return docs.map((d) => ({
    id: typeof d.get('id') === 'string' ? (d.get('id') as string) : d.id,
    valor: typeof d.get('valor') === 'number' ? (d.get('valor') as number) : 0,
    status_pagamento:
      typeof d.get('status_pagamento') === 'number' ? (d.get('status_pagamento') as number) : null,
    fonte,
  }));
}

async function lerPagamentos(doc: QueryDocumentSnapshot): Promise<PagamentoResumo[]> {
  const [plural, singular] = await Promise.all([
    doc.ref.collection('pagamentos').get(),
    doc.ref.collection('pagamento').get(),
  ]);
  const porId = new Map<string, PagamentoResumo>();
  // Plural (this app) wins a collision — it is the path currently written.
  for (const r of resumosFrom(singular.docs, 'pagamento')) porId.set(r.id, r);
  for (const r of resumosFrom(plural.docs, 'pagamentos')) porId.set(r.id, r);
  return [...porId.values()];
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
  const porKind = new Map<string, number>();
  let docsScanned = 0;
  let docsChanged = 0;
  let grafiaTolerada = 0;

  for await (const docs of pagesByDocId(ctx.db.collection('pedidos').select(...CAMPOS_DO_PEDIDO))) {
    for (const doc of docs) {
      docsScanned += 1;
      const data = doc.data() as Record<string, unknown>;

      // Cheap filters first: `estado` and ML-ness cost nothing, and only a hit
      // pays for the two subcollection reads below.
      const deteccao = candidatoAuditoria(data, idsMl);
      if (deteccao === null) continue;
      if (!deteccao.grafiaExata) grafiaTolerada += 1;

      const pagamentos = await lerPagamentos(doc);
      const row = auditPedidoPago(doc.ref.path, data, pagamentos);
      if (row == null) continue;

      // Confirmation, on hits only: only the ML import writes `orderML`, so a
      // non-empty mirror is definitional. Its ids make each row a link a human
      // can open in Mercado Livre.
      const orderMl = await doc.ref.collection('orderML').get();
      const orderIds = orderMl.docs.map((d) => d.id);

      docsChanged += 1;
      porKind.set(row.kind, (porKind.get(row.kind) ?? 0) + 1);
      registrar(ctx, row, orderIds, deteccao.grafiaExata);
    }
  }

  // eslint-disable-next-line no-console
  console.log(
    `[ml-pedido-pago-audit] por kind: ${
      [...porKind.entries()].map(([k, n]) => `${k}=${n}`).join(', ') || 'nenhum'
    }`,
  );
  // eslint-disable-next-line no-console
  console.log(
    `[ml-pedido-pago-audit] pedidos ML em pago com grafia tolerada da ref (fora das duas ` +
      `grafias exatas do matcher anterior): ${grafiaTolerada}` +
      (grafiaTolerada > 0
        ? ' — NÃO comparável com uma linha de base do matcher anterior; refaça a linha de base.'
        : ''),
  );
  return { docsScanned, docsChanged };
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
