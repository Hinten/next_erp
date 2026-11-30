import {
  FieldPath,
  type DocumentReference,
  type DocumentSnapshot,
  type Firestore,
  type Query,
  type QueryDocumentSnapshot,
} from 'firebase-admin/firestore';
import {
  type MigrationContext,
  type MigrationSummary,
  emPiscinaOrdenada,
  isMainModule,
  runMigration,
} from '../runner';
import {
  AgrupadorPorPedido,
  CAMPO_PEDIDO,
  PROJECAO_ESPELHO,
  PROJECAO_PEDIDO,
  decidir,
  faixaDosEspelhos,
  pedidoDoEspelho,
  type Decisao,
  type GrupoDeEspelhos,
  type LeitorDeCampos,
} from './transform';

/**
 * Backfill `pedido.lastMarketplaceUpdate` with the TRUE Mercado Livre order
 * clock, seeded from the pedido's `orderML` mirror children. Runbook:
 * `tools/migrations/ml-lastmarketplaceupdate.README.md`; the decision is the
 * pure `transform.ts`.
 *
 *   pnpm --filter @delfrance/migrations migrate:ml-lastmarketplaceupdate --project <id>
 *   pnpm --filter @delfrance/migrations migrate:ml-lastmarketplaceupdate --project <id> --apply
 *
 * ## Why this is MANDATORY, not optional
 *
 * `lastMarketplaceUpdate` was created to be the marketplace event-clock
 * watermark, but ten of its twelve write sites stamped it with `nowUs` — a WALL
 * CLOCK, which is by construction LATER than the `order.last_updated` it was
 * supposed to hold (ML stamps when the order changed; we stamped when we
 * processed it). #791 makes the field truthful going forward and starts reading
 * it as the guard on the estado downgrade, so the polluted historic values have
 * to be corrected or a late-delivered `cancelled` payload is dropped for any
 * pedido whose stored value is still a wall clock.
 *
 * ## Why `orderML` is the right source
 *
 * `orderML/{orderId}.last_updated` is the ML order clock, per order, with only
 * the import as its writer, and it is already stored for every pedido this app
 * has imported. This is the last useful job that collection does before it can
 * be retired.
 *
 * ## The walk starts at `orderML`, not at `pedidos`
 *
 * Only a pedido with a mirror can change, so the walk enumerates the mirrors —
 * `collectionGroup('orderML')` by document key, projected to `last_updated`,
 * riding the DECLARED `orderML(__name__ ASC)` COLLECTION_GROUP index (#1895,
 * `key-walks.json`) — and reads only those parents, in one `getAll` per page
 * masked to `lastMarketplaceUpdate`. A non-ML pedido is never read. The
 * previous version walked every pedido and issued one awaited
 * `collection('orderML').get()` per pedido: time tracked ALL pedidos, and on
 * Enterprise no COLLECTION-scope `orderML` index exists to bound that per-parent
 * query.
 *
 * ## Rule 7: the write is re-derived inside a transaction (tier 1, OCC)
 *
 * The value written is derived from TWO documents' worth of state — the pedido
 * AND its mirrors — and the live import (`orderPedidoTx.ts`) can advance a
 * mirror without touching the pedido when the stored value is a polluted wall
 * clock above the new order clock. A `lastUpdateTime` precondition on the pedido
 * alone would miss exactly that and write a value below the truth. So every
 * `gravar` verdict is re-decided inside `runTransaction` from `tx.getAll(pedido)`
 * plus `tx.get` of the pedido's mirror key range, and only that verdict is
 * written: a concurrent import either retries the callback against fresh state
 * or the re-derived verdict says no write. Nothing captured outside reaches the
 * write (class A in `firestore-transaction-inventory.test.js`). The JSONL is
 * written from the verdict the transaction RETURNS, never inside the callback,
 * which OCC may run more than once.
 *
 * Dry-run opens no transaction and logs the outside verdict.
 *
 * Idempotent: a pedido already carrying the max of its mirrors is `igual`.
 */

const PAGE_SIZE = 300;

/**
 * Transactions in flight. Each is ≈3 round trips (two reads + commit) on a
 * DISTINCT pedido; ≈16 keeps to Firestore's ramp-up guidance on a freshly
 * imported, key-ordered database (see `emPiscinaOrdenada`).
 */
const TRANSACOES_EM_PARALELO = 16;

/** Page any query by document id — a stable cursor with bounded memory. */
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

interface Contagem {
  /** `orderML` documents the walk read, wherever they live. */
  espelhos: number;
  /** …of which not at `pedidos/{id}/orderML/{id}` — outside this script's population. */
  foraDePedidos: number;
  /** Distinct pedidos decided (= `docsScanned`). */
  pedidos: number;
  /** Pedidos written (apply) or that would be (dry-run) (= `docsChanged`). */
  alterados: number;
}

/**
 * Re-decide one pedido inside a transaction and write only that verdict. Every
 * input is a `tx` read: the pedido (masked) and every mirror in its key range.
 */
async function regravarEmTransacao(db: Firestore, pedidoRef: DocumentReference): Promise<Decisao> {
  const { inicio, fim } = faixaDosEspelhos(pedidoRef.path);
  const espelhosDoPedido = db
    .collectionGroup('orderML')
    .select(...PROJECAO_ESPELHO)
    .orderBy(FieldPath.documentId())
    .startAt(inicio)
    .endBefore(fim);

  return db.runTransaction(async (tx) => {
    const [pedido] = await tx.getAll(pedidoRef, { fieldMask: [...PROJECAO_PEDIDO] });
    const espelhos = await tx.get(espelhosDoPedido);
    const proprios = espelhos.docs.filter((d) => pedidoDoEspelho(d.ref.path) === pedidoRef.path);
    const decisao = decidir(pedido?.exists ? pedido : null, proprios);
    if (decisao.kind === 'gravar') tx.update(pedidoRef, { [CAMPO_PEDIDO]: decisao.alvoUs });
    return decisao;
  });
}

