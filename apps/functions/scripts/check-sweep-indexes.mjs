/* eslint-disable no-console -- CLI script: stdout is the interface */
import { dirname, isAbsolute, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { cert, initializeApp } from 'firebase-admin/app';
import { FieldPath, Filter, getFirestore } from 'firebase-admin/firestore';

// The Enterprise plan-text readers live in ONE module, shared with the Mercado
// Livre stock gate and its staging suite (the #1369 rule — two copies of a parser
// drift toward plausible while disagreeing). Plain `.mjs`, so bare node imports it.
// The classic-then-proxy runner (`explainClassico`, `explainProxy`,
// `verificarIndices`, `indiceRe`) lives there too, shared with
// check-estoque-indexes.mjs.
import {
  explainClassico,
  explainProxy,
  imprimirContadores,
  indiceRe,
  indicesUsados,
  julgarPaginaPorChave,
  parseAccessNodes,
  verificarIndices,
} from '../../mercado-livre/lib/firebase/explainPlan.mjs';

// Live diagnostic: prove every query `reconcileArquivoOrphans` runs is
// index-backed, NOT a collection scan. This Firestore Enterprise edition creates
// NO index automatically — not even one on the document key — and an unindexed
// query does not fail: it scans, and Enterprise bills the data scanned. Checked:
//
//  1. the phantom sweep          → `arquivos(uploadState, criadoEm)`
//  2. the marked sweep           → `arquivos(markedForDeletionAt)`
//  3. the canonical mensagem refcount (an OR over six fields) → the six
//     single-field `mensagem` collection-group indexes
//  4. the pending-contact refcount → collection group `mensagens(arquivoId)`
//  5. the ROUND-ROBIN PAGE of `sweepUnreferencedArquivos` (#234), page 1 and a
//     cursor page → `arquivos(__name__ ASC)`.
//  6. `reconcileProductImages`' pending query (its own 48h schedule, the
//     product-image sibling of this sweep) → `arquivos(resizeState)`. Declared
//     only after the 2026-12-14 read-cost audit: until then the equality
//     table-scanned every arquivo on each run, and its `limit(100)` hid it.
//
// ⚠️ 5 used to be skipped here as "document-key ordering is native, no index
// needed". That is Firestore STANDARD. On Enterprise there is no key index unless
// one is declared, and #1874 measured what a key-ordered query does without one:
// it walks some other index end to end, cuts the range in a residual Filter and
// sorts in memory — every page reads the whole collection to return 100 rows.
//
// ---- Why a PROXY. Enterprise refuses classic `explain()` (`3 INVALID_ARGUMENT:
// Explain options are not supported in RunQuery API for Enterprise edition`), so
// each section tries it and, on that refusal, explains the SDK's own pipeline
// translation of the same query — `db.pipeline().createFrom(<query>)` — instead.
// ⚠️ Always the query WITHOUT its `select()`: `createFrom` emits the projection
// before the `exists(__name__)`/`sort(__name__)` stages it derives, the key is
// gone, and the proxy returns zero rows and no plan (#1200, 2026-10-08).
// Projection does not change the access path. ⚠️ A proxy that returns ZERO rows
// carries no plan at all (`@google-cloud/firestore` 8.6.0), so each section with
// a predicate that may match nothing retries a WIDENED form that rides the SAME
// index — that still proves the index is READY and serves the shape. A section
// left with no plan is UNVERIFIED, never a pass. What a proxy PASS proves: the
// index is READY and serves the predicate — not the classic query's own plan,
// which only Query Insights confirms after a real run.
//
// Run against the real project (the emulator is Standard edition and refuses
// pipelines). Credentials as the Mercado Livre staging suite takes them:
//
//   FIREBASE_PROJECT_ID=<project> \
//   FIREBASE_SERVICE_ACCOUNT_PATH=<sa.json, relative to the repo root or absolute> \
//   node apps/functions/scripts/check-sweep-indexes.mjs
//
// (`FIREBASE_SERVICE_ACCOUNT` takes the JSON inline; with neither, Application
// Default Credentials — e.g. `GOOGLE_APPLICATION_CREDENTIALS`.) Targets the named
// `default` database (deploy gotcha #8), overridable via FIREBASE_DATABASE_ID.
// `analyze` EXECUTES each query (billed as a normal read).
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

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '../../..');
const projectId = process.env.FIREBASE_PROJECT_ID ?? 'veste-france-debug';
const databaseId = process.env.FIREBASE_DATABASE_ID ?? 'default';
// Mirror the production sweep's guard: non-numeric/negative falls back to 48h
// (else NaN would poison the cutoff and fail the query).
const graceRaw = Number(process.env.ARQUIVO_ORPHAN_GRACE_HOURS ?? '48');
const graceHours = Number.isFinite(graceRaw) && graceRaw >= 0 ? graceRaw : 48;
// Mirrors BATCH_LIMIT in src/arquivos/arquivoOrphanSweep.ts.
const BATCH_LIMIT = 100;

