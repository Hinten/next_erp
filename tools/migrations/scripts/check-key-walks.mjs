/* eslint-disable no-console -- CLI script: stdout is the interface */
import { existsSync, readFileSync, realpathSync } from 'node:fs';
import { dirname, isAbsolute, resolve } from 'node:path';
import { Transform } from 'node:stream';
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
// THE LOST PLAN. `@google-cloud/firestore` 9.4.1 (`pipeline-util.js`, `_stream`)
// copies `explainStats` only from a response message that carries rows. The API
// sends the stats on the LAST message, and "if the query does not return any
// results, a response with `explain_stats` and no `results` will still be sent"
// (google/firestore/v1/firestore.proto, ExecutePipelineResponse). So the SDK
// drops the plan twice over: (1) a zero-row answer, which is one row-less
// message; (2) a page whose rows filled earlier messages, so the stats came alone
// in a trailing row-less one — `collectionGroup(prodshopee)`, page of 300, on the
// cutover night (2026-12-11): every row came back, no plan did, and this probe
// called it EMPTY. "No rows ⇒ no plan" was never a server fact; it was this bug.
// Two layers recover the plan, then one refuses to guess:
//   1. `escutarPlanoBruto` taps the raw `executePipeline` stream on THIS probe's
//      Firestore instance and keeps the last `explainStats` it carried;
//   2. a page that still has rows and no plan is re-run at the same cursor with
//      a smaller limit (`RECUOS_DE_LIMITE`), and the first one with a plan is
//      judged — the PASS/FAIL line names the limit it was judged at;
//   3. rows and no plan at every size is a FAIL that says PLAN LOST — the walk is
//      UNPROVEN, not proven bad; never EMPTY, which the allow-list could wave by.
// `src/checkKeyWalks.planoBruto.test.ts` reproduces the drop against the
// installed SDK offline; if an SDK upgrade fixes it, that test says so.
//
// Exit code: 1 when any walk FAILS (PLAN LOST included), 2 when none fails but
// some collection is EMPTY — page 1 returned 0 rows, so there is nothing to walk
// and nothing proven — and 0 only when every probed walk is proven. Every line
// that judges or reports a page prints its row count.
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

/**
 * Smaller limits a page with rows and no plan is re-run at, same cursor, in this
 * order (only those below the rows it returned: a limit at or above that count
 * returns the same rows, so the same split, again).
 */
export const RECUOS_DE_LIMITE = Object.freeze([100, 30, 10]);

const TIPO_STRING_VALUE = 'type.googleapis.com/google.protobuf.StringValue';

/**
 * The plan text inside a raw `explainStats.data` — a `google.protobuf.Any`
 * wrapping a `StringValue` when `outputFormat: 'text'` was asked for (the shape
 * the SDK's public `ExplainStats.rawData` documents). A `StringValue` is field 1,
 * length-delimited: byte 0x0A, a varint length, the UTF-8 bytes; the empty
 * string encodes as no bytes at all. Null for any other type or a malformed
 * buffer — never a guess.
 *
 * @param {{ type_url?: unknown, typeUrl?: unknown, value?: unknown } | null | undefined} dados
 * @returns {string | null}
 */
export function textoDoPlanoBruto(dados) {
  const tipo = dados?.type_url ?? dados?.typeUrl;
  const bytes = dados?.value;
  if (tipo !== TIPO_STRING_VALUE || !(bytes instanceof Uint8Array)) return null;
  if (bytes.length === 0) return '';
  if (bytes[0] !== 0x0a) return null;
  let tamanho = 0;
  let i = 1;
  for (let deslocamento = 0; ; deslocamento += 7) {
    // Past the end reads as 0, which ends the varint; the exact-length check
    // below then refuses the buffer — as it refuses any absurd length.
    const byte = bytes[i] ?? 0;
    i += 1;
    tamanho += (byte & 0x7f) * 2 ** deslocamento;
    if ((byte & 0x80) === 0) break;
  }
  if (i + tamanho !== bytes.length) return null;
  return Buffer.from(bytes.buffer, bytes.byteOffset + i, tamanho).toString('utf8');
}

