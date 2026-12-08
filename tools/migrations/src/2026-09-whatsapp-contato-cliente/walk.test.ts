import { describe, expect, it } from 'vitest';
import type { Raw, SourceDocument } from './transform';
import {
  camposProjetados,
  readChunked,
  unknownMemberPaths,
  walkTrees,
  WALK_CONCURRENCY,
  type TreeIo,
} from './walk';

/**
 * A fake Firestore tree. `docs` holds the EXISTING documents; a path that is
 * only an ancestor of one of them is a missing parent, which `children` still
 * lists — exactly what listDocuments (showMissing) does.
 */
function fakeTree(
  docs: Record<string, Raw>,
  tick: () => Promise<void> = () => new Promise((r) => setTimeout(r, 0)),
) {
  const reads: string[][] = [];
  const expanded: string[] = [];
  let inFlight = 0;
  let maxInFlight = 0;
  const io: TreeIo = {
    children: async (path) => {
      inFlight += 1;
      maxInFlight = Math.max(maxInFlight, inFlight);
      expanded.push(path);
      await tick();
      inFlight -= 1;
      const prefix = `${path}/`;
      const children = new Set<string>();
      for (const p of Object.keys(docs)) {
        if (!p.startsWith(prefix)) continue;
        // <path>/<collection>/<id>: a child document, existing or missing.
        const [collection, id] = p.slice(prefix.length).split('/');
        children.add(`${prefix}${collection}/${id}`);
      }
      return [...children];
    },
    read: async (paths) => {
      reads.push([...paths]);
      return paths.map((p) => docs[p] ?? null);
    },
  };
  return {
    io,
    reads,
    expanded,
    get maxInFlight() {
      return maxInFlight;
    },
  };
}

/** The pre-#33 serial walker, ported verbatim onto the same fake I/O. */
async function serialReference(io: TreeIo, path: string): Promise<SourceDocument[]> {
  const out: SourceDocument[] = [];
  const [data] = await io.read([path]);
  if (data) out.push({ path, data });
  for (const child of await io.children(path)) out.push(...(await serialReference(io, child)));
  return out;
}

const byPath = (a: SourceDocument, b: SourceDocument) =>
  a.path < b.path ? -1 : a.path > b.path ? 1 : 0;

const TREE: Record<string, Raw> = {
  'chat/a': { n: 'a' },
  'chat/a/mensagem/m1': { t: 1 },
  'chat/a/mensagem/m2': { t: 2 },
  'chat/a/mensagem/m2/reacoes/r1': { e: 'x' },
  // chat/b is a MISSING parent carrying an orphan subcollection two levels down.
  'chat/b/mensagem/orphan': { t: 3 },
  'chat/b/legacy/gone/deep/leaf': { keep: '01' },
  // chat/empty has no subcollections at all.
  'chat/empty': {},
};
const ROOTS = ['chat/a', 'chat/b', 'chat/empty'];

