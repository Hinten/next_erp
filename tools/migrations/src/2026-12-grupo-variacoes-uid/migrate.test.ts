import { FieldPath } from 'firebase-admin/firestore';
import { describe, expect, it } from 'vitest';

import { AgendaVirtual, embaralhado, type Politica, ultimoPrimeiro } from '../agendaVirtual';
import { BatchWriter, ChangeSink, type MigrationContext } from '../runner';
import { run } from './migrate';
import { CENSO_FIELDS, PLAN_FIELDS } from './transform';

/**
 * The walk + guarded writes against a fake Firestore. `transform.test.ts`
 * covers the decisions; this covers what the pure module cannot see: the
 * projection, each write's OWN `lastUpdateTime` (rule 7 tier 1), what the
 * `out/` log claims, and that `--report-only` writes nothing.
 *
 * Importing `migrate.ts` is safe under vitest: its entrypoint guard compares
 * `import.meta.url` to `process.argv[1]`, which is the vitest binary here.
 */

interface FakeDoc {
  id: string;
  data: Record<string, unknown>;
  updateError?: unknown;
}

interface UpdateCall {
  path: string;
  data: unknown;
  precondition: unknown;
}

const updateTimeOf = (id: string) => ({ seconds: 1, nanoseconds: id.length, id });

function fakeDb(corpus: FakeDoc[], agenda?: AgendaVirtual) {
  const atrasar = <T>(rotulo: string, produzir: () => T): Promise<T> =>
    agenda ? agenda.estacionar(rotulo, 1, produzir) : Promise.resolve().then(produzir);
  const selects: string[][] = [];
  const orderBys: unknown[] = [];
  const updates: UpdateCall[] = [];
  const sorted = [...corpus].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));

  const snapshotOf = (d: FakeDoc, fields: readonly string[] | null) => {
    const path = `produtos/${d.id}`;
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
      if (name !== 'produtos') throw new Error(`unexpected collection ${name}`);
      return query({ fields: null, limit: Number.POSITIVE_INFINITY, after: null });
    },
  };
  return { db: db as never, selects, orderBys, updates };
}

function ctxFor(db: never, modo: 'apply' | 'dry' | 'report') {
  const lines: Array<Record<string, unknown>> = [];
  const stream = {
    write: (s: string) => {
      lines.push(JSON.parse(s) as Record<string, unknown>);
      return true;
    },
  };
  const apply = modo === 'apply';
  const writer = new BatchWriter(db, apply);
  const ctx: MigrationContext = {
    db,
    apply,
    reportOnly: modo === 'report',
    sink: new ChangeSink(stream as never),
    writer,
    args: {} as never,
  };
  return { ctx, lines, writer };
}

const code = (n: number) => Object.assign(new Error(`grpc ${n}`), { code: n });

