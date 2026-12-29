import type {
  DocumentSnapshot,
  Firestore,
  Query,
  QueryDocumentSnapshot,
} from 'firebase-admin/firestore';

import {
  isMainModule,
  runMigration,
  type MigrationContext,
  type MigrationSummary,
} from '../runner';
import {
  idsCitados,
  lerAlvos,
  NOME,
  recusasDe,
  type DuplicadaLida,
  type FilhoLido,
} from './transform';

/**
 * Delete the duplicate variations a Shopee import created beside the real ones.
 * Runbook: `tools/migrations/shopee-variacoes-duplicadas.README.md`.
 *
 *   pnpm --filter @delfrance/migrations migrate:shopee-variacoes-duplicadas \
 *     --project <project-id> --target pai=<id>,duplicada=<id>,duplicada=<id>
 *
 * The dry run reads and decides exactly what `--apply` does.
 *
 * ---- Why this one deletes, when `BatchWriter` has no `delete` on purpose. That
 * rule is about the cutover window. Here `onProdutoDeleted` firing is the plan: it
 * is the ONE cascade that sweeps what a produto leaves behind (stock history, tax
 * rows, edit history), the same way the product screen deletes a variation.
 *
 * ---- Rule 7: tier 1, in ONE transaction. Each produto, Shopee link and stock row
 * is deleted under the `updateTime` it was decided from, so a sale or an edit in
 * between fails the whole delete and nothing goes. A KIT is another document, so the
 * transaction asks for kits again itself. An ORDER is too, but that read is every
 * recent order, too wide to hold against live sales: it is repeated after the
 * commit, and one that slipped in is printed by id.
 */

/**
 * An order import stamps `ultimaModificacao` with the clock its task STARTED on, so
 * one that resolved a duplicate can carry a stamp from before the duplicate existed.
 * No task runs this long.
 */
const FOLGA_DO_CARIMBO_MS = 60 * 60 * 1000;

function log(message: string): void {
  // eslint-disable-next-line no-console
  console.log(message);
}

function filhoDe(doc: DocumentSnapshot): FilhoLido {
  const uids: unknown = doc.get('variacoesUid');
  return {
    id: doc.id,
    variacoesUid: Array.isArray(uids) ? uids.filter((u): u is string => typeof u === 'string') : [],
  };
}

/** A target and the documents that go with it. */
interface Lida {
  readonly duplicada: DuplicadaLida;
  readonly docs: readonly QueryDocumentSnapshot[];
}

/** The kits that use a variation. One shape for the decision and for the delete. */
function kitsCom(db: Firestore, id: string): Query {
  return db.collection('produtos').where('componentesKitKeys', 'array-contains', id).limit(1);
}

async function lerDuplicada(db: Firestore, filho: QueryDocumentSnapshot): Promise<Lida> {
  const subcolecoes = (await filho.ref.listCollections()).map((c) => c.id);
  const vinculos = await filho.ref.collection('variashopee').get();
  const estoques = await filho.ref.collection('estoques').get();
  const kits = await kitsCom(db, filho.id).get();
  return {
    duplicada: {
      ...filhoDe(filho),
      vinculos: vinculos.docs.map((v) => ({
        modelId: v.get('model_id') as unknown,
        anuncioRef: v.get('produtoShopeeOuterRef') as unknown,
      })),
      reservas: estoques.docs.map((e) => e.get('quantidadeReservada') as unknown),
      subcolecoes,
      emKit: !kits.empty,
    },
    docs: [...vinculos.docs, ...estoques.docs, filho],
  };
}

/**
 * The orders written since `desdeMs`, on the declared `pedidos (ultimaModificacao
 * DESC)` index. By last change and not by order date: an older order the import
 * touched again resolves its lines again, and so may name a duplicate too.
 */
async function pedidosQueCitam(
  db: Firestore,
  desdeMs: number,
  ids: readonly string[],
): Promise<{ lidos: number; pedidos: string[]; ids: Set<string> }> {
  const snap = await db
    .collection('pedidos')
    .where('ultimaModificacao', '>=', desdeMs * 1000) // microseconds at rest
    .orderBy('ultimaModificacao', 'desc')
    .get();
  const pedidos: string[] = [];
  const citados = new Set<string>();
  for (const doc of snap.docs) {
    const nele = idsCitados(doc.data(), ids);
    if (nele.size > 0) pedidos.push(doc.id);
    for (const id of nele) citados.add(id);
  }
  return { lidos: snap.docs.length, pedidos, ids: citados };
}

/**
 * Deletes every document or none, and returns the targets a kit uses by now.
 *
 * Saving a kit writes only the kit, so no `updateTime` below would notice one saved
 * after the decision, and `onProdutoDeleted` would then take the component out of
 * its recipe in silence. Read through `tx`, that save conflicts with the delete.
 */
