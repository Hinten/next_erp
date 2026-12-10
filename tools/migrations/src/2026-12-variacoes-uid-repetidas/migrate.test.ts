import { FieldPath } from 'firebase-admin/firestore';
import { describe, expect, it } from 'vitest';

import { AgendaVirtual, embaralhado, type Politica, ultimoPrimeiro } from '../agendaVirtual';
import { BatchWriter, ChangeSink, type MigrationContext } from '../runner';
import { run } from './migrate';
import { PLAN_FIELDS } from './transform';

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

const CAN = 'documents/grupoDeVariacoes/G/variacoes/V';
const SEM_DOCS = 'grupoDeVariacoes/G/variacoes/V';
const COR = 'documents/grupoDeVariacoes/COR/variacoes/AZUL';
const OUTRA_COLECAO = 'documents/produtos/G/variacoes/V';

describe('variacoes-uid-repetidas run() — rewrite', () => {
  it('walks produtos PROJECTED to exactly PLAN_FIELDS, ordered by document id', async () => {
    const f = fakeDb([{ id: 'a', data: { variacoesUid: [CAN] } }]);
    await run(ctxFor(f.db, 'dry').ctx);
    expect(f.selects).toEqual([[...PLAN_FIELDS]]);
    expect(f.orderBys).toHaveLength(1);
    expect((f.orderBys[0] as FieldPath).isEqual(FieldPath.documentId())).toBe(true);
  });

  it('apply: each produto with a repeat is written with ITS OWN lastUpdateTime; each removal is logged with the whole arrays', async () => {
    const f = fakeDb([
      { id: 'a', data: { variacoesUid: [SEM_DOCS, COR, CAN] } },
      { id: 'b', data: { variacoesUid: [CAN, COR] } },
      { id: 'c', data: { nome: 'sem variações' } },
      { id: 'd', data: { variacoesUid: null } },
    ]);
    const { ctx, lines, writer } = ctxFor(f.db, 'apply');

    await expect(run(ctx)).resolves.toEqual({ docsScanned: 4, docsChanged: 1 });
    expect(f.updates).toEqual([
      {
        path: 'produtos/a',
        data: { variacoesUid: [SEM_DOCS, COR] },
        precondition: { lastUpdateTime: updateTimeOf('a') },
      },
    ]);
    expect(lines).toEqual([
      {
        kind: 'skip',
        path: 'produtos/a',
        field: 'variacoesUid[2]',
        value: {
          removida: CAN,
          repeteIndice: 0,
          repeteValor: SEM_DOCS,
          de: [SEM_DOCS, COR, CAN],
          para: [SEM_DOCS, COR],
        },
        reason: 'repeticao-removida',
      },
      {
        kind: 'change',
        path: 'produtos/a',
        field: 'variacoesUid',
        from: [SEM_DOCS, COR, CAN],
        to: [SEM_DOCS, COR],
      },
    ]);
    expect(writer.committed).toBe(1);
  });

  it('a repeat naming another document: NO write, the produto logged for a person on every run', async () => {
    const f = fakeDb([{ id: 'a', data: { variacoesUid: [CAN, SEM_DOCS, OUTRA_COLECAO] } }]);
    const { ctx, lines } = ctxFor(f.db, 'apply');

    await expect(run(ctx)).resolves.toEqual({ docsScanned: 1, docsChanged: 0 });
    expect(f.updates).toEqual([]);
    expect(lines).toEqual([
      {
        kind: 'skip',
        path: 'produtos/a',
        field: 'variacoesUid',
        value: {
          de: [CAN, SEM_DOCS, OUTRA_COLECAO],
          divergentes: [{ indice: 2, valor: OUTRA_COLECAO, primeiroIndice: 0, primeiroValor: CAN }],
          removiveis: [{ indice: 1, valor: SEM_DOCS, primeiroIndice: 0, primeiroValor: CAN }],
        },
        reason: 'repeticao-divergente',
      },
    ]);
  });

  it('logs a non-array value and a variant id under two grupos, writing neither', async () => {
    const g2 = 'documents/grupoDeVariacoes/G2/variacoes/V';
    const f = fakeDb([
      { id: 'a', data: { variacoesUid: CAN } },
      { id: 'b', data: { variacoesUid: [CAN, g2] } },
    ]);
    const { ctx, lines } = ctxFor(f.db, 'apply');

    await expect(run(ctx)).resolves.toEqual({ docsScanned: 2, docsChanged: 0 });
    expect(f.updates).toEqual([]);
    expect(lines).toEqual([
      { kind: 'skip', path: 'produtos/a', field: 'variacoesUid', value: CAN, reason: 'nao-lista' },
      {
        kind: 'skip',
        path: 'produtos/b',
        field: 'variacoesUid',
        value: { de: [CAN, g2], variantes: ['V'] },
        reason: 'variante-em-dois-grupos',
      },
    ]);
  });

  it('a lost precondition (9) and a deleted produto (5) are logged SKIPS, no removal row, and the pass goes on', async () => {
    const f = fakeDb([
      { id: 'a', data: { variacoesUid: [CAN, CAN] }, updateError: code(9) },
      { id: 'b', data: { variacoesUid: [COR, COR] }, updateError: code(5) },
      { id: 'c', data: { variacoesUid: [CAN, SEM_DOCS] } },
    ]);
    const { ctx, lines, writer } = ctxFor(f.db, 'apply');

    await expect(run(ctx)).resolves.toEqual({ docsScanned: 3, docsChanged: 1 });
    expect(lines.map((l) => [l.kind, l.path, l.field, l.reason])).toEqual([
      ['skip', 'produtos/a', 'variacoesUid', 'changed-since-read'],
      ['skip', 'produtos/b', 'variacoesUid', 'deleted'],
      ['skip', 'produtos/c', 'variacoesUid[1]', 'repeticao-removida'],
      ['change', 'produtos/c', 'variacoesUid', undefined],
    ]);
    expect(lines[0]!.value).toEqual([CAN]);
    expect(writer.committed).toBe(1);
  });

  it('any other fault REJECTS the run, after logging only the writes that landed', async () => {
    const fault = code(7);
    const f = fakeDb([
      { id: 'a', data: { variacoesUid: [CAN, CAN] } },
      { id: 'b', data: { variacoesUid: [COR, COR] }, updateError: fault },
    ]);
    const { ctx, lines } = ctxFor(f.db, 'apply');

    await expect(run(ctx)).rejects.toBe(fault);
    expect(lines.map((l) => [l.kind, l.path])).toEqual([
      ['skip', 'produtos/a'],
      ['change', 'produtos/a'],
    ]);
  });

  it('dry-run: no RPC, every planned write logged', async () => {
    const f = fakeDb([
      { id: 'a', data: { variacoesUid: [CAN, CAN] }, updateError: code(9) },
      { id: 'b', data: { variacoesUid: [CAN] } },
    ]);
    const { ctx, lines, writer } = ctxFor(f.db, 'dry');

    await expect(run(ctx)).resolves.toEqual({ docsScanned: 2, docsChanged: 1 });
    expect(f.updates).toEqual([]);
    expect(lines.map((l) => [l.kind, l.path])).toEqual([
      ['skip', 'produtos/a'],
      ['change', 'produtos/a'],
    ]);
    expect(writer.committed).toBe(0);
  });

  it('a second run over its own result writes nothing (idempotent)', async () => {
    const corpus: FakeDoc[] = [{ id: 'a', data: { variacoesUid: [CAN, COR, SEM_DOCS, COR] } }];
    const f = fakeDb(corpus);
    await run(ctxFor(f.db, 'apply').ctx);
    expect(f.updates[0]!.data).toEqual({ variacoesUid: [CAN, COR] });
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
            ? { variacoesUid: [CAN] }
            : {
                variacoesUid: [
                  `documents/grupoDeVariacoes/G${i}/variacoes/V`,
                  `grupoDeVariacoes/G${i}/variacoes/V`,
                ],
              },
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

describe('variacoes-uid-repetidas run() — --report-only census', () => {
  it('reads PLAN_FIELDS, writes nothing, and logs one row per produto worth reading', async () => {
    const f = fakeDb([
      { id: 'a', data: { variacoesUid: [CAN, SEM_DOCS] } },
      { id: 'b', data: { variacoesUid: [CAN, OUTRA_COLECAO] } },
      { id: 'c', data: { variacoesUid: [CAN, COR] } },
    ]);
    const { ctx, lines, writer } = ctxFor(f.db, 'report');

    await expect(run(ctx)).resolves.toEqual({ docsScanned: 3, docsChanged: 0 });
    expect(f.selects).toEqual([[...PLAN_FIELDS]]);
    expect(f.updates).toEqual([]);
    expect(writer.committed).toBe(0);
    expect(lines.map((l) => [l.path, l.reason])).toEqual([
      ['produtos/a', 'censo:removivel'],
      ['produtos/b', 'repeticao-divergente'],
    ]);
    expect(lines[0]!.value).toEqual({ de: [CAN, SEM_DOCS], para: [CAN] });
  });
});