describe('pooled chat-tree walker (findings #33/#34)', () => {
  it('finds exactly what the old serial walker found, missing parents included', async () => {
    const pooled = fakeTree(TREE);
    const got = await walkTrees(ROOTS, pooled.io, { walkConcurrency: 4, readChunk: 2 });
    const reference = fakeTree(TREE);
    const expected: SourceDocument[] = [];
    for (const root of ROOTS)
      for (const d of await serialReference(reference.io, root)) expected.push(d);
    expect([...got].sort(byPath)).toEqual([...expected].sort(byPath));
    expect(got.map((d) => d.path).sort()).toEqual(Object.keys(TREE).sort());
    // Missing parents were read (found absent) and walked through, never returned.
    expect(got.some((d) => d.path === 'chat/b' || d.path === 'chat/b/legacy/gone')).toBe(false);
    expect(pooled.expanded).toContain('chat/b/legacy/gone');
  });
  it('reads in bounded chunks and keeps expansions under the pool limit', async () => {
    const docs: Record<string, Raw> = { 'chat/a': {} };
    for (let i = 0; i < 50; i++) docs[`chat/a/mensagem/m${String(i).padStart(2, '0')}`] = { i };
    const tree = fakeTree(docs);
    const got = await walkTrees(['chat/a'], tree.io, { walkConcurrency: 5, readChunk: 7 });
    expect(got).toHaveLength(51);
    expect(Math.max(...tree.reads.map((r) => r.length))).toBeLessThanOrEqual(7);
    expect(tree.maxInFlight).toBeLessThanOrEqual(5);
    expect(tree.maxInFlight).toBeGreaterThan(1);
  });
  it('finds the same documents in the same order at width 1 and at the default width', async () => {
    const docs = { ...TREE };
    for (let i = 0; i < 300; i++) docs[`chat/a/mensagem/w${i}/reacoes/r`] = { i };
    const serial = fakeTree(docs, () => Promise.resolve());
    const one = await walkTrees(ROOTS, serial.io, { walkConcurrency: 1 });
    expect(serial.maxInFlight).toBe(1);
    // Later documents answer first, so completion order is not input order.
    let calls = 0;
    const wide = fakeTree(docs, async () => {
      for (let turns = 300 - (calls++ % 300); turns > 0; turns--) await Promise.resolve();
    });
    expect(await walkTrees(ROOTS, wide.io)).toEqual(one);
    expect(wide.maxInFlight).toBe(WALK_CONCURRENCY);
    expect(one).toHaveLength(Object.keys(docs).length);
  });
  it('starts nothing new after a failure, and lets what was in flight settle', async () => {
    const roots = Array.from({ length: 10 }, (_, i) => `chat/c${i}`);
    const tree = fakeTree(Object.fromEntries(roots.map((r) => [r, {}])));
    let settled = 0;
    const failing: TreeIo = {
      ...tree.io,
      children: async (path) => {
        if (path === 'chat/c0') throw new Error('DEADLINE_EXCEEDED');
        const out = await tree.io.children(path);
        settled += 1;
        return out;
      },
    };
    await expect(walkTrees(roots, failing, { walkConcurrency: 3 })).rejects.toThrow(
      'DEADLINE_EXCEEDED',
    );
    expect(tree.expanded).toEqual(['chat/c1', 'chat/c2']);
    expect(settled).toBe(2);
  });
  it('visits a root that sits under another root once', async () => {
    const tree = fakeTree(TREE);
    const got = await walkTrees(['chat/a', 'chat/a/mensagem/m2'], tree.io);
    expect(got.map((d) => d.path).sort()).toEqual(
      Object.keys(TREE).filter((p) => p.startsWith('chat/a')),
    );
    expect(tree.expanded.filter((p) => p === 'chat/a/mensagem/m2')).toHaveLength(1);
  });
  it('lets an I/O failure propagate instead of returning a partial tree', async () => {
    const tree = fakeTree(TREE);
    const failing: TreeIo = {
      ...tree.io,
      children: async (path) => {
        if (path === 'chat/a/mensagem/m2') throw new Error('UNAVAILABLE');
        return tree.io.children(path);
      },
    };
    await expect(walkTrees(ROOTS, failing)).rejects.toThrow('UNAVAILABLE');
  });
  it('readChunked refuses a batch that does not answer every path', async () => {
    await expect(readChunked(['a', 'b'], async () => [null])).rejects.toThrow('desalinhada');
  });
});

describe('new documents (key walks of the groups)', () => {
  it('reports unknown ones under the given chats only, sorted, at any depth', async () => {
    const pages = async function* () {
      yield ['chat/b/mensagem/new', 'chat/a/mensagem/known', 'chat/a/x/y/mensagem/deep'];
      yield ['chat/other/mensagem/new', 'webchat/a/mensagem/new', 'mensagem/new'];
      // Near miss of the root chat/a.
      yield ['chat/ab/mensagem/new', 'chat/a/mensagem/known2', 'chat/b/resumo/new'];
    };
    expect(
      await unknownMemberPaths(pages(), ['chat/a', 'chat/b'], new Set(['chat/a/mensagem/known'])),
    ).toEqual([
      'chat/a/mensagem/known2',
      'chat/a/x/y/mensagem/deep',
      'chat/b/mensagem/new',
      'chat/b/resumo/new',
    ]);
  });
});

describe('integracao projection (finding #37)', () => {
  it('masks integracao ROOT docs to tipo, and nothing else', () => {
    expect(camposProjetados('integracao/x')).toEqual(['tipo']);
    // Near misses keep the whole document.
    expect(camposProjetados('integracao/x/credenciaisWhatsapp/y')).toBeNull();
    expect(camposProjetados('integracaoX/x')).toBeNull();
    expect(camposProjetados('chat/integracao')).toBeNull();
    expect(camposProjetados('clientes/integracao')).toBeNull();
  });
});