async function apagarSeForaDeKits(
  db: Firestore,
  ids: readonly string[],
  docs: readonly QueryDocumentSnapshot[],
): Promise<string[]> {
  return db.runTransaction(async (tx) => {
    const emKit: string[] = [];
    for (const id of ids) {
      if (!(await tx.get(kitsCom(db, id))).empty) emKit.push(id);
    }
    if (emKit.length === 0) {
      for (const doc of docs) tx.delete(doc.ref, { lastUpdateTime: doc.updateTime });
    }
    return emKit;
  });
}

export async function migrar(ctx: MigrationContext): Promise<MigrationSummary> {
  const { db } = ctx;
  const { paiId, duplicadas } = lerAlvos(ctx.args.targets);

  const pai = await db.collection('produtos').doc(paiId).get();
  const familia = (await db.collection('produtos').where('paiId', '==', paiId).get()).docs;
  const alvos = familia.filter((f) => duplicadas.includes(f.id));
  const ficam = familia.filter((f) => !duplicadas.includes(f.id)).map(filhoDe);

  // Not a child of this parent: removed by an earlier run, or a wrong id. One run
  // deletes all its targets or none, so an id missing beside one still there was
  // never deleted by this command: it is wrong, and it stops the run.
  const fora = duplicadas.filter((id) => !alvos.some((a) => a.id === id));
  let recusado = false;
  for (const id of fora) {
    const existe = (await db.collection('produtos').doc(id).get()).exists;
    const errado = existe || alvos.length > 0;
    const motivo = existe ? 'filha-de-outro-produto' : errado ? 'id-inexistente' : 'ja-removida';
    recusado ||= errado;
    ctx.sink.skip(`produtos/${id}`, 'documento', null, motivo);
    log(`[${NOME}] ${id}: ${motivo}`);
  }

  const [primeira] = alvos;
  if (primeira === undefined || !pai.exists) {
    log(`[${NOME}] nothing to delete.`);
    return { docsScanned: familia.length, docsChanged: 0 };
  }

  const desdeMs = Math.min(...alvos.map((a) => a.createTime.toMillis())) - FOLGA_DO_CARIMBO_MS;
  const antes = await pedidosQueCitam(db, desdeMs, duplicadas);
  log(`[${NOME}] ${antes.lidos} orders changed since the import, ${antes.pedidos.length} with one`);

  const lidas: Lida[] = [];
  for (const alvo of alvos) {
    const lida = await lerDuplicada(db, alvo);
    lidas.push(lida);
    const recusas = recusasDe({
      paiId,
      filhoUnicoId: pai.get('filhoUnicoId') as unknown,
      duplicada: lida.duplicada,
      ficam,
      emPedidos: antes.ids,
    });
    log(
      `[${NOME}] ${alvo.id} (${String(alvo.get('nome'))}): ` +
        (recusas.length === 0
          ? `ok, ${lida.docs.length} documents`
          : `REFUSED ${recusas.join(', ')}`),
    );
    for (const motivo of recusas) ctx.sink.skip(alvo.ref.path, 'documento', null, motivo);
    recusado ||= recusas.length > 0;
  }
  if (recusado) {
    log(`[${NOME}] REFUSED: nothing was deleted. ${ficam.length} other variations untouched.`);
    return { docsScanned: familia.length, docsChanged: 0 };
  }

  const docs = lidas.flatMap((l) => l.docs);
  // The whole document, and BEFORE the commit: it is the only copy left after
  // `--apply`, and a commit whose answer is lost throws with the documents gone.
  for (const doc of docs) ctx.sink.change(doc.ref.path, 'documento', doc.data(), null);
  if (ctx.apply) {
    const emKit = await apagarSeForaDeKits(
      db,
      alvos.map((a) => a.id),
      docs,
    );
    if (emKit.length > 0) {
      for (const id of emKit) ctx.sink.skip(`produtos/${id}`, 'documento', null, 'em-kit');
      log(`[${NOME}] REFUSED: a kit began to use ${emKit.join(', ')}. Nothing was deleted.`);
      return { docsScanned: familia.length, docsChanged: 0 };
    }
    ctx.writer.registrarCommitExterno(docs.length);
  }
  log(
    `[${NOME}] ${ctx.apply ? 'deleted' : 'would delete'} ${alvos.length} variations ` +
      `(${docs.length} documents). ${ficam.length} stay.`,
  );

  if (ctx.apply) {
    // The same cutoff: the first read found none, so any order here is a new one.
    const depois = await pedidosQueCitam(db, desdeMs, duplicadas);
    if (depois.pedidos.length > 0) {
      log(`[${NOME}] ⚠️ CHECK BY HAND, these orders name one: ${depois.pedidos.join(', ')}`);
    }
  }
  return { docsScanned: familia.length, docsChanged: docs.length };
}

if (isMainModule(import.meta.url)) {
  await runMigration(NOME, migrar);
}