/**
 * Taps every `executePipeline` stream of ONE Firestore instance and keeps the
 * last `explainStats` it carried — whatever message it came in, row-less
 * included, which is exactly the one the SDK drops (header).
 *
 * How: `requestStream` is the SDK's private transport funnel; `_stream` awaits
 * it, then attaches `error`/`end` listeners, resumes and pipes. An OWN property
 * on this instance shadows the prototype method — no other instance, no global
 * patch — and hands back a pass-through Transform that records and forwards each
 * message unchanged, with the source's errors forwarded intact (a gRPC code
 * stays readable). Every other method returns the SDK's own stream, untouched.
 *
 * Fragility, by design visible: it leans on one private name and the raw proto
 * field `explainStats.data`. If an SDK upgrade renames the funnel, the tap simply
 * sees no call — `chamadas()` stays 0, the probe says so, and the smaller-limit
 * retries still stand behind it. Null when the instance has no such method.
 *
 * @param {{ requestStream?: unknown }} db
 * @returns {{ reiniciar(): void, plano(): string | null, chamadas(): number } | null}
 */
export function escutarPlanoBruto(db) {
  const original = db.requestStream;
  if (typeof original !== 'function') return null;
  /** @type {{ type_url?: unknown, value?: unknown } | null} */
  let ultimo = null;
  let chamadas = 0;
  /** @this {unknown} @param {unknown} metodo @param {...unknown} resto */
  db.requestStream = async function requestStreamComEscuta(metodo, ...resto) {
    const fluxo = await original.call(this, metodo, ...resto);
    if (metodo !== 'executePipeline') return fluxo;
    chamadas += 1;
    const escuta = new Transform({
      objectMode: true,
      transform(mensagem, _codificacao, pronto) {
        const dados = mensagem?.explainStats?.data;
        if (dados?.value != null && dados.value.length > 0) ultimo = dados;
        pronto(null, mensagem);
      },
    });
    fluxo.on('error', (err) => escuta.destroy(err));
    fluxo.pipe(escuta);
    return escuta;
  };
  return {
    /** Forgets the previous execution: call it before each one. */
    reiniciar() {
      ultimo = null;
      chamadas = 0;
    },
    /** The plan text the executions since `reiniciar()` carried, or null. */
    plano() {
      return ultimo == null ? null : textoDoPlanoBruto(ultimo);
    },
    /** `executePipeline` streams that went through the tap since `reiniciar()`. */
    chamadas() {
      return chamadas;
    },
  };
}

/**
 * @typedef {{ plano: string | null, linhas: readonly unknown[], erro: string | null }} Explicacao
 * @typedef {{ limite: number, linhas: number, plano: boolean }} Tentativa
 * @typedef {(
 *   | { tipo: 'recusada', erro: string, tentativas: Tentativa[] }
 *   | { tipo: 'vazia', plano: string | null, tentativas: Tentativa[] }
 *   | { tipo: 'julgavel', explicacao: Explicacao & { plano: string }, limiteJulgado: number, linhas: readonly unknown[], tentativas: Tentativa[] }
 *   | { tipo: 'plano-perdido', linhas: readonly unknown[], tentativas: Tentativa[] }
 * )} DecisaoDaPagina
 */

/**
 * What one page of a walk can be judged on. Pure: `explicar(limite)` runs the
 * page at that limit (same cursor) and is the only I/O.
 *  - refused by the server → `recusada` (a FAIL, as before);
 *  - 0 rows → `vazia`: the ONLY road to EMPTY, plan or no plan;
 *  - rows with a plan → `julgavel` at that limit;
 *  - rows, no plan → re-run at each {@link RECUOS_DE_LIMITE} below the row count
 *    and judge the first that has rows AND a plan; none → `plano-perdido`.
 * `linhas` is always page 1's own rows at the full limit: the cursor for the next
 * page comes from them, never from a smaller retry.
 *
 * @param {{ limite: number, explicar: (limite: number) => Promise<Explicacao>, recuos?: readonly number[] }} entrada
 * @returns {Promise<DecisaoDaPagina>}
 */
