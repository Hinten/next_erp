/* eslint-disable no-console -- CLI script: stdout is the interface */
import { existsSync, readFileSync, realpathSync } from 'node:fs';
import { dirname, isAbsolute, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { cert, initializeApp } from 'firebase-admin/app';
import { FieldPath, getFirestore } from 'firebase-admin/firestore';

// The Enterprise plan reader and the key-page verdict live in ONE module, shared
// with the arquivo sweep's and the Mercado Livre stock gates (the #1369 rule).
// Plain `.mjs`, so bare node imports it by relative path.
import {
  contadoresDoCabecalho,
  indicesUsados,
  julgarPaginaPorChave,
  parseAccessNodes,
} from '../../../apps/mercado-livre/lib/firebase/explainPlan.mjs';

// Live check that every migration walk by document key rides its declared key
// index (#1895) — run it after an index deploy and BEFORE the migrations, on the
// project they will run against (staging rehearsal; the NEW project inside the
// cutover window, right after #1208's "Deploy indexes" step).
//
// Why: Firestore Enterprise creates NO index by itself, not even on the document
// key. The migrations page whole collections with `orderBy(documentId())`, and
// without a `__name__ ASC` index each page walks some other index end to end and
// sorts in memory — #1874 measured 313 index rows read per page of 100. That is
// a walk of N²/page instead of N, inside the window. `key-walks.json` lists every
// walk; `src/keyWalks.indexes.test.ts` pins it against the source and
// `firestore.indexes.json` offline; this proves the planner actually uses them.
//
// For each (collection, scope) in key-walks.json it explains page 1 and — when
// page 1 is full — a cursor page, through the SDK's pipeline translation
// (`createFrom`; Enterprise refuses classic `explain()`), and judges each with
// `julgarPaginaPorChave`: on the key index, no sort cutting its input, at most the
// page read. `analyze` EXECUTES each page (billed as a normal read: ≤ 2 pages per
// collection).
//
//   node --env-file=../../.env.local scripts/check-key-walks.mjs --project <id> [--page 300] [--only <collection>] [--plans]
//
// Credentials as every migration takes them (src/admin.ts): FIREBASE_SERVICE_ACCOUNT_PATH
// (relative to the cwd or the repo root) or FIREBASE_SERVICE_ACCOUNT (inline JSON).
// `--project` is REQUIRED and must match the service account — never inferred.
// Database: FIREBASE_DATABASE_ID ?? 'default'.
//
// Exit code: 1 when any walk FAILS, 2 when none fails but some collection is
// empty (no rows ⇒ no plan ⇒ unverified), 0 only when every probed walk is proven.
// 1 also covers a usage error, raised BEFORE any credential is read: an unknown
// flag (`--plan`, `--only=x`), a flag with no value or one that swallowed the
// next flag (`--only --plans`), a repeated flag, a bad `--page`, and an `--only`
// that names no collection in key-walks.json (a typo or the wrong case). Without
// that last check a mistyped `--only` probed nothing and still printed ✅ with
// exit 0 — read inside the window as proof for the walk the operator meant.
//
// A row with `parent` is a per-parent SUBCOLLECTION walk (`<parent>/{id}/<collection>`,
// COLLECTION scope). The probe below builds a ROOT `collection(<collection>)`,
// which for such a row is empty and says nothing about the walk, so the row is
// listed as NOT PROBED, counts toward no exit code, and its index is confirmed
// READY in the project's index list instead (amazon-tokenoaut-legado.README.md).

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '../../..');

const FLAGS_COM_VALOR = new Set(['project', 'page', 'only']);
const FLAGS_BOOLEANAS = new Set(['plans']);
const FLAGS_CONHECIDAS = [...FLAGS_COM_VALOR, ...FLAGS_BOOLEANAS].map((f) => `--${f}`).join(', ');

/**
 * Parses the CLI arguments (`process.argv.slice(2)`). Pure: returns either the
 * options or the usage error, never exits. Anything it does not recognise is an
 * error — a silently ignored flag is how a check reports less than the operator
 * asked for.
 *
 * @param {readonly string[]} argv
 * @returns {{ erro: string, opcoes: null } | { erro: null, opcoes: { projectId: string, page: number, only: string | null, imprimirPlanos: boolean } }}
 */
