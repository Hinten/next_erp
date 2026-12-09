import {
  createReadStream,
  createWriteStream,
  existsSync,
  mkdirSync,
  readFileSync,
  writeFileSync,
} from 'node:fs';
import { once } from 'node:events';
import { resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { finished } from 'node:stream/promises';
import {
  FieldPath,
  FieldValue,
  Timestamp,
  type DocumentSnapshot,
  type Firestore,
  type Query,
  type QueryDocumentSnapshot,
  type WriteBatch,
} from 'firebase-admin/firestore';
import { Cadencia, relogioReal } from '../2026-12-outer-ref-formato/cadencia';
import { migrationDb } from '../admin';
import { isMainModule, MigrationArgError, parseArgs, type MigrationArgs } from '../runner';
import { decodeFirestore, encodeFirestore } from './codec';
import {
  executePlan,
  validatePlan,
  verifyPlan,
  type MigrationStore,
  type StoredDocument,
  type WriteOperation,
} from './execute';
import {
  inventoryAndPlan,
  movedPaths,
  otherSubcollections,
  sortDocuments,
  withProgress,
  type InventoryIo,
  type InventoryResult,
} from './inventory';
import { ManifestReader, manifestLines } from './manifest';
import { RITMO_PADRAO, ritmoEm } from './lotes';
import { consoleProgress, SILENT, type Progress } from './progress';
import { countRules, type RuleOptions } from './regras';
import { Registro } from './registro';
import {
  fingerprint,
  fingerprintStreamed,
  planWhatsappMigration,
  WhatsappMigrationError,
  type MigrationDecisions,
  type Raw,
  type SourceDocument,
  type WhatsappMigrationPlan,
} from './transform';
import {
  camposProjetados,
  CHAT_GROUPS,
  readChunked,
  unknownMemberPaths,
  walkTrees,
  type TreeIo,
} from './walk';

interface Options extends MigrationArgs {
  manifest?: string;
  decisions?: string;
  verify: boolean;
  finalize: boolean;
  writersStopped: boolean;
  /** List the subcollections of every document that moves (hours; on a copy). */
  movedCensus: boolean;
  /** Walk every chat and message for subcollections (slower still; on a copy). */
  fullCensus: boolean;
  /** Delete conversas with no cliente, if there are at most this many. */
  maxSemCliente?: number;
  /** Ceiling for operations per second (`lotes.ts`). */
  ritmo?: number;
}

const inteiro = (arg: string, value: string | undefined, min: number, max: number): number => {
  const n = value !== undefined && /^\d+$/.test(value) ? Number(value) : NaN;
  if (!(n >= min && n <= max))
    throw new MigrationArgError(`${arg} requires an integer from ${min} to ${max}`);
  return n;
};

/** Keep package-wide project/credential guards and reject unknown local flags. */
export function parseWhatsappArgs(argv: string[]): Options {
  const shared: string[] = [];
  let manifest: string | undefined;
  let decisions: string | undefined;
  let verify = false;
  let finalize = false;
  let writersStopped = false;
  let movedCensus = false;
  let fullCensus = false;
  let maxSemCliente: number | undefined;
  let ritmo: number | undefined;
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!;
    if (arg === '--manifest' || arg === '--decisions') {
      const value = argv[++i];
      if (!value || value.startsWith('--')) throw new MigrationArgError(`${arg} requires a path`);
      if (arg === '--manifest') manifest = value;
      else decisions = value;
    } else if (arg === '--verify') verify = true;
    else if (arg === '--finalize') finalize = true;
    else if (arg === '--writers-stopped') writersStopped = true;
    else if (arg === '--censo-movidos') movedCensus = true;
    else if (arg === '--censo-completo') fullCensus = true;
    else if (arg === '--excluir-sem-cliente') maxSemCliente = inteiro(arg, argv[++i], 0, 100);
    else if (arg === '--ritmo') ritmo = inteiro(arg, argv[++i], 50, 5000);
    else shared.push(arg);
  }
  const parsed = parseArgs(shared);
  if (parsed.targets.length)
    throw new MigrationArgError('--target is not supported by this migration');
  // This script does not go through `runMigration`, whose opt-in would refuse it:
  // it commits batches at a pace (`lotes.ts`, `--ritmo`), so a `--escritas` here
  // would be ignored.
  if (parsed.escritas !== undefined)
    throw new MigrationArgError('--escritas is not supported by this migration');
  if ((parsed.apply || verify || finalize) && !manifest)
    throw new MigrationArgError('--manifest is required for apply/verify/finalize');
  if (parsed.apply && !writersStopped)
    throw new MigrationArgError('--apply requires --writers-stopped after the operational freeze');
  // `--verify --finalize` is the read-only "every origin is gone" check (finding
  // #40); without --verify, finalize still only exists as part of an apply.
  if (finalize && !parsed.apply && !verify)
    throw new MigrationArgError('--finalize requires --apply (or --verify to check it)');
  if (verify && parsed.apply)
    throw new MigrationArgError('--verify and --apply are separate operations');
  if (manifest && decisions)
    throw new MigrationArgError(
      'Decisions belong in inventory generation, never modify a running manifest',
    );
  if (parsed.reportOnly && manifest)
    throw new MigrationArgError('--report-only and --manifest are separate operations');
  if ((movedCensus || fullCensus) && manifest)
    throw new MigrationArgError(
      '--censo-movidos/--censo-completo only apply to the inventory, not a manifest',
    );
  if (movedCensus && fullCensus)
    throw new MigrationArgError('--censo-completo already covers --censo-movidos');
  if (maxSemCliente !== undefined && manifest)
    throw new MigrationArgError(
      '--excluir-sem-cliente belongs in inventory generation, the manifest already decided it',
    );
  if (ritmo !== undefined && !parsed.apply) throw new MigrationArgError('--ritmo requires --apply');
  return {
    ...parsed,
    manifest,
    decisions,
    verify,
    finalize,
    writersStopped,
    movedCensus,
    fullCensus,
    maxSemCliente,
    ritmo,
  };
}