export async function decidirPagina({ limite, explicar, recuos = RECUOS_DE_LIMITE }) {
  const primeira = await explicar(limite);
  /** @type {Tentativa[]} */
  const tentativas = [{ limite, linhas: primeira.linhas.length, plano: primeira.plano != null }];
  if (primeira.erro != null) return { tipo: 'recusada', erro: primeira.erro, tentativas };
  if (primeira.linhas.length === 0) return { tipo: 'vazia', plano: primeira.plano, tentativas };
  if (primeira.plano != null) {
    return {
      tipo: 'julgavel',
      explicacao: { ...primeira, plano: primeira.plano },
      limiteJulgado: limite,
      linhas: primeira.linhas,
      tentativas,
    };
  }
  for (const menor of recuos) {
    if (menor >= primeira.linhas.length) continue;
    const r = await explicar(menor);
    tentativas.push({ limite: menor, linhas: r.linhas.length, plano: r.plano != null });
    if (r.erro != null) return { tipo: 'recusada', erro: r.erro, tentativas };
    if (r.plano != null && r.linhas.length > 0) {
      return {
        tipo: 'julgavel',
        explicacao: { ...r, plano: r.plano },
        limiteJulgado: menor,
        linhas: primeira.linhas,
        tentativas,
      };
    }
  }
  return { tipo: 'plano-perdido', linhas: primeira.linhas, tentativas };
}

/**
 * What each attempt returned, e.g. `limit 300: 300 row(s), no plan; limit 100:
 * 100 row(s), plan`.
 *
 * @param {readonly Tentativa[]} tentativas
 */
