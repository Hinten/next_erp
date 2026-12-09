import { describe, expect, it } from 'vitest';
import { INTEGRACAO_TIPO } from '@delfrance/schemas';
import {
  inventoryAndPlan,
  movedPaths,
  needsPointRead,
  otherSubcollections,
  sortDocuments,
  type InventoryIo,
} from './inventory';
import {
  planWhatsappMigration,
  providerMessageId,
  type MigrationDecisions,
  type Raw,
  type SourceDocument,
  type WhatsappMigrationPlan,
} from './transform';
import { SILENT } from './progress';
import { walkTrees } from './walk';

const ROOTS = /^(clientes|integracao|chat|whatsapp(Conversas|Identidades|Mensagens))\/[^/]+$/;

/** A fake database: `docs` holds the EXISTING documents, ancestors may be missing. */
function fakeDatabase(docs: Record<string, Raw>) {
  const expanded: string[] = [];
  const pointReads: string[] = [];
  const paths = Object.keys(docs);
  const source = (path: string): SourceDocument => ({ path, data: docs[path]! });
  const io: InventoryIo = {
    roots: async () => paths.filter((p) => ROOTS.test(p)).map(source),
    // The collection GROUP: any depth, any parent, two to a page.
    members: async function* (group) {
      const found = paths.filter((p) => p.split('/').at(-2) === group);
      for (let i = 0; i < found.length; i += 2) yield found.slice(i, i + 2).map(source);
    },
    children: async (path) => {
      expanded.push(path);
      const prefix = `${path}/`;
      const children = new Set<string>();
      for (const p of paths)
        if (p.startsWith(prefix))
          children.add(prefix + p.slice(prefix.length).split('/').slice(0, 2).join('/'));
      return [...children];
    },
    read: async (wanted) => {
      for (const p of wanted) pointReads.push(p);
      return wanted.map((p) => docs[p] ?? null);
    },
  };
  return { io, expanded, pointReads };
}

const makePlan = (documents: readonly SourceDocument[]): WhatsappMigrationPlan =>
  planWhatsappMigration('p', documents);