/** A key walk costs ≈400 ms a page at 300 or at 1000 documents (#2322). */
const PAGE_SIZE = 1000;

/**
 * Root collections read in full by key. `usuarios` and `user` are deliberately
 * absent (finding #39): the transform only parses ids out of the
 * `usarioOuterRef`/`userCliente` ref STRINGS and never looks either document up,
 * so walking them only fed a drift check that guarded no decision.
 */
const ROOT_COLLECTIONS = [
  'clientes',
  'integracao',
  'whatsappConversas',
  'whatsappIdentidades',
  'whatsappMensagens',
] as const;
/** Walked document by document under `--censo-completo` only (`inventory`). */
const TREE_COLLECTIONS = ['chat', 'whatsappConversaAliases'] as const;

const encodeSnapshot = (snap: DocumentSnapshot): Raw => encodeFirestore(snap.data() ?? {}) as Raw;

async function* keyPages(base: Query): AsyncGenerator<QueryDocumentSnapshot[]> {
  let cursor: QueryDocumentSnapshot | undefined;
  for (;;) {
    let query = base.orderBy(FieldPath.documentId()).limit(PAGE_SIZE);
    if (cursor) query = query.startAfter(cursor);
    const page = await query.get();
    if (page.size) yield page.docs;
    if (page.size < PAGE_SIZE) return;
    cursor = page.docs.at(-1);
  }
}

const toSource = (doc: QueryDocumentSnapshot): SourceDocument => ({
  path: doc.ref.path,
  data: encodeSnapshot(doc),
});

/** Every root collection in `names`, one after the other, a progress phase each. */
async function readRoots(
  db: Firestore,
  names: readonly string[],
  progress: Progress,
): Promise<SourceDocument[]> {
  const out: SourceDocument[] = [];
  for (const name of names) {
    const collection = db.collection(name);
    const fields = camposProjetados(`${name}/_`);
    // A projection before the key order keeps the same walk (and its index).
    const base: Query = fields ? collection.select(...fields) : collection;
    await progress.phase(name, null, async (advance) => {
      for await (const page of keyPages(base)) {
        for (const doc of page) out.push(toSource(doc));
        advance(page.length);
      }
    });
  }
  return out;
}

/**
 * One getAll for ≤ READ_CHUNK paths, aligned with the input. `integracao` roots
 * go through a `tipo` field mask (finding #37): `DocumentReference.get()` takes
 * no mask, getAll does.
 */
