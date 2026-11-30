/* eslint-disable no-console -- CLI script: stdout is the interface */
import { initializeApp } from 'firebase-admin/app';
import { FieldPath, getFirestore } from 'firebase-admin/firestore';

// The classic-then-proxy runner and the plan-text readers live in ONE module,
// shared with check-sweep-indexes.mjs and the Mercado Livre stock gate (the
// #1369 rule). Plain `.mjs`, so bare node imports it.
import { indiceRe, verificarIndices } from '../../mercado-livre/lib/firebase/explainPlan.mjs';

// Live gate for the estoque-domain indexes (#407/#408) — sibling of
// check-sweep-indexes.mjs. This Firestore Enterprise edition creates NO index
// automatically, and an unindexed query does not fail: it scans, and Enterprise
// bills the data scanned. So the three hot reads below rely on entries declared
// in firestore.indexes.json, and this script proves each one serves its shape:
//
//   1. movement history (EstoqueMovimentacaoModal):
//      produtos/{p}/estoques/{e}/historicoEstoque orderBy timestamp desc limit 50
//      → `historicoEstoque(timestamp DESC)`, queryScope COLLECTION;
//   2. variation-children lookup (EstoqueManager):
//      produtos where paiId == <id> limit 500
//      → ANY produtos composite LED by `paiId ASC` (`(paiId, nome)` is the one
//        #407 named, but several are declared and the planner may pick any of
//        them through the equality prefix — accepting only one would false-fail);
//   3. the pedido editor's Estoque tab (#408):
//      collectionGroup(historicoEstoque) where pedidoOuterRef == <ref>
//      orderBy timestamp desc limit 50
//      → `historicoEstoque(pedidoOuterRef ASC, timestamp DESC)`, COLLECTION_GROUP.
//
// ---- Why a PROXY. Enterprise refuses classic `explain()` (`3 INVALID_ARGUMENT:
// Explain options are not supported in RunQuery API for Enterprise edition`) —
// this script used only that call until the port, so on every Enterprise project
// it died on its first explain with a stack trace and no verdict. Each section now
// tries classic explain and, on that exact refusal, explains the SDK's own
// pipeline translation of the same query (`db.pipeline().createFrom(<query>)`)
// instead — `verificarIndices` in explainPlan.mjs. A proxy PASS proves the index
// is READY and serves the predicate, not the classic query's own plan (only Query
// Insights confirms that after a real run).
//
// ---- Why DISCOVERY. A proxy that returns ZERO rows carries no plan at all
// (`@google-cloud/firestore` 8.6.0), so every section needs a probe value that
// matches something — a missing-by-design value (`__probe__`) or an arbitrary
// produto (usually not a parent) leaves the section UNVERIFIED forever. Each
// probe value is therefore discovered with ONE limit-1 read that rides an index
// this script judges or a declared key index:
//   - a history row WITH a pedido, through the CG (pedidoOuterRef, timestamp)
//     index — it yields both a real pedidoOuterRef (section 3) and an estoque
//     that provably HAS history (section 1); falling back to the first row of the
//     declared CG `historicoEstoque(__name__ ASC)` key index for section 1;
//   - a real parent id, `produtos where paiId > '' orderBy paiId limit 1`
//     (section 2) — `> ''` skips the legacy `''` and null shapes.
// ⚠️ If the very index under test is missing, its discovery read is the scan the
// section then FAILS on — paid once, on a manual run, and reported.
// Each section also retries a WIDENED form over the same index when its exact
// shape returns no rows. A section left with no plan is UNVERIFIED, never a pass.
//
// Run against the real project, AFTER `firebase deploy --only firestore:indexes`
// has reached READY (the emulator is Standard edition and refuses pipelines):
//
//   GOOGLE_APPLICATION_CREDENTIALS=<sa.json> \
//   FIREBASE_PROJECT_ID=<project-id> \
//   node apps/functions/scripts/check-estoque-indexes.mjs
//
// Targets the named `default` database (deploy gotcha #8), overridable via
// FIREBASE_DATABASE_ID. Overrides: CHECK_PRODUTO_ID + CHECK_ESTOQUE_ID (both)
// point section 1 at one estoque, CHECK_PAI_ID section 2 at one parent,
// CHECK_PEDIDO_OUTER_REF section 3 at one pedido ref. READ-ONLY: it writes
// nothing. `analyze` EXECUTES each query (billed as a normal read): at most ~3
// limit-1 discovery reads plus ≤ 6 limit-bounded executions (≤ 50 / 500 / 50 / 1
// rows), well under 1,000 read units.
//
// Exit code: 1 when any section FAILS, 2 when none fails but some are
// UNVERIFIED (no rows to plan), 0 only when every section is proven.