export function lerArgs(argv) {
  /** @type {Map<string, string | true>} */
  const valores = new Map();
  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i] ?? '';
    if (!token.startsWith('--')) {
      return {
        erro: `unexpected argument "${token}"; known flags: ${FLAGS_CONHECIDAS}`,
        opcoes: null,
      };
    }
    const nome = token.slice(2);
    if (!FLAGS_COM_VALOR.has(nome) && !FLAGS_BOOLEANAS.has(nome)) {
      const dica = nome.includes('=') ? ' (write `--flag value`, not `--flag=value`)' : '';
      return {
        erro: `unknown flag "${token}"${dica}; known flags: ${FLAGS_CONHECIDAS}`,
        opcoes: null,
      };
    }
    if (valores.has(nome)) return { erro: `${token} given more than once`, opcoes: null };
    if (FLAGS_BOOLEANAS.has(nome)) {
      valores.set(nome, true);
      continue;
    }
    const valor = argv[i + 1];
    if (valor == null || valor.trim() === '' || valor.startsWith('--')) {
      return {
        erro: `${token} needs a value (got ${valor == null ? 'nothing' : `"${valor}"`})`,
        opcoes: null,
      };
    }
    valores.set(nome, valor);
    i += 1;
  }
  const projectId = valores.get('project');
  if (typeof projectId !== 'string') {
    return {
      erro: '--project <id> is required (never inferred from the environment).',
      opcoes: null,
    };
  }
  const paginaBruta = valores.get('page');
  const page = Number(typeof paginaBruta === 'string' ? paginaBruta : '300');
  if (!Number.isInteger(page) || page < 1) {
    return { erro: `--page must be a positive integer, got ${String(paginaBruta)}`, opcoes: null };
  }
  const only = valores.get('only');
  return {
    erro: null,
    opcoes: {
      projectId,
      page,
      only: typeof only === 'string' ? only : null,
      imprimirPlanos: valores.get('plans') === true,
    },
  };
}

/**
 * @typedef {{ script: string, collection: string, scope: 'COLLECTION' | 'COLLECTION_GROUP', parent?: string }} Caminhada
 * @typedef {{ collection: string, scope: Caminhada['scope'], scripts: string[] }} Alvo
 * @typedef {{ rotulo: string, collection: string, scripts: string[] }} NaoSondada
 */

/**
 * Splits key-walks.json into the walks to probe — distinct (collection, scope),
 * with the scripts that walk each — and the per-parent subcollection walks
 * (`parent` set), listed but never probed (see the header). `only` filters by the
 * EXACT collection name, as key-walks.json spells it (case-sensitive).
 *
 * @param {readonly Caminhada[]} walks
 * @param {string | null} only
 * @returns {{ alvos: Map<string, Alvo>, naoSondadas: Map<string, NaoSondada> }}
 */
export function selecionarAlvos(walks, only) {
  /** @type {Map<string, Alvo>} */
  const alvos = new Map();
  /** @type {Map<string, NaoSondada>} */
  const naoSondadas = new Map();
  for (const w of walks) {
    if (only != null && w.collection !== only) continue;
    if (w.parent != null) {
      const rotulo = `${w.parent}/{id}/${w.collection}`;
      const n = naoSondadas.get(rotulo) ?? { rotulo, collection: w.collection, scripts: [] };
      n.scripts.push(w.script);
      naoSondadas.set(rotulo, n);
      continue;
    }
    const k = `${w.scope} ${w.collection}`;
    const alvo = alvos.get(k) ?? { collection: w.collection, scope: w.scope, scripts: [] };
    alvo.scripts.push(w.script);
    alvos.set(k, alvo);
  }
  return { alvos, naoSondadas };
}

/**
 * The usage error for an `--only` that selected nothing, or null. A selection of
 * zero walks probes nothing and would otherwise end in ✅ / exit 0.
 *
 * @param {readonly Caminhada[]} walks
 * @param {string | null} only
 * @param {{ alvos: Map<string, Alvo>, naoSondadas: Map<string, NaoSondada> }} selecao
 * @returns {string | null}
 */
