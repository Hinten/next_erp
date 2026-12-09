import { emPiscinaOrdenada } from '../runner';
import { COMMITS_EM_VOO, emLotes, espalhar } from './lotes';
import {
  hash,
  PLAN_VERSION,
  stableJson,
  WhatsappMigrationError,
  type Raw,
  type WhatsappMigrationPlan,
} from './transform';
import { SILENT, type Progress } from './progress';

/**
 * What a read keeps of a document. The content is hashed and dropped: a pass
 * looks at 1.2 million documents, and holding them all would not fit the heap.
 */
export interface StoredDocument {
  fingerprint: string;
  version: unknown;
  /** Top-level field names: a replacement deletes the ones it does not carry. */
  fields: readonly string[];
}
export type WriteOperation =
  | { kind: 'create'; path: string; data: Raw }
  | { kind: 'replace'; path: string; data: Raw; version: unknown; fields: readonly string[] }
  | { kind: 'remove'; path: string; version: unknown };

/** Native preconditions belong in the adapter; decisions remain fake-testable. */
export interface MigrationStore {
  /** Batched point reads (getAll), aligned with `paths`; null = missing. */
  readMany(paths: readonly string[]): Promise<ReadonlyArray<StoredDocument | null>>;
  /**
   * All or nothing. Every operation carries its native precondition (create:
   * must not exist; replace/remove: the `version` read), so one lost race fails
   * the whole batch and overwrites nothing.
   */
  commit(operations: readonly WriteOperation[]): Promise<void>;
  /** `CHAT_GROUPS` documents under these chats not in `known`, sorted (key walks). */
  unknownMembers(chats: readonly string[], known: ReadonlySet<string>): Promise<string[]>;
}
export interface MigrationLog {
  (record: { kind: string; path: string; fingerprint?: string }): void;
}
export interface ExecuteOptions {
  apply: boolean;
  finalize: boolean;
  log: MigrationLog;
  /** Put the lines logged so far on disk; called after every committed batch. */
  flush?: () => void;
  /** Commits in flight; default {@link COMMITS_EM_VOO}. */
  concurrency?: number;
  /** Operations per commit, for tests; default `LOTE_OPERACOES`. */
  batch?: number;
  /** Resolves when the next `n` operations may start. Absent = unpaced. */
  pace?: (n: number) => Promise<void>;
  progress?: Progress;
}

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

interface Prepared {
  fingerprint: string;
  size: number;
}
/** Hash and size of every `after`, once per run: they are compared many times. */
const prepare = (plan: WhatsappMigrationPlan): Prepared[] =>
  plan.writes.map((write) => {
    const json = stableJson(write.after);
    return { fingerprint: hash(json), size: json.length };
  });

type Survey = ReadonlyMap<string, StoredDocument | null>;

/**
 * Entire preflight precedes the first write; drift never leaves a half-started
 * pass. Every source and destination is read ONCE (they overlap), and every
 * verdict is still taken in plan order, so the first path a refusal names is the
 * one it always named.
 *
 * `copied`: the copy has run, so every destination must already hold its `after`.
 *
 * New documents are looked for in `CHAT_GROUPS` only (see `inventory.ts` for
 * what that gives up), under every chat the inventory saw anything of, including
 * a missing one that still holds messages.
 */
async function survey(
  store: MigrationStore,
  plan: WhatsappMigrationPlan,
  prepared: readonly Prepared[],
  copied: boolean,
): Promise<Survey> {
  const afterOf = new Map(plan.writes.map((w, i) => [w.path, prepared[i]!.fingerprint]));
  const deleted = new Set(plan.deletes);
  const known = new Set([...plan.sources.map((d) => d.path), ...plan.writes.map((d) => d.path)]);
  const chats = new Set<string>();
  for (const { path } of plan.sources)
    if (path.startsWith('chat/')) chats.add(path.split('/').slice(0, 2).join('/'));
  const paths = [...known];
  const [read, unknown] = await Promise.all([
    readAligned(store, paths),
    // Detect additions after the scan, not just changes to documents already known.
    store.unknownMembers([...chats], known),
  ]);
  const now: Survey = new Map(paths.map((path, i) => [path, read[i] ?? null]));
  for (const { path, fingerprint } of plan.sources) {
    const current = now.get(path);
    if (!current && deleted.has(path)) continue; // interrupted finalization
    if (
      current &&
      (current.fingerprint === fingerprint || current.fingerprint === afterOf.get(path))
    )
      continue;
    throw new WhatsappMigrationError(`Documento mudou desde o inventário: ${path}`);
  }
  for (const { path, before } of plan.writes) {
    const current = now.get(path);
    if (current && current.fingerprint === afterOf.get(path)) continue;
    if (copied) throw new WhatsappMigrationError(`Destino não verificado: ${path}`);
    if (current ? current.fingerprint === before : before === null) continue;
    throw new WhatsappMigrationError(`Destino mudou desde o inventário: ${path}`);
  }
  if (unknown.length)
    throw new WhatsappMigrationError(`Novo documento fora do inventário: ${unknown[0]}`);
  return now;
}

async function verifyDeleted(store: MigrationStore, plan: WhatsappMigrationPlan): Promise<void> {
  const origins = await readAligned(store, plan.deletes);
  plan.deletes.forEach((path, i) => {
    if (origins[i]) throw new WhatsappMigrationError(`Origem ainda existe: ${path}`);
  });
}

