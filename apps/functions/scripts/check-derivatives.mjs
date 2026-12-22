/* eslint-disable no-console -- CLI script: stdout is the interface */
import { initializeApp } from 'firebase-admin/app';
import { getFirestore } from 'firebase-admin/firestore';

// Live, READ-ONLY diagnostic for "some produtos show no thumbnail".
//
// The symptom is a produto whose photo renders inside the editor's Imagens tab
// but not in the /produtos list. That means the ORIGINAL `arquivos` doc is fine
// and the DERIVATIVE doc (`<produtoId>_<hash>_200`) is missing — the 200/400/
// jpeg documents `resizeProductImage` is supposed to create. This script answers
// which of the two possible causes is in play:
//
//   A. REGRESSION — derivatives used to be produced and stopped. Working
//      produtos have real derivative docs.
//   B. NEVER WORKED here — no derivative has ever been produced in this project,
//      and the produtos that look fine are only the LEGACY ones, whose
//      derivative refs are null so readers correctly use the original.
//
// The `derivativeRefResolves` count below separates them: non-zero ⇒ A, zero ⇒ B.
//
// It writes NOTHING. Run it against a live project (the emulator has neither the
// data nor Enterprise semantics):
//
//   GOOGLE_APPLICATION_CREDENTIALS=<sa.json> \
//   FIREBASE_PROJECT_ID=veste-france-debug \
//   node apps/functions/scripts/check-derivatives.mjs
//
// Targets the named `default` database (Firestore Enterprise; see deploy gotcha
// #8 in apps/functions/CLAUDE.md), overridable via FIREBASE_DATABASE_ID.
//
// ⚠️ COST. This Enterprise edition auto-creates NO index and bills DATA SCANNED.
// `arquivos(resizeState)` is declared in firestore.indexes.json (since the
// 2026-12 read-cost audit), so once that index is DEPLOYED the pending query
// below is an index seek over the 'pending' and 'failed' entries only. On a
// project where it is not deployed yet, the query SCANS the whole arquivos
// collection on every run: its `limit()` bounds the RESULTS, not the data
// scanned. Prove which one you have with check-sweep-indexes.mjs (section 6).
// Its `select()` trims what comes
// back over the wire, not what is billed. The produto sample is index-backed
// (implicit key order over the declared `produtos(__name__ ASC)`), projected to
// the two fields read, and its arquivo lookups are point reads batched into at
// most two `getAll` round trips. PRODUTO_SAMPLE is a sample, not a census —
// raise it deliberately.

const projectId = process.env.FIREBASE_PROJECT_ID ?? 'veste-france-debug';
const databaseId = process.env.FIREBASE_DATABASE_ID ?? 'default';
// Guarded like the sibling `check-sweep-indexes.mjs`: a non-numeric value would
// otherwise reach `.limit(NaN)` and die with "Value for argument limit is not a
// valid integer" from the Admin SDK before printing anything useful. A
// non-positive value is refused for the same reason.
const amostra = (nome, padrao) => {
  const bruto = Number(process.env[nome]);
  return Number.isInteger(bruto) && bruto > 0 ? bruto : padrao;
};
const PENDING_SAMPLE = amostra('PENDING_SAMPLE', 200);
const PRODUTO_SAMPLE = amostra('PRODUTO_SAMPLE', 200);

const app = initializeApp({ projectId });
const db = getFirestore(app, databaseId);

console.log(`project=${projectId} database=${databaseId}`);

/* ------------------------------------------------------------------------- */
/* 1. The resize backlog                                                      */
/* ------------------------------------------------------------------------- */

