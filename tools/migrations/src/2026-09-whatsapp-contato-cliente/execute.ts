import { emPiscinaOrdenada } from '../runner';
import {
  fingerprint,
  PLAN_VERSION,
  WhatsappMigrationError,
  type Raw,
  type WhatsappMigrationPlan,
} from './transform';
import { movedPaths } from './inventory';
import { SILENT, type Progress } from './progress';
import { WRITE_CONCURRENCY } from './walk';

/** Native preconditions belong in the adapter; decisions remain fake-testable. */
export interface StoredDocument {
  data: Raw;
  version: unknown;
}
export interface MigrationStore {
  read(path: string): Promise<StoredDocument | null>;
  /** Batched point reads (getAll), aligned with `paths`; null = missing. */
  readMany(paths: readonly string[]): Promise<ReadonlyArray<StoredDocument | null>>;
  create(path: string, data: Raw): Promise<void>;
  replace(path: string, data: Raw, version: unknown): Promise<void>;
  remove(path: string, version: unknown): Promise<void>;
  /** `mensagem` documents under these chats not in `known`, sorted (key walk). */
  unknownMessages(chats: readonly string[], known: ReadonlySet<string>): Promise<string[]>;
  /**
   * Existing documents of ANY subcollection under `roots` — missing parents
   * walked through — whose path is not in `known`, sorted. One `listCollections`
   * per document, so it is asked only about documents that move
   * (see `unknownDescendantPaths` in walk.ts).
   */
  unknownDescendants(roots: readonly string[], known: ReadonlySet<string>): Promise<string[]>;
}
export interface MigrationLog {
  (record: { kind: string; path: string; fingerprint?: string }): void;
}
export interface ExecuteOptions {
  apply: boolean;
  finalize: boolean;
  log: MigrationLog;
  /** Writes/deletes in flight; default {@link WRITE_CONCURRENCY}. */
  concurrency?: number;
  progress?: Progress;
}

const same = (a: Raw, b: Raw): boolean => fingerprint(a) === fingerprint(b);
/** Sources and `before` are stored as fingerprints (finding #36). */
const matches = (current: Raw, stored: string): boolean => fingerprint(current) === stored;
const allowed = (path: string): boolean =>
  /^(chat|clientes|whatsappConversas|whatsappIdentidades|whatsappMensagens|whatsappConversaAliases)\/[^/]+(?:\/[^/]+\/[^/]+)*$/.test(
    path,
  );

async function readAligned(
  store: MigrationStore,
  paths: readonly string[],
): Promise<Array<StoredDocument | null>> {
  const got = await store.readMany(paths);
  if (got.length !== paths.length)
    throw new WhatsappMigrationError('Leitura em lote desalinhada com os caminhos pedidos');
  return [...got];
}

/**
 * Deletes grouped by depth, deepest level first, each level in the old
 * `localeCompare('en')` order. A level runs concurrently, and the next one
 * starts only after it has fully settled, so children still go before their
 * parents (onConversaDeleted sees an empty subtree if it is deployed).
 */
export function deleteLevels(deletes: readonly string[]): string[][] {
  const byDepth = new Map<number, string[]>();
  for (const path of deletes) {
    const depth = path.split('/').length;
    const level = byDepth.get(depth);
    if (level) level.push(path);
    else byDepth.set(depth, [path]);
  }
  return [...byDepth.entries()]
    .sort(([a], [b]) => b - a)
    .map(([, paths]) => paths.sort((a, b) => a.localeCompare(b, 'en')));
}

