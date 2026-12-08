import { FieldPath } from 'firebase-admin/firestore';
import { describe, expect, it } from 'vitest';

import { AgendaVirtual, embaralhado, type Politica, ultimoPrimeiro } from '../agendaVirtual';
import { BatchWriter, ChangeSink, ESCRITAS_PADRAO, type MigrationContext } from '../runner';
import { run, runUltimaModificacao } from './migrate';
import { PLAN_FIELDS } from './transform';

/**
 * The walk + guarded writes, driven against a fake Firestore.
 *
 * `transform.test.ts` covers the decisions. This covers what the pure module
 * cannot see: that the walk is PROJECTED to the transform's fields, that every
 * write carries its own snapshot's `lastUpdateTime` (rule 7 tier 1), and that
 * the `out/` log holds a `change` only for a write that landed.
 *
 * Importing `migrate.ts` is safe under vitest: its entrypoint guard compares
 * `import.meta.url` to `process.argv[1]`, which is the vitest binary here.
 */

interface FakeDoc {
  id: string;
  data: Record<string, unknown>;
  /** Thrown by this doc's `update`, to fake a lost race / delete / fault. */
  updateError?: unknown;
}

interface UpdateCall {
  path: string;
  data: unknown;
  precondition: unknown;
}

/** A distinct `updateTime` per doc, so a crossed-wire precondition is visible. */
const updateTimeOf = (id: string) => ({ seconds: 1, nanoseconds: id.length, id });

function fakeDb(corpus: FakeDoc[], colecao = 'produtos', agenda?: AgendaVirtual) {
  // With an agenda every read and write PARKS until the test releases it — no
  // timers, so the order the writes finish in is the policy's, not the machine's.
  const atrasar = <T>(rotulo: string, produzir: () => T): Promise<T> =>
    agenda ? agenda.estacionar(rotulo, 1, produzir) : Promise.resolve().then(produzir);
  const selects: string[][] = [];
  const orderBys: unknown[] = [];
  const updates: UpdateCall[] = [];
  const sorted = [...corpus].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));

  const snapshotOf = (d: FakeDoc, fields: readonly string[] | null) => {
    const path = `${colecao}/${d.id}`;
    const projected: Record<string, unknown> = {};
    if (fields === null) Object.assign(projected, d.data);
    else for (const f of fields) if (f in d.data) projected[f] = d.data[f];
    return {
      id: d.id,
      updateTime: updateTimeOf(d.id),
      data: () => projected,
      ref: {
        path,
        update: (data: unknown, precondition: unknown) =>
          atrasar(`escrita:${path}`, () => {
            updates.push({ path, data, precondition });
            if (d.updateError !== undefined) throw d.updateError;
          }),
      },
    };
  };

  interface State {
    fields: readonly string[] | null;
    limit: number;
    after: string | null;
  }
  const query = (st: State): Record<string, unknown> => ({
    select: (...f: string[]) => {
      selects.push(f);
      return query({ ...st, fields: f });
    },
    orderBy: (fp: unknown) => {
      orderBys.push(fp);
      return query(st);
    },
    limit: (n: number) => query({ ...st, limit: n }),
    startAfter: (snap: { id: string }) => query({ ...st, after: snap.id }),
    get: () =>
      atrasar('leitura', () => {
        const docs = sorted
          .filter((d) => st.after === null || d.id > st.after)
          .slice(0, st.limit)
          .map((d) => snapshotOf(d, st.fields));
        return { empty: docs.length === 0, size: docs.length, docs };
      }),
  });

  const db = {
    collection: (name: string) => {
      if (name !== colecao) throw new Error(`unexpected collection ${name}`);
      return query({ fields: null, limit: Number.POSITIVE_INFINITY, after: null });
    },
  };
  return { db: db as never, selects, orderBys, updates };
}

function ctxFor(db: never, apply: boolean, escritas?: number) {
  const lines: Array<Record<string, unknown>> = [];
  const stream = {
    write: (s: string) => {
      lines.push(JSON.parse(s) as Record<string, unknown>);
      return true;
    },
  };
  const sink = new ChangeSink(stream as never);
  const writer = new BatchWriter(db, apply);
  const ctx: MigrationContext = {
    db,
    apply,
    reportOnly: false,
    sink,
    writer,
    args: (escritas === undefined ? {} : { escritas }) as never,
  };
  return { ctx, lines, writer };
}

const code = (n: number) => Object.assign(new Error(`grpc ${n}`), { code: n });