/** One JSONL line for a verdict that was NOT a write (or a dry-run write). */
function registrarFora(ctx: MigrationContext, caminho: string, d: Decisao, c: Contagem): void {
  switch (d.kind) {
    case 'pedido-ausente':
      ctx.sink.skip(
        caminho,
        CAMPO_PEDIDO,
        null,
        'pedido does not exist — orphan orderML mirror, nothing to correct',
      );
      return;
    case 'sem-espelho':
    case 'igual':
      return;
    case 'mais-antigo':
      ctx.sink.skip(
        caminho,
        CAMPO_PEDIDO,
        d.armazenadoUs,
        `stored is OLDER than the orderML max (${d.alvoUs}) — not wall-clock pollution, left as-is`,
      );
      return;
    case 'gravar':
      ctx.sink.change(caminho, CAMPO_PEDIDO, d.armazenadoUs, d.alvoUs);
      c.alterados += 1;
      return;
  }
}

/** The JSONL line for what the transaction RETURNED — what actually landed. */
function registrarTransacao(ctx: MigrationContext, caminho: string, d: Decisao, c: Contagem): void {
  if (d.kind === 'gravar') {
    ctx.sink.change(caminho, CAMPO_PEDIDO, d.armazenadoUs, d.alvoUs);
    c.alterados += 1;
    // The transaction committed outside the shared BatchWriter; counting it
    // there keeps the runner's `done` line and `aborted` record honest.
    ctx.writer.registrarCommitExterno(1);
    return;
  }
  ctx.sink.skip(
    caminho,
    CAMPO_PEDIDO,
    d.kind === 'pedido-ausente' ? null : d.armazenadoUs,
    `changed since read — re-derived in the transaction as '${d.kind}', nothing written`,
  );
}

/**
 * Decide a batch of COMPLETE groups: one masked `getAll` of their pedidos, the
 * outside verdict for each, then (apply only) the `gravar` ones re-decided in
 * transactions. Every line is logged in INPUT order after the pool settles,
 * then the first failure, if any, is rethrown.
 */
async function processarGrupos(
  ctx: MigrationContext,
  grupos: ReadonlyArray<GrupoDeEspelhos<LeitorDeCampos>>,
  c: Contagem,
): Promise<void> {
  if (grupos.length === 0) return;
  const refs = grupos.map((g) => ctx.db.doc(g.pedidoPath));
  const snaps: DocumentSnapshot[] = await ctx.db.getAll(...refs, {
    fieldMask: [...PROJECAO_PEDIDO],
  });

  const fora = grupos.map((g, i) => {
    const snap = snaps[i];
    return decidir(snap?.exists ? snap : null, g.espelhos);
  });
  c.pedidos += grupos.length;

  const candidatos = ctx.apply
    ? fora.flatMap((d, i) => (d.kind === 'gravar' ? [i] : []))
    : ([] as number[]);
  const { resultados, primeiraFalha } = await emPiscinaOrdenada(
    candidatos,
    TRANSACOES_EM_PARALELO,
    (i) => regravarEmTransacao(ctx.db, refs[i]!),
  );
  const porGrupo = new Map(candidatos.map((i, k) => [i, resultados[k]]));

  for (let i = 0; i < grupos.length; i += 1) {
    const caminho = grupos[i]!.pedidoPath;
    if (!porGrupo.has(i)) {
      registrarFora(ctx, caminho, fora[i]!, c);
      continue;
    }
    // A transaction that never started (after an earlier failure) or that
    // failed wrote nothing: no line, and the runner's `aborted` record follows.
    const r = porGrupo.get(i);
    if (r?.status === 'fulfilled') registrarTransacao(ctx, caminho, r.value, c);
  }
  if (primeiraFalha !== undefined) throw primeiraFalha.reason;
}

function log(message: string): void {
  // eslint-disable-next-line no-console
  console.log(message);
}

async function run(ctx: MigrationContext): Promise<MigrationSummary> {
  const c: Contagem = { espelhos: 0, foraDePedidos: 0, pedidos: 0, alterados: 0 };
  const agrupador = new AgrupadorPorPedido<LeitorDeCampos>();
  const base = ctx.db.collectionGroup('orderML').select(...PROJECAO_ESPELHO);

  for await (const docs of pagesByDocId(base)) {
    const completos: Array<GrupoDeEspelhos<LeitorDeCampos>> = [];
    for (const doc of docs) {
      c.espelhos += 1;
      const pedidoPath = pedidoDoEspelho(doc.ref.path);
      if (pedidoPath == null) {
        c.foraDePedidos += 1;
        continue;
      }
      const completo = agrupador.adicionar(pedidoPath, doc);
      if (completo) completos.push(completo);
    }
    await processarGrupos(ctx, completos, c);
  }
  const ultimo = agrupador.encerrar();
  if (ultimo) await processarGrupos(ctx, [ultimo], c);

  log(
    `[ml-lastmarketplaceupdate] orderML lidos=${c.espelhos} (fora de pedidos/{id}: ` +
      `${c.foraDePedidos}) pedidos ML decididos=${c.pedidos} alterados=${c.alterados}`,
  );
  // `docsScanned` counts PEDIDOS WITH A MIRROR now, not every pedido: the walk
  // never reads a non-ML pedido (see the runbook's verification section).
  return { docsScanned: c.pedidos, docsChanged: c.alterados };
}

if (isMainModule(import.meta.url)) {
  await runMigration('ml-lastmarketplaceupdate', run);
}

export { run };