export function validatePlan(
  plan: WhatsappMigrationPlan,
  projectId: string,
  allowPending = false,
): void {
  if (plan.version !== PLAN_VERSION || plan.projectId !== projectId)
    throw new WhatsappMigrationError('Manifesto de outra versão/projeto');
  if (plan.conflicts.length)
    throw new WhatsappMigrationError(`${plan.conflicts.length} conflitos bloqueiam a aplicação`);
  if (plan.pending.length && !allowPending)
    throw new WhatsappMigrationError(
      `${plan.pending.length} pendências legadas exigem decisão no manifesto antes da aplicação`,
    );
  const targets = new Set<string>();
  for (const write of plan.writes) {
    if (!allowed(write.path) || targets.has(write.path))
      throw new WhatsappMigrationError(`Destino inválido/duplicado: ${write.path}`);
    targets.add(write.path);
  }
  // One Set instead of a scan of every source per delete (finding #38).
  const sourcePaths = new Set(plan.sources.map((s) => s.path));
  for (const path of plan.deletes) {
    if (!path.startsWith('chat/') || targets.has(path) || !sourcePaths.has(path)) {
      throw new WhatsappMigrationError(`Exclusão fora do inventário: ${path}`);
    }
  }
}

/**
 * Entire preflight precedes the first write; drift never leaves a half-started
 * pass. Reads are batched (findings #33/#34) but every verdict is still taken in
 * plan order, so the first path a refusal names is the one it always named.
 *
 * `beforeDeletes` adds the slow census of every moved document. It runs only
 * right before the deletes: until then nothing is removed, so a subcollection
 * the inventory missed is still whole at its old path.
 */
export async function preflightPlan(
  store: MigrationStore,
  plan: WhatsappMigrationPlan,
  beforeDeletes = false,
): Promise<void> {
  const writes = new Map(plan.writes.map((w) => [w.path, w]));
  const deleted = new Set(plan.deletes);
  const sourcesNow = await readAligned(
    store,
    plan.sources.map((s) => s.path),
  );
  plan.sources.forEach((source, i) => {
    const current = sourcesNow[i] ?? null;
    if (!current && deleted.has(source.path)) return; // interrupted finalization
    if (
      current &&
      (matches(current.data, source.fingerprint) ||
        (writes.has(source.path) && same(current.data, writes.get(source.path)!.after)))
    )
      return;
    throw new WhatsappMigrationError(`Documento mudou desde o inventário: ${source.path}`);
  });
  const writesNow = await readAligned(
    store,
    plan.writes.map((w) => w.path),
  );
  plan.writes.forEach((write, i) => {
    const current = writesNow[i] ?? null;
    if (!current && write.before === null) return;
    if (
      current &&
      (same(current.data, write.after) ||
        (write.before !== null && matches(current.data, write.before)))
    )
      return;
    throw new WhatsappMigrationError(`Destino mudou desde o inventário: ${write.path}`);
  });
  // Detect additions after the scan, not just changes to documents already known.
  const known = new Set([...plan.sources.map((d) => d.path), ...plan.writes.map((d) => d.path)]);
  const roots = plan.sources.filter((s) => /^chat\/[^/]+$/.test(s.path)).map((s) => s.path);
  const unknown = await store.unknownMessages(roots, known);
  if (!unknown.length && beforeDeletes)
    for (const path of await store.unknownDescendants(movedPaths(plan), known)) unknown.push(path);
  if (unknown.length)
    throw new WhatsappMigrationError(`Novo documento fora do inventário: ${unknown[0]}`);
}

export async function verifyPlan(
  store: MigrationStore,
  plan: WhatsappMigrationPlan,
  finalized = false,
): Promise<void> {
  validatePlan(plan, plan.projectId);
  const targets = await readAligned(
    store,
    plan.writes.map((w) => w.path),
  );
  plan.writes.forEach((write, i) => {
    const current = targets[i] ?? null;
    if (!current || !same(current.data, write.after))
      throw new WhatsappMigrationError(`Destino não verificado: ${write.path}`);
  });
  if (finalized) {
    const origins = await readAligned(store, plan.deletes);
    plan.deletes.forEach((path, i) => {
      if (origins[i]) throw new WhatsappMigrationError(`Origem ainda existe: ${path}`);
    });
  }
}

type WriteAction = 'already-applied' | 'create' | 'replace';