// `uploadProductImage` stamps every original `resizeState: 'pending'`;
// `processProductOriginal` flips it to 'done'. So a pending doc is an original
// whose derivatives were never finished — by the trigger OR by the 48h
// `reconcileProductImages` sweep, which reads exactly the 'pending' half of this
// query. 'failed' = sharp could not decode the original (HEVC-coded HEIC, a
// corrupt file): it left the sweep's queue for good and needs a re-upload as JPG
// (the picker now converts HEIC in the browser) — or, once a sharp that decodes
// it is deployed, a reset to 'pending'. Both halves come from ONE scan: an `in`
// over the same unindexed field costs what the old equality did.
const pendentes = await db
  .collection('arquivos')
  .where('resizeState', 'in', ['pending', 'failed'])
  .limit(PENDING_SAMPLE)
  .select('criadoEm', 'resizeState', 'contentType')
  .get();

let pendingCount = 0;
let maisAntigo = null;
const falhasPorTipo = new Map();
for (const doc of pendentes.docs) {
  if (doc.get('resizeState') === 'failed') {
    const tipo = doc.get('contentType') ?? '(sem contentType)';
    falhasPorTipo.set(tipo, (falhasPorTipo.get(tipo) ?? 0) + 1);
    continue;
  }
  pendingCount += 1;
  const criadoEm = doc.get('criadoEm');
  if (typeof criadoEm === 'number' && (maisAntigo === null || criadoEm < maisAntigo)) {
    maisAntigo = criadoEm;
  }
}

console.log(`\n=== resize backlog (arquivos where resizeState in ['pending', 'failed']) ===`);
console.log(`pending:`, pendingCount);
if (maisAntigo !== null) {
  // criadoEm is microseconds since epoch.
  const data = new Date(maisAntigo / 1000);
  const idadeHoras = (Date.now() - maisAntigo / 1000) / 3_600_000;
  console.log(`oldest pending: ${data.toISOString()} (${idadeHoras.toFixed(1)}h ago)`);
  console.log(
    idadeHoras > 48
      ? '  ⚠️  older than one sweep interval — the 48h reconcileProductImages is NOT healing these'
      : '  within the 48h sweep window — could still be normal lag',
  );
}
const totalFalhas = [...falhasPorTipo.values()].reduce((a, b) => a + b, 0);
console.log(`failed (undecodable originals):`, totalFalhas);
for (const [tipo, n] of falhasPorTipo) console.log(`  ${tipo}: ${n}`);
if (pendentes.size === PENDING_SAMPLE) {
  console.log(
    `  ⚠️  hit the cap (${PENDING_SAMPLE}, both states together) — the real numbers are larger`,
  );
}

/* ------------------------------------------------------------------------- */
/* 2. What the /produtos list actually resolves                               */
/* ------------------------------------------------------------------------- */

// Projected to the two fields read below. `fotos[0]` cannot be projected on its
// own, so the whole `fotos` array still comes back — the saving is every OTHER
// produto field (videos, anexos, price maps, …).
const produtos = await db.collection('produtos').select('fotos', 'sku').limit(PRODUTO_SAMPLE).get();

const contagem = {
  semFoto: 0,
  /** Legacy foto: derivative refs are null, so readers use the original. Renders. */
  legacyNullRef: 0,
  /** Optimistic derivative ref whose document EXISTS. Renders. Proves hypothesis A. */
  derivativeRefResolves: 0,
  /** Optimistic derivative ref pointing at a doc that does NOT exist. THE BUG. */
  derivativeRefDangling: 0,
  /** Dangling derivative AND the original is gone too — a genuinely lost photo. */
  originalAlsoMissing: 0,
};
const exemplos = [];

const idDaRef = (ref) => {
  if (typeof ref !== 'string' || ref === '') return null;
  const segs = ref.split('/').filter(Boolean);
  const last = segs[segs.length - 1];
  return last && last.length > 0 ? last : null;
};

/**
 * Point-read arquivo docs by id in ONE `getAll` round trip (instead of one awaited
 * `get()` each), field-masked to what the caller reads. Duplicate ids are read
 * once. Returns id → snapshot.
 */
async function lerArquivos(ids, campos) {
  const unicos = [...new Set(ids)];
  if (unicos.length === 0) return new Map();
  const refs = unicos.map((id) => db.collection('arquivos').doc(id));
  const snaps = await db.getAll(...refs, { fieldMask: campos });
  return new Map(snaps.map((snap) => [snap.id, snap]));
}