async function getAllAligned(
  db: Firestore,
  paths: readonly string[],
): Promise<Array<DocumentSnapshot | null>> {
  const out: Array<DocumentSnapshot | null> = paths.map(() => null);
  const plain: number[] = [];
  const masked = new Map<string, number[]>();
  paths.forEach((path, i) => {
    const fields = camposProjetados(path);
    if (!fields) return plain.push(i);
    const key = fields.join(',');
    const group = masked.get(key);
    if (group) group.push(i);
    else masked.set(key, [i]);
  });
  const fill = (indexes: number[], snaps: DocumentSnapshot[]): void => {
    if (snaps.length !== indexes.length)
      throw new WhatsappMigrationError('getAll devolveu um número inesperado de documentos');
    indexes.forEach((index, k) => {
      const snap = snaps[k]!;
      if (snap.ref.path !== paths[index])
        throw new WhatsappMigrationError(`getAll fora de ordem: ${snap.ref.path}`);
      out[index] = snap;
    });
  };
  if (plain.length) fill(plain, await db.getAll(...plain.map((i) => db.doc(paths[i]!))));
  for (const indexes of masked.values()) {
    const fields = camposProjetados(paths[indexes[0]!]!)!;
    fill(
      indexes,
      await db.getAll(...indexes.map((i) => db.doc(paths[i]!)), { fieldMask: [...fields] }),
    );
  }
  return out;
}

/** Firestore adapter for the pooled walker: no all-descendants query, ever. */
function firestoreTreeIo(db: Firestore): TreeIo {
  return {
    children: async (path) => {
      const out: string[] = [];
      const lists = await Promise.all(
        (await db.doc(path).listCollections()).map((c) => c.listDocuments()),
      );
      for (const list of lists) for (const child of list) out.push(child.path);
      return out;
    },
    read: async (paths) =>
      (await getAllAligned(db, paths)).map((snap) => (snap?.exists ? encodeSnapshot(snap) : null)),
  };
}

function firestoreInventoryIo(db: Firestore, progress: Progress): InventoryIo {
  return {
    ...firestoreTreeIo(db),
    roots: () => readRoots(db, [...ROOT_COLLECTIONS, 'chat'], progress),
    members: async function* (group) {
      for await (const page of keyPages(db.collectionGroup(group))) yield page.map(toSource);
    },
  };
}

/** The default inventory + plan; see `inventory.ts` for what it covers. */
export function inventoryPlan(
  db: Firestore,
  projectId: string,
  decisions: MigrationDecisions = {},
  progress: Progress = SILENT,
  census = false,
  rules: RuleOptions = {},
): Promise<InventoryResult> {
  const io = firestoreInventoryIo(db, progress);
  return inventoryAndPlan(io, projectId, decisions, progress, census, rules);
}

/**
 * The full census (`--censo-completo`): every chat and alias tree, one
 * `listCollections` per document. Hours-class on a production copy — for a
 * rehearsal outside the freeze, and the reference the fast inventory is
 * compared with. Deliberately restricted roots: never walk integration
 * credential subcollections.
 */
export async function inventory(
  db: Firestore,
  progress: Progress = SILENT,
): Promise<SourceDocument[]> {
  const out = await readRoots(db, ROOT_COLLECTIONS, progress);
  const treeRoots: string[] = [];
  for (const root of TREE_COLLECTIONS)
    await progress.phase(`${root} (listDocuments)`, null, async (advance) => {
      const refs = await db.collection(root).listDocuments();
      // A loop, never `push(...array)`: one call argument per element overflows
      // the stack past ~10^5 documents.
      for (const ref of refs) treeRoots.push(ref.path);
      advance(refs.length);
    });
  const trees = await progress.phase('censo completo', null, (advance) =>
    walkTrees(treeRoots, withProgress(firestoreTreeIo(db), advance)),
  );
  for (const doc of trees) out.push(doc);
  return sortDocuments(out);
}

const updateTime = (version: unknown): Timestamp => {
  if (!(version instanceof Timestamp))
    throw new WhatsappMigrationError('Precondição updateTime ausente');
  return version;
};

function addToBatch(db: Firestore, batch: WriteBatch, operation: WriteOperation): void {
  const ref = db.doc(operation.path);
  if (operation.kind === 'create') {
    batch.create(ref, decodeFirestore(operation.data, db) as Raw);
    return;
  }
  const lastUpdateTime = updateTime(operation.version);
  if (operation.kind === 'remove') {
    batch.delete(ref, { lastUpdateTime });
    return;
  }
  const decoded = decodeFirestore(operation.data, db) as Raw;
  const fields = [...new Set([...operation.fields, ...Object.keys(decoded)])];
  const first = fields.shift();
  if (first === undefined) return;
  const value = (key: string): unknown => (key in decoded ? decoded[key] : FieldValue.delete());
  // FieldPath protects legacy keys containing dots/slashes; a native
  // precondition protects the replacement without delete/create triggers. It
  // also proves `fields` is still the stored field list.
  batch.update(
    ref,
    new FieldPath(first),
    value(first),
    ...fields.flatMap((key) => [new FieldPath(key), value(key)]),
    { lastUpdateTime },
  );
}