function credencial() {
  const inline = process.env.FIREBASE_SERVICE_ACCOUNT;
  if (inline) return cert(JSON.parse(inline));
  const caminho = process.env.FIREBASE_SERVICE_ACCOUNT_PATH;
  if (caminho) return cert(isAbsolute(caminho) ? caminho : resolve(repoRoot, caminho));
  return undefined;
}

const credential = credencial();
const app = initializeApp({ projectId, ...(credential ? { credential } : {}) });
const db = getFirestore(app, databaseId);

// Matches the sweeps: cutoff = now - grace, in microseconds.
const nowMicros = Date.now() * 1000;
const cutoff = nowMicros - graceHours * 3_600_000 * 1000;

const falhas = [];
const naoVerificadas = [];
function fail(msg) {
  falhas.push(msg);
  console.error(`FAIL  ${msg}`);
}

/**
 * One section through the shared runner (`verificarIndices`, explainPlan.mjs):
 * classic explain where accepted, else the proxy judged against `esperados`,
 * WIDENED `alternativas` tried while a form returns no plan.
 */
async function verificar(label, secao) {
  const veredicto = await verificarIndices(db, label, secao, console);
  falhas.push(...veredicto.falhas);
  if (veredicto.estado === 'nao-verificado') naoVerificadas.push(label);
}

/* ------------------------------ 1. phantom sweep ----------------------------- */

const phantom = (estado) =>
  db
    .collection('arquivos')
    .where('uploadState', '==', estado)
    .where('criadoEm', '<', cutoff)
    .orderBy('criadoEm', 'asc')
    .limit(BATCH_LIMIT);
await verificar(
  'phantom sweep — arquivos where uploadState=="pending" AND criadoEm<cutoff orderBy criadoEm limit 100',
  {
    consulta: phantom('pending'),
    alternativas: [{ rotulo: 'widened: uploadState=="finalized"', query: phantom('finalized') }],
    esperados: [indiceRe('COLLECTION', 'arquivos', ['uploadState ASC', 'criadoEm ASC'])],
    minIndexesClassico: 1,
  },
);

/* ------------------------------ 2. marked sweep ------------------------------ */

await verificar(
  'marked sweep — arquivos where markedForDeletionAt<cutoff orderBy markedForDeletionAt limit 100',
  {
    consulta: db
      .collection('arquivos')
      .where('markedForDeletionAt', '<', cutoff)
      .orderBy('markedForDeletionAt', 'asc')
      .limit(BATCH_LIMIT),
    alternativas: [
      {
        rotulo: 'widened: markedForDeletionAt==null',
        query: db
          .collection('arquivos')
          .where('markedForDeletionAt', '==', null)
          .limit(BATCH_LIMIT),
      },
    ],
    esperados: [indiceRe('COLLECTION', 'arquivos', ['markedForDeletionAt ASC'])],
    minIndexesClassico: 1,
  },
);

/* --------------------- 6. reconcileProductImages pending --------------------- */

// Mirrors `reconcilePendingOriginals` (src/product-images/reconcileSweep.ts),
// pinned to the index by `reconcileSweep.indexes.test.ts`. A healthy project has
// NO pending original, and a zero-row proxy carries no plan, so the widened form
// asks for 'done' — the same equality on the same index.
const resizePendente = (estado) =>
  db.collection('arquivos').where('resizeState', '==', estado).limit(BATCH_LIMIT);
await verificar('resize backlog — arquivos where resizeState=="pending" limit 100', {
  consulta: resizePendente('pending'),
  alternativas: [{ rotulo: 'widened: resizeState=="done"', query: resizePendente('done') }],
  esperados: [indiceRe('COLLECTION', 'arquivos', ['resizeState ASC'])],
  minIndexesClassico: 1,
});

/* ------------------------- 3 + 4. mensagem refcounts ------------------------- */

// Mirrors MENSAGEM_ARQUIVO_REF_FIELDS / mensagemArquivoRefValues (packages/schemas)
// and buildMensagemArquivoReferenceQuery / buildWhatsappVinculoArquivoReferenceQuery
// (src/arquivos/arquivoOrphanSweep.ts) — WITHOUT their `select()` (see header).
const mensagemArquivoRefFields = [
  'anexoStorage',
  'audio.audio',
  'image.image',
  'video.video',
  'sticker.sticker',
  'genericDocument.genericDocument',
];
const refcountMensagem = (arquivoId) =>
  db
    .collectionGroup('mensagem')
    .where(
      Filter.or(
        ...mensagemArquivoRefFields.map((field) =>
          Filter.where(field, 'in', [`arquivos/${arquivoId}`, `documents/arquivos/${arquivoId}`]),
        ),
      ),
    )
    .limit(1);
const refcountVinculo = (arquivoId) =>
  db.collectionGroup('mensagens').where('arquivoId', '==', arquivoId).limit(1);