// Pass 1 — classify every produto from its cover foto, in sample order.
const fotos = [];
for (const produtoDoc of produtos.docs) {
  const foto = produtoDoc.get('fotos')?.[0];
  if (!foto) {
    contagem.semFoto += 1;
    continue;
  }
  const derivadoId = idDaRef(foto.arquivo200pxOuterRef) ?? idDaRef(foto.arquivo400pxOuterRef);
  const originalId = idDaRef(foto.arquivoOuterRef);
  if (derivadoId === null) {
    contagem.legacyNullRef += 1;
    continue;
  }
  fotos.push({ produtoDoc, derivadoId, originalId });
}

// Pass 2 — every named derivative in one round trip; then the ORIGINALS, only of
// the produtos whose derivative dangles (as before: an original behind a
// resolving derivative is never read), in a second one. Never merged into one
// call — that would read originals this diagnostic has no use for.
const derivados = await lerArquivos(
  fotos.map((f) => f.derivadoId),
  ['url'],
);
const pendurados = fotos.filter(({ derivadoId }) => {
  const snap = derivados.get(derivadoId);
  return !(snap?.exists && snap.get('url'));
});
const originais = await lerArquivos(
  pendurados.flatMap((f) => (f.originalId ? [f.originalId] : [])),
  ['url', 'resizeState', 'filepath', 'filename'],
);

// Pass 3 — the counts and the first five exemplos, in the same produto order
// the per-produto loop used, so the report is unchanged.
contagem.derivativeRefResolves = fotos.length - pendurados.length;
for (const { produtoDoc, derivadoId, originalId } of pendurados) {
  contagem.derivativeRefDangling += 1;
  const originalSnap = originalId ? (originais.get(originalId) ?? null) : null;
  const originalOk = originalSnap?.exists && originalSnap.get('url');
  if (!originalOk) contagem.originalAlsoMissing += 1;
  if (exemplos.length < 5) {
    exemplos.push({
      produtoId: produtoDoc.id,
      sku: produtoDoc.get('sku') ?? null,
      derivadoAusente: derivadoId,
      original: originalId,
      originalIntacto: Boolean(originalOk),
      resizeStateDoOriginal: originalSnap?.get('resizeState') ?? null,
      objeto: originalSnap?.get('filepath')
        ? `${originalSnap.get('filepath')}/${originalSnap.get('filename')}`
        : null,
    });
  }
}

console.log(`\n=== cover photos over ${produtos.size} produtos (sample) ===`);
console.log(contagem);

console.log(`\n=== verdict ===`);
if (contagem.derivativeRefDangling === 0) {
  console.log('No dangling derivative refs in this sample — look elsewhere, or widen the sample.');
} else if (contagem.derivativeRefResolves > 0) {
  console.log(
    'HYPOTHESIS A — REGRESSION. Some produtos DO have real derivative docs, so the resize ' +
      'function worked at some point and stopped. Compare the working and broken uploads by ' +
      'date, then check the function logs around the changeover.',
  );
} else {
  console.log(
    'HYPOTHESIS B — NEVER PRODUCED HERE. Not one derivative document resolved in this sample; ' +
      'every produto that looks fine is a LEGACY foto with null derivative refs. Treat this as ' +
      '"resizeProductImage has never successfully run against this project", and check the ' +
      'deploy/region/bucket before looking for a regression.',
  );
}
if (contagem.originalAlsoMissing > 0) {
  console.log(
    `⚠️  ${contagem.originalAlsoMissing} produto(s) have NO usable arquivo at all — the original ` +
      'is gone too. Those are real lost photos, not a resize gap, and the reader fallback ' +
      'cannot save them.',
  );
}
if (exemplos.length > 0) {
  console.log('\nsamples to spot-check in the console:');
  console.log(JSON.stringify(exemplos, null, 2));
}

console.log('\nNothing was written.');