export function firestoreStore(db: Firestore, progress: Progress = SILENT): MigrationStore {
  // Documents share a few dozen field lists: keep each list once.
  const fieldLists = new Map<string, readonly string[]>();
  const fieldsOf = (data: Raw): readonly string[] => {
    const fields = Object.keys(data);
    const key = JSON.stringify(fields);
    const seen = fieldLists.get(key);
    if (seen) return seen;
    fieldLists.set(key, fields);
    return fields;
  };
  const stored = (snap: DocumentSnapshot): StoredDocument => ({
    fingerprint: fingerprint(encodeSnapshot(snap)),
    version: snap.updateTime,
    // The document's own keys: the codec may wrap them (`escaped-map`).
    fields: fieldsOf(snap.data() ?? {}),
  });
  return {
    readMany: (paths) =>
      progress.phase('leitura em lote', paths.length, (advance) =>
        readChunked(paths, async (chunk) => {
          const snaps = await getAllAligned(db, chunk);
          advance(chunk.length);
          return snaps.map((snap) => (snap?.exists ? stored(snap) : null));
        }),
      ),
    commit: async (operations) => {
      const batch = db.batch();
      for (const operation of operations) addToBatch(db, batch, operation);
      await batch.commit();
    },
    unknownMembers: (chats, known) =>
      progress.phase('documentos novos (grupos, só chaves)', null, (advance) => {
        const paths = async function* (): AsyncGenerator<string[]> {
          for (const group of CHAT_GROUPS)
            for await (const page of keyPages(db.collectionGroup(group).select())) {
              advance(page.length);
              yield page.map((doc) => doc.ref.path);
            }
        };
        return unknownMemberPaths(paths(), chats, known);
      }),
  };
}

/** JSONL, one record per line, never one whole-plan string (finding #36). */
export async function writeManifest(
  path: string,
  plan: WhatsappMigrationPlan,
  planFingerprint: string,
): Promise<void> {
  const stream = createWriteStream(path, {
    flags: 'wx',
    encoding: 'utf8',
    highWaterMark: 1024 * 1024,
  });
  for (const line of manifestLines(plan, planFingerprint))
    if (!stream.write(`${line}\n`)) await once(stream, 'drain');
  stream.end();
  await finished(stream);
}

export async function readManifest(
  path: string,
  projectId: string,
): Promise<{ plan: WhatsappMigrationPlan; fingerprint: string }> {
  const reader = new ManifestReader();
  const lines = createInterface({
    input: createReadStream(path, { encoding: 'utf8' }),
    crlfDelay: Infinity,
  });
  for await (const line of lines) reader.add(line);
  const { plan, fingerprint: declared } = reader.finish();
  const actual = fingerprintStreamed(plan);
  if (declared !== actual) {
    throw new WhatsappMigrationError(
      'Fingerprint do manifesto não confere; gerar novamente a partir das decisões',
    );
  }
  validatePlan(plan, projectId, true);
  return { plan, fingerprint: actual };
}

/** Plan from the inventory the flags ask for, without keeping the documents. */
async function planInventory(
  db: Firestore,
  args: Options,
  decisions: MigrationDecisions,
  progress: Progress,
): Promise<Omit<InventoryResult, 'documents'> | { plan: WhatsappMigrationPlan }> {
  const rules: RuleOptions = { maxSemCliente: args.maxSemCliente };
  if (args.fullCensus)
    return {
      plan: planWhatsappMigration(args.projectId, await inventory(db, progress), decisions, rules),
    };
  const { plan, membersOutsideChat, censused } = await inventoryPlan(
    db,
    args.projectId,
    decisions,
    progress,
    args.movedCensus,
    rules,
  );
  return { plan, membersOutsideChat, censused };
}

/** Never launched by agents against real data. See the cutover runbook. */
export async function main(argv = process.argv.slice(2)): Promise<void> {
  const args = parseWhatsappArgs(argv);
  const started = performance.now();
  const progress = consoleProgress();
  const db = migrationDb(args.projectId, args.serviceAccountPath);
  const output = resolve(process.cwd(), 'out');
  mkdirSync(output, { recursive: true });
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const logPath = resolve(
    output,
    `${stamp}-whatsapp-contato-cliente${args.apply ? '' : '-dryrun'}.jsonl`,
  );
  const registro = new Registro(logPath);
  try {
    await run(db, args, { output, stamp, logPath, registro, progress, started });
  } finally {
    registro.close();
  }
}

interface RunContext {
  output: string;
  stamp: string;
  logPath: string;
  registro: Registro;
  progress: Progress;
  started: number;
}

