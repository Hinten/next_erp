import { SILENT, type Progress } from './progress';
import {
  planWhatsappMigration,
  type MigrationDecisions,
  type SourceDocument,
  type WhatsappMigrationPlan,
} from './transform';
import { readChunked, walkTrees, WALK_CONCURRENCY, type TreeIo } from './walk';

/**
 * The in-freeze inventory: key walks for what is known to exist (`chat` and the
 * `mensagem` collection group), and a per-document `listCollections` census ONLY
 * for the documents the plan moves or deletes.
 *
 * No single query can list subcollections nobody declared: a kindless
 * all-descendants query full-scans the database on Enterprise (#2234), and
 * `listCollections` is one call per document (2.06 s measured on
 * `migracacao-teste`, 2026-12-08). Lucas chose the moved-or-deleted scope on
 * 2026-12-08. What that keeps: everything under a document that moves is found
 * and copied, or the run refuses before the first delete. What it gives up: an
 * unknown subcollection under a document that stays put (a `resumo` under an
 * unmerged chat) is left exactly where it is, but it is not inventoried and
 * references inside it are not rewritten. `--censo-completo` keeps the old walk.
 */
export interface InventoryIo extends TreeIo {
  /** Root collections in full, `chat` included. */
  roots(): Promise<SourceDocument[]>;
  /**
   * Pages of the `mensagem` collection GROUP, at any depth under any parent. A
   * message under a missing chat is a member like any other, which is what
   * keeps missing parents covered without `listDocuments`.
   */
  messages(): AsyncIterable<readonly SourceDocument[]>;
}

export interface InventoryResult {
  documents: SourceDocument[];
  plan: WhatsappMigrationPlan;
  /** `mensagem` documents outside `chat/`: read by the group walk, then dropped. */
  messagesOutsideChat: number;
  /** Documents whose subcollections were listed. */
  censused: number;
}

/** Group members that belong to a root chat; `integracao/i/mensagem/m` does not. */
export const isUnderChat = (path: string): boolean => path.startsWith('chat/');

export const sortDocuments = (documents: SourceDocument[]): SourceDocument[] =>
  documents.sort((a, b) => a.path.localeCompare(b.path, 'en'));

/**
 * Every document whose subtree changes place. A superset of `plan.deletes`: a
 * moved document whose old path is also another one's destination is not
 * deleted, but its subtree still has to move with it.
 */
export function movedPaths(plan: Pick<WhatsappMigrationPlan, 'paths' | 'deletes'>): string[] {
  const moved = new Set(plan.deletes);
  for (const [from, to] of Object.entries(plan.paths)) if (from !== to) moved.add(from);
  return [...moved].sort();
}

/**
 * A destination the key walks cannot have seen: an alias, or a `chat` descendant
 * that is not a `mensagem`. Its absence from the inventory does not prove it is
 * absent from the database, so it is point-read before the plan is final.
 */
export function needsPointRead(path: string): boolean {
  if (path.startsWith('whatsappConversaAliases/')) return true;
  const parts = path.split('/');
  return parts[0] === 'chat' && parts.length > 2 && parts.at(-2) !== 'mensagem';
}

/** Documents per subcollection nobody walks by key: `{ resumo: 3, 'mensagem/reacoes': 1 }`. */
export function unknownSubcollections(
  documents: ReadonlyArray<Pick<SourceDocument, 'path'>>,
): Record<string, number> {
  const out: Record<string, number> = {};
  for (const { path } of documents) {
    if (!isUnderChat(path)) continue;
    const key = path
      .split('/')
      .filter((_part, i) => i >= 2 && i % 2 === 0)
      .join('/');
    if (key !== '' && key !== 'mensagem') out[key] = (out[key] ?? 0) + 1;
  }
  return out;
}

/**
 * Inventory, then plan until nothing new turns up: a plan names the documents
 * that move, their subtrees may hold unknown documents, and those change the
 * plan. Ends because each pass only lists or reads paths no earlier pass did.
 * On the expected corpus the first pass adds nothing and there is one plan.
 *
 * `decisions.documentos` is held back until discovery ends. An override may name
 * a document only the census or a point read finds, and the planner refuses an
 * override with no planned target. Overrides replace a target's content and
 * never change which documents move, so discovery is the same without them.
 */
export async function inventoryAndPlan(
  io: InventoryIo,
  projectId: string,
  decisions: MigrationDecisions = {},
  progress: Progress = SILENT,
): Promise<InventoryResult> {
  const { documentos, ...discovery } = decisions;
  const documents = await io.roots();
  let messagesOutsideChat = 0;
  await progress.phase('mensagem (grupo)', null, async (advance) => {
    for await (const page of io.messages()) {
      for (const doc of page) {
        if (isUnderChat(doc.path)) documents.push(doc);
        else messagesOutsideChat += 1;
      }
      advance(page.length);
    }
  });
  const known = new Set(documents.map((d) => d.path));
  const listed = new Set<string>();
  const pointRead = new Set<string>();
  for (;;) {
    sortDocuments(documents);
    const plan = await progress.phase('planejamento', documents.length, async (advance) => {
      const result = planWhatsappMigration(projectId, documents, discovery);
      advance(documents.length);
      return result;
    });
    const found: SourceDocument[] = [];
    const add = (doc: SourceDocument): void => {
      if (known.has(doc.path)) return;
      known.add(doc.path);
      found.push(doc);
    };

    const moved = movedPaths(plan).filter((path) => !listed.has(path));
    if (moved.length) {
      const under = await progress.phase(
        'censo de subcoleções (documentos movidos)',
        moved.length,
        (advance) =>
          walkTrees(moved, withProgress(io, advance), {
            shouldRead: (path) => !known.has(path),
            walkConcurrency: WALK_CONCURRENCY,
          }),
      );
      for (const path of moved) listed.add(path);
      for (const doc of under) {
        listed.add(doc.path);
        add(doc);
      }
    }

    const targets = plan.writes
      .filter((w) => w.before === null && needsPointRead(w.path) && !pointRead.has(w.path))
      .map((w) => w.path);
    if (targets.length) {
      const data = await progress.phase('destinos fora do inventário', targets.length, (advance) =>
        readChunked(targets, async (chunk) => {
          const got = await io.read(chunk);
          advance(chunk.length);
          return got;
        }),
      );
      targets.forEach((path, i) => {
        pointRead.add(path);
        const current = data[i];
        if (current != null) add({ path, data: current });
      });
    }

    if (!found.length) {
      const final = documentos ? planWhatsappMigration(projectId, documents, decisions) : plan;
      return { documents, plan: final, messagesOutsideChat, censused: listed.size };
    }
    for (const doc of found) documents.push(doc);
  }
}

/** Count one document per expansion (`children`), the slow call of every tree walk. */
export function withProgress(io: TreeIo, advance: (n: number) => void): TreeIo {
  return {
    read: (paths) => io.read(paths),
    children: async (path) => {
      const children = await io.children(path);
      advance(1);
      return children;
    },
  };
}