describe('grupo-variacoes-uid run() — rewrite', () => {
  it('walks produtos PROJECTED to exactly PLAN_FIELDS, ordered by document id', async () => {
    const f = fakeDb([{ id: 'a', data: { grupoDeVariacoesUid: ['SIZE'] } }]);
    await run(ctxFor(f.db, 'dry').ctx);
    expect(f.selects).toEqual([[...PLAN_FIELDS]]);
    expect(f.orderBys).toHaveLength(1);
    expect((f.orderBys[0] as FieldPath).isEqual(FieldPath.documentId())).toBe(true);
  });

  it('apply: each path-holding produto is written with ITS OWN lastUpdateTime; the rest untouched', async () => {
    const f = fakeDb([
      { id: 'a', data: { grupoDeVariacoesUid: ['grupoDeVariacoes/SIZE', 'COR'] } },
      { id: 'b', data: { grupoDeVariacoesUid: ['SIZE'] } },
      { id: 'c', data: { nome: 'sem grupos' } },
      { id: 'd', data: { grupoDeVariacoesUid: null } },
      { id: 'e', data: { grupoDeVariacoesUid: ['/documents/grupoDeVariacoes/TAM'] } },
    ]);
    const { ctx, lines, writer } = ctxFor(f.db, 'apply');

    await expect(run(ctx)).resolves.toEqual({ docsScanned: 5, docsChanged: 2 });
    expect(f.updates).toEqual([
      {
        path: 'produtos/a',
        data: { grupoDeVariacoesUid: ['SIZE', 'COR'] },
        precondition: { lastUpdateTime: updateTimeOf('a') },
      },
      {
        path: 'produtos/e',
        data: { grupoDeVariacoesUid: ['TAM'] },
        precondition: { lastUpdateTime: updateTimeOf('e') },
      },
    ]);
    expect(lines).toEqual([
      {
        kind: 'change',
        path: 'produtos/a',
        field: 'grupoDeVariacoesUid',
        from: ['grupoDeVariacoes/SIZE', 'COR'],
        to: ['SIZE', 'COR'],
      },
      {
        kind: 'change',
        path: 'produtos/e',
        field: 'grupoDeVariacoesUid',
        from: ['/documents/grupoDeVariacoes/TAM'],
        to: ['TAM'],
      },
    ]);
    expect(writer.committed).toBe(2);
  });

  it('logs every entry left as stored, and a non-array value, as skips', async () => {
    const f = fakeDb([
      { id: 'a', data: { grupoDeVariacoesUid: ['grupoDeVariacoes/SIZE', 'produtos/p1'] } },
      { id: 'b', data: { grupoDeVariacoesUid: ['SIZE', 7] } },
      { id: 'c', data: { grupoDeVariacoesUid: 'grupoDeVariacoes/SIZE' } },
    ]);
    const { ctx, lines } = ctxFor(f.db, 'apply');

    await expect(run(ctx)).resolves.toEqual({ docsScanned: 3, docsChanged: 1 });
    expect(f.updates.map((u) => u.data)).toEqual([
      { grupoDeVariacoesUid: ['SIZE', 'produtos/p1'] },
    ]);
    expect(lines).toEqual([
      {
        kind: 'skip',
        path: 'produtos/a',
        field: 'grupoDeVariacoesUid[1]',
        value: 'produtos/p1',
        reason: 'outra-colecao',
      },
      {
        kind: 'skip',
        path: 'produtos/b',
        field: 'grupoDeVariacoesUid[1]',
        value: 7,
        reason: 'nao-texto',
      },
      {
        kind: 'skip',
        path: 'produtos/c',
        field: 'grupoDeVariacoesUid',
        value: 'grupoDeVariacoes/SIZE',
        reason: 'nao-lista',
      },
      {
        kind: 'change',
        path: 'produtos/a',
        field: 'grupoDeVariacoesUid',
        from: ['grupoDeVariacoes/SIZE', 'produtos/p1'],
        to: ['SIZE', 'produtos/p1'],
      },
    ]);
  });

  it('names each removed repeat only for a write that LANDED, just before its change row', async () => {
    const f = fakeDb([
      {
        id: 'a',
        data: { grupoDeVariacoesUid: ['grupoDeVariacoes/S', '/grupoDeVariacoes/S'] },
        updateError: code(9),
      },
      { id: 'b', data: { grupoDeVariacoesUid: ['grupoDeVariacoes/S', 'S', 'C'] } },
    ]);
    const { ctx, lines } = ctxFor(f.db, 'apply');

    await expect(run(ctx)).resolves.toEqual({ docsScanned: 2, docsChanged: 1 });
    expect(lines).toEqual([
      {
        kind: 'skip',
        path: 'produtos/a',
        field: 'grupoDeVariacoesUid',
        value: ['S'],
        reason: 'changed-since-read',
      },
      {
        kind: 'skip',
        path: 'produtos/b',
        field: 'grupoDeVariacoesUid[1]',
        value: 'S',
        reason: 'duplicata-removida',
      },
      {
        kind: 'change',
        path: 'produtos/b',
        field: 'grupoDeVariacoesUid',
        from: ['grupoDeVariacoes/S', 'S', 'C'],
        to: ['S', 'C'],
      },
    ]);
  });

  it('a lost precondition (9) and a deleted produto (5) are logged SKIPS, and the pass goes on', async () => {
    const f = fakeDb([
      { id: 'a', data: { grupoDeVariacoesUid: ['grupoDeVariacoes/A'] }, updateError: code(9) },
      { id: 'b', data: { grupoDeVariacoesUid: ['grupoDeVariacoes/B'] }, updateError: code(5) },
      { id: 'c', data: { grupoDeVariacoesUid: ['grupoDeVariacoes/C'] } },
    ]);
    const { ctx, lines, writer } = ctxFor(f.db, 'apply');

    await expect(run(ctx)).resolves.toEqual({ docsScanned: 3, docsChanged: 1 });
    expect(lines).toEqual([
      {
        kind: 'skip',
        path: 'produtos/a',
        field: 'grupoDeVariacoesUid',
        value: ['A'],
        reason: 'changed-since-read',
      },
      {
        kind: 'skip',
        path: 'produtos/b',
        field: 'grupoDeVariacoesUid',
        value: ['B'],
        reason: 'deleted',
      },
      {
        kind: 'change',
        path: 'produtos/c',
        field: 'grupoDeVariacoesUid',
        from: ['grupoDeVariacoes/C'],
        to: ['C'],
      },
    ]);
    expect(writer.committed).toBe(1);
  });

  it('any other fault REJECTS the run, after logging only the writes that landed', async () => {
    const fault = code(7);
    const f = fakeDb([
      { id: 'a', data: { grupoDeVariacoesUid: ['grupoDeVariacoes/A'] } },
      { id: 'b', data: { grupoDeVariacoesUid: ['grupoDeVariacoes/B'] }, updateError: fault },
    ]);
    const { ctx, lines } = ctxFor(f.db, 'apply');

    await expect(run(ctx)).rejects.toBe(fault);
    expect(lines.map((l) => [l.kind, l.path])).toEqual([['change', 'produtos/a']]);
  });

  it('dry-run: no RPC, every planned write logged as a change', async () => {
    const f = fakeDb([
      { id: 'a', data: { grupoDeVariacoesUid: ['grupoDeVariacoes/A'] }, updateError: code(9) },
      { id: 'b', data: { grupoDeVariacoesUid: ['B'] } },
    ]);
    const { ctx, lines, writer } = ctxFor(f.db, 'dry');

    await expect(run(ctx)).resolves.toEqual({ docsScanned: 2, docsChanged: 1 });
    expect(f.updates).toEqual([]);
    expect(lines.map((l) => [l.kind, l.path])).toEqual([['change', 'produtos/a']]);
    expect(writer.committed).toBe(0);
  });

  it('a second run over its own result writes nothing (idempotent)', async () => {
    const corpus: FakeDoc[] = [
      { id: 'a', data: { grupoDeVariacoesUid: ['grupoDeVariacoes/A', '/grupoDeVariacoes/B'] } },
    ];
    const f = fakeDb(corpus);
    await run(ctxFor(f.db, 'apply').ctx);
    // The stored doc after the first run: exactly the patch it wrote.
    expect(f.updates[0]!.data).toEqual({ grupoDeVariacoesUid: ['A', 'B'] });
    corpus[0]!.data = f.updates[0]!.data as Record<string, unknown>;

    const g = fakeDb(corpus);
    await expect(run(ctxFor(g.db, 'apply').ctx)).resolves.toEqual({
      docsScanned: 1,
      docsChanged: 0,
    });
    expect(g.updates).toEqual([]);
  });

  it.each<[string, Politica]>([
    ['newest first', ultimoPrimeiro],
    ['shuffled (seed 7)', embaralhado(7)],
  ])('writes finishing in any order (%s) leave the JSONL identical', async (_nome, politica) => {
    const corpus = (): FakeDoc[] =>
      Array.from({ length: 650 }, (_, i) => ({
        id: `p${String(i).padStart(4, '0')}`,
        data:
          i % 5 === 0
            ? { grupoDeVariacoesUid: ['SIZE'] }
            : { grupoDeVariacoesUid: [`grupoDeVariacoes/G${i}`, 'produtos/x'] },
        ...(i % 97 === 50 ? { updateError: code(9) } : {}),
      }));
    const ref = ctxFor(fakeDb(corpus()).db, 'apply');
    const resumoRef = await run(ref.ctx);
    expect(ref.lines.filter((l) => l.kind === 'change').length).toBeGreaterThan(500);

    const agenda = new AgendaVirtual();
    const f = fakeDb(corpus(), agenda);
    const { ctx, lines } = ctxFor(f.db, 'apply');
    const resumo = await agenda.conduzir(run(ctx), politica);

    expect(lines).toEqual(ref.lines);
    expect(resumo).toEqual(resumoRef);
  });
});