describe('produto-ultima-modificacao run()', () => {
  it('walks produtos PROJECTED to exactly PLAN_FIELDS, ordered by document id', async () => {
    const f = fakeDb([{ id: 'a', data: { ultimaModificacao: 1 } }]);
    await run(ctxFor(f.db, false).ctx);

    expect(f.selects).toEqual([[...PLAN_FIELDS]]);
    expect(f.selects[0]).toEqual(['ultimaModificacao', 'timestamp']);
    expect(f.orderBys).toHaveLength(1);
    expect((f.orderBys[0] as FieldPath).isEqual(FieldPath.documentId())).toBe(true);
  });

  it('apply: each key-less produto is written with ITS OWN lastUpdateTime; present ones are untouched', async () => {
    const f = fakeDb([
      { id: 'a', data: { nome: 'big', fotos: ['x'], timestamp: 100 } },
      { id: 'bb', data: { nome: 'big', ultimaModificacao: null, timestamp: 5 } },
      { id: 'ccc', data: { nome: 'big', timestamp: 300 } },
    ]);
    const { ctx, lines, writer } = ctxFor(f.db, true);

    await expect(run(ctx)).resolves.toEqual({ docsScanned: 3, docsChanged: 2 });

    expect(f.updates).toEqual([
      {
        path: 'produtos/a',
        data: { ultimaModificacao: 100 },
        precondition: { lastUpdateTime: updateTimeOf('a') },
      },
      {
        path: 'produtos/ccc',
        data: { ultimaModificacao: 300 },
        precondition: { lastUpdateTime: updateTimeOf('ccc') },
      },
    ]);
    expect(lines).toEqual([
      { kind: 'change', path: 'produtos/a', field: 'ultimaModificacao', from: null, to: 100 },
      { kind: 'change', path: 'produtos/ccc', field: 'ultimaModificacao', from: null, to: 300 },
    ]);
    expect(writer.committed).toBe(2);
  });

  it('a lost precondition (9) and a deleted produto (5) are logged SKIPS, and the pass goes on', async () => {
    const f = fakeDb([
      { id: 'a', data: { timestamp: 1 }, updateError: code(9) },
      { id: 'b', data: { timestamp: 2 }, updateError: code(5) },
      { id: 'c', data: { timestamp: 3 } },
    ]);
    const { ctx, lines, writer } = ctxFor(f.db, true);

    await expect(run(ctx)).resolves.toEqual({ docsScanned: 3, docsChanged: 1 });

    expect(lines).toEqual([
      {
        kind: 'skip',
        path: 'produtos/a',
        field: 'ultimaModificacao',
        value: 1,
        reason: 'changed-since-read',
      },
      { kind: 'skip', path: 'produtos/b', field: 'ultimaModificacao', value: 2, reason: 'deleted' },
      { kind: 'change', path: 'produtos/c', field: 'ultimaModificacao', from: null, to: 3 },
    ]);
    expect(writer.committed).toBe(1);
  });

  it('any other fault REJECTS the run, after logging only the writes that landed', async () => {
    const fault = code(7);
    const f = fakeDb([
      { id: 'a', data: { timestamp: 1 } },
      { id: 'b', data: { timestamp: 2 }, updateError: fault },
      { id: 'c', data: { timestamp: 3 } },
    ]);
    const { ctx, lines, writer } = ctxFor(f.db, true);

    await expect(run(ctx)).rejects.toBe(fault);

    // `c` was already in flight (16-wide pool), so it settled and is logged;
    // `b` failed and claims nothing.
    expect(lines).toEqual([
      { kind: 'change', path: 'produtos/a', field: 'ultimaModificacao', from: null, to: 1 },
      { kind: 'change', path: 'produtos/c', field: 'ultimaModificacao', from: null, to: 3 },
    ]);
    expect(writer.committed).toBe(2);
  });

  it('a string code "5" is NOT a delete — it rejects the run', async () => {
    const fault = Object.assign(new Error('odd'), { code: '5' });
    const f = fakeDb([{ id: 'a', data: { timestamp: 1 }, updateError: fault }]);
    const { ctx, lines } = ctxFor(f.db, true);

    await expect(run(ctx)).rejects.toBe(fault);
    expect(lines).toEqual([]);
  });

  it('dry-run: no RPC, and every planned write is logged as a change', async () => {
    const f = fakeDb([
      { id: 'a', data: { timestamp: 1 }, updateError: code(9) },
      { id: 'b', data: { ultimaModificacao: 0 } },
    ]);
    const { ctx, lines, writer } = ctxFor(f.db, false);

    await expect(run(ctx)).resolves.toEqual({ docsScanned: 2, docsChanged: 1 });
    expect(f.updates).toEqual([]);
    expect(lines).toEqual([
      { kind: 'change', path: 'produtos/a', field: 'ultimaModificacao', from: null, to: 1 },
    ]);
    expect(writer.committed).toBe(0);
  });

  it('pages past 300 docs with a startAfter cursor and writes on every page', async () => {
    const corpus = Array.from({ length: 301 }, (_, i) => ({
      id: `p${String(i).padStart(4, '0')}`,
      data: { timestamp: i } as Record<string, unknown>,
    }));
    const f = fakeDb(corpus);
    const { ctx, writer } = ctxFor(f.db, true);

    await expect(run(ctx)).resolves.toEqual({ docsScanned: 301, docsChanged: 301 });
    expect(f.updates.map((u) => u.path)).toEqual(corpus.map((d) => `produtos/${d.id}`));
    expect(writer.committed).toBe(301);
  });
});