export function erroDeSelecaoVazia(walks, only, { alvos, naoSondadas }) {
  if (only == null || alvos.size + naoSondadas.size > 0) return null;
  const conhecidas = [...new Set(walks.map((w) => w.collection))].sort();
  return `--only: no walk named "${only}" in key-walks.json (names are case-sensitive); known: ${conhecidas.join(', ')}`;
}

/** @returns {Caminhada[]} */
function lerCaminhadas() {
  return JSON.parse(readFileSync(new URL('../key-walks.json', import.meta.url), 'utf8')).walks;
}

function contaDeServico() {
  const inline = process.env.FIREBASE_SERVICE_ACCOUNT?.trim();
  const caminho = process.env.FIREBASE_SERVICE_ACCOUNT_PATH?.trim();
  if (caminho) {
    const candidatos = isAbsolute(caminho)
      ? [caminho]
      : [resolve(caminho), resolve(repoRoot, caminho)];
    const achado = candidatos.find((c) => existsSync(c));
    if (achado == null)
      throw new Error(`Service account not found. Tried: ${candidatos.join(', ')}`);
    return JSON.parse(readFileSync(achado, 'utf8'));
  }
  if (inline) return JSON.parse(inline);
  throw new Error('Provide FIREBASE_SERVICE_ACCOUNT_PATH or FIREBASE_SERVICE_ACCOUNT.');
}

/** A server-side rejection carries a numeric gRPC status; anything else is a bug here. */
function isGrpcCodedError(err) {
  if (!(err instanceof Error)) return false;
  const code = /** @type {{ code?: unknown }} */ (err).code;
  return typeof code === 'number' && Number.isInteger(code) && code >= 1 && code <= 16;
}

/** The walk's page, as every migration builds it — minus any `select()` (createFrom quirk). */
function pagina(db, PAGE, { collection, scope }, cursor) {
  const base =
    scope === 'COLLECTION_GROUP' ? db.collectionGroup(collection) : db.collection(collection);
  let q = base.orderBy(FieldPath.documentId()).limit(PAGE);
  if (cursor != null) q = q.startAfter(cursor);
  return q;
}

async function explicar(db, query) {
  try {
    const snap = await db
      .pipeline()
      .createFrom(query)
      .execute({ explainOptions: { mode: 'analyze', outputFormat: 'text' } });
    const plano = snap.explainStats?.text ?? '';
    return { plano: plano.trim() === '' ? null : plano, linhas: snap.results, erro: null };
  } catch (err) {
    if (!isGrpcCodedError(err)) throw err;
    return { plano: null, linhas: [], erro: err.message };
  }
}

