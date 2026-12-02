import { FieldPath } from 'firebase-admin/firestore';
import { describe, expect, it } from 'vitest';

import { ESTADO_ENVI_NFE_MSG } from '@delfrance/schemas';

import { BatchWriter, ChangeSink, type MigrationContext } from '../runner';
import { CRIADO, envEvento, legado, retEnvEvento, retEvento } from './fixtures';
import { run } from './migrate';
import { converterCce } from './transform';

/**
 * The walk, driven against a fake Firestore: a key-ordered collection group,
 * point reads of the targets, and a batch that really lands in a store.
 *
 * `transform.test.ts` covers the decision; this pins HOW the walk gets there:
 * the `cce` group walked by key, the same doc id written under `cartacorrecao`,
 * nothing written by a dry-run or a report, and a second pass that plans
 * nothing.
 *
 * Importing `migrate.ts` is safe under vitest: its entrypoint guard compares
 * `import.meta.url` to `process.argv[1]`, which is the vitest binary here.
 */

interface Fonte {
  path: string;
  data: Record<string, unknown>;
}

function fakeDb(corpus: Fonte[], alvosIniciais: Record<string, Record<string, unknown>> = {}) {
  const grupos: string[] = [];
  const orderBys: unknown[] = [];
  const store = new Map(Object.entries(alvosIniciais));
  let getAlls = 0;
  let commits = 0;
  const ordenado = [...corpus].sort((a, b) => (a.path < b.path ? -1 : 1));

  interface State {
    limit: number;
    after: string | null;
  }
  const query = (st: State): Record<string, unknown> => ({
    orderBy: (fp: unknown) => {
      orderBys.push(fp);
      return query(st);
    },
    limit: (n: number) => query({ ...st, limit: n }),
    startAfter: (snap: { ref: { path: string } }) => query({ ...st, after: snap.ref.path }),
    get: async () => {
      const docs = ordenado
        .filter((d) => st.after === null || d.path > st.after)
        .slice(0, st.limit)
        .map((d) => ({
          ref: { path: d.path },
          data: () => structuredClone(d.data),
          createTime: { toMillis: () => CRIADO },
        }));
      return { empty: docs.length === 0, size: docs.length, docs };
    },
  });

  const db = {
    collectionGroup: (name: string) => {
      grupos.push(name);
      return query({ limit: Number.POSITIVE_INFINITY, after: null });
    },
    doc: (path: string) => ({ path }),
    getAll: async (...refs: Array<{ path: string }>) => {
      getAlls += 1;
      return refs.map((r) => {
        const data = store.get(r.path);
        return { exists: data !== undefined, data: () => structuredClone(data) };
      });
    },
    batch: () => {
      const pendentes: Array<[string, Record<string, unknown>]> = [];
      return {
        set: (ref: { path: string }, data: Record<string, unknown>) => {
          pendentes.push([ref.path, structuredClone(data)]);
        },
        commit: async () => {
          commits += 1;
          for (const [path, data] of pendentes) store.set(path, data);
        },
      };
    },
  };
  return {
    db: db as never,
    grupos,
    orderBys,
    store,
    get getAlls() {
      return getAlls;
    },
    get commits() {
      return commits;
    },
  };
}

function ctxFor(db: never, modo: { apply: boolean; reportOnly?: boolean }) {
  const lines: Array<Record<string, unknown>> = [];
  const stream = {
    write: (s: string) => {
      lines.push(JSON.parse(s) as Record<string, unknown>);
      return true;
    },
  };
  const ctx: MigrationContext = {
    db,
    apply: modo.apply,
    reportOnly: modo.reportOnly ?? false,
    sink: new ChangeSink(stream as never),
    writer: new BatchWriter(db, modo.apply),
    args: {} as never,
  };
  return { ctx, lines };
}

const A = 'pedidos/P1/nfev4/s1';
const B = 'pedidos/P2/nfev4/s1';

/** Two clean NF-es, one with a gap; a never-sent CC-e; a `cce` outside the shape. */
function corpus(): Fonte[] {
  return [
    { path: `${A}/cce/a1`, data: legado() },
    {
      path: `${A}/cce/a2`,
      data: legado({
        xml_enviado: envEvento({ nSeq: 2 }),
        xml_retorno: retEnvEvento([retEvento({ nSeq: 2 })]),
      }),
    },
    {
      path: `${A}/cce/a3`,
      data: legado({ estado: ESTADO_ENVI_NFE_MSG.iniciado, xml_enviado: null }),
    },
    // B: sequence 1 is a lost reply (imported, holds), 2 is registered, so the
    // app sends 3 — but sequence 3 is a sent CC-e whose reply this pass cannot
    // read (refused), which SEFAZ may hold: B is flagged `invisivel`.
    {
      path: `${B}/cce/b1`,
      data: legado({ estado: 'e', cStat: null, xml_retorno: null, error: 'timeout' }),
    },
    {
      path: `${B}/cce/b2`,
      data: legado({
        xml_enviado: envEvento({ nSeq: 2 }),
        xml_retorno: retEnvEvento([retEvento({ nSeq: 2 })]),
      }),
    },
    {
      path: `${B}/cce/b3`,
      data: legado({
        estado: 'e',
        cStat: null,
        xml_enviado: envEvento({ nSeq: 3 }),
        xml_retorno: '<html>502 Bad Gateway</html>',
      }),
    },
    { path: 'clientes/C1/cce/x', data: legado() },
  ];
}

const changes = (lines: Array<Record<string, unknown>>) => lines.filter((l) => l.kind === 'change');
const skips = (lines: Array<Record<string, unknown>>) => lines.filter((l) => l.kind === 'skip');