if (process.env.FIRESTORE_EMULATOR_HOST) {
  console.error(
    `FIRESTORE_EMULATOR_HOST=${process.env.FIRESTORE_EMULATOR_HOST} would reroute every call to ` +
      'the Standard-edition emulator, which has no Enterprise plans — unset it.',
  );
  process.exit(1);
}

const projectId = process.env.FIREBASE_PROJECT_ID ?? 'veste-france-debug';
const databaseId = process.env.FIREBASE_DATABASE_ID ?? 'default';

const app = initializeApp({ projectId });
const db = getFirestore(app, databaseId);

const falhas = [];
const naoVerificadas = [];

/** One section through the shared runner; accumulates the verdict. */
async function verificar(label, secao) {
  const veredicto = await verificarIndices(db, label, secao, console);
  falhas.push(...veredicto.falhas);
  if (veredicto.estado === 'nao-verificado') naoVerificadas.push(label);
}

/* -------------------------------- discovery -------------------------------- */

/**
 * `produtos/{p}/estoques/{e}` from a historicoEstoque row's ref, or null when the
 * row sits anywhere else (a collection group matches the id at any depth).
 */
function estoqueDoHistorico(ref) {
  const estoque = ref.parent.parent;
  const produto = estoque?.parent.parent ?? null;
  if (estoque == null || produto == null) return null;
  if (estoque.parent.id !== 'estoques' || produto.parent.id !== 'produtos') return null;
  if (produto.parent.parent != null) return null;
  return { produtoId: produto.id, estoqueId: estoque.id };
}

/** The pedidoOuterRef range section 3 widens to — the discovery shape, projection-less. */
const historicoComPedido = () =>
  db
    .collectionGroup('historicoEstoque')
    .where('pedidoOuterRef', '>', '')
    .orderBy('pedidoOuterRef')
    .limit(1);

/** The paiId range section 2 widens to — the discovery shape, projection-less. */
const produtoComPai = () =>
  db.collection('produtos').where('paiId', '>', '').orderBy('paiId').limit(1);

const comPedido = (await historicoComPedido().select('pedidoOuterRef').get()).docs[0] ?? null;
const pedidoDescoberto = comPedido?.get('pedidoOuterRef');
let estoqueDescoberto = comPedido == null ? null : estoqueDoHistorico(comPedido.ref);
if (estoqueDescoberto == null) {
  // Any history row at all — the first key of the declared CG
  // `historicoEstoque(__name__ ASC)` index, keys only.
  const primeiro = (
    await db
      .collectionGroup('historicoEstoque')
      .orderBy(FieldPath.documentId())
      .limit(1)
      .select()
      .get()
  ).docs[0];
  estoqueDescoberto = primeiro == null ? null : estoqueDoHistorico(primeiro.ref);
}
const paiDescoberto = (await produtoComPai().select('paiId').get()).docs[0]?.get('paiId');

/* ------------------------------ 1. movement history ------------------------- */

const historico = ({ produtoId, estoqueId }) =>
  db
    .collection('produtos')
    .doc(produtoId)
    .collection('estoques')
    .doc(estoqueId)
    .collection('historicoEstoque')
    .orderBy('timestamp', 'desc')
    .limit(50);

