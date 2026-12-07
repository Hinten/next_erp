import {
  FieldPath,
  type CollectionReference,
  type DocumentReference,
  type Query,
  type QueryDocumentSnapshot,
} from 'firebase-admin/firestore';
import {
  isMainModule,
  type MigrationContext,
  type MigrationSummary,
  runMigration,
} from '../runner';
import {
  FRETE_FIELDS,
  PAGAMENTO_FIELDS,
  PEDIDO_FIELDS,
  buildUpdate,
  transformMetodoPgto,
  transformPagamento,
  transformPedido,
  type DocTransform,
} from './transform';
import { classificarPagamento } from './predicate';
import { emptyStats, formatReport, record as recordShape, type ShapeStats } from './shapeReport';

/**
 * Backfill: `pedido` / `pagamento` / embedded `frete` / `metodo_pgto` datetime
 * fields → microseconds since epoch. Idempotent (already-µs values are
 * no-ops), dry-run by default. Runbook + rationale:
 * `tools/migrations/pedido-pagamento-micros.README.md`.
 *
 *   pnpm --filter @delfrance/migrations migrate:pedido-pagamento-micros \
 *     --project <staging-id>            # dry-run: logs intended changes
 *   pnpm --filter @delfrance/migrations migrate:pedido-pagamento-micros \
 *     --project <staging-id> --apply    # write
 */

/**
 * Documents per page of each key walk. A walk is latency-bound, about 400 ms a page
 * whatever its size: `medir:pedidos` read a 30,000-pedido slice in 51.2 s as full
 * documents 300 a page, and in 12.6 s as a projection 1000 a page, which comes to about
 * 4.9 min against 72 s for all of `pedidos` (`migracacao-teste`, 2026-12-03,
 * `medir-caminhadas-pedidos.README.md`). Full documents at 1000 were not measured; a page
 * of them is about 2 MiB. The rows read, and so the cost, are the same.
 * Writes are unaffected: the runner's `BatchWriter` commits every 400 writes whatever
 * the page size.
 */
const PAGE_SIZE = 1000;

const SKIP_REASON = 'undeterminable epoch (ms/µs gap or unparseable) — left as-is';

function record(ctx: MigrationContext, path: string, t: DocTransform): boolean {
  for (const s of t.skips) ctx.sink.skip(path, s.path.join('.'), s.value, SKIP_REASON);
  for (const c of t.changes) ctx.sink.change(path, c.path.join('.'), c.from, c.to);
  return t.changes.length > 0;
}

async function applyTransform(
  ctx: MigrationContext,
  ref: DocumentReference,
  data: Record<string, unknown>,
  transform: (d: Record<string, unknown>) => DocTransform,
): Promise<boolean> {
  const t = transform(data);
  const changed = record(ctx, ref.path, t);
  if (changed) await ctx.writer.update(ref, buildUpdate(t.changes));
  return changed;
}

/** Page a collection or a collection group by document id — a stable cursor with bounded memory. */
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

/**
 * BOTH pagamento subcollections. Legacy Flutter wrote the SINGULAR `pagamento`;
 * this app writes the PLURAL `pagamentos` (`pagamentoMeta.collectionPath`).
 * Walking only one silently skips every document written by the other — and a
 * clean report would then be read as "pagamento datetimes are canonical" when
 * half of them were never looked at.
 */
const NOMES_PAGAMENTO = ['pagamento', 'pagamentos'] as const;

/**
 * Every pagamento of one name that the old per-pedido walk would have reached,
 * as ONE collection-group key walk instead of a subcollection read per pedido.
 *
 * The per-pedido shape cost 2 sequential round trips per pedido over the whole
 * corpus — issued for every pedido, paid or not — and on Enterprise, without a
 * collection-scope twin of the group key index (#2320), each of those reads
 * scans the WHOLE group, not one parent (measured 2026-12-03: 189,378 index
 * rows to return one `pagamentos` document,
 * `medir-leituras-por-pai.README.md`). Each group walk rides its declared
 * COLLECTION_GROUP `__name__ ASC` index (`key-walks.json`), so the cost is one
 * page round trip per {@link PAGE_SIZE} pagamentos, independent of the pedido
 * count. The group reaches the whole database, so {@link classificarPagamento}
 * re-imposes the old scope exactly: a root `pedidos/{id}/<nome>/{pagId}` under a
 * pedido the pedidos walk saw. Orphans and other parents are counted and
 * printed, never converted — the old walk never reached them.
 */
async function* pagamentosDePedidos(
  ctx: MigrationContext,
  nome: (typeof NOMES_PAGAMENTO)[number],
  pedidosVistos: ReadonlySet<string>,
): AsyncGenerator<QueryDocumentSnapshot> {
  let orfaos = 0;
  let fora = 0;
  for await (const docs of pagesByDocId(ctx.db.collectionGroup(nome))) {
    for (const doc of docs) {
      const escopo = classificarPagamento(doc.ref.path, nome, pedidosVistos);
      if (escopo === 'pedido') yield doc;
      else if (escopo === 'orfao') orfaos += 1;
      else fora += 1;
    }
  }
  // eslint-disable-next-line no-console
  console.log(
    `[pedido-pagamento-micros] ${nome}: ${orfaos} under a pedido id the pedidos walk did not ` +
      `see (orphan — left as-is), ${fora} outside pedidos/{id} (not this backfill's) — not converted`,
  );
}