// The shipped probe id matches nothing, and a 0-row proxy has no plan — so the
// widened form asks with an arquivo id that IS referenced, found through the
// same indexes (each a one-row read).
async function idReferenciadoPorMensagem() {
  for (const field of mensagemArquivoRefFields) {
    const snap = await db
      .collectionGroup('mensagem')
      .where(field, '>', '')
      .orderBy(field)
      .limit(1)
      .select(field)
      .get();
    const valor = snap.docs[0]?.get(field);
    if (typeof valor === 'string' && valor) return valor.split('/').pop() ?? null;
  }
  return null;
}
async function idReferenciadoPorVinculo() {
  const snap = await db
    .collectionGroup('mensagens')
    .where('arquivoId', '>', '')
    .orderBy('arquivoId')
    .limit(1)
    .select('arquivoId')
    .get();
  const valor = snap.docs[0]?.get('arquivoId');
  return typeof valor === 'string' && valor ? valor : null;
}

const probeArquivoId = process.env.ARQUIVO_SWEEP_PROBE_ID ?? '__arquivo_index_probe__';
const idMensagem = await idReferenciadoPorMensagem();
await verificar('mensagem media refcount — collectionGroup(mensagem) OR six ref fields limit 1', {
  consulta: refcountMensagem(probeArquivoId),
  alternativas:
    idMensagem == null
      ? []
      : [
          {
            rotulo: 'widened: an arquivo id a mensagem references',
            query: refcountMensagem(idMensagem),
          },
        ],
  esperados: mensagemArquivoRefFields.map((field) =>
    indiceRe('COLLECTION_GROUP', 'mensagem', [`${field} ASC`]),
  ),
  minIndexesClassico: mensagemArquivoRefFields.length,
});
const idVinculo = await idReferenciadoPorVinculo();
await verificar('pending-contact media refcount — collectionGroup(mensagens) arquivoId limit 1', {
  consulta: refcountVinculo(probeArquivoId),
  alternativas:
    idVinculo == null
      ? []
      : [
          {
            rotulo: 'widened: an arquivo id a vínculo references',
            query: refcountVinculo(idVinculo),
          },
        ],
  esperados: [indiceRe('COLLECTION_GROUP', 'mensagens', ['arquivoId ASC'])],
  minIndexesClassico: 1,
});

/* ------------------- 5. the round-robin page (#234, #1874) ------------------- */

// fetchArquivoPage verbatim (src/arquivos/arquivoOrphanSweep.ts).
const pagina = (lastKey) => {
  let query = db.collection('arquivos').orderBy(FieldPath.documentId()).limit(BATCH_LIMIT);
  if (lastKey !== null) query = query.startAfter(lastKey);
  return query;
};
/**
 * The page's verdict is the shared `julgarPaginaPorChave` (explainPlan.mjs, unit-
 * tested against this very page's staging plans, before and after its key index):
 * it must ride `arquivos(__name__ ASC)`, with no sort cutting its input, reading
 * at most the page. A page that reads more pays a scan of the collection on every
 * 48h tick for 100 rows.
 */
function julgarPagina(label, plano) {
  imprimirContadores(plano, console);
  const usados = indicesUsados(parseAccessNodes(plano));
  console.log(
    `  indexes ridden: ${usados.length === 0 ? '(none — identifier-less scan)' : usados.join(' | ')}`,
  );
  const veredicto = julgarPaginaPorChave(plano, {
    escopo: 'COLLECTION',
    colecao: 'arquivos',
    pagina: BATCH_LIMIT,
  });
  for (const m of veredicto.motivos) fail(`${label}: [${m.codigo}] ${m.mensagem}`);
  if (veredicto.motivos.length === 0) console.log(`PASS  ${label}: ${veredicto.detalhe}`);
}

console.log(
  '\n=== round-robin page — arquivos orderBy(__name__) limit 100 [startAfter(lastKey)] ===',
);
{
  const metrics = await explainClassico(pagina(null));
  if (metrics != null) {
    console.log('indexesUsed:', JSON.stringify(metrics.planSummary?.indexesUsed ?? [], null, 2));
    console.log('(classic plan — a Standard database serves key order natively)');
  } else {
    console.log('NOTE  classic explain refused by Enterprise — explaining the PROXY');
    const total = (await db.collection('arquivos').count().get()).data().count;
    console.log(`arquivos in this database: ${total}`);
    const p1 = await explainProxy(db, 'page 1 (no cursor)', pagina(null), console);
    if (p1.plano == null) {
      naoVerificadas.push('round-robin page');
      console.warn('UNVERIFIED  round-robin page: arquivos is empty, so no plan to judge');
    } else {
      julgarPagina('round-robin page 1', p1.plano);
      const ultimo = p1.linhas[p1.linhas.length - 1]?.ref?.id ?? null;
      if (p1.linhas.length === BATCH_LIMIT && ultimo != null) {
        const p2 = await explainProxy(
          db,
          'page 2 (startAfter page 1’s last key)',
          pagina(ultimo),
          console,
        );
        if (p2.plano == null) console.log('  (no plan: page 2 is empty — the cursor would wrap)');
        else julgarPagina('round-robin page 2 (cursor)', p2.plano);
      } else {
        console.log('  (page 1 was the whole collection — no cursor page to probe)');
      }
    }
  }
}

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
console.log('\n✅ every sweep query index-backed');
process.exit(0);