/** Copy, verify, then optionally remove old paths. Resume uses before/after hashes. */
export async function executePlan(
  store: MigrationStore,
  plan: WhatsappMigrationPlan,
  options: ExecuteOptions,
): Promise<{ writes: number; deletes: number }> {
  validatePlan(plan, plan.projectId, !options.apply);
  await preflightPlan(store, plan);
  const limit = options.concurrency ?? WRITE_CONCURRENCY;
  const progress = options.progress ?? SILENT;
  const currents = await readAligned(
    store,
    plan.writes.map((w) => w.path),
  );
  // Every write is decided before the first one lands: a conflict anywhere
  // stops the pass with nothing written by it (the old serial loop wrote every
  // write before the conflicting one first).
  const actions: WriteAction[] = plan.writes.map((write, i) => {
    const current = currents[i] ?? null;
    if (current && same(current.data, write.after)) return 'already-applied';
    if (
      current
        ? write.before === null || !matches(current.data, write.before)
        : write.before !== null
    ) {
      throw new WhatsappMigrationError(`Conflito durante aplicação: ${write.path}`);
    }
    return current ? 'replace' : 'create';
  });
  const alreadyApplied = (path: string, after: Raw): void =>
    options.log({ kind: 'already-applied', path, fingerprint: fingerprint(after) });
  if (!options.apply) {
    let planned = 0;
    plan.writes.forEach((write, i) => {
      if (actions[i] === 'already-applied') return alreadyApplied(write.path, write.after);
      options.log({ kind: 'would-write', path: write.path, fingerprint: fingerprint(write.after) });
      planned += 1;
    });
    for (const path of plan.deletes) options.log({ kind: 'would-delete-after-verification', path });
    return { writes: planned, deletes: 0 };
  }
  // Rule 7 tier 1 per document, unchanged: distinct paths (validatePlan),
  // create's must-not-exist and replace/remove's native lastUpdateTime. The
  // concurrency only spans different documents.
  const written = await progress.phase('escritas', plan.writes.length, (advance) =>
    emPiscinaOrdenada(plan.writes, limit, async (write, i) => {
      const action = actions[i];
      if (action === 'replace') await store.replace(write.path, write.after, currents[i]!.version);
      else if (action === 'create') await store.create(write.path, write.after);
      advance(1);
    }),
  );
  let writes = 0;
  // Logged in plan order after the pool settled: exactly what landed.
  plan.writes.forEach((write, i) => {
    if (actions[i] === 'already-applied') return alreadyApplied(write.path, write.after);
    if (written.resultados[i]?.status !== 'fulfilled') return;
    options.log({ kind: 'write', path: write.path, fingerprint: fingerprint(write.after) });
    writes += 1;
  });
  if (written.primeiraFalha !== undefined) throw written.primeiraFalha.reason;
  await verifyPlan(store, plan);
  let deletes = 0;
  if (options.finalize) {
    await preflightPlan(store, plan, true);
    const sources = new Map(plan.sources.map((s) => [s.path, s.fingerprint]));
    for (const level of deleteLevels(plan.deletes)) {
      const now = await readAligned(store, level);
      // The whole level is checked before any of it is removed.
      level.forEach((path, i) => {
        const current = now[i];
        if (current && !matches(current.data, sources.get(path)!))
          throw new WhatsappMigrationError(`Origem mudou antes da exclusão: ${path}`);
      });
      const removed = await progress.phase('exclusões', level.length, (advance) =>
        emPiscinaOrdenada(level, limit, async (path, i) => {
          const current = now[i];
          if (current) await store.remove(path, current.version);
          advance(1);
          return current != null;
        }),
      );
      level.forEach((path, i) => {
        const result = removed.resultados[i];
        if (result?.status !== 'fulfilled' || !result.value) return;
        options.log({ kind: 'delete', path });
        deletes += 1;
      });
      if (removed.primeiraFalha !== undefined) throw removed.primeiraFalha.reason;
    }
    await verifyPlan(store, plan, true);
  }
  return { writes, deletes };
}