export async function verifyPlan(
  store: MigrationStore,
  plan: WhatsappMigrationPlan,
  finalized = false,
): Promise<void> {
  validatePlan(plan, plan.projectId);
  const prepared = prepare(plan);
  const targets = await readAligned(
    store,
    plan.writes.map((w) => w.path),
  );
  plan.writes.forEach((write, i) => {
    if (targets[i]?.fingerprint !== prepared[i]!.fingerprint)
      throw new WhatsappMigrationError(`Destino não verificado: ${write.path}`);
  });
  if (finalized) await verifyDeleted(store, plan);
}

interface Pending {
  operation: WriteOperation;
  /** Fingerprint the path must hold afterwards; null = it must be gone. */
  after: string | null;
  size: number;
}

/**
 * Commit everything, in batches, and log each batch as soon as it lands. After
 * the first failure no batch starts and the ones in flight settle.
 *
 * A commit whose answer was lost may still have landed (the SDK's own retry then
 * reports ALREADY_EXISTS or FAILED_PRECONDITION). A batch is atomic, so reading
 * it back settles it. If that read fails too, its paths are logged as
 * `unconfirmed`, and the original error is the one rethrown either way.
 */
async function commitAll(
  store: MigrationStore,
  pending: readonly Pending[],
  name: string,
  options: ExecuteOptions,
): Promise<void> {
  if (!pending.length) return;
  const batches = espalhar(
    emLotes(
      pending,
      (p) => p.size,
      options.batch === undefined ? undefined : { operacoes: options.batch, tamanho: Infinity },
    ),
  );
  // A worker may be waiting for its paced slot when another batch fails.
  let stopped = false;
  const landed = async (batch: readonly Pending[]): Promise<boolean> => {
    const now = await readAligned(
      store,
      batch.map((p) => p.operation.path),
    );
    return batch.every((p, i) => (now[i]?.fingerprint ?? null) === p.after);
  };
  const { primeiraFalha } = await (options.progress ?? SILENT).phase(
    name,
    pending.length,
    (advance) =>
      emPiscinaOrdenada(batches, options.concurrency ?? COMMITS_EM_VOO, async (batch) => {
        await options.pace?.(batch.length);
        if (stopped) return;
        await store
          .commit(batch.map((p) => p.operation))
          .then(undefined, async (reason: unknown) => {
            const outcome = await landed(batch).then(
              (yes) => (yes ? 'landed' : 'refused'),
              () => 'unconfirmed',
            );
            if (outcome === 'landed') return;
            if (outcome === 'unconfirmed')
              for (const { operation } of batch)
                options.log({ kind: 'unconfirmed', path: operation.path });
            stopped = true;
            throw reason;
          });
        for (const { operation, after } of batch)
          options.log(
            after === null
              ? { kind: 'delete', path: operation.path }
              : { kind: 'write', path: operation.path, fingerprint: after },
          );
        options.flush?.();
        advance(batch.length);
      }),
  );
  if (primeiraFalha !== undefined) throw primeiraFalha.reason;
}

/** Copy, verify, then optionally remove old paths. Resume uses before/after hashes. */
export async function executePlan(
  store: MigrationStore,
  plan: WhatsappMigrationPlan,
  options: ExecuteOptions,
): Promise<{ writes: number; deletes: number }> {
  validatePlan(plan, plan.projectId, !options.apply);
  const prepared = prepare(plan);
  // Every write is decided by this one read, before the first one lands.
  let now = await survey(store, plan, prepared, false);
  const writes: Pending[] = [];
  plan.writes.forEach(({ path, after: data }, i) => {
    const current = now.get(path);
    const { fingerprint: after, size } = prepared[i]!;
    if (current?.fingerprint === after)
      return options.log({ kind: 'already-applied', path, fingerprint: after });
    if (!options.apply) options.log({ kind: 'would-write', path, fingerprint: after });
    writes.push({
      after,
      size,
      operation: current
        ? { kind: 'replace', path, data, version: current.version, fields: current.fields }
        : { kind: 'create', path, data },
    });
  });
  if (!options.apply) {
    for (const path of plan.deletes) options.log({ kind: 'would-delete-after-verification', path });
    return { writes: writes.length, deletes: 0 };
  }
  // Rule 7 tier 1 per document: distinct paths (validatePlan) and a native
  // precondition on each. The concurrency only spans different documents.
  await commitAll(store, writes, 'escritas', options);
  // With nothing written, the read above already proved every destination.
  if (writes.length && !options.finalize) await verifyPlan(store, plan);
  if (!options.finalize) return { writes: writes.length, deletes: 0 };
  if (writes.length) now = await survey(store, plan, prepared, true);
  let deletes = 0;
  for (const level of deleteLevels(plan.deletes)) {
    // `survey` matched each origin to its inventoried fingerprint; the version
    // it read is the precondition, so a later edit fails the delete.
    const removals = level.flatMap((path): Pending[] => {
      const current = now.get(path);
      if (!current) return [];
      return [
        {
          after: null,
          size: path.length,
          operation: { kind: 'remove', path, version: current.version },
        },
      ];
    });
    await commitAll(store, removals, 'exclusões', options);
    deletes += removals.length;
  }
  if (deletes) await verifyDeleted(store, plan);
  return { writes: writes.length, deletes };
}
