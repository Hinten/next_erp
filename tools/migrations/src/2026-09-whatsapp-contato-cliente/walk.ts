import { emPiscinaOrdenada } from '../runner';
import { WhatsappMigrationError, type Raw, type SourceDocument } from './transform';

/**
 * Batched, bounded-concurrency discovery for the chat trees (findings #33/#34).
 *
 * The I/O is injected ({@link TreeIo}) so the traversal is unit-tested against a
 * fake tree; `migrate.ts` supplies the Firestore adapter. Everything here is
 * READ-ONLY, so root `CLAUDE.md` rule 7 does not apply, and a failure is never
 * caught: the pool records it and {@link poolAll} rethrows it unchanged (rule 6).
 *
 * ⚠️ There is deliberately no all-descendants query anywhere in this file. On
 * Enterprise `recursiveDelete`'s kindless all-descendants query full-scans the
 * whole database (PR #2234); the walk stays per-document `listCollections` +
 * per-collection `listDocuments`, pooled instead of awaited one by one.
 *
 * That walk is SLOW (≈2 s per document, ≈3 s when it has children), so in the
 * freeze it only covers the documents the plan moves or deletes (`inventory.ts`).
 */

/** `db.getAll` refs per call. */
export const READ_CHUNK = 300;
/** getAll calls in flight. */
export const READ_CONCURRENCY = 8;
/** listCollections/listDocuments expansions in flight. */
export const WALK_CONCURRENCY = 32;
/**
 * Writes/deletes in flight. Modest on purpose: the target is a freshly imported
 * database whose key ranges have not split yet (runner.ts, Firestore's 500/50/5
 * ramp guidance) — 16 at ≈30 ms is ≈500 ops/s.
 */
export const WRITE_CONCURRENCY = 16;

/** The only `integracao` field the transform reads (`existing.get(…)?.tipo`). */
export const INTEGRACAO_CAMPOS = ['tipo'] as const;

/**
 * Field mask for a path, or null for the whole document. An `integracao` ROOT
 * doc is read through `tipo` only (finding #37): legacy roots still carry
 * credentials (Loja Integrada `token_id`, plausibly the WhatsApp `pin`), and
 * none of them may reach this process, the manifest or its preflight compare.
 * Subcollections under it never reach the inventory at all.
 */
export function camposProjetados(path: string): readonly string[] | null {
  return /^integracao\/[^/]+$/.test(path) ? INTEGRACAO_CAMPOS : null;
}

/** Run `fn` over `items` (bounded, input order) and rethrow the first failure. */
export async function poolAll<T, R>(
  items: readonly T[],
  limit: number,
  fn: (item: T, index: number) => Promise<R>,
): Promise<R[]> {
  const { resultados, primeiraFalha } = await emPiscinaOrdenada(items, limit, fn);
  if (primeiraFalha !== undefined) throw primeiraFalha.reason;
  return resultados.map((r) => (r as PromiseFulfilledResult<R>).value);
}

/** Read `paths` in chunks of `chunk`, `concurrency` chunks in flight, input-aligned. */
export async function readChunked<R>(
  paths: readonly string[],
  readChunk: (chunk: readonly string[]) => Promise<readonly R[]>,
  options: { chunk?: number; concurrency?: number } = {},
): Promise<R[]> {
  const size = options.chunk ?? READ_CHUNK;
  const chunks: string[][] = [];
  for (let i = 0; i < paths.length; i += size) chunks.push(paths.slice(i, i + size));
  const results = await poolAll(chunks, options.concurrency ?? READ_CONCURRENCY, async (chunk) => {
    const got = await readChunk(chunk);
    if (got.length !== chunk.length)
      throw new WhatsappMigrationError(
        `Leitura em lote desalinhada: ${got.length} resultados para ${chunk.length} caminhos`,
      );
    return got;
  });
  const out: R[] = [];
  for (const list of results) for (const item of list) out.push(item);
  return out;
}

export interface TreeIo {
  /**
   * Every child document path of every subcollection of `path`
   * (`listCollections` + `listDocuments`), so a MISSING parent that still
   * carries a subcollection is listed and walked through.
   */
  children(path: string): Promise<readonly string[]>;
  /** One batched read of ≤ READ_CHUNK paths, aligned with the input; null = missing. */
  read(paths: readonly string[]): Promise<ReadonlyArray<Raw | null>>;
}

export interface WalkOptions {
  /** Fetch only these paths; every other node is still expanded, never read. */
  shouldRead?: (path: string) => boolean;
  walkConcurrency?: number;
  readConcurrency?: number;
  readChunk?: number;
}

/**
 * Breadth-first over `roots` and every descendant, each path visited once (a
 * root may sit under another root). Returns each node that was
 * read AND exists, with its data, in traversal order (callers sort). Same set
 * as the old serial `walkDocument` (get, then recurse into every subcollection
 * of every listed doc, existing or not); only the scheduling changed.
 */
export async function walkTrees(
  roots: readonly string[],
  io: TreeIo,
  options: WalkOptions = {},
): Promise<SourceDocument[]> {
  const out: SourceDocument[] = [];
  const visited = new Set(roots);
  let level: string[] = [...visited];
  while (level.length) {
    const toRead = options.shouldRead ? level.filter(options.shouldRead) : level;
    const read = await readChunked(toRead, (chunk) => io.read(chunk), {
      chunk: options.readChunk,
      concurrency: options.readConcurrency,
    });
    toRead.forEach((path, i) => {
      const data = read[i];
      if (data != null) out.push({ path, data });
    });
    const childLists = await poolAll(level, options.walkConcurrency ?? WALK_CONCURRENCY, (path) =>
      io.children(path),
    );
    const next: string[] = [];
    // A loop, never `next.push(...list)`: one call argument per element
    // overflows the stack past ~10^5 (a chat with that many messages).
    for (const list of childLists)
      for (const child of list) {
        if (visited.has(child)) continue;
        visited.add(child);
        next.push(child);
      }
    level = next;
  }
  return out;
}

/**
 * `mensagem` paths under one of the `chats` roots that are NOT in `known`,
 * sorted. Fed by a key-only walk of the collection group, which also holds
 * messages under other parents: those are ignored.
 */
export async function unknownMessagePaths(
  pages: AsyncIterable<readonly string[]>,
  chats: readonly string[],
  known: ReadonlySet<string>,
): Promise<string[]> {
  const roots = new Set(chats);
  const out: string[] = [];
  for await (const page of pages)
    for (const path of page) {
      const root = path.split('/').slice(0, 2).join('/');
      if (roots.has(root) && !known.has(path)) out.push(path);
    }
  return out.sort();
}

/**
 * Existing documents under `roots` whose path is NOT in `known`, sorted.
 *
 * Equivalent to the old "walk every root, fetch every descendant, refuse any
 * path not in known" — a known path is either present or already checked by the
 * preflight's source/write pass, so it is expanded but never fetched, which
 * drops one get per message (finding #34). Missing parents are never in `known`
 * (the inventory records existing docs only), so they are still read — and
 * found absent — and still walked through. Sorted so the refusal names the same
 * first path whatever order the pool finished in.
 */
export async function unknownDescendantPaths(
  roots: readonly string[],
  known: ReadonlySet<string>,
  io: TreeIo,
  options: Omit<WalkOptions, 'shouldRead'> = {},
): Promise<string[]> {
  const rootSet = new Set(roots);
  const found = await walkTrees(roots, io, {
    ...options,
    shouldRead: (path) => !rootSet.has(path) && !known.has(path),
  });
  return found.map((d) => d.path).sort();
}