const estoqueEscolhido =
  process.env.CHECK_PRODUTO_ID && process.env.CHECK_ESTOQUE_ID
    ? { produtoId: process.env.CHECK_PRODUTO_ID, estoqueId: process.env.CHECK_ESTOQUE_ID }
    : null;
const alvoHistorico = estoqueEscolhido ?? estoqueDescoberto;
const LABEL_HISTORICO = 'movement history — historicoEstoque orderBy timestamp desc limit 50';
if (alvoHistorico == null) {
  console.log(`\n=== ${LABEL_HISTORICO} ===`);
  naoVerificadas.push(LABEL_HISTORICO);
  console.warn(
    `UNVERIFIED  ${LABEL_HISTORICO}: no historicoEstoque row exists in this database — ` +
      'pass CHECK_PRODUTO_ID + CHECK_ESTOQUE_ID to point at one',
  );
} else {
  console.log(
    `\nprobe estoque: produtos/${alvoHistorico.produtoId}/estoques/${alvoHistorico.estoqueId}`,
  );
  const widen =
    estoqueEscolhido != null &&
    estoqueDescoberto != null &&
    (estoqueDescoberto.produtoId !== estoqueEscolhido.produtoId ||
      estoqueDescoberto.estoqueId !== estoqueEscolhido.estoqueId);
  await verificar(LABEL_HISTORICO, {
    consulta: historico(alvoHistorico),
    alternativas: widen
      ? [
          {
            rotulo: 'widened: an estoque the history collection group proves has rows',
            query: historico(estoqueDescoberto),
          },
        ]
      : [],
    esperados: [indiceRe('COLLECTION', 'historicoEstoque', ['timestamp DESC'])],
    minIndexesClassico: 1,
  });
}

/* ---------------------------- 2. variation children ------------------------- */

const pai =
  process.env.CHECK_PAI_ID ??
  (typeof paiDescoberto === 'string' && paiDescoberto !== '' ? paiDescoberto : null) ??
  '__estoque_index_probe__';
console.log(`\nprobe paiId: ${pai}`);
await verificar('variation children — produtos where paiId == <parent id> limit 500', {
  consulta: db.collection('produtos').where('paiId', '==', pai).limit(500),
  alternativas: [{ rotulo: "widened: paiId > '' orderBy paiId limit 1", query: produtoComPai() }],
  esperados: [indiceRe('COLLECTION', 'produtos', ['paiId ASC'], { prefixo: true })],
  minIndexesClassico: 1,
});

/* ----------------------------- 3. pedido movements -------------------------- */

const pedidoOuterRef =
  process.env.CHECK_PEDIDO_OUTER_REF ??
  (typeof pedidoDescoberto === 'string' && pedidoDescoberto !== '' ? pedidoDescoberto : null) ??
  'documents/pedidos/__probe__';
console.log(`\nprobe pedidoOuterRef: ${pedidoOuterRef}`);
await verificar(
  'pedido movements — collectionGroup(historicoEstoque) where pedidoOuterRef == <ref> orderBy timestamp desc limit 50',
  {
    consulta: db
      .collectionGroup('historicoEstoque')
      .where('pedidoOuterRef', '==', pedidoOuterRef)
      .orderBy('timestamp', 'desc')
      .limit(50),
    alternativas: [
      {
        rotulo: "widened: pedidoOuterRef > '' orderBy pedidoOuterRef limit 1",
        query: historicoComPedido(),
      },
    ],
    esperados: [
      indiceRe('COLLECTION_GROUP', 'historicoEstoque', ['pedidoOuterRef ASC', 'timestamp DESC']),
    ],
    minIndexesClassico: 1,
  },
);

/* ---------------------------------- verdict ---------------------------------- */

if (falhas.length > 0) {
  console.error(`\n❌ ${falhas.length} finding(s) — read the plans above`);
  process.exit(1);
}
if (naoVerificadas.length > 0) {
  console.warn(
    `\n⚠️  no finding, but ${naoVerificadas.length} section(s) UNVERIFIED: ${naoVerificadas.join('; ')}`,
  );
  process.exit(2);
}
console.log('\n✅ every estoque query index-backed');
process.exit(0);