describe('cce-cartacorrecao run()', () => {
  it('walks the cce collection GROUP, ordered by document key', async () => {
    const f = fakeDb(corpus());
    const { ctx } = ctxFor(f.db, { apply: false });
    await run(ctx);
    expect(f.grupos).toEqual(['cce']);
    expect(f.orderBys.length).toBeGreaterThan(0);
    for (const o of f.orderBys) expect(o).toEqual(FieldPath.documentId());
  });

  it('--apply writes each record under cartacorrecao with the SAME doc id', async () => {
    const f = fakeDb(corpus());
    const { ctx } = ctxFor(f.db, { apply: true });
    const resumo = await run(ctx);
    await ctx.writer.flush();

    expect([...f.store.keys()].sort()).toEqual([
      `${A}/cartacorrecao/a1`,
      `${A}/cartacorrecao/a2`,
      `${B}/cartacorrecao/b1`,
      `${B}/cartacorrecao/b2`,
    ]);
    const esperado = converterCce(corpus()[0]?.data ?? {}, CRIADO);
    expect(esperado.ok && f.store.get(`${A}/cartacorrecao/a1`)).toEqual(
      esperado.ok && esperado.registro,
    );
    expect(f.store.get(`${B}/cartacorrecao/b1`)).toMatchObject({
      estado: ESTADO_ENVI_NFE_MSG.error,
      nSeqEvento: 1,
    });
    expect(resumo).toEqual({ docsScanned: 7, docsChanged: 4 });
  });

  it('names every refusal, the out-of-scope path, and the NF-e whose next CC-e collides', async () => {
    const f = fakeDb(corpus());
    const { ctx, lines } = ctxFor(f.db, { apply: false });
    await run(ctx);

    expect(skips(lines)).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ path: `${A}/cce/a3`, field: 'cce', reason: 'sem-xml' }),
        expect.objectContaining({ path: 'clientes/C1/cce/x', reason: 'fora-do-escopo' }),
        expect.objectContaining({
          path: B,
          field: 'nSeqEvento',
          value: { proxima: 3, invisiveis: [3] },
          reason: 'invisivel',
        }),
      ]),
    );
    // A is consecutive (1, 2): not flagged. A never-sent CC-e is not a counted one.
    expect(skips(lines).some((l) => l.path === A)).toBe(false);
  });

  it('a CC-e Flutter counted but this pass cannot read flags its NF-e as invisivel', async () => {
    const f = fakeDb([
      { path: `${A}/cce/a1`, data: legado() },
      { path: `${A}/cce/a2`, data: legado({ xml_enviado: '<lixo/>' }) },
    ]);
    const { ctx, lines } = ctxFor(f.db, { apply: false });
    await run(ctx);
    expect(skips(lines)).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ path: `${A}/cce/a2`, reason: 'ilegivel' }),
        expect.objectContaining({
          path: A,
          field: 'nSeqEvento',
          value: { proxima: 2, invisiveis: [null] },
          reason: 'invisivel',
        }),
      ]),
    );
  });

  it('a dry-run logs the writes it would make and writes nothing', async () => {
    const f = fakeDb(corpus());
    const { ctx, lines } = ctxFor(f.db, { apply: false });
    const resumo = await run(ctx);
    await ctx.writer.flush();

    expect(f.commits).toBe(0);
    expect(f.store.size).toBe(0);
    expect(changes(lines)).toHaveLength(4);
    expect(changes(lines)[0]).toMatchObject({
      path: `${A}/cartacorrecao/a1`,
      field: 'cartacorrecao (criar)',
      from: null,
    });
    expect(resumo.docsChanged).toBe(4);
  });

  it('⚠️ IDEMPOTENCE: a second --apply over the result writes nothing', async () => {
    const f = fakeDb(corpus());
    const primeira = ctxFor(f.db, { apply: true });
    await run(primeira.ctx);
    await primeira.ctx.writer.flush();
    const depois = structuredClone(Object.fromEntries(f.store));
    const commitsAntes = f.commits;

    const segunda = ctxFor(f.db, { apply: true });
    const resumo = await run(segunda.ctx);
    await segunda.ctx.writer.flush();

    expect(resumo.docsChanged).toBe(0);
    expect(changes(segunda.lines)).toEqual([]);
    expect(f.commits).toBe(commitsAntes);
    expect(Object.fromEntries(f.store)).toEqual(depois);
  });

  it('a target an earlier run wrote differently is rewritten, logging what it held', async () => {
    const antigo = { nSeqEvento: 1, xCorrecao: 'texto de uma versão anterior do script' };
    const f = fakeDb(corpus().slice(0, 1), { [`${A}/cartacorrecao/a1`]: antigo });
    const { ctx, lines } = ctxFor(f.db, { apply: true });
    await run(ctx);
    await ctx.writer.flush();

    expect(changes(lines)).toEqual([
      expect.objectContaining({ field: 'cartacorrecao (regravar)', from: antigo }),
    ]);
    expect(f.store.get(`${A}/cartacorrecao/a1`)).toMatchObject({
      estado: '3',
      nProt: '135240000012345',
    });
  });

  it('--report-only never reads a target and never writes, but still names what matters', async () => {
    const f = fakeDb(corpus());
    const { ctx, lines } = ctxFor(f.db, { apply: false, reportOnly: true });
    const resumo = await run(ctx);
    await ctx.writer.flush();

    expect(f.getAlls).toBe(0);
    expect(f.commits).toBe(0);
    expect(changes(lines)).toEqual([]);
    expect(resumo).toEqual({ docsScanned: 7, docsChanged: 0 });
    expect(skips(lines).map((l) => l.reason)).toEqual(
      expect.arrayContaining(['sem-xml', 'fora-do-escopo', 'invisivel']),
    );
  });
});