describe('grupo-variacoes-uid run() — --report-only census', () => {
  it('reads CENSO_FIELDS, writes nothing, and logs each non-canonical sibling value', async () => {
    const f = fakeDb([
      {
        id: 'a',
        data: {
          grupoDeVariacoesUid: ['grupoDeVariacoes/SIZE'],
          variacoesUid: ['documents/grupoDeVariacoes/SIZE/variacoes/P', 'P'],
          fotos: [{ variantePath: 'grupoDeVariacoes/SIZE/variacoes/P' }],
        },
      },
    ]);
    const { ctx, lines, writer } = ctxFor(f.db, 'report');

    await expect(run(ctx)).resolves.toEqual({ docsScanned: 1, docsChanged: 0 });
    expect(f.selects).toEqual([[...CENSO_FIELDS]]);
    expect(f.updates).toEqual([]);
    expect(writer.committed).toBe(0);
    expect(lines).toEqual([
      {
        kind: 'skip',
        path: 'produtos/a',
        field: 'variacoesUid[1]',
        value: 'P',
        reason: 'censo:irresolvivel',
      },
      {
        kind: 'skip',
        path: 'produtos/a',
        field: 'fotos[0].variantePath',
        value: 'grupoDeVariacoes/SIZE/variacoes/P',
        reason: 'censo:sem-documents',
      },
    ]);
  });
});