async function run(db: Firestore, args: Options, context: RunContext): Promise<void> {
  const { output, stamp, logPath, registro, progress, started } = context;
  const log = registro.add;
  const seconds = (): number => Math.round((performance.now() - started) / 1000);
  if (!args.manifest) {
    const decisions = args.decisions
      ? (JSON.parse(readFileSync(resolve(args.decisions), 'utf8')) as MigrationDecisions)
      : {};
    // The inventory is not kept past planning: the plan holds only fingerprints
    // of its sources, so the full documents can be collected before the manifest.
    const { plan, ...coverage } = await planInventory(db, args, decisions, progress);
    const lines = plan.writes.length + plan.deletes.length;
    await progress.phase('registro (JSONL)', lines, async (advance) => {
      for (const item of plan.pending) log({ kind: 'pending', ...item });
      for (const item of plan.conflicts) log({ kind: 'conflict', ...item });
      for (const item of plan.rules) log({ kind: 'rule', ...item });
      for (const item of plan.writes)
        log({
          kind: 'would-write',
          path: item.path,
          // `before` is already a fingerprint; a create keeps logging hash('null').
          before: item.before ?? fingerprint(null),
          after: fingerprint(item.after),
        });
      for (const path of plan.deletes) log({ kind: 'would-delete-after-verification', path });
      advance(lines);
    });
    if (!args.reportOnly) {
      const manifestPath = resolve(output, `${stamp}-whatsapp-contato-cliente.manifest.jsonl`);
      await progress.phase('manifesto', null, () =>
        writeManifest(manifestPath, plan, fingerprintStreamed(plan)),
      );
      // eslint-disable-next-line no-console -- operator runbook output
      console.log(`Manifesto: ${manifestPath}`);
    }
    // eslint-disable-next-line no-console -- operator runbook output
    console.log(
      JSON.stringify({
        scanned: plan.sources.length,
        writes: plan.writes.length,
        deletes: plan.deletes.length,
        pending: plan.pending.length,
        conflicts: plan.conflicts.length,
        rules: countRules(plan.rules),
        moved: movedPaths(plan).length,
        ...coverage,
        subcollections: otherSubcollections(plan.sources),
        seconds: seconds(),
        log: logPath,
      }),
    );
    return;
  }
  const manifestPath = resolve(args.manifest);
  const { plan, fingerprint: planFingerprint } = await progress.phase(
    'leitura do manifesto',
    null,
    () => readManifest(manifestPath, args.projectId),
  );
  const store = firestoreStore(db, progress);
  const checkpointPath = `${manifestPath}.checkpoint.json`;
  if (existsSync(checkpointPath)) {
    const checkpoint = JSON.parse(readFileSync(checkpointPath, 'utf8')) as { fingerprint: string };
    if (checkpoint.fingerprint !== planFingerprint)
      throw new WhatsappMigrationError('Checkpoint de outro manifesto');
  }
  if (args.verify) {
    // `--finalize` here is operator intent, never inferred from the checkpoint:
    // an interrupted finalize writes no checkpoint, and that is exactly the
    // run whose surviving origins this has to catch (finding #40).
    await verifyPlan(store, plan, args.finalize);
    log({
      kind: 'verified',
      path: manifestPath,
      fingerprint: planFingerprint,
      finalized: args.finalize,
    });
    // eslint-disable-next-line no-console -- operator runbook output
    console.log(
      JSON.stringify({
        verified: true,
        finalized: args.finalize,
        seconds: seconds(),
        log: logPath,
      }),
    );
    return;
  }
  const cadencia = new Cadencia(relogioReal, ritmoEm(args.ritmo ?? RITMO_PADRAO));
  const result = await executePlan(store, plan, {
    apply: args.apply,
    finalize: args.finalize,
    log,
    flush: registro.flush,
    pace: (n) => cadencia.vez(n),
    progress,
  });
  if (args.apply)
    writeFileSync(
      checkpointPath,
      JSON.stringify(
        {
          fingerprint: planFingerprint,
          phase: args.finalize ? 'finalized' : 'copied-and-verified',
        },
        null,
        2,
      ),
    );
  // eslint-disable-next-line no-console -- operator runbook output
  console.log(
    JSON.stringify({
      ...result,
      finalized: args.apply && args.finalize,
      rules: countRules(plan.rules),
      seconds: seconds(),
      log: logPath,
    }),
  );
}

if (isMainModule(import.meta.url)) {
  main().catch((err: unknown) => {
    console.error(err);
    process.exitCode = 1;
  });
}