async function main() {
  const { erro, opcoes } = lerArgs(process.argv.slice(2));
  if (erro != null) {
    console.error(erro);
    process.exit(1);
  }
  const { projectId, page: PAGE, only, imprimirPlanos } = opcoes;
  if (process.env.FIRESTORE_EMULATOR_HOST) {
    console.error(
      'FIRESTORE_EMULATOR_HOST is set — the Standard emulator has no Enterprise plans.',
    );
    process.exit(1);
  }

  // The selection is decided BEFORE any credential is read: a typo'd `--only`
  // fails here, without touching a project.
  const walks = lerCaminhadas();
  const selecao = selecionarAlvos(walks, only);
  const erroSelecao = erroDeSelecaoVazia(walks, only, selecao);
  if (erroSelecao != null) {
    console.error(erroSelecao);
    process.exit(1);
  }
  const { alvos, naoSondadas } = selecao;

  const sa = contaDeServico();
  if (sa.project_id && sa.project_id !== projectId) {
    console.error(
      `Service account project "${sa.project_id}" does not match --project "${projectId}" — refusing.`,
    );
    process.exit(1);
  }
  const app = initializeApp({ credential: cert(sa), projectId }, 'check-key-walks');
  const db = getFirestore(app, process.env.FIREBASE_DATABASE_ID?.trim() || 'default');

  const falhas = [];
  const vazias = [];

  for (const alvo of alvos.values()) {
    const rotulo = `${alvo.scope === 'COLLECTION_GROUP' ? 'collectionGroup' : 'collection'}(${alvo.collection})`;
    const paginas = [{ nome: 'page 1', cursor: null }];
    for (let i = 0; i < paginas.length; i += 1) {
      const { nome, cursor } = paginas[i];
      const { plano, linhas, erro } = await explicar(db, pagina(db, PAGE, alvo, cursor));
      if (erro != null) {
        falhas.push(`${rotulo} ${nome}`);
        console.error(`FAIL  ${rotulo} ${nome}: the proxy was refused — ${erro}`);
        continue;
      }
      if (plano == null) {
        if (i === 0) {
          vazias.push(rotulo);
          console.warn(
            `EMPTY ${rotulo}: no rows, so no plan — unverified (walked by ${alvo.scripts.join(', ')})`,
          );
        }
        continue;
      }
      const c = contadoresDoCabecalho(plano);
      const v = julgarPaginaPorChave(plano, {
        escopo: alvo.scope,
        colecao: alvo.collection,
        pagina: PAGE,
      });
      // Entity rows too: a TableScan (no index at all) prints no index counter, and
      // its cost is whole DOCUMENTS read — the worst shape this can find.
      const resumo =
        `returned ${c['results returned'] ?? '?'}, index rows scanned ${c['index row scanned'] ?? '-'}, ` +
        `entity rows scanned ${c['entity row scanned'] ?? '-'}, read units ${c['read units'] ?? '?'} — ` +
        `rides ${indicesUsados(parseAccessNodes(plano)).join(' | ') || '(no index: a table scan)'}`;
      if (v.motivos.length === 0) {
        console.log(`PASS  ${rotulo} ${nome}: ${resumo}`);
        if (imprimirPlanos) console.log(plano);
      } else {
        falhas.push(`${rotulo} ${nome}`);
        console.error(`FAIL  ${rotulo} ${nome}: ${resumo}`);
        for (const m of v.motivos) console.error(`      [${m.codigo}] ${m.mensagem}`);
        console.error(plano);
      }
      // A full first page means a second one exists: probe the CURSOR too — a
      // cursor tested per entry instead of seeked is the quadratic walk in disguise.
      const ultima = linhas[linhas.length - 1]?.ref ?? null;
      if (i === 0 && linhas.length === PAGE && ultima != null) {
        paginas.push({ nome: 'page 2 (cursor)', cursor: ultima });
      }
    }
  }

  for (const n of naoSondadas.values()) {
    console.warn(
      `NOT PROBED collection(${n.rotulo}): a per-parent subcollection walk; a root ` +
        `collection(${n.collection}) plans nothing for it. Confirm ${n.collection}(__name__ ASC) ` +
        `shows READY in the project's index list (walked by ${n.scripts.join(', ')})`,
    );
  }
  const semSonda = [...naoSondadas.keys()];

  console.log(
    `\n${alvos.size} walked collection(s); ${falhas.length} failing page(s); ${vazias.length} empty; ` +
      `${semSonda.length} per-parent subcollection walk(s) not probed.`,
  );
  if (falhas.length > 0) {
    console.error(`❌ ${falhas.join('; ')}`);
    process.exit(1);
  }
  if (vazias.length > 0) {
    console.warn(`⚠️  no failure, but unverified (empty): ${vazias.join('; ')}`);
    process.exit(2);
  }
  console.log(
    semSonda.length === 0
      ? '✅ every migration key walk rides its key index'
      : `✅ every probed migration key walk rides its key index; confirm READY by hand for: ${semSonda.join('; ')}`,
  );
  process.exit(0);
}

/**
 * True when this file is the process's entry point, so a test can import the
 * pure helpers above without running a probe. Both sides go through realpath:
 * node runs the main module from its real path while `argv[1]` keeps the path as
 * typed, and a mismatch here would turn every run into a silent no-op.
 */
function executadoDiretamente() {
  const entrada = process.argv[1];
  if (entrada == null || !existsSync(entrada)) return false;
  return realpathSync(entrada) === realpathSync(fileURLToPath(import.meta.url));
}

if (executadoDiretamente()) await main();
