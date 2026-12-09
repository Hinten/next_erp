import { FieldPath, type Query, type QueryDocumentSnapshot } from 'firebase-admin/firestore';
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
  VEREDITO_PEDIDO_LI,
  ehContaLi,
  identidadePedidoLi,
  montarLinhaPedidoLi,
  pedidoDoPagamentoLi,
  resumirPagamentoLi,
  type ResumoPagamentoLi,
} from './predicate';

/**
 * AUDIT (read-only), #1996 check 3(d): the Loja Integrada pedidos holding a pagamento the order
 * importer cannot reach, so that its first re-import (window step 6) would add a second pagamento
 * beside it and the paid sum would be counted twice. The decision and its reasoning are
 * `predicate.ts`; the runbook is `tools/migrations/li-pagamento-chave.README.md`.
 *
 *   pnpm --filter @delfrance/migrations audit:li-pagamento-chave --project <id>
 *
 * ## No `--apply`, by construction
 *
 * Re-keying the legacy id-less document needs the payment's id, which only Loja Integrada knows,
 * and an operator-added payment is a business record. This census only counts and lists. The
 * flag is rejected rather than ignored, so nobody can assume it wrote anything.
 *
 * ## Two key walks, no new index
 *
 * 1. `integracao`, read once (a handful of contas), to know the Loja Integrada ones.
 * 2. `pedidos` by document key, on the declared `pedidos (__name__ ASC)` index, PROJECTED to
 *    `CAMPOS_DO_PEDIDO`, keeping in memory only the pedidos the importer lands on.
 * 3. The `pagamentos` collection GROUP by document key, on the declared COLLECTION_GROUP
 *    `pagamentos (__name__ ASC)` index, PROJECTED to `CAMPOS_DO_PAGAMENTO`, keeping only the
 *    documents under a pedido of step 2. A per-pedido subcollection read would have no declared
 *    index behind it on Enterprise (the 2026-11 migrations scan audit), so the group is walked
 *    instead, as `2026-06-pedido-pagamento-micros` does. Both rows are in `key-walks.json`.
 *
 * The legacy SINGULAR `pagamento` subcollection is not read: the importer never reads it and the
 * app never sums it, so a document there doubles nothing. The legacy Loja Integrada importer wrote
 * the plural (`PAGAMENTO_COLLECTION`, `.old/packages/pedido/lib/src/models.dart:24`).
 */

/**
 * Documents per page of both key walks. A walk is latency-bound, about 400 ms a page
 * whatever its size: `medir:pedidos` read a 30,000-pedido slice in about 47 s at 300 a page
 * and in 12.6 s at 1000, which comes to about 4.5 min against 72 s for all of `pedidos`
 * (`migracacao-teste`, 2026-12-03, `medir-caminhadas-pedidos.README.md`). The rows read,
 * and so the cost, are the same. Exported for the test, whose corpus must span more than
 * one page.
 */
export const PAGE_SIZE = 1000;

/**
 * Page a (projected) collection or collection group by document id — a stable cursor with
 * bounded memory. A projected snapshot still carries its key, so `startAfter` works.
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

/** The doc ids of every Loja Integrada `integracao`, read ONCE. */
async function contasLojaIntegrada(ctx: MigrationContext): Promise<Set<string>> {
  const snap = await ctx.db.collection('integracao').select('tipo').get();
  const ids = new Set<string>();
  for (const doc of snap.docs) {
    if (ehContaLi(doc.data())) ids.add(doc.id);
  }
  return ids;
}

interface PedidoLiVisto {
  readonly contaId: string;
  readonly dados: Record<string, unknown>;
}