/** What the pre-2026-12-08 inventory held: the same roots plus every chat/alias tree. */
async function oldInventory(docs: Record<string, Raw>): Promise<SourceDocument[]> {
  const { io } = fakeDatabase(docs);
  const trees = new Set(
    Object.keys(docs)
      .filter((p) => /^(chat|whatsappConversaAliases)\//.test(p))
      .map((p) => p.split('/').slice(0, 2).join('/')),
  );
  const roots = (await io.roots()).filter((d) => !d.path.startsWith('chat/'));
  return sortDocuments([...roots, ...(await walkTrees([...trees], io))]);
}

const decisionsOf = ({ writes, deletes, conflicts, pending, paths }: WhatsappMigrationPlan) => ({
  writes,
  deletes,
  conflicts,
  pending,
  paths,
});

const conversa: Raw = {
  origem: 'whatsapp',
  integracaoOuterRef: 'integracao/i',
  clienteOuterRef: 'clientes/c',
  sender_id: '5511888888888_5511999998888',
};
const mensagem = (conteudo: string): Raw => ({ tipo: 'c', estadoEnvio: 7, conteudo });
const INBOUND = providerMessageId('i', 'wa.in');

/** chat/z merges into chat/a; chat/gone is missing; chat/ml is another channel. */
const CORPUS: Record<string, Raw> = {
  'integracao/i': { tipo: INTEGRACAO_TIPO.whatsapp },
  'clientes/c': {},
  'chat/a': conversa,
  [`chat/a/mensagem/${INBOUND}`]: { ...mensagem('in'), mid: 'wa.in' },
  'chat/a/mensagem/sent': { ...mensagem('out'), mid: 'wa.out' },
  'chat/a/mensagem/sent/reacoes/r1': { e: 'x' },
  'chat/z': conversa,
  'chat/z/mensagem/m': mensagem('z'),
  'chat/z/mensagem/ghost/reacoes/r2': { e: 'under a missing message' },
  'chat/z/resumo/r1': { inquiry: 'z' },
  'chat/z/notas/n1': { inquiry: 'z' },
  'chat/gone/mensagem/orphan': {
    ...mensagem('orphan'),
    context: { mensagemOuterRef: 'documents/chat/z/mensagem/m' },
  },
  'chat/ml': { origem: 'mercadolivre' },
  'chat/ml/mensagem/q': mensagem('q'),
};

/** Only what the legacy app writes: no third subcollection name. */
const LEGACY = Object.fromEntries(
  Object.entries({ ...CORPUS, 'chat/ml/resumo/s': { inquiry: 'stays' } }).filter(
    ([path]) => !path.includes('/reacoes/') && !path.includes('/notas/'),
  ),
);

const withCensus = (io: InventoryIo, decisions: MigrationDecisions = {}) =>
  inventoryAndPlan(io, 'p', decisions, SILENT, true);

describe('in-freeze inventory (key walks only)', () => {
  it('equals the old walker when only mensagem and resumo exist, and lists no subcollection', async () => {
    const db = fakeDatabase(LEGACY);
    const got = await inventoryAndPlan(db.io, 'p');
    const old = await oldInventory(LEGACY);
    expect(got.documents).toEqual(old);
    expect(got.plan).toEqual(makePlan(old));
    expect(got.plan.writes.map((w) => w.path)).toContain('chat/a/resumo/r1');
    expect(got.plan.deletes).toContain('chat/z/resumo/r1');
    expect(got.censused).toBe(0);
    expect(db.expanded).toEqual([]);
    expect(got.plan).toEqual((await withCensus(fakeDatabase(LEGACY).io)).plan);
  });

  it('reports diverging resumos without the census', async () => {
    const docs = { ...LEGACY, 'chat/a/resumo/r1': { inquiry: 'a' } };
    expect((await inventoryAndPlan(fakeDatabase(docs).io, 'p')).plan.conflicts).toEqual([
      { path: 'chat/a/resumo/r1', reason: 'Subcoleção desconhecida com documentos divergentes' },
    ]);
  });

  it('the accepted gap: a third name under a chat that moves is neither copied nor deleted', async () => {
    const { plan } = await inventoryAndPlan(fakeDatabase(CORPUS).io, 'p');
    expect(plan.deletes).toContain('chat/z');
    const touched = [...plan.sources, ...plan.writes].map((d) => d.path).concat(plan.deletes);
    expect(touched.filter((p) => /\/(notas|reacoes)\//.test(p))).toEqual([]);
    // The proof run names it.
    const proof = await withCensus(fakeDatabase(CORPUS).io);
    expect(otherSubcollections(proof.plan.sources)).toEqual({
      notas: 1,
      resumo: 1,
      'mensagem/reacoes': 2,
    });
  });
});

describe('inventory with the census of moved documents (--censo-movidos)', () => {
  it('equals the old walker on the same tree, document by document and decision by decision', async () => {
    const db = fakeDatabase(CORPUS);
    const got = await withCensus(db.io);
    const old = await oldInventory(CORPUS);
    expect(got.documents).toEqual(old);
    expect(got.documents.map((d) => d.path).sort()).toEqual(Object.keys(CORPUS).sort());
    expect(got.plan).toEqual(makePlan(old));
    expect(got.plan.conflicts).toEqual([]);
  });

  it('keeps a message under a MISSING chat and still rewrites its references', async () => {
    const { plan, documents } = await withCensus(fakeDatabase(CORPUS).io);
    expect(documents.some((d) => d.path === 'chat/gone')).toBe(false);
    expect(plan.writes.find((w) => w.path === 'chat/gone/mensagem/orphan')?.after).toMatchObject({
      context: { mensagemOuterRef: 'documents/chat/a/mensagem/m' },
    });
  });

  it('copies a nested unknown subcollection along with the message that moves', async () => {
    const { plan } = await withCensus(fakeDatabase(CORPUS).io);
    const sent = `chat/a/mensagem/${providerMessageId('i', 'wa.out')}`;
    const copied = plan.writes.map((w) => w.path);
    expect(copied).toContain(`${sent}/reacoes/r1`);
    expect(copied).toContain('chat/a/mensagem/ghost/reacoes/r2');
    expect(copied).toContain('chat/a/resumo/r1');
    expect(plan.deletes).toContain('chat/a/mensagem/sent/reacoes/r1');
  });

  it('drops a mensagem outside chat, root or nested, and counts it', async () => {
    const got = await inventoryAndPlan(
      fakeDatabase({
        ...CORPUS,
        'mensagem/root': mensagem('root collection'),
        'webchat/w/mensagem/x': mensagem('other parent'),
        // Near miss: the id `chat` under another collection is not the root collection.
        'chatx/a/mensagem/y': mensagem('near miss'),
      }).io,
      'p',
    );
    expect(got.membersOutsideChat).toBe(3);
    expect(got.documents).toEqual((await inventoryAndPlan(fakeDatabase(CORPUS).io, 'p')).documents);
  });

  it('lists subcollections ONLY for documents that move, each once', async () => {
    const db = fakeDatabase(CORPUS);
    const { plan } = await withCensus(db.io);
    expect(new Set(db.expanded).size).toBe(db.expanded.length);
    expect(db.expanded).toEqual(
      expect.arrayContaining(['chat/z', 'chat/z/mensagem/m', 'chat/a/mensagem/sent']),
    );
    for (const stays of ['chat/a', `chat/a/mensagem/${INBOUND}`, 'chat/ml', 'chat/ml/mensagem/q'])
      expect(db.expanded).not.toContain(stays);
    // Everything deleted later was censused now.
    expect(plan.deletes.filter((p) => !db.expanded.includes(p))).toEqual([]);
  });

  it('the accepted gap: an unknown subcollection under a document that stays is not inventoried, and no decision changes', async () => {
    const docs = { ...CORPUS, 'chat/ml/notas/s': { inquiry: 'stays' } };
    const got = await withCensus(fakeDatabase(docs).io);
    const old = await oldInventory(docs);
    expect(old.length - got.documents.length).toBe(1);
    expect(got.documents.some((d) => d.path === 'chat/ml/notas/s')).toBe(false);
    expect(decisionsOf(got.plan)).toEqual(decisionsOf(makePlan(old)));
  });

  it('point-reads a destination the walks cannot see: a differing one conflicts, an equal one is not rewritten', async () => {
    const collide = async (data: Raw) => {
      const docs = { ...CORPUS, 'chat/a/notas/n1': data };
      const { plan } = await withCensus(fakeDatabase(docs).io);
      expect(decisionsOf(plan)).toEqual(decisionsOf(makePlan(await oldInventory(docs))));
      return plan;
    };
    expect((await collide({ inquiry: 'a' })).conflicts).toEqual([
      { path: 'chat/a/notas/n1', reason: 'Subcoleção desconhecida com documentos divergentes' },
    ]);
    const same = await collide({ inquiry: 'z' });
    expect(same.conflicts).toEqual([]);
    expect(same.writes.map((w) => w.path)).not.toContain('chat/a/notas/n1');
  });

  it('accepts a reviewed override for a conflict only the census can see', async () => {
    const docs = { ...CORPUS, 'chat/a/notas/n1': { inquiry: 'a' } };
    const decisions = { documentos: { 'chat/a/notas/n1': { inquiry: 'reviewed' } } };
    const { plan } = await withCensus(fakeDatabase(docs).io, decisions);
    expect(plan).toEqual(planWhatsappMigration('p', await oldInventory(docs), decisions));
    expect(plan.conflicts).toEqual([]);
    expect(plan.writes.find((w) => w.path === 'chat/a/notas/n1')?.after).toEqual({
      inquiry: 'reviewed',
    });
    // An override naming nothing planned is still refused, once discovery ended.
    await expect(
      withCensus(fakeDatabase(docs).io, { documentos: { 'chat/a/notas/typo': {} } }),
    ).rejects.toThrow('Override sem documento planejado: chat/a/notas/typo');
  });

  it('sees aliases a previous copy left behind, without walking their tree', async () => {
    const first = await withCensus(fakeDatabase(CORPUS).io);
    const aliases = first.plan.writes.filter((w) => w.path.startsWith('whatsappConversaAliases/'));
    expect(aliases.length).toBeGreaterThan(1);
    const docs = { ...CORPUS, ...Object.fromEntries(aliases.map((w) => [w.path, w.after])) };
    const db = fakeDatabase(docs);
    const again = await withCensus(db.io);
    expect(again.plan).toEqual(makePlan(await oldInventory(docs)));
    expect(again.plan.writes.some((w) => w.path.startsWith('whatsappConversaAliases/'))).toBe(
      false,
    );
    expect(db.expanded.some((p) => p.startsWith('whatsappConversaAliases'))).toBe(false);
  });
});

describe('inventory helpers', () => {
  it('movedPaths covers every remapped source, even one whose old path is reused', () => {
    expect(
      movedPaths({
        deletes: ['chat/z'],
        paths: { 'chat/z': 'chat/a', 'chat/a': 'chat/a', x: 'y' },
      }),
    ).toEqual(['chat/z', 'x']);
  });
  it('needsPointRead: aliases and chat descendants no key walk covers', () => {
    for (const path of [
      'whatsappConversaAliases/z',
      'chat/a/notas/r',
      'chat/a/mensagem/m/reacoes/r',
    ])
      expect(needsPointRead(path), path).toBe(true);
    for (const path of [
      'chat/a',
      'chat/a/mensagem/m',
      'chat/a/resumo/r',
      'clientes/c',
      'whatsappMensagens/m',
    ])
      expect(needsPointRead(path), path).toBe(false);
  });
  it('otherSubcollections names what is not a plain mensagem', () => {
    const paths = ['chat/a', 'chat/a/mensagem/m', 'chat/a/resumo/r', 'chat/b/resumo/r'];
    expect(
      otherSubcollections(
        [...paths, 'chat/a/mensagem/m/reacoes/r', 'clientes/c'].map((path) => ({ path })),
      ),
    ).toEqual({ resumo: 2, 'mensagem/reacoes': 1 });
  });
});