/** `--report-only`: classify every datetime field, write nothing, print a table. */
async function runReport(ctx: MigrationContext): Promise<MigrationSummary> {
  const porCampo = new Map<string, ShapeStats>();
  const anota = (campo: string, valor: unknown, reportOnly = false): void => {
    let s = porCampo.get(campo);
    if (!s) porCampo.set(campo, (s = emptyStats(reportOnly)));
    recordShape(s, valor);
  };
  let docsScanned = 0;
  const pedidosVistos = new Set<string>();

  for await (const docs of pagesByDocId(ctx.db.collection('pedidos'))) {
    for (const doc of docs) {
      docsScanned += 1;
      pedidosVistos.add(doc.id);
      const data = doc.data() as Record<string, unknown>;
      for (const f of PEDIDO_FIELDS) anota(`pedido.${f}`, data[f]);

      const frete = data.freteInicial;
      if (frete != null && typeof frete === 'object') {
        const bloco = frete as Record<string, unknown>;
        for (const f of FRETE_FIELDS) anota(`pedido.freteInicial.${f}`, bloco[f]);
      }
    }
  }

  for (const nome of NOMES_PAGAMENTO) {
    for await (const pag of pagamentosDePedidos(ctx, nome, pedidosVistos)) {
      docsScanned += 1;
      const pagData = pag.data() as Record<string, unknown>;
      for (const f of PAGAMENTO_FIELDS) anota(`${nome}.${f}`, pagData[f]);

      // Report-only: the backfill never converts `cheque.bomPara`. Legacy could
      // not persist a non-null one (its save cast the form's int `as String`
      // and threw), so anything counted here was written out of band — and an
      // offset-less ISO value would read 3h early. The CHECK line says which.
      // `reportOnly`: a refused value here must not STOP the backfill it is not
      // part of.
      const cheque = pagData.cheque;
      if (cheque != null && typeof cheque === 'object') {
        anota(`${nome}.cheque.bomPara`, (cheque as Record<string, unknown>).bomPara, true);
      }
    }
  }

  for await (const docs of pagesByDocId(ctx.db.collection('metodo_pgto'))) {
    for (const doc of docs) {
      docsScanned += 1;
      anota('metodo_pgto.dataCadastro', doc.get('dataCadastro'));
    }
  }

  // eslint-disable-next-line no-console
  console.log(formatReport(porCampo));
  return { docsScanned, docsChanged: 0 };
}

async function run(ctx: MigrationContext): Promise<MigrationSummary> {
  if (ctx.reportOnly) return runReport(ctx);

  let docsScanned = 0;
  let docsChanged = 0;
  // The ids the pedidos walk saw — the scope of the pagamento group walks
  // below (one short string per pedido; ~tens of MB at production size).
  const pedidosVistos = new Set<string>();

  // pedidos (top-level + embedded frete/itens). The Admin SDK doesn't cascade,
  // so paginate by document id.
  for await (const docs of pagesByDocId(ctx.db.collection('pedidos'))) {
    for (const doc of docs) {
      docsScanned += 1;
      pedidosVistos.add(doc.id);
      const data = doc.data() as Record<string, unknown>;
      if (await applyTransform(ctx, doc.ref, data, transformPedido)) docsChanged += 1;
    }
  }

  // Each pedido's pagamento / pagamentos documents, as two collection-group
  // key walks scoped back to pedidos/{id} (see pagamentosDePedidos). The write
  // per document is the same blind batched update as before; only the log
  // order changes — pagamentos now follow ALL pedidos instead of each one.
  for (const nome of NOMES_PAGAMENTO) {
    for await (const pag of pagamentosDePedidos(ctx, nome, pedidosVistos)) {
      docsScanned += 1;
      const pagData = pag.data() as Record<string, unknown>;
      if (await applyTransform(ctx, pag.ref, pagData, transformPagamento)) docsChanged += 1;
    }
  }

  // metodo_pgto (top-level) — paginated too, so a large collection never loads
  // entirely into memory.
  for await (const docs of pagesByDocId(ctx.db.collection('metodo_pgto'))) {
    for (const doc of docs) {
      docsScanned += 1;
      const data = doc.data() as Record<string, unknown>;
      if (await applyTransform(ctx, doc.ref, data, transformMetodoPgto)) docsChanged += 1;
    }
  }

  return { docsScanned, docsChanged };
}

if (isMainModule(import.meta.url)) {
  runMigration('pedido-pagamento-micros', run, process.argv.slice(2), { reportOnly: true }).catch(
    (err: unknown) => {
      console.error(err);
      process.exitCode = 1;
    },
  );
}