describe('cliente-ultima-modificacao — the same walk over clientes (#2265)', () => {
  const runClientes = runUltimaModificacao('clientes');

  it('walks clientes (never produtos), projected to exactly PLAN_FIELDS', async () => {
    // `fakeDb` throws on any other collection name, so a body still hard-wired
    // to `produtos` rejects here instead of passing over an empty walk.
    const f = fakeDb([{ id: 'a', data: { ultimaModificacao: 1 } }], 'clientes');
    await expect(runClientes(ctxFor(f.db, false).ctx)).resolves.toEqual({
      docsScanned: 1,
      docsChanged: 0,
    });
    expect(f.selects).toEqual([['ultimaModificacao', 'timestamp']]);
    expect((f.orderBys[0] as FieldPath).isEqual(FieldPath.documentId())).toBe(true);
  });

  it('near-miss: absent key → written from timestamp; stored null and a number → untouched', async () => {
    // The legacy Flutter Cliente shape: no `ultimaModificacao` key at all, a ms
    // `timestamp`, and fields the projection must never fetch.
    const f = fakeDb(
      [
        { id: 'legado', data: { nome: 'Maria', telefone_embedding: [0.1], timestamp: 1_600 } },
        { id: 'nulo', data: { nome: 'João', ultimaModificacao: null, timestamp: 1_700 } },
        { id: 'numero', data: { nome: 'Ana', ultimaModificacao: 1_800, timestamp: 1 } },
      ],
      'clientes',
    );
    const { ctx, lines, writer } = ctxFor(f.db, true);

    await expect(runClientes(ctx)).resolves.toEqual({ docsScanned: 3, docsChanged: 1 });
    expect(f.updates).toEqual([
      {
        path: 'clientes/legado',
        data: { ultimaModificacao: 1_600 },
        precondition: { lastUpdateTime: updateTimeOf('legado') },
      },
    ]);
    expect(lines).toEqual([
      {
        kind: 'change',
        path: 'clientes/legado',
        field: 'ultimaModificacao',
        from: null,
        to: 1_600,
      },
    ]);
    expect(writer.committed).toBe(1);
  });

  it('a key-less cliente with no usable timestamp takes the run clock', async () => {
    const antes = Date.now();
    const f = fakeDb([{ id: 'iso', data: { timestamp: '2020-01-01T00:00:00.000Z' } }], 'clientes');
    const { ctx } = ctxFor(f.db, true);

    await runClientes(ctx);
    const escrito = (f.updates[0]?.data as { ultimaModificacao: number }).ultimaModificacao;
    expect(escrito).toBeGreaterThanOrEqual(antes);
    expect(escrito).toBeLessThanOrEqual(Date.now());
  });
});

describe('cliente-ultima-modificacao run() — one pool of --escritas guarded writes across pages', () => {
  /**
   * 700 clientes (three pages), most missing the key; one in 97 loses its race
   * and one in 101 is deleted under the walk, so every page logs both verdicts.
   */
  const corpus = (): FakeDoc[] =>
    Array.from({ length: 700 }, (_, i) => ({
      id: `c${String(i).padStart(4, '0')}`,
      data: i % 9 === 4 ? { ultimaModificacao: 5 } : { timestamp: 1_000 + i },
      ...(i % 97 === 50 ? { updateError: code(9) } : i % 101 === 7 ? { updateError: code(5) } : {}),
    }));
  const clientes = runUltimaModificacao('clientes');

  it.each([[5], [ESCRITAS_PADRAO]])(
    'never has more than --escritas (%i) writes in flight, and does reach it',
    async (escritas) => {
      const agenda = new AgendaVirtual();
      const f = fakeDb(corpus(), 'clientes', agenda);
      const { ctx } = ctxFor(f.db, true, escritas);
      let pico = 0;
      await agenda.conduzir(clientes(ctx), undefined, (a) => {
        const emVoo = a.contar('escrita:');
        expect(emVoo).toBeLessThanOrEqual(escritas);
        pico = Math.max(pico, emVoo);
      });
      expect(pico).toBe(escritas);
    },
  );

  it.each<[string, Politica]>([
    ['newest first', ultimoPrimeiro],
    ['shuffled (seed 13)', embaralhado(13)],
  ])('writes finishing in any order (%s) leave the JSONL identical', async (_nome, politica) => {
    // `fallbackMs` is the run clock; no row here falls back to it.
    const ref = ctxFor(fakeDb(corpus(), 'clientes').db, true);
    const resumoRef = await clientes(ref.ctx);
    // Not vacuous: changes plus both skip verdicts.
    expect(ref.lines.filter((l) => l.kind === 'change').length).toBeGreaterThan(600);
    expect(new Set(ref.lines.filter((l) => l.kind === 'skip').map((l) => l.reason)).size).toBe(2);

    const agenda = new AgendaVirtual();
    const f = fakeDb(corpus(), 'clientes', agenda);
    const { ctx, lines } = ctxFor(f.db, true);
    const resumo = await agenda.conduzir(clientes(ctx), politica);

    expect(lines).toEqual(ref.lines);
    expect(resumo).toEqual(resumoRef);
  });
});