async function run(ctx: MigrationContext): Promise<MigrationSummary> {
  if (ctx.apply) {
    throw new MigrationArgError(
      'This is an AUDIT, not a migration: it has no --apply path. Re-keying a legacy pagamento ' +
        'needs the payment id only Loja Integrada knows, and an operator-added payment is a ' +
        'business record. Read the JSONL under out/ and decide per pedido.',
    );
  }

  const contasLi = await contasLojaIntegrada(ctx);
  let docsScanned = 0;
  let foraDoImportador = 0;

  const pedidos = new Map<string, PedidoLiVisto>();
  for await (const docs of pagesByDocId(ctx.db.collection('pedidos').select(...CAMPOS_DO_PEDIDO))) {
    for (const doc of docs) {
      docsScanned += 1;
      const dados = doc.data() as Record<string, unknown>;
      const identidade = identidadePedidoLi(doc.id, dados, contasLi);
      if (identidade === null) continue;
      if (identidade.tipo === 'fora-do-importador') {
        foraDoImportador += 1;
        continue;
      }
      pedidos.set(doc.id, { contaId: identidade.contaId, dados });
    }
  }

  const pagamentosPorPedido = new Map<string, ResumoPagamentoLi[]>();
  for await (const docs of pagesByDocId(
    ctx.db.collectionGroup('pagamentos').select(...CAMPOS_DO_PAGAMENTO),
  )) {
    for (const doc of docs) {
      docsScanned += 1;
      const pedidoId = pedidoDoPagamentoLi(doc.ref.path);
      const pedido = pedidoId === null ? undefined : pedidos.get(pedidoId);
      if (pedidoId === null || pedido === undefined) continue;
      const lista = pagamentosPorPedido.get(pedidoId) ?? [];
      lista.push(resumirPagamentoLi(doc.id, doc.data() as Record<string, unknown>, pedido.contaId));
      pagamentosPorPedido.set(pedidoId, lista);
    }
  }

  const porClasse = new Map<string, number>();
  const porVeredito = new Map<string, number>();
  let riscoAbertos = 0;
  let riscoEncerrados = 0;
  let docsChanged = 0;
  // Map iteration follows insertion, i.e. the key walk: the log is in pedido id order.
  for (const [pedidoId, pedido] of pedidos) {
    const pagamentos = pagamentosPorPedido.get(pedidoId) ?? [];
    for (const p of pagamentos) porClasse.set(p.classe, (porClasse.get(p.classe) ?? 0) + 1);
    const linha = montarLinhaPedidoLi(
      `pedidos/${pedidoId}`,
      pedido.contaId,
      pedido.dados,
      pagamentos,
    );
    porVeredito.set(linha.veredito, (porVeredito.get(linha.veredito) ?? 0) + 1);
    if (linha.veredito === VEREDITO_PEDIDO_LI.ok) continue;
    if (linha.veredito === VEREDITO_PEDIDO_LI.riscoDuplicacao) {
      if (linha.encerrado) riscoEncerrados += 1;
      else riscoAbertos += 1;
    }
    docsChanged += 1;
    // `sink.change` because the runner's counters and log format are wired to it: `to` carries
    // the finding, never an intended write — this script cannot write.
    ctx.sink.change(linha.pedidoPath, linha.veredito, null, {
      contaId: linha.contaId,
      numero: linha.numero,
      estado: linha.estado,
      encerrado: linha.encerrado,
      valorCobrado: linha.valorCobrado,
      pagamentos: linha.pagamentos,
    });
  }

  const contagem = (m: Map<string, number>) =>
    [...m.entries()].map(([k, n]) => `${k}=${n}`).join(', ') || 'nenhum';
  // eslint-disable-next-line no-console
  console.log(
    `[li-pagamento-chave] contas Loja Integrada: ${contasLi.size}; pedidos do importador: ` +
      `${pedidos.size}; pedidos da conta fora do importador (não reimportados): ${foraDoImportador}`,
  );
  // eslint-disable-next-line no-console
  console.log(`[li-pagamento-chave] pagamentos por classe: ${contagem(porClasse)}`);
  // eslint-disable-next-line no-console
  console.log(`[li-pagamento-chave] pedidos por veredito: ${contagem(porVeredito)}`);
  // `ja-coexistem` is never "safe" (predicate.ts): only an empty review list lets the census say
  // that no write is needed.
  const jaCoexistem = porVeredito.get(VEREDITO_PEDIDO_LI.jaCoexistem) ?? 0;
  const conclusao =
    riscoAbertos + riscoEncerrados > 0
      ? ' — desenhar e rodar a escrita de dedupe ANTES da primeira reimportação (#1996 passo 6).'
      : jaCoexistem > 0
        ? ` — nenhum gêmeo comprovável offline, mas revisar os ${jaCoexistem} pedidos ` +
          'ja-coexistem antes da primeira reimportação (#1996 passo 6).'
        : ' — nenhuma escrita de dedupe necessária.';
  // eslint-disable-next-line no-console
  console.log(
    `[li-pagamento-chave] risco-duplicacao: abertos=${riscoAbertos}, ` +
      `encerrados (finalizado/cancelado)=${riscoEncerrados}${conclusao}`,
  );
  return { docsScanned, docsChanged };
}

if (isMainModule(import.meta.url)) {
  await runMigration('li-pagamento-chave', run, process.argv.slice(2), { reportOnly: true });
}

export { run };