export function descreverTentativas(tentativas) {
  return tentativas
    .map((t) => `limit ${t.limite}: ${t.linhas} row(s), ${t.plano ? 'plan' : 'no plan'}`)
    .join('; ');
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

/**
 * The walk's page, as every migration builds it — minus any `select()` (createFrom
 * quirk). Shrinking the rows with a projection to keep them in one message is NOT
 * a way out of the lost plan: it changes the plan being judged.
 */
function pagina(db, limite, { collection, scope }, cursor) {
  const base =
    scope === 'COLLECTION_GROUP' ? db.collectionGroup(collection) : db.collection(collection);
  let q = base.orderBy(FieldPath.documentId()).limit(limite);
  if (cursor != null) q = q.startAfter(cursor);
  return q;
}

/** @param {string | null | undefined} texto */
const textoOuNulo = (texto) => (texto == null || texto.trim() === '' ? null : texto);

/**
 * One analyze execution. The plan is the SDK's when it kept one, else the raw
 * stream's (`recuperado: true`); `escutou` is false when the tap saw no
 * `executePipeline` call at all — the SDK moved its transport (see the tap).
 */
async function explicar(db, escuta, query) {
  escuta?.reiniciar();
  try {
    const snap = await db
      .pipeline()
      .createFrom(query)
      .execute({ explainOptions: { mode: 'analyze', outputFormat: 'text' } });
    const doSdk = textoOuNulo(snap.explainStats?.text);
    const doFluxo = doSdk == null ? textoOuNulo(escuta?.plano()) : null;
    return {
      plano: doSdk ?? doFluxo,
      recuperado: doFluxo != null,
      escutou: escuta != null && escuta.chamadas() > 0,
      linhas: snap.results,
      erro: null,
    };
  } catch (err) {
    if (!isGrpcCodedError(err)) throw err;
    return { plano: null, recuperado: false, escutou: true, linhas: [], erro: err.message };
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
  const perdidos = [];
  const vazias = [];
  let recuperados = 0;
  let escutaMuda = false;
  const escuta = escutarPlanoBruto(db);
  if (escuta == null) {
    console.warn(
      'NOTE  this SDK exposes no requestStream to tap: a plan it drops can only be recovered ' +
        'by re-running the page at a smaller limit.',
    );
  }

  for (const alvo of alvos.values()) {
    const rotulo = `${alvo.scope === 'COLLECTION_GROUP' ? 'collectionGroup' : 'collection'}(${alvo.collection})`;
    const paginas = [{ nome: 'page 1', cursor: null }];
    for (let i = 0; i < paginas.length; i += 1) {
      const { nome, cursor } = paginas[i];
      const decisao = await decidirPagina({
        limite: PAGE,
        explicar: async (limite) => {
          const e = await explicar(db, escuta, pagina(db, limite, alvo, cursor));
          if (e.recuperado) recuperados += 1;
          if (escuta != null && !e.escutou) escutaMuda = true;
          return e;
        },
      });
      const trilha = descreverTentativas(decisao.tentativas);
      if (decisao.tipo === 'recusada') {
        falhas.push(`${rotulo} ${nome}`);
        console.error(
          `FAIL  ${rotulo} ${nome}: the proxy was refused — ${decisao.erro} (${trilha})`,
        );
        continue;
      }
      if (decisao.tipo === 'vazia') {
        if (i === 0) {
          vazias.push(rotulo);
          console.warn(
            `EMPTY ${rotulo}: 0 rows — nothing to walk, so unverified (walked by ${alvo.scripts.join(', ')})`,
          );
        } else {
          console.warn(
            `NOTE  ${rotulo} ${nome}: 0 rows after a full page 1 — the collection holds exactly ` +
              'one page, so its cursor is unverified',
          );
        }
        if (imprimirPlanos && decisao.plano != null) console.log(decisao.plano);
        continue;
      }
      if (decisao.tipo === 'plano-perdido') {
        falhas.push(`${rotulo} ${nome}`);
        perdidos.push(`${rotulo} ${nome}`);
        console.error(
          `FAIL  ${rotulo} ${nome}: PLAN LOST — ${decisao.linhas.length} row(s) came back but no plan ` +
            `did, at every limit tried (${trilha}). Not an index verdict: the walk is UNPROVEN, not ` +
            'proven bad. Re-run with --only; if it repeats, read the plan by hand.',
        );
      } else {
        const { explicacao, limiteJulgado } = decisao;
        const plano = explicacao.plano;
        const c = contadoresDoCabecalho(plano);
        const v = julgarPaginaPorChave(plano, {
          escopo: alvo.scope,
          colecao: alvo.collection,
          pagina: limiteJulgado,
        });
        const comoJulgada =
          `${explicacao.linhas.length} row(s) at limit ${limiteJulgado}` +
          (limiteJulgado === PAGE
            ? ''
            : ` (at ${PAGE}: ${decisao.linhas.length} row(s), plan lost)`) +
          (explicacao.recuperado ? ', plan recovered from the raw stream' : '');
        // Entity rows too: a TableScan (no index at all) prints no index counter, and
        // its cost is whole DOCUMENTS read — the worst shape this can find.
        const resumo =
          `${comoJulgada}; returned ${c['results returned'] ?? '?'}, index rows scanned ${c['index row scanned'] ?? '-'}, ` +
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
      }
      // A full first page means a second one exists: probe the CURSOR too — a
      // cursor tested per entry instead of seeked is the quadratic walk in disguise.
      // Page 1's OWN rows, at the full limit, place it, whatever limit was judged.
      const { linhas } = decisao;
      const ultima = linhas[linhas.length - 1]?.ref ?? null;
      if (i === 0 && linhas.length === PAGE && ultima != null) {
        paginas.push({ nome: 'page 2 (cursor)', cursor: ultima });
      }
    }
  }
  if (escutaMuda) {
    console.warn(
      'NOTE  the raw-stream tap saw no executePipeline call: this SDK moved its transport, ' +
        'so only the smaller-limit retry could recover a lost plan.',
    );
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
    `\n${alvos.size} walked collection(s); ${falhas.length} failing page(s), ${perdidos.length} of them ` +
      `with the plan lost; ${vazias.length} empty (0 rows); ${recuperados} plan(s) recovered from the ` +
      `raw stream; ${semSonda.length} per-parent subcollection walk(s) not probed.`,
  );
  if (falhas.length > 0) {
    console.error(`❌ ${falhas.join('; ')}`);
    if (perdidos.length > 0) {
      console.error(
        `❌ PLAN LOST is not an index verdict — rows came back and no plan did: ${perdidos.join('; ')}`,
      );
    }
    process.exit(1);
  }
  if (vazias.length > 0) {
    console.warn(`⚠️  no failure, but unverified (0 rows): ${vazias.join('; ')}`);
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
